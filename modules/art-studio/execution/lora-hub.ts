import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { CACHE_ROOT, MODEL_DIRS, type EngineId } from '../config.js'
import { CURATED_ONLINE_LORAS, type CuratedOnlineLora } from '../rules/catalog.js'
import { assertInsideRoot } from '../rules/validator.js'
import { getCivitaiApiKey } from './credentials.js'
import { loadProxySettings, resolveDownloadUrl } from './downloader.js'

export interface OnlineLoraItem {
  id: string
  engine: EngineId
  name: string
  category: string
  repo: string
  filename: string
  targetSubdir: string
  url: string
  guideUrl: string
  triggerWords?: string[]
  description: string
  recommendedStrength: number
  installed: boolean
  installedRelPath?: string
  previewUrl?: string
  downloadsCount?: number
  likes?: number
  earlyAccess?: boolean
  earlyAccessEndsAt?: string
  source: 'curated' | 'huggingface' | 'civitai'
}

export interface LoraDownloadJob {
  id: string
  engine: EngineId
  filename: string
  status: 'downloading' | 'completed' | 'failed' | 'cancelled'
  downloadedBytes: number
  totalBytes: number
  speedBytesPerSec: number
  error?: string
}

function openGetStream(
  targetUrl: string,
  headers: Record<string, string>,
  proxyUrl: string,
  signal: AbortSignal,
  redirectsLeft = 6
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('ABORTED'))
    const url = new URL(targetUrl)
    const isHttps = url.protocol === 'https:'

    const handleRes = (res: http.IncomingMessage) => {
      const code = res.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) return reject(new Error('重定向次数过多'))
        const nextUrl = new URL(res.headers.location, targetUrl).toString()
        // Strip Authorization header when redirecting to external CDN/S3 hosts so presigned URLs don't reject it
        const nextHost = new URL(nextUrl).hostname.toLowerCase()
        const nextHeaders = { ...headers }
        if (nextHost !== url.hostname.toLowerCase()) {
          delete nextHeaders.Authorization
          delete nextHeaders.authorization
        }
        openGetStream(nextUrl, nextHeaders, proxyUrl, signal, redirectsLeft - 1).then(resolve, reject)
        return
      }
      if (code === 401 && url.hostname.toLowerCase().includes('civitai.com')) {
        res.resume()
        return reject(new Error('HTTP 401：该模型需 Civitai 登录鉴权，请在 Windows 凭据管理器添加「DSS-Art-Studio-Civitai」或设置环境变量 CIVITAI_API_KEY'))
      }
      if (code >= 400) {
        res.resume()
        return reject(new Error(`HTTP ${code}`))
      }
      resolve(res)
    }

    if (proxyUrl && isHttps) {
      const proxy = new URL(proxyUrl)
      const conn = http.request({
        host: proxy.hostname,
        port: Number(proxy.port),
        method: 'CONNECT',
        path: `${url.hostname}:${url.port || 443}`,
        headers: { Host: `${url.hostname}:${url.port || 443}` }
      })
      const onAbort = () => {
        conn.destroy()
        reject(new Error('ABORTED'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      conn.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy()
          signal.removeEventListener('abort', onAbort)
          return reject(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`))
        }
        const req = https.request(
          {
            host: url.hostname,
            port: Number(url.port || 443),
            path: url.pathname + url.search,
            method: 'GET',
            headers: { 'User-Agent': 'DSS-Art-Studio/0.1', ...headers },
            createConnection: () => tls.connect({ socket, servername: url.hostname })
          },
          (innerRes) => {
            signal.removeEventListener('abort', onAbort)
            handleRes(innerRes)
          }
        )
        req.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        })
        signal.addEventListener('abort', () => req.destroy(), { once: true })
        req.end()
      })
      conn.on('error', (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      })
      conn.end()
      return
    }

    const mod = isHttps ? https : http
    const req = mod.request(
      {
        protocol: url.protocol,
        hostname: url.hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: url.pathname + url.search,
        method: 'GET',
        headers: { 'User-Agent': 'DSS-Art-Studio/0.1', ...headers }
      },
      handleRes
    )
    const onAbort = () => {
      req.destroy()
      reject(new Error('ABORTED'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    req.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })
    req.on('close', () => signal.removeEventListener('abort', onAbort))
    req.end()
  })
}

async function fetchJsonWithProxy<T>(targetUrl: string): Promise<T> {
  const { proxy, useHfMirror } = loadProxySettings()
  const finalUrl = resolveDownloadUrl(targetUrl, useHfMirror)
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (new URL(finalUrl).hostname.toLowerCase().includes('civitai.com')) {
    const key = getCivitaiApiKey()
    if (key) headers.Authorization = `Bearer ${key}`
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await openGetStream(finalUrl, headers, proxy, controller.signal)
    const chunks: Buffer[] = []
    for await (const c of res) chunks.push(c as Buffer)
    return JSON.parse(Buffer.concat(chunks).toString('utf-8')) as T
  } finally {
    clearTimeout(timer)
  }
}

function findInstalledLora(engine: EngineId, filename: string, targetSubdir: string): string | undefined {
  const root = path.join(MODEL_DIRS[engine], 'loras')
  const direct = path.join(root, targetSubdir, filename)
  if (fs.existsSync(direct)) return `${targetSubdir}/${filename}`
  const flat = path.join(root, filename)
  if (fs.existsSync(flat)) return filename
  return undefined
}

export function listCuratedOnlineLoras(engine?: EngineId): OnlineLoraItem[] {
  const list: CuratedOnlineLora[] = engine
    ? CURATED_ONLINE_LORAS.filter((x) => x.engine === engine)
    : CURATED_ONLINE_LORAS
  return list.map((item) => {
    const installedRel = findInstalledLora(item.engine, item.filename, item.targetSubdir)
    return {
      ...item,
      installed: Boolean(installedRel),
      installedRelPath: installedRel,
      source: 'curated'
    }
  })
}

const DEFAULT_HF_QUERY: Record<EngineId, string> = {
  krea2: 'krea-2 lora',
  moss: 'moss-image lora',
  tela: 'minimax-h3 lora'
}

export async function searchHuggingFaceLoras(engine: EngineId, keyword?: string): Promise<OnlineLoraItem[]> {
  const q = keyword?.trim() ? `${DEFAULT_HF_QUERY[engine].split(' ')[0]} ${keyword.trim()}` : DEFAULT_HF_QUERY[engine]
  const apiUrl = `https://huggingface.co/api/models?search=${encodeURIComponent(q)}&sort=likes&direction=-1&limit=18&full=true`
  const models = await fetchJsonWithProxy<
    Array<{
      id: string
      likes?: number
      downloads?: number
      tags?: string[]
      siblings?: Array<{ rfilename: string }>
    }>
  >(apiUrl)

  const results: OnlineLoraItem[] = []
  for (const m of models) {
    const safetensors = (m.siblings || [])
      .map((s) => s.rfilename)
      .filter((f) => f.toLowerCase().endsWith('.safetensors') && !f.toLowerCase().includes('vae') && !f.toLowerCase().includes('encoder'))
    if (safetensors.length === 0) continue

    for (const rfile of safetensors.slice(0, 2)) {
      const base = path.basename(rfile)
      const encodedPath = rfile.split('/').map(encodeURIComponent).join('/')
      const installedRel = findInstalledLora(engine, base, '线上下载')
      results.push({
        id: `hf:${m.id}:${rfile}`,
        engine,
        name: `${m.id.split('/')[1] || m.id} (${base.replace(/\.safetensors$/i, '')})`,
        category: '线上下载',
        repo: m.id,
        filename: base,
        targetSubdir: '线上下载',
        url: `https://huggingface.co/${m.id}/resolve/main/${encodedPath}`,
        guideUrl: `https://huggingface.co/${m.id}`,
        description: `Hugging Face 社区 LoRA · ${m.id}（❤ ${m.likes ?? 0} · ⬇ ${m.downloads ?? 0}）`,
        recommendedStrength: 0.85,
        installed: Boolean(installedRel),
        installedRelPath: installedRel,
        likes: m.likes ?? 0,
        downloadsCount: m.downloads ?? 0,
        source: 'huggingface'
      })
    }
  }
  return results
}

const CIVITAI_BASE_MODELS: Record<EngineId, string[]> = {
  krea2: ['Krea 2', 'Krea 2 Turbo'],
  moss: ['MOSS Image'],
  tela: ['MiniMax H3', 'MiniMax H3 Image']
}

function toCivitaiThumbUrl(rawUrl?: string): string | undefined {
  if (!rawUrl) return undefined
  try {
    const u = new URL(rawUrl)
    if (!u.hostname.toLowerCase().includes('civitai.com')) return rawUrl
    // Rewrite /original=true/ or /width=1234/ to fast Cloudflare-optimized 450px WebP/JPEG (~30-50 KB vs 3-5 MB)
    if (/\/(?:original=true|width=\d+[^/]*)\//i.test(u.pathname)) {
      u.pathname = u.pathname.replace(/\/(?:original=true|width=\d+[^/]*)\//i, '/width=450,optimized=true/')
      return u.toString()
    }
    const parts = u.pathname.split('/').filter(Boolean)
    if (parts.length >= 3) {
      parts.splice(2, 0, 'width=450,optimized=true')
      u.pathname = '/' + parts.join('/')
      return u.toString()
    }
    return rawUrl
  } catch {
    return rawUrl
  }
}

const PREVIEW_CACHE_DIR = path.join(CACHE_ROOT, 'civitai-thumbs')
const PREVIEW_ALLOWED_HOSTS = new Set(['image.civitai.com', 'images.civitai.com', 'huggingface.co', 'cdn-lfs.huggingface.co'])

export async function fetchCachedPreviewImage(rawUrl: string): Promise<{ buffer: Buffer; contentType: string }> {
  const parsed = new URL(rawUrl)
  if (!['http:', 'https:'].includes(parsed.protocol) || !PREVIEW_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('不允许代理该域名的图片')
  }
  const optimizedUrl = toCivitaiThumbUrl(rawUrl) || rawUrl
  const hash = crypto.createHash('sha1').update(optimizedUrl).digest('hex')
  fs.mkdirSync(PREVIEW_CACHE_DIR, { recursive: true })
  const dataPath = path.join(PREVIEW_CACHE_DIR, `${hash}.bin`)
  const metaPath = path.join(PREVIEW_CACHE_DIR, `${hash}.type`)

  if (fs.existsSync(dataPath) && fs.existsSync(metaPath)) {
    return {
      buffer: fs.readFileSync(dataPath),
      contentType: fs.readFileSync(metaPath, 'utf-8').trim() || 'image/jpeg'
    }
  }

  const { proxy } = loadProxySettings()
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 12_000)
  try {
    const res = await openGetStream(optimizedUrl, { Accept: 'image/avif,image/webp,image/jpeg,image/*,*/*' }, proxy, ctrl.signal)
    const contentType = String(res.headers['content-type'] || 'image/jpeg').split(';')[0].trim()
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of res) {
      const b = chunk as Buffer
      total += b.length
      if (total > 8 * 1024 * 1024) {
        res.destroy()
        throw new Error('预览图过大')
      }
      chunks.push(b)
    }
    const buffer = Buffer.concat(chunks)
    if (buffer.length > 0) {
      fs.writeFileSync(dataPath, buffer)
      fs.writeFileSync(metaPath, contentType, 'utf-8')
    }
    return { buffer, contentType }
  } finally {
    clearTimeout(timer)
  }
}

export async function searchCivitaiLoras(
  engine: EngineId,
  keyword?: string,
  sort: 'Most Downloaded' | 'Highest Rated' | 'Newest' = 'Most Downloaded',
  cursor?: string,
  period: 'AllTime' | 'Month' | 'Week' | 'Day' = 'Month',
  subBaseModel?: string
): Promise<{ items: OnlineLoraItem[]; nextCursor?: string; hasMore: boolean }> {
  const baseModels = subBaseModel && subBaseModel !== 'all' ? [subBaseModel] : CIVITAI_BASE_MODELS[engine]
  const params = new URLSearchParams()
  params.set('types', 'LORA')
  params.set('sort', sort)
  params.set('period', period)
  params.set('limit', '60')
  if (cursor?.trim()) {
    params.set('cursor', cursor.trim())
  }
  for (const bm of baseModels) {
    params.append('baseModels', bm)
  }
  if (keyword?.trim()) {
    params.set('query', keyword.trim())
  }
  const apiUrl = `https://civitai.com/api/v1/models?${params.toString()}`
  const res = await fetchJsonWithProxy<{
    metadata?: { nextCursor?: string; nextPage?: string }
    items?: Array<{
      id: number
      name: string
      stats?: { downloadCount?: number; thumbsUpCount?: number }
      modelVersions?: Array<{
        id: number
        name?: string
        baseModel?: string
        availability?: string
        earlyAccessEndsAt?: string | null
        trainedWords?: string[]
        images?: Array<{ url?: string; nsfwLevel?: number; type?: string }>
        files?: Array<{ name?: string; downloadUrl?: string; primary?: boolean }>
      }>
    }>
  }>(apiUrl)

  const baseSet = new Set(baseModels.map((b) => b.toLowerCase()))
  const results: OnlineLoraItem[] = []
  for (const m of res.items || []) {
    const versions = m.modelVersions || []
    // Pick the newest version that actually matches this engine's baseModel!
    const ver =
      versions.find((v) => v.baseModel && baseSet.has(v.baseModel.toLowerCase())) ||
      versions[0]
    if (!ver) continue
    const file = ver.files?.find((f) => f.primary && f.name?.toLowerCase().endsWith('.safetensors'))
      || ver.files?.find((f) => f.name?.toLowerCase().endsWith('.safetensors'))
    if (!file?.name || !file?.downloadUrl) continue

    const safeName = path.basename(file.name)
    const installedRel = findInstalledLora(engine, safeName, '线上下载')
    const imageCandidates = (ver.images || []).filter(
      (img) => img.url && img.type !== 'video' && !/\.(mp4|webm)(\?|$)/i.test(img.url)
    )
    const coverImg =
      imageCandidates.find((img) => !img.nsfwLevel || img.nsfwLevel <= 2) ||
      imageCandidates[0] ||
      ver.images?.[0]
    const isEarlyAccess =
      ver.availability === 'EarlyAccess' ||
      Boolean(ver.earlyAccessEndsAt && new Date(ver.earlyAccessEndsAt).getTime() > Date.now())
    results.push({
      id: `civitai:${m.id}:${ver.id}`,
      engine,
      name: ver.name ? `${m.name} (${ver.name})` : m.name,
      category: ver.baseModel || 'Civitai',
      repo: `civitai.com/models/${m.id}`,
      filename: safeName,
      targetSubdir: '线上下载',
      url: file.downloadUrl,
      guideUrl: `https://civitai.com/models/${m.id}?modelVersionId=${ver.id}`,
      triggerWords: (ver.trainedWords || []).filter(Boolean).slice(0, 8),
      description: `${ver.baseModel || 'Civitai'} · 👍 ${m.stats?.thumbsUpCount ?? 0} · ⬇ ${m.stats?.downloadCount ?? 0}`,
      recommendedStrength: 0.8,
      installed: Boolean(installedRel),
      installedRelPath: installedRel,
      previewUrl: toCivitaiThumbUrl(coverImg?.url),
      downloadsCount: m.stats?.downloadCount ?? 0,
      likes: m.stats?.thumbsUpCount ?? 0,
      earlyAccess: isEarlyAccess,
      earlyAccessEndsAt: ver.earlyAccessEndsAt || undefined,
      source: 'civitai'
    })
  }
  const nextCursor = res.metadata?.nextCursor
  const hasMore = Boolean(nextCursor)
  return { items: results, nextCursor, hasMore }
}

export async function searchOnlineLorasMulti(
  engine: EngineId,
  keyword: string,
  source: 'all' | 'civitai' | 'huggingface' = 'all',
  sort: 'Most Downloaded' | 'Highest Rated' | 'Newest' = 'Most Downloaded',
  cursor?: string,
  period: 'AllTime' | 'Month' | 'Week' | 'Day' = 'Month',
  subBaseModel?: string
): Promise<{ items: OnlineLoraItem[]; nextCursor?: string; hasMore: boolean }> {
  if (source === 'civitai') return searchCivitaiLoras(engine, keyword, sort, cursor, period, subBaseModel)
  if (source === 'huggingface') {
    const items = !cursor ? await searchHuggingFaceLoras(engine, keyword) : []
    return { items, hasMore: false }
  }
  const [civ, hf] = await Promise.allSettled([
    searchCivitaiLoras(engine, keyword, sort, cursor, period, subBaseModel),
    !cursor ? searchHuggingFaceLoras(engine, keyword) : Promise.resolve([])
  ])
  const out: OnlineLoraItem[] = []
  let hasMore = false
  let nextCursor: string | undefined
  if (civ.status === 'fulfilled') {
    out.push(...civ.value.items)
    hasMore = civ.value.hasMore
    nextCursor = civ.value.nextCursor
  }
  if (hf.status === 'fulfilled') out.push(...hf.value)
  return { items: out, nextCursor, hasMore }
}

class LoraDownloadManager extends EventEmitter {
  private jobs = new Map<string, LoraDownloadJob>()
  private controllers = new Map<string, AbortController>()

  list(): LoraDownloadJob[] {
    return Array.from(this.jobs.values())
  }

  startDownload(opts: {
    id: string
    engine: EngineId
    url: string
    filename: string
    targetSubdir?: string
    triggerWords?: string[]
    previewUrl?: string
    guideUrl?: string
  }): LoraDownloadJob {
    // Allow downloading safetensors from Hugging Face, hf-mirror, or Civitai
    const parsed = new URL(opts.url)
    const allowedHosts = ['huggingface.co', 'hf-mirror.com', 'civitai.com']
    if (!allowedHosts.includes(parsed.hostname.toLowerCase())) {
      throw new Error('线上 LoRA 下载仅允许访问 huggingface.co、hf-mirror.com 或 civitai.com 官方地址。')
    }
    const safeName = path.basename(opts.filename).replace(/[<>:"/\\|?*]/g, '_')
    if (!safeName.toLowerCase().endsWith('.safetensors')) {
      throw new Error('仅允许下载 .safetensors 格式的 LoRA 文件。')
    }
    const safeSubdir = (opts.targetSubdir || '线上下载').replace(/\.\./g, '').replace(/[<>:"|?*]/g, '').trim() || '线上下载'
    const loraRoot = path.join(MODEL_DIRS[opts.engine], 'loras')
    const destDir = path.join(loraRoot, safeSubdir)
    const destFile = path.join(destDir, safeName)
    assertInsideRoot(destFile, loraRoot, 'LoRA 保存路径')

    const existing = this.jobs.get(opts.id)
    if (existing && existing.status === 'downloading') return existing

    const job: LoraDownloadJob = {
      id: opts.id,
      engine: opts.engine,
      filename: safeName,
      status: 'downloading',
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytesPerSec: 0
    }
    this.jobs.set(opts.id, job)
    const controller = new AbortController()
    this.controllers.set(opts.id, controller)
    this.emit('update', job)

    void this.runDownload(job, opts.url, destDir, destFile, opts.triggerWords, opts.previewUrl, opts.guideUrl, controller.signal)
    return job
  }

  cancel(id: string): void {
    const ctrl = this.controllers.get(id)
    if (ctrl) ctrl.abort()
  }

  private async runDownload(
    job: LoraDownloadJob,
    rawUrl: string,
    destDir: string,
    destFile: string,
    triggerWords: string[] | undefined,
    previewUrl: string | undefined,
    guideUrl: string | undefined,
    signal: AbortSignal
  ) {
    const partPath = `${destFile}.dss-part`
    try {
      fs.mkdirSync(destDir, { recursive: true })
      const { proxy, useHfMirror } = loadProxySettings()
      const url = resolveDownloadUrl(rawUrl, useHfMirror)
      const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
      const headers: Record<string, string> = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {}
      if (new URL(url).hostname.toLowerCase().includes('civitai.com')) {
        const key = getCivitaiApiKey()
        if (key) headers.Authorization = `Bearer ${key}`
      }

      const res = await openGetStream(url, headers, proxy, signal)
      const isPartial = res.statusCode === 206
      const offset = isPartial ? existingBytes : 0
      const contentLen = Number(res.headers['content-length'] || 0)
      job.totalBytes = contentLen > 0 ? offset + contentLen : 0
      job.downloadedBytes = offset

      const ws = fs.createWriteStream(partPath, { flags: isPartial ? 'a' : 'w' })
      let written = offset
      let lastTime = Date.now()
      let since = 0

      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          res.destroy()
          ws.end(() => reject(new Error('ABORTED')))
        }
        signal.addEventListener('abort', onAbort, { once: true })
        res.on('data', (chunk: Buffer) => {
          written += chunk.length
          since += chunk.length
          const now = Date.now()
          if (now - lastTime >= 350) {
            job.downloadedBytes = written
            job.speedBytesPerSec = Math.round(since / Math.max(0.05, (now - lastTime) / 1000))
            this.emit('update', { ...job })
            lastTime = now
            since = 0
          }
        })
        res.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          ws.destroy()
          reject(err)
        })
        ws.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          res.destroy()
          reject(err)
        })
        ws.on('finish', () => {
          signal.removeEventListener('abort', onAbort)
          job.downloadedBytes = written
          job.speedBytesPerSec = 0
          resolve()
        })
        res.pipe(ws)
      })

      fs.renameSync(partPath, destFile)
      if (triggerWords && triggerWords.length > 0) {
        const txtFile = destFile.replace(/\.safetensors$/i, '.txt')
        if (!fs.existsSync(txtFile)) {
          fs.writeFileSync(txtFile, triggerWords.join(', '), 'utf-8')
        }
      }
      if (guideUrl && /^https?:\/\//i.test(guideUrl)) {
        const srcJson = destFile.replace(/\.safetensors$/i, '.source.json')
        fs.writeFileSync(srcJson, JSON.stringify({ guideUrl, savedAt: new Date().toISOString() }, null, 2), 'utf-8')
      }
      // Best-effort download of preview cover image alongside the LoRA
      if (previewUrl && /^https?:\/\//i.test(previewUrl)) {
        try {
          const imgCtrl = new AbortController()
          const imgTimer = setTimeout(() => imgCtrl.abort(), 12000)
          const imgRes = await openGetStream(previewUrl, {}, proxy, imgCtrl.signal)
          const ct = String(imgRes.headers['content-type'] || '')
          const ext = ct.includes('png') ? '.png' : ct.includes('webp') ? '.webp' : '.jpg'
          const imgPath = destFile.replace(/\.safetensors$/i, ext)
          const imgChunks: Buffer[] = []
          for await (const c of imgRes) imgChunks.push(c as Buffer)
          clearTimeout(imgTimer)
          if (imgChunks.length > 0) {
            fs.writeFileSync(imgPath, Buffer.concat(imgChunks))
          }
        } catch {
          // ignore preview fetch errors
        }
      }
      job.status = 'completed'
      this.emit('update', { ...job })
      this.emit('inventory-changed')
    } catch (err) {
      if (signal.aborted) {
        if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true })
        job.status = 'cancelled'
      } else {
        job.status = 'failed'
        const rawMsg = err instanceof Error ? err.message : String(err)
        if (/HTTP\s*403/i.test(rawMsg)) {
          job.error = '该 LoRA 需要付费/抢先体验解锁 (HTTP 403)，请先点「去原页付费 ↗」解锁后再回来下载'
        } else if (/HTTP\s*401/i.test(rawMsg)) {
          job.error = '需要登录鉴权 (HTTP 401)，请配置 Civitai API Key'
        } else {
          job.error = rawMsg
        }
      }
      job.speedBytesPerSec = 0
      this.emit('update', { ...job })
    } finally {
      this.controllers.delete(job.id)
    }
  }
}

export const loraDownloader = new LoraDownloadManager()
