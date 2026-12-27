import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import path from 'node:path'
import tls from 'node:tls'
import { spawn } from 'node:child_process'
import { PROXY_FILE, SETTINGS_ROOT } from '../config.js'
import { getCatalogEntry, type CatalogEntry, type CatalogFile } from '../rules/catalog.js'
import { assertInsideRoot } from '../rules/validator.js'
import { computeFileSha256Cached, getPartialPath, inspectCatalogFile } from './assets.js'

export type DownloadStatus =
  | 'queued'
  | 'downloading'
  | 'extracting'
  | 'verifying'
  | 'paused'
  | 'completed'
  | 'cancelled'
  | 'failed'

export interface DownloadState {
  assetId: string
  name: string
  status: DownloadStatus
  currentFile?: string
  fileIndex: number
  fileCount: number
  downloadedBytes: number
  totalBytes: number
  speedBytesPerSec: number
  error?: string
  updatedAt: string
}

export interface ProxySettings {
  proxy: string
  useHfMirror: boolean
}

const MIRROR_SETTINGS_FILE = path.join(SETTINGS_ROOT, 'download-mirror.json')

export function loadProxySettings(): ProxySettings {
  let proxy = ''
  let useHfMirror = false
  try {
    if (fs.existsSync(PROXY_FILE)) {
      proxy = fs.readFileSync(PROXY_FILE, 'utf-8').trim()
    }
  } catch {
    // ignore
  }
  try {
    if (fs.existsSync(MIRROR_SETTINGS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(MIRROR_SETTINGS_FILE, 'utf-8'))
      useHfMirror = Boolean(raw?.useHfMirror)
    }
  } catch {
    // ignore
  }
  return { proxy, useHfMirror }
}

export function normalizeProxyUrl(raw: string): string {
  const trimmed = raw.trim()
  if (!trimmed) return ''
  if (/^socks/i.test(trimmed)) {
    throw new Error('暂不支持 SOCKS 代理，请使用 http://主机:端口 或 主机:端口 格式。')
  }
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
  const parsed = new URL(withScheme)
  if (parsed.username || parsed.password) {
    throw new Error('代理地址不支持内嵌账号和密码，请填写 http://主机:端口。')
  }
  if (!parsed.hostname || !parsed.port) {
    throw new Error('代理地址需要包含主机与端口，例如 http://127.0.0.1:7890。')
  }
  return `http://${parsed.hostname}:${parsed.port}`
}

export function saveProxySettings(settings: ProxySettings): ProxySettings {
  const proxy = normalizeProxyUrl(settings.proxy)
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(PROXY_FILE, proxy, 'utf-8')
  fs.writeFileSync(MIRROR_SETTINGS_FILE, JSON.stringify({ useHfMirror: Boolean(settings.useHfMirror) }, null, 2), 'utf-8')
  return { proxy, useHfMirror: Boolean(settings.useHfMirror) }
}

