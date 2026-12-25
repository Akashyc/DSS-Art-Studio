import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { MODEL_DIRS, type EngineId } from '../config.js'
import { CURATED_ONLINE_LORAS, type CuratedOnlineLora } from '../rules/catalog.js'
import { assertInsideRoot } from '../rules/validator.js'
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
  downloadsCount?: number
  likes?: number
  source: 'curated' | 'huggingface'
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
        openGetStream(nextUrl, headers, proxyUrl, signal, redirectsLeft - 1).then(resolve, reject)
        return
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
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  try {
    const res = await openGetStream(finalUrl, { Accept: 'application/json' }, proxy, controller.signal)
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
  }): LoraDownloadJob {
    // Only allow downloading safetensors from Hugging Face or hf-mirror
    const parsed = new URL(opts.url)
    if (!['huggingface.co', 'hf-mirror.com'].includes(parsed.hostname.toLowerCase())) {
      throw new Error('线上 LoRA 下载仅允许访问 huggingface.co 或 hf-mirror.com 官方地址。')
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

    void this.runDownload(job, opts.url, destDir, destFile, opts.triggerWords, controller.signal)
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
    signal: AbortSignal
  ) {
    const partPath = `${destFile}.dss-part`
    try {
      fs.mkdirSync(destDir, { recursive: true })
      const { proxy, useHfMirror } = loadProxySettings()
      const url = resolveDownloadUrl(rawUrl, useHfMirror)
      const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
      const headers: Record<string, string> = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {}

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
      job.status = 'completed'
      this.emit('update', { ...job })
      this.emit('inventory-changed')
    } catch (err) {
      if (signal.aborted) {
        if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true })
        job.status = 'cancelled'
      } else {
        job.status = 'failed'
        job.error = err instanceof Error ? err.message : String(err)
      }
      job.speedBytesPerSec = 0
      this.emit('update', { ...job })
    } finally {
      this.controllers.delete(job.id)
    }
  }
}

export const loraDownloader = new LoraDownloadManager()