export function resolveDownloadUrl(originalUrl: string, useHfMirror: boolean): string {
  if (!useHfMirror) return originalUrl
  return originalUrl.replace(/^https:\/\/huggingface\.co\//i, 'https://hf-mirror.com/')
}

/**
 * Performs an HTTP(S) GET request with redirect following, optional HTTP proxy CONNECT tunnel, and abort support.
 */
function openStream(
  targetUrl: string,
  headers: Record<string, string>,
  proxyUrl: string,
  signal: AbortSignal,
  redirectsLeft = 6
): Promise<http.IncomingMessage> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('ABORTED'))
      return
    }
    const url = new URL(targetUrl)
    const isHttps = url.protocol === 'https:'

    const handleResponse = (res: http.IncomingMessage) => {
      const code = res.statusCode ?? 0
      if ([301, 302, 303, 307, 308].includes(code) && res.headers.location) {
        res.resume()
        if (redirectsLeft <= 0) {
          reject(new Error('重定向次数过多'))
          return
        }
        const nextUrl = new URL(res.headers.location, targetUrl).toString()
        openStream(nextUrl, headers, proxyUrl, signal, redirectsLeft - 1).then(resolve, reject)
        return
      }
      if (code >= 400) {
        res.resume()
        reject(new Error(`HTTP ${code} ${res.statusMessage || ''}`.trim()))
        return
      }
      resolve(res)
    }

    if (proxyUrl && isHttps) {
      const proxy = new URL(proxyUrl)
      const connectReq = http.request({
        host: proxy.hostname,
        port: Number(proxy.port),
        method: 'CONNECT',
        path: `${url.hostname}:${url.port || 443}`,
        headers: { Host: `${url.hostname}:${url.port || 443}` }
      })
      const onAbort = () => {
        connectReq.destroy()
        reject(new Error('ABORTED'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy()
          signal.removeEventListener('abort', onAbort)
          reject(new Error(`代理 CONNECT 失败：HTTP ${res.statusCode}`))
          return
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
            handleResponse(innerRes)
          }
        )
        req.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          reject(err)
        })
        signal.addEventListener('abort', () => req.destroy(), { once: true })
        req.end()
      })
      connectReq.on('error', (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      })
      connectReq.end()
      return
    }

    const mod = isHttps ? https : http
    const req = mod.request(
      proxyUrl && !isHttps
        ? {
            host: new URL(proxyUrl).hostname,
            port: Number(new URL(proxyUrl).port),
            path: targetUrl,
            method: 'GET',
            headers: { Host: url.host, 'User-Agent': 'DSS-Art-Studio/0.1', ...headers }
          }
        : {
            protocol: url.protocol,
            hostname: url.hostname,
            port: url.port || (isHttps ? 443 : 80),
            path: url.pathname + url.search,
            method: 'GET',
            headers: { 'User-Agent': 'DSS-Art-Studio/0.1', ...headers }
          },
      handleResponse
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

export async function testDownloadConnection(settings: ProxySettings): Promise<{ ok: boolean; latencyMs: number; bytes: number; url: string; error?: string }> {
  const normalized = settings.proxy ? normalizeProxyUrl(settings.proxy) : ''
  const testUrl = resolveDownloadUrl(
    'https://huggingface.co/Qwen/Qwen3-8B/resolve/main/tokenizer_config.json',
    settings.useHfMirror
  )
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  const start = Date.now()
  try {
    const res = await openStream(testUrl, { Range: 'bytes=0-1048575' }, normalized, controller.signal)
    let bytes = 0
    for await (const chunk of res) {
      bytes += (chunk as Buffer).length
      if (bytes >= 1024 * 1024) break
    }
    res.destroy()
    return { ok: true, latencyMs: Date.now() - start, bytes, url: testUrl }
  } catch (e) {
    return {
      ok: false,
      latencyMs: Date.now() - start,
      bytes: 0,
      url: testUrl,
      error: e instanceof Error ? e.message : String(e)
    }
  } finally {
    clearTimeout(timer)
  }
}

function extractZipArchive(zipPath: string, destDir: string): Promise<void> {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(destDir, { recursive: true })
    const ps = spawn(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `Expand-Archive -LiteralPath '${zipPath.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`
      ],
      { windowsHide: true }
    )
    let stderr = ''
    ps.stderr.on('data', (d) => {
      stderr += d.toString()
    })
    ps.on('error', reject)
    ps.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new Error(`解压失败 (exit ${code})：${stderr.trim()}`))
    })
  })
}

class DownloadManager extends EventEmitter {
  private states = new Map<string, DownloadState>()
  private queue: string[] = []
  private activeId: string | null = null
  private abortController: AbortController | null = null
  private abortReason: 'pause' | 'cancel' | null = null

  getStates(): DownloadState[] {
    return Array.from(this.states.values())
  }

  clearStaleForInstalled(installedIds: Set<string>): void {
    for (const [id, st] of this.states.entries()) {
      if (installedIds.has(id) && ['failed', 'paused', 'cancelled'].includes(st.status)) {
        this.states.delete(id)
      }
    }
  }

  enqueue(assetId: string): DownloadState {
    const entry = getCatalogEntry(assetId)
    if (!entry) {
      throw new Error(`清单中不存在该资产：${assetId}`)
    }
    const existing = this.states.get(assetId)
    if (existing && ['queued', 'downloading', 'extracting', 'verifying'].includes(existing.status)) {
      return existing
    }
    const state: DownloadState = {
      assetId: entry.id,
      name: entry.name,
      status: 'queued',
      fileIndex: 0,
      fileCount: entry.files.length,
      downloadedBytes: 0,
      totalBytes: 0,
      speedBytesPerSec: 0,
      updatedAt: new Date().toISOString()
    }
    this.states.set(assetId, state)
    if (!this.queue.includes(assetId)) {
      this.queue.push(assetId)
    }
    this.emit('update', state)
    void this.pump()
    return state
  }

  pause(assetId: string): void {
    const state = this.states.get(assetId)
    if (!state) return
    if (this.activeId === assetId && this.abortController) {
      this.abortReason = 'pause'
      this.abortController.abort()
      return
    }
    const idx = this.queue.indexOf(assetId)
    if (idx >= 0) {
      this.queue.splice(idx, 1)
      this.setState(assetId, { status: 'paused', speedBytesPerSec: 0 })
    }
  }

  cancel(assetId: string): void {
    const entry = getCatalogEntry(assetId)
    if (this.activeId === assetId && this.abortController) {
      this.abortReason = 'cancel'
      this.abortController.abort()
      return
    }
    const idx = this.queue.indexOf(assetId)
    if (idx >= 0) this.queue.splice(idx, 1)
    if (entry) {
      for (const f of entry.files) {
        const part = getPartialPath(f)
        if (fs.existsSync(part)) fs.rmSync(part, { force: true })
      }
    }
    this.setState(assetId, { status: 'cancelled', speedBytesPerSec: 0, downloadedBytes: 0 })
  }

  deleteInstalled(assetId: string): { removed: string[] } {
    const entry = getCatalogEntry(assetId)
    if (!entry) throw new Error(`清单中不存在该资产：${assetId}`)
    const cur = this.states.get(assetId)
    if (cur && ['queued', 'downloading', 'extracting', 'verifying'].includes(cur.status)) {
      throw new Error('该资产正在下载中，请先取消下载后再删除。')
    }
    const removed: string[] = []
    for (const f of entry.files) {
      const part = getPartialPath(f)
      if (fs.existsSync(part)) {
        fs.rmSync(part, { force: true })
      }
      if (f.extractZip) {
        // For extracted engine dirs, only remove files inside that engine's isolated directory
        if (fs.existsSync(f.targetDir)) {
          assertInsideRoot(f.targetDir, path.dirname(f.targetDir))
          for (const item of fs.readdirSync(f.targetDir)) {
            const p = path.join(f.targetDir, item)
            fs.rmSync(p, { recursive: true, force: true })
            removed.push(p)
          }
        }
      } else {
        const full = path.join(f.targetDir, f.filename)
        if (fs.existsSync(full)) {
          assertInsideRoot(full, f.targetDir)
          fs.rmSync(full, { force: true })
          removed.push(full)
        }
      }
    }
    this.states.delete(assetId)
    this.emit('inventory-changed')
    return { removed }
  }

  private setState(assetId: string, patch: Partial<DownloadState>) {
    const cur = this.states.get(assetId)
    if (!cur) return
    const next = { ...cur, ...patch, updatedAt: new Date().toISOString() }
    this.states.set(assetId, next)
    this.emit('update', next)
  }

  private async pump() {
    if (this.activeId || this.queue.length === 0) return
    const nextId = this.queue.shift()!
    const entry = getCatalogEntry(nextId)
    if (!entry) {
      void this.pump()
      return
    }
    this.activeId = nextId
    this.abortController = new AbortController()
    this.abortReason = null

    try {
      await this.downloadEntry(entry, this.abortController.signal)
      this.setState(nextId, { status: 'completed', speedBytesPerSec: 0, error: undefined })
      this.emit('inventory-changed')
    } catch (err) {
      if (this.abortReason === 'pause') {
        this.setState(nextId, { status: 'paused', speedBytesPerSec: 0 })
      } else if (this.abortReason === 'cancel') {
        for (const f of entry.files) {
          const part = getPartialPath(f)
          if (fs.existsSync(part)) fs.rmSync(part, { force: true })
        }
        this.setState(nextId, { status: 'cancelled', speedBytesPerSec: 0, downloadedBytes: 0 })
      } else {
        this.setState(nextId, {
          status: 'failed',
          speedBytesPerSec: 0,
          error: err instanceof Error ? err.message : String(err)
        })
      }
    } finally {
      this.activeId = null
      this.abortController = null
      this.abortReason = null
      void this.pump()
    }
  }

  private async downloadEntry(entry: CatalogEntry, signal: AbortSignal) {
    const { proxy, useHfMirror } = loadProxySettings()

    for (let i = 0; i < entry.files.length; i++) {
      const file = entry.files[i]
      const status = await inspectCatalogFile(file)
      if (status.installed) {
        continue
      }
      if (status.error) {
        throw new Error(status.error)
      }

      fs.mkdirSync(file.targetDir, { recursive: true })
      const partPath = getPartialPath(file)
      const finalPath = path.join(file.targetDir, file.filename)

      const existingBytes = fs.existsSync(partPath) ? fs.statSync(partPath).size : 0
      const url = resolveDownloadUrl(file.url, useHfMirror)
      const headers: Record<string, string> = existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : {}

      this.setState(entry.id, {
        status: 'downloading',
        currentFile: file.filename,
        fileIndex: i + 1,
        fileCount: entry.files.length,
        downloadedBytes: existingBytes,
        totalBytes: file.expectedSize ?? 0,
        error: undefined
      })

      const res = await openStream(url, headers, proxy, signal)
      const isPartialRes = res.statusCode === 206
      const startOffset = isPartialRes ? existingBytes : 0
      const contentLen = Number(res.headers['content-length'] || 0)
      const totalBytes = contentLen > 0 ? startOffset + contentLen : file.expectedSize ?? 0

      const writeStream = fs.createWriteStream(partPath, { flags: isPartialRes ? 'a' : 'w' })
      let written = startOffset
      let lastReportTime = Date.now()
      let bytesSinceLast = 0

      await new Promise<void>((resolve, reject) => {
        const onAbort = () => {
          res.destroy()
          writeStream.end(() => reject(new Error('ABORTED')))
        }
        signal.addEventListener('abort', onAbort, { once: true })

        res.on('data', (chunk: Buffer) => {
          written += chunk.length
          bytesSinceLast += chunk.length
          const now = Date.now()
          if (now - lastReportTime >= 400) {
            const elapsedSec = Math.max(0.05, (now - lastReportTime) / 1000)
            this.setState(entry.id, {
              downloadedBytes: written,
              totalBytes,
              speedBytesPerSec: Math.round(bytesSinceLast / elapsedSec)
            })
            lastReportTime = now
            bytesSinceLast = 0
          }
        })

        res.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          writeStream.destroy()
          reject(err)
        })
        writeStream.on('error', (err) => {
          signal.removeEventListener('abort', onAbort)
          res.destroy()
          reject(err)
        })
        writeStream.on('finish', () => {
          signal.removeEventListener('abort', onAbort)
          this.setState(entry.id, { downloadedBytes: written, totalBytes, speedBytesPerSec: 0 })
          resolve()
        })

        res.pipe(writeStream)
      })

      this.setState(entry.id, { status: 'verifying', speedBytesPerSec: 0 })
      if (file.sha256) {
        const digest = await computeFileSha256Cached(partPath)
        if (digest.toLowerCase() !== file.sha256.toLowerCase()) {
          fs.rmSync(partPath, { force: true })
          throw new Error(`${file.filename} 下载完成但 SHA-256 校验失败，已清理临时文件。`)
        }
      }

      if (file.extractZip) {
        this.setState(entry.id, { status: 'extracting', speedBytesPerSec: 0 })
        await extractZipArchive(partPath, file.targetDir)
        fs.rmSync(partPath, { force: true })
      } else {
        fs.renameSync(partPath, finalPath)
      }
    }
  }
}

export const downloadManager = new DownloadManager()
