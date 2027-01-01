import { spawn } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import {
  DATA_ROOT,
  DATASETS_ROOT,
  INPUTS_ROOT,
  MODEL_DIRS,
  OUTPUTS_ROOT,
  PROJECT_ROOT,
  SERVER_HOST,
  SERVER_PORT,
  TRAINING_RUNS_ROOT,
  WEB_DIST_ROOT,
  type EngineId
} from '../config.js'
import { getCatalogEntry } from '../rules/catalog.js'
import { installationFor, presetsForProfile } from '../rules/model-profiles.js'
import { drawingFeatures, getFullAssetInventory } from '../execution/assets.js'
import { getCivitaiAuthStatus, getVisionAuthStatus, refreshCivitaiApiKey, refreshVisionApiKey } from '../execution/credentials.js'
import {
  downloadManager,
  loadProxySettings,
  saveProxySettings,
  testDownloadConnection
} from '../execution/downloader.js'
import {
  fetchCachedPreviewImage,
  listCuratedOnlineLoras,
  loraDownloader,
  searchOnlineLorasMulti
} from '../execution/lora-hub.js'
import {
  deleteRecipe,
  importRecipes,
  listFavoriteLoras,
  listRecipes,
  saveRecipe,
  toggleFavoriteLora,
  type StudioRecipe
} from '../execution/recipes.js'
import { submitTurnaround, turnaroundPreview } from '../execution/turnaround.js'
import type { TurnaroundRequest } from '../rules/turnaround.js'
import { taskQueue } from '../execution/queue.js'
import { loadResidentSettings, residentManager, saveResidentSettings } from '../execution/resident.js'
import { sampleSystemResources } from '../execution/resources.js'
import { trainingManager, type TrainRequest } from '../execution/trainer.js'
import {
  addDatasetImage,
  applyTriggerToDataset,
  autoCaptionDataset,
  createDataset,
  deleteDataset,
  deleteDatasetImage,
  getDataset,
  importGalleryToDataset,
  listDatasets,
  loadCaptionConfig,
  saveCaptionConfig,
  updateDatasetMeta,
  updateImageCaption,
  type DatasetKind,
  type VisionCaptionConfig
} from '../execution/training-datasets.js'
import {
  createAlbum,
  deleteAlbum,
  listAlbumsForClient,
  lockAllAlbums,
  modifyAlbumItems,
  pruneDeletedArtworkFromAlbums,
  unlockAlbum,
  updateAlbum
} from '../execution/albums.js'
import {
  deleteArtworkVersion,
  ensureArtworkThumb,
  getActiveOutputRoot,
  getArtworkVersion,
  listArtworkVersions,
  saveActiveOutputRoot,
  THUMBS_ROOT
} from '../execution/versions.js'
import {
  HARDWARE_PROFILES, RAM_TIERS_GB, detectedRamGb,
  loadActiveHardwareProfile,
  saveActiveHardwareProfile,
  type HardwareProfileId
} from '../rules/hardware.js'
import { deleteCharacter, listCharacters, saveCharacter } from '../execution/characters.js'
import { portraitRequest } from '../execution/portrait-request.js'
import { portraitStatus } from '../execution/portrait.js'
import type { PortraitRequest } from '../rules/media-modes.js'
import { assertInsideRoot, type GenerationRequest } from '../rules/validator.js'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.json': 'application/json; charset=utf-8',
  '.woff2': 'font/woff2'
}

function sendJson(res: http.ServerResponse, status: number, data: unknown) {
  const body = JSON.stringify(data)
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  })
  res.end(body)
}

async function readJsonBody<T = Record<string, unknown>>(req: http.IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<T> {
  const chunks: Buffer[] = []
  let total = 0
  for await (const chunk of req) {
    const buf = chunk as Buffer
    total += buf.length
    if (total > maxBytes) throw new Error('请求体过大（超过 25 MB 限制）。')
    chunks.push(buf)
  }
  const raw = Buffer.concat(chunks).toString('utf-8').trim()
  return (raw ? JSON.parse(raw) : {}) as T
}

function serveFile(res: http.ServerResponse, filePath: string, req: http.IncomingMessage) {
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    res.writeHead(404)
    res.end('Not Found')
    return
  }
  const stat = fs.statSync(filePath)
  const ext = path.extname(filePath).toLowerCase()
  const contentType = MIME[ext] || 'application/octet-stream'

  const range = req.headers.range
  if (range) {
    const match = /bytes=(\d+)-(\d*)/.exec(range)
    if (match) {
      const start = Number(match[1])
      const end = match[2] ? Number(match[2]) : stat.size - 1
      res.writeHead(206, {
        'Content-Type': contentType,
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': String(end - start + 1)
      })
      fs.createReadStream(filePath, { start, end }).pipe(res)
      return
    }
  }

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': String(stat.size),
    'Accept-Ranges': 'bytes'
  })
  fs.createReadStream(filePath).pipe(res)
}

const sseClients = new Set<http.ServerResponse>()

function broadcast(event: string, payload: unknown) {
  const data = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`
  for (const client of sseClients) {
    try {
      client.write(data)
    } catch {
      sseClients.delete(client)
    }
  }
}

downloadManager.on('update', (state) => broadcast('download', state))
function refreshInventory() {
  void getFullAssetInventory().then((inv) => broadcast('inventory', inv)).catch((err) => console.error('模型扫描失败', err))
}
downloadManager.on('inventory-changed', refreshInventory)
loraDownloader.on('update', (job) => broadcast('lora-download', job))
loraDownloader.on('inventory-changed', refreshInventory)
taskQueue.on('task', (task) => broadcast('task', task))
taskQueue.on('tasks-sync', (tasks) => broadcast('tasks-sync', tasks))
taskQueue.on('gallery-changed', (version) => broadcast('gallery', version))
trainingManager.on('run', (run) => broadcast('training-run', run))
trainingManager.on('env', (env) => broadcast('training-env', env))
trainingManager.on('inventory-changed', refreshInventory)

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${SERVER_HOST}:${SERVER_PORT}`)
    const pathname = decodeURIComponent(url.pathname)

    // SSE live stream with 25s keep-alive heartbeat
    if (req.method === 'GET' && pathname === '/api/events') {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        Connection: 'keep-alive'
      })
      res.write('event: connected\ndata: {"ok":true}\n\n')
      sseClients.add(res)
      const heartbeat = setInterval(() => {
        try {
          res.write(': ping\n\n')
        } catch {
          clearInterval(heartbeat)
          sseClients.delete(res)
        }
      }, 25_000)
      req.on('close', () => {
        clearInterval(heartbeat)
        sseClients.delete(res)
      })
      return
    }

    // State & Resources
    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, service: 'dss-art-studio-demo', version: '0.1.0-demo', drawingFeatures })
    }
    if (req.method === 'GET' && pathname === '/api/resources') {
      return sendJson(res, 200, await sampleSystemResources())
    }
    if (req.method === 'GET' && pathname === '/api/hardware') {
      const active = loadActiveHardwareProfile()
      const models = installationFor(presetsForProfile(active)).models
      return sendJson(res, 200, {
        active, profiles: HARDWARE_PROFILES,
        modelNames: models.map(id => getCatalogEntry(id)!.name),
        ramTiers: RAM_TIERS_GB, detectedRamGb
      })
    }
    if (req.method === 'POST' && pathname === '/api/hardware') {
      const body = await readJsonBody<{ profileId: HardwareProfileId; ramTierGb?: number | null }>(req)
      const active = saveActiveHardwareProfile(body.profileId, body.ramTierGb === undefined ? loadActiveHardwareProfile().ramTierGb : body.ramTierGb)
      return sendJson(res, 200, { active })
    }

    // Assets & Downloads
    if (req.method === 'GET' && pathname === '/api/assets') {
      const inv = await getFullAssetInventory()
      downloadManager.clearStaleForInstalled(new Set(inv.catalog.filter((c) => c.installed).map((c) => c.entry.id)))
      return sendJson(res, 200, {
        ...inv,
        downloads: downloadManager.getStates(),
        proxy: loadProxySettings()
      })
    }
    if (req.method === 'POST' && pathname === '/api/assets/scan') {
      const inv = await getFullAssetInventory()
      downloadManager.clearStaleForInstalled(new Set(inv.catalog.filter((c) => c.installed).map((c) => c.entry.id)))
      return sendJson(res, 200, {
        ...inv,
        downloads: downloadManager.getStates()
      })
    }
    if (req.method === 'POST' && pathname === '/api/assets/download') {
      const body = await readJsonBody<{ assetId: string }>(req)
      const state = downloadManager.enqueue(body.assetId)
      return sendJson(res, 200, state)
    }
    if (req.method === 'POST' && pathname === '/api/assets/pause') {
      const body = await readJsonBody<{ assetId: string }>(req)
      downloadManager.pause(body.assetId)
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'POST' && pathname === '/api/assets/cancel') {
      const body = await readJsonBody<{ assetId: string }>(req)
      downloadManager.cancel(body.assetId)
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'POST' && pathname === '/api/assets/delete') {
      const body = await readJsonBody<{ assetId: string }>(req)
      const result = downloadManager.deleteInstalled(body.assetId)
      return sendJson(res, 200, { ok: true, ...result })
    }
    if (req.method === 'POST' && pathname === '/api/settings/proxy') {
      const body = await readJsonBody<{ proxy: string; useHfMirror: boolean }>(req)
      const saved = saveProxySettings(body)
      return sendJson(res, 200, saved)
    }
    if (req.method === 'POST' && pathname === '/api/settings/proxy/test') {
      const body = await readJsonBody<{ proxy: string; useHfMirror: boolean }>(req)
      const result = await testDownloadConnection(body)
      return sendJson(res, 200, result)
    }

    // Output directory settings
    if (req.method === 'GET' && pathname === '/api/settings/output-dir') {
      return sendJson(res, 200, { outputDir: getActiveOutputRoot(), defaultOutputDir: OUTPUTS_ROOT })
    }
    if (req.method === 'POST' && pathname === '/api/settings/output-dir') {
      const body = await readJsonBody<{ outputDir: string }>(req)
      const saved = saveActiveOutputRoot(body.outputDir || '')
      return sendJson(res, 200, { outputDir: saved, defaultOutputDir: OUTPUTS_ROOT })
    }
    if (req.method === 'POST' && pathname === '/api/settings/output-dir/open') {
      const dir = getActiveOutputRoot()
      fs.mkdirSync(dir, { recursive: true })
      spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' }).unref()
      return sendJson(res, 200, { ok: true, outputDir: dir })
    }

    // Civitai credential status (read-only status; never exposes secret value)
    if (req.method === 'GET' && pathname === '/api/settings/civitai-auth') {
      return sendJson(res, 200, getCivitaiAuthStatus())
    }
    if (req.method === 'POST' && pathname === '/api/settings/civitai-auth/refresh') {
      return sendJson(res, 200, refreshCivitaiApiKey())
    }
    if (req.method === 'POST' && pathname === '/api/settings/civitai-auth/open-manager') {
      spawn('control.exe', ['/name', 'Microsoft.CredentialManager'], { detached: true, stdio: 'ignore' }).unref()
      return sendJson(res, 200, { ok: true })
    }

    // Resident warm-cache settings & status
    if (req.method === 'GET' && pathname === '/api/settings/resident') {
      return sendJson(res, 200, residentManager.getStatus())
    }
    if (req.method === 'POST' && pathname === '/api/settings/resident') {
      const body = await readJsonBody<{ enabled?: boolean; idleUnloadMinutes?: number; keepKrea2?: boolean; keepTela?: boolean }>(req)
      saveResidentSettings(body)
      return sendJson(res, 200, residentManager.getStatus())
    }
    if (req.method === 'POST' && pathname === '/api/settings/resident/unload') {
      const unloaded = await residentManager.unloadAll('用户手动释放常驻显存')
      return sendJson(res, 200, { unloaded, status: residentManager.getStatus() })
    }

    // Engine doctor
    if (req.method === 'GET' && pathname === '/api/engines/doctor') {
      return sendJson(res, 200, await taskQueue.doctorAll())
    }

    // MCP connection config
    if (req.method === 'GET' && pathname === '/api/mcp/config') {
      const bundledMcp = path.join(PROJECT_ROOT, 'dist', 'mcp', 'server.mjs')
      const portableNode = path.join(PROJECT_ROOT, 'runtime', 'node', 'node.exe')
      const useBundled = fs.existsSync(bundledMcp)
      const mcpEntry = useBundled ? bundledMcp : path.join(PROJECT_ROOT, 'modules', 'art-studio', 'mcp', 'server.ts')
      const cmdBin = useBundled
        ? fs.existsSync(portableNode)
          ? portableNode
          : process.execPath
        : path.join(PROJECT_ROOT, 'node_modules', '.bin', 'tsx.cmd')
      const serviceUrl = `http://${SERVER_HOST}:${SERVER_PORT}`
      const genericJson = {
        mcpServers: {
          dss_art_studio: {
            command: cmdBin,
            args: [mcpEntry],
            cwd: PROJECT_ROOT,
            env: {
              DSS_ART_STUDIO_URL: serviceUrl
            }
          }
        }
      }
      const codexCmd = `codex -c 'mcp_servers.dss_art_studio.env.DSS_ART_STUDIO_URL="${serviceUrl}"' -c 'mcp_servers.dss_art_studio.command="${cmdBin.replace(/\\/g, '\\\\')}"' -c 'mcp_servers.dss_art_studio.args=["${mcpEntry.replace(/\\/g, '\\\\')}"]' -c 'mcp_servers.dss_art_studio.cwd="${PROJECT_ROOT.replace(/\\/g, '\\\\')}"'`
      return sendJson(res, 200, {
        serviceUrl,
        entryPath: mcpEntry,
        genericJson,
        codexCmd,
        tools: [
          { name: 'art_capabilities', desc: '查询引擎、模型、LoRA、推荐搭配、硬件档位、角色档案和去背工具' },
          { name: 'art_generate', desc: '按图片用途选模式，自动补齐必需 LoRA。支持角色重绘与透明立绘、双图复刻、精修、控制图、视频编辑、插帧和超分' },
          { name: 'art_task_status', desc: '核对实际参考图、用途、LoRA 与强度，查看状态、日志、原稿、透明立绘与蒙版路径' },
          { name: 'art_retry_task', desc: '核实原任务后沿用相同编号，仅重试失败步骤' },
          { name: 'art_list_gallery', desc: '列出作品版本库与历史参数' },
          { name: 'art_cancel_task', desc: '取消排队或运行中的任务' }
        ]
      })
    }

    // Upload input image (raw binary stream up to 100 MB, no base64 bloat)
    if (req.method === 'POST' && pathname === '/api/inputs/upload-file') {
      const origName = path.basename(url.searchParams.get('filename') || 'image.png')
      const kind = url.searchParams.get('kind') === 'mask' ? 'mask' : 'input'
      const rawExt = path.extname(origName).toLowerCase()
      const allowedExt = new Set(['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif', '.mp4', '.mov', '.webm', '.mkv', '.wav', '.srt'])
      if (!allowedExt.has(rawExt)) return sendJson(res, 400, { error: '不支持此素材格式。' })
      const ext = rawExt === '.jpeg' ? '.jpg' : rawExt
      const maxBytes = 100 * 1024 * 1024
      fs.mkdirSync(INPUTS_ROOT, { recursive: true })
      const name = `${kind}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}${ext}`
      const fullPath = path.join(INPUTS_ROOT, name)
      const ws = fs.createWriteStream(fullPath)
      let total = 0
      try {
        for await (const chunk of req) {
          const buf = chunk as Buffer
          total += buf.length
          if (total > maxBytes) {
            ws.destroy()
            fs.rmSync(fullPath, { force: true })
            return sendJson(res, 413, { error: '单个素材超过 100 MB 上限。' })
          }
          if (!ws.write(buf)) {
            await new Promise<void>((resolve) => ws.once('drain', resolve))
          }
        }
        await new Promise<void>((resolve, reject) => ws.end((err?: Error | null) => (err ? reject(err) : resolve())))
      } catch (e) {
        ws.destroy()
        fs.rmSync(fullPath, { force: true })
        throw e
      }
      return sendJson(res, 200, {
        filename: name,
        fullPath,
        url: `/files/inputs/${name}`,
        sizeBytes: total
      })
    }

    // Upload input image or mask (base64 data URL)
    if (req.method === 'POST' && pathname === '/api/inputs/upload') {
      const body = await readJsonBody<{ dataUrl: string; filename?: string; kind?: string }>(req, 80 * 1024 * 1024)
      const match = /^data:image\/(png|jpeg|jpg|webp|bmp|gif|avif);base64,(.+)$/i.exec(body.dataUrl || '')
      if (!match) return sendJson(res, 400, { error: '请上传有效的 PNG / JPEG / WebP 图片数据。' })
      const ext = match[1].toLowerCase() === 'jpeg' ? 'jpg' : match[1].toLowerCase()
      const buf = Buffer.from(match[2], 'base64')
      fs.mkdirSync(INPUTS_ROOT, { recursive: true })
      const prefix = body.kind === 'mask' ? 'mask' : 'input'
      const name = `${prefix}-${Date.now().toString(36)}-${crypto.randomBytes(3).toString('hex')}.${ext}`
      const fullPath = path.join(INPUTS_ROOT, name)
      fs.writeFileSync(fullPath, buf)
      return sendJson(res, 200, {
        filename: name,
        fullPath,
        url: `/files/inputs/${name}`,
        sizeBytes: buf.length
      })
    }

    // Local disk-cached proxy for Civitai/HF preview thumbnails (450px optimized, instant repeat loads)
    if (req.method === 'GET' && pathname === '/api/loras/preview') {
      const target = url.searchParams.get('url') || ''
      if (!target) {
        res.writeHead(400)
        res.end('Missing url')
        return
      }
      try {
        const { buffer, contentType } = await fetchCachedPreviewImage(target)
        res.writeHead(200, {
          'Content-Type': contentType,
          'Content-Length': String(buffer.length),
          'Cache-Control': 'public, max-age=604800'
        })
        res.end(buffer)
      } catch {
        res.writeHead(502)
        res.end('Preview unavailable')
      }
      return
    }

    // Tasks & Queue
    if (req.method === 'GET' && pathname === '/api/characters') return sendJson(res, 200, listCharacters())
    if (req.method === 'POST' && pathname === '/api/characters') return sendJson(res, 200, saveCharacter(await readJsonBody(req)))
    if (req.method === 'DELETE' && pathname.startsWith('/api/characters/')) {
      return sendJson(res, 200, { ok: deleteCharacter(pathname.slice('/api/characters/'.length)) })
    }
    if (req.method === 'GET' && pathname === '/api/turnarounds') {
      return sendJson(res, 200, turnaroundPreview(taskQueue.turnaround(url.searchParams.get('characterId') || '')))
    }
    if (req.method === 'POST' && pathname === '/api/turnarounds') {
      return sendJson(res, 200, turnaroundPreview(submitTurnaround(taskQueue, await readJsonBody<TurnaroundRequest>(req))))
    }
    if (req.method === 'GET' && pathname === '/api/portraits/status') return sendJson(res, 200, await portraitStatus())
    if (req.method === 'POST' && pathname === '/api/portraits') {
      const body = await readJsonBody<PortraitRequest>(req)
      return sendJson(res, 200, taskQueue.submit(portraitRequest(body)))
    }
    if (req.method === 'GET' && pathname === '/api/tasks') {
      return sendJson(res, 200, taskQueue.list())
    }
    if (req.method === 'GET' && pathname.startsWith('/api/tasks/')) {
      const task = taskQueue.get(pathname.slice('/api/tasks/'.length))
      return task ? sendJson(res, 200, task) : sendJson(res, 404, { error: '未找到该任务编号。' })
    }
    if (req.method === 'POST' && pathname.startsWith('/api/tasks/') && pathname.endsWith('/retry')) {
      return sendJson(res, 200, taskQueue.retry(pathname.slice('/api/tasks/'.length, -'/retry'.length)))
    }
    if (req.method === 'POST' && pathname === '/api/tasks') {
      const body = await readJsonBody<GenerationRequest>(req)
      if (body.turnaround !== undefined || body.mode === 'krea2-sheet') throw new Error('请从角色档案提交三视图任务。')
      if (body.characterId !== undefined || body.cutout !== undefined || body.mode === 'krea2-cutout') {
        throw new Error('请从角色立绘入口创建任务，核对原图和角色档案。')
      }
      const task = taskQueue.submit(body)
      return sendJson(res, 200, task)
    }
    if (req.method === 'POST' && pathname.startsWith('/api/tasks/') && pathname.endsWith('/cancel')) {
      const id = pathname.slice('/api/tasks/'.length, -'/cancel'.length)
      return sendJson(res, 200, { ok: taskQueue.cancel(id) })
    }
    if (req.method === 'POST' && pathname === '/api/tasks/clear') {
      return sendJson(res, 200, { ok: true, removed: taskQueue.clearFinished() })
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/tasks/')) {
      const id = pathname.slice('/api/tasks/'.length)
      return sendJson(res, 200, { ok: taskQueue.remove(id) })
    }

    // Gallery / Versions
    if (req.method === 'GET' && pathname === '/api/gallery') {
      return sendJson(res, 200, listArtworkVersions())
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/gallery/')) {
      const id = pathname.slice('/api/gallery/'.length)
      const ok = deleteArtworkVersion(id)
      if (ok) {
        taskQueue.removeByVersionId(id)
        pruneDeletedArtworkFromAlbums(id)
      }
      return sendJson(res, 200, { ok })
    }

    // Albums (相册归类 / 隐藏相册 / 密码加密相册)
    const parseAlbumTokens = (): string[] =>
      String(req.headers['x-album-tokens'] || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)

    if (req.method === 'GET' && pathname === '/api/albums') {
      return sendJson(res, 200, listAlbumsForClient(parseAlbumTokens()))
    }
    if (req.method === 'POST' && pathname === '/api/albums') {
      const body = await readJsonBody<{ name: string; description?: string; hidden?: boolean; password?: string }>(req)
      const album = createAlbum(body)
      return sendJson(res, 200, { album, ...listAlbumsForClient(parseAlbumTokens()) })
    }
    if (req.method === 'POST' && pathname === '/api/albums/lock-all') {
      lockAllAlbums(parseAlbumTokens())
      return sendJson(res, 200, { ok: true, ...listAlbumsForClient([]) })
    }
    if (req.method === 'POST' && pathname.startsWith('/api/albums/') && pathname.endsWith('/unlock')) {
      const id = decodeURIComponent(pathname.slice('/api/albums/'.length, -'/unlock'.length))
      const body = await readJsonBody<{ password?: string }>(req)
      const result = unlockAlbum(id, body.password || '')
      if (!result.ok) return sendJson(res, 403, { error: result.error || '密码错误' })
      const nextTokens = result.token ? [...parseAlbumTokens(), result.token] : parseAlbumTokens()
      return sendJson(res, 200, { ok: true, token: result.token, album: result.album, ...listAlbumsForClient(nextTokens) })
    }
    if (req.method === 'POST' && pathname.startsWith('/api/albums/') && pathname.endsWith('/items')) {
      const id = decodeURIComponent(pathname.slice('/api/albums/'.length, -'/items'.length))
      const body = await readJsonBody<{ action: 'add' | 'remove'; artworkIds: string[] }>(req)
      const tokens = parseAlbumTokens()
      const album = modifyAlbumItems(id, body.action === 'remove' ? 'remove' : 'add', body.artworkIds || [], tokens)
      return sendJson(res, 200, { album, ...listAlbumsForClient(tokens) })
    }
    if (req.method === 'PATCH' && pathname.startsWith('/api/albums/')) {
      const id = decodeURIComponent(pathname.slice('/api/albums/'.length))
      const body = await readJsonBody<{
        name?: string
        description?: string
        hidden?: boolean
        coverArtworkId?: string | null
        password?: string
        currentPassword?: string
        removePassword?: boolean
      }>(req)
      const tokens = parseAlbumTokens()
      const album = updateAlbum(id, body, tokens)
      return sendJson(res, 200, { album, ...listAlbumsForClient(tokens) })
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/albums/')) {
      const id = decodeURIComponent(pathname.slice('/api/albums/'.length))
      const tokens = parseAlbumTokens()
      const ok = deleteAlbum(id, tokens)
      return sendJson(res, 200, { ok, ...listAlbumsForClient(tokens) })
    }

    // LoRA Hub (Curated + Live Hugging Face Online Search & Download)
    if (req.method === 'GET' && pathname === '/api/loras/curated') {
      const eng = url.searchParams.get('engine') as EngineId | null
      return sendJson(res, 200, {
        items: listCuratedOnlineLoras(eng && ['krea2', 'moss', 'tela'].includes(eng) ? eng : undefined),
        downloads: loraDownloader.list()
      })
    }
    if (req.method === 'GET' && pathname === '/api/loras/search') {
      const eng = (url.searchParams.get('engine') || 'krea2') as EngineId
      const q = url.searchParams.get('q') || ''
      const src = (url.searchParams.get('source') || 'all') as 'all' | 'civitai' | 'huggingface'
      const sort = (url.searchParams.get('sort') || 'Most Downloaded') as 'Most Downloaded' | 'Highest Rated' | 'Newest'
      const period = (url.searchParams.get('period') || 'Month') as 'AllTime' | 'Month' | 'Week' | 'Day'
      const subBaseModel = url.searchParams.get('baseModel') || 'all'
      const cursor = url.searchParams.get('cursor') || undefined
      const { items, nextCursor, hasMore } = await searchOnlineLorasMulti(eng, q, src, sort, cursor, period, subBaseModel)
      return sendJson(res, 200, { items, nextCursor, hasMore, downloads: loraDownloader.list() })
    }
    if (req.method === 'POST' && pathname === '/api/loras/download') {
      const body = await readJsonBody<{
        id: string
        engine: EngineId
        url: string
        filename: string
        targetSubdir?: string
        triggerWords?: string[]
        previewUrl?: string
        guideUrl?: string
      }>(req)
      const job = loraDownloader.startDownload(body)
      return sendJson(res, 200, job)
    }
    if (req.method === 'POST' && pathname === '/api/loras/cancel') {
      const body = await readJsonBody<{ id: string }>(req)
      loraDownloader.cancel(body.id)
      return sendJson(res, 200, { ok: true })
    }
    if (req.method === 'GET' && pathname === '/api/loras/favorites') {
      return sendJson(res, 200, listFavoriteLoras())
    }
    if (req.method === 'POST' && pathname === '/api/loras/favorites/toggle') {
      const body = await readJsonBody<{ key: string }>(req)
      return sendJson(res, 200, toggleFavoriteLora(body.key))
    }
    if (req.method === 'POST' && pathname === '/api/loras/delete') {
      const body = await readJsonBody<{ engine: EngineId; filename: string }>(req)
      if (!['krea2', 'moss', 'tela'].includes(body.engine)) {
        return sendJson(res, 400, { error: '未知引擎' })
      }
      const rel = (body.filename || '').replace(/\\/g, '/').trim()
      if (!rel || rel.startsWith('/') || rel.includes('..') || /^[a-zA-Z]:/.test(rel)) {
        return sendJson(res, 400, { error: '非法 LoRA 文件路径' })
      }
      const loraRoot = path.join(MODEL_DIRS[body.engine], 'loras')
      const target = assertInsideRoot(path.join(loraRoot, ...rel.split('/')), loraRoot, 'LoRA 文件')
      if (!fs.existsSync(target)) {
        return sendJson(res, 404, { error: '目标 LoRA 文件不存在' })
      }
      const removed: string[] = []
      fs.rmSync(target, { force: true })
      removed.push(target)
      // Also clean up matching sidecars (.txt, .metadata.json, .webp, .png, .jpg, .jpeg)
      const ext = path.extname(target)
      const baseNoExt = ext ? target.slice(0, -ext.length) : target
      for (const scExt of ['.txt', '.metadata.json', '.source.json', '.webp', '.png', '.jpg', '.jpeg']) {
        const sc = baseNoExt + scExt
        if (fs.existsSync(sc)) {
          fs.rmSync(sc, { force: true })
          removed.push(sc)
        }
      }
      broadcast('inventory', await getFullAssetInventory())
      return sendJson(res, 200, { ok: true, removed })
    }
    if (req.method === 'POST' && pathname === '/api/loras/batch-delete') {
      const body = await readJsonBody<{ engine: EngineId; filenames: string[] }>(req)
      if (!['krea2', 'moss', 'tela'].includes(body.engine) || !Array.isArray(body.filenames)) {
        return sendJson(res, 400, { error: '参数无效' })
      }
      const loraRoot = path.join(MODEL_DIRS[body.engine], 'loras')
      let count = 0
      for (const raw of body.filenames) {
        const rel = String(raw || '').replace(/\\/g, '/').trim()
        if (!rel || rel.startsWith('/') || rel.includes('..') || /^[a-zA-Z]:/.test(rel)) continue
        const target = assertInsideRoot(path.join(loraRoot, ...rel.split('/')), loraRoot, 'LoRA 文件')
        if (!fs.existsSync(target)) continue
        fs.rmSync(target, { force: true })
        const ext = path.extname(target)
        const baseNoExt = ext ? target.slice(0, -ext.length) : target
        for (const scExt of ['.txt', '.metadata.json', '.source.json', '.webp', '.png', '.jpg', '.jpeg']) {
          const sc = baseNoExt + scExt
          if (fs.existsSync(sc)) fs.rmSync(sc, { force: true })
        }
        count++
      }
      broadcast('inventory', await getFullAssetInventory())
      return sendJson(res, 200, { ok: true, deletedCount: count })
    }
    if (req.method === 'POST' && pathname === '/api/loras/batch-move') {
      const body = await readJsonBody<{ engine: EngineId; filenames: string[]; targetCategory: string }>(req)
      if (!['krea2', 'moss', 'tela'].includes(body.engine) || !Array.isArray(body.filenames)) {
        return sendJson(res, 400, { error: '参数无效' })
      }
      const safeCat = (body.targetCategory || '').replace(/\.\./g, '').replace(/[<>:"|?*\\]/g, '').replace(/^\/+|\/+$/g, '').trim()
      const loraRoot = path.join(MODEL_DIRS[body.engine], 'loras')
      const destDir = safeCat ? path.join(loraRoot, ...safeCat.split('/')) : loraRoot
      assertInsideRoot(destDir, loraRoot, '目标分类目录')
      fs.mkdirSync(destDir, { recursive: true })
      let count = 0
      for (const raw of body.filenames) {
        const rel = String(raw || '').replace(/\\/g, '/').trim()
        if (!rel || rel.startsWith('/') || rel.includes('..') || /^[a-zA-Z]:/.test(rel)) continue
        const srcFile = assertInsideRoot(path.join(loraRoot, ...rel.split('/')), loraRoot, 'LoRA 文件')
        if (!fs.existsSync(srcFile)) continue
        const name = path.basename(srcFile)
        const dstFile = path.join(destDir, name)
        if (path.resolve(srcFile) === path.resolve(dstFile)) continue
        fs.renameSync(srcFile, dstFile)
        const ext = path.extname(srcFile)
        const srcBase = ext ? srcFile.slice(0, -ext.length) : srcFile
        const dstBase = ext ? dstFile.slice(0, -ext.length) : dstFile
        for (const scExt of ['.txt', '.metadata.json', '.source.json', '.webp', '.png', '.jpg', '.jpeg']) {
          if (fs.existsSync(srcBase + scExt)) {
            fs.renameSync(srcBase + scExt, dstBase + scExt)
          }
        }
        count++
      }
      broadcast('inventory', await getFullAssetInventory())
      return sendJson(res, 200, { ok: true, movedCount: count })
    }

    // Stream upload local LoRA (and optional sidecars .txt/.json/.png/.webp/.jpg) with auto engine detection
    if (req.method === 'POST' && pathname === '/api/loras/upload') {
      const rawName = (url.searchParams.get('filename') || '').trim()
      const requestedEngine = (url.searchParams.get('engine') || 'auto').toLowerCase()
      const fallbackEngine = (url.searchParams.get('fallbackEngine') || 'krea2').toLowerCase() as EngineId
      const rawCategory = (url.searchParams.get('category') || '手动导入').trim()

      const safeName = path.basename(rawName).replace(/[<>:"/\\|?*]/g, '_')
      const ext = path.extname(safeName).toLowerCase()
      const allowedExts = new Set(['.safetensors', '.txt', '.json', '.webp', '.png', '.jpg', '.jpeg'])
      if (!safeName || !allowedExts.has(ext)) {
        return sendJson(res, 400, { error: '仅支持导入 .safetensors LoRA 及其配套 .txt / .metadata.json / 预览图文件。' })
      }
      const safeCat = rawCategory.replace(/\.\./g, '').replace(/[<>:"|?*\\]/g, '').replace(/^\/+|\/+$/g, '') || '手动导入'

      const tmpDir = path.join(DATA_ROOT, 'derived', 'lora-uploads')
      fs.mkdirSync(tmpDir, { recursive: true })
      const tmpFile = path.join(tmpDir, `${Date.now()}-${crypto.randomBytes(3).toString('hex')}-${safeName}`)

      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(tmpFile)
        req.on('error', (err) => {
          ws.destroy()
          reject(err)
        })
        ws.on('error', reject)
        ws.on('finish', () => resolve())
        req.pipe(ws)
      })

      let targetEngine: EngineId = ['krea2', 'moss', 'tela'].includes(requestedEngine)
        ? (requestedEngine as EngineId)
        : ['krea2', 'moss', 'tela'].includes(fallbackEngine)
          ? fallbackEngine
          : 'krea2'
      let detectedBy = requestedEngine === 'auto' ? 'fallback' : 'manual'

      if (requestedEngine === 'auto') {
        const lower = safeName.toLowerCase()
        if (lower.includes('moss')) {
          targetEngine = 'moss'
          detectedBy = 'filename'
        } else if (lower.includes('minimax') || lower.includes('pi_h3') || lower.includes('pih3') || lower.includes('pika_h3')) {
          targetEngine = 'tela'
          detectedBy = 'filename'
        } else if (lower.includes('krea')) {
          targetEngine = 'krea2'
          detectedBy = 'filename'
        } else if (ext === '.safetensors') {
          try {
            const fd = fs.openSync(tmpFile, 'r')
            try {
              const lenBuf = Buffer.alloc(8)
              fs.readSync(fd, lenBuf, 0, 8, 0)
              const hlen = Number(lenBuf.readBigUInt64LE(0))
              const readLen = Math.min(hlen, 1024 * 1024)
              const hdrBuf = Buffer.alloc(readLen)
              fs.readSync(fd, hdrBuf, 0, readLen, 8)
              const hdrText = hdrBuf.toString('utf-8')
              const hdrLower = hdrText.toLowerCase()
              if (hdrLower.includes('moss-image') || hdrLower.includes('moss_image') || hdrLower.includes('lora_unet_layers_0_proj_ffn_down')) {
                targetEngine = 'moss'
                detectedBy = 'safetensors-header'
              } else if (hdrLower.includes('minimax') || hdrLower.includes('pi_h3') || hdrLower.includes('pih3')) {
                targetEngine = 'tela'
                detectedBy = 'safetensors-header'
              } else if (hdrLower.includes('krea') || hdrLower.includes('diffusion_model.blocks.0.attn.wk') || hdrLower.includes('transformer.img_in.lora_a')) {
                targetEngine = 'krea2'
                detectedBy = 'safetensors-header'
              }
            } finally {
              fs.closeSync(fd)
            }
          } catch {
            // keep fallback
          }
        }
      }

      const loraRoot = path.join(MODEL_DIRS[targetEngine], 'loras')
      const destDir = path.join(loraRoot, ...safeCat.split('/'))
      fs.mkdirSync(destDir, { recursive: true })
      const destFile = path.join(destDir, safeName)
      assertInsideRoot(destFile, loraRoot, 'LoRA 目标路径')
      fs.renameSync(tmpFile, destFile)
      const stat = fs.statSync(destFile)
      broadcast('inventory', await getFullAssetInventory())
      return sendJson(res, 200, {
        ok: true,
        engine: targetEngine,
        detectedBy,
        category: safeCat,
        filename: `${safeCat}/${safeName}`,
        fullPath: destFile,
        sizeBytes: stat.size
      })
    }

    // ===================== LoRA Training & Datasets =====================
    if (req.method === 'GET' && pathname === '/api/training/env') {
      return sendJson(res, 200, {
        ...trainingManager.getEnvStatus(),
        captionConfig: loadCaptionConfig(),
        visionAuth: getVisionAuthStatus()
      })
    }
    if (req.method === 'POST' && pathname === '/api/training/env/install') {
      const body = await readJsonBody<{ target?: 'all' | 'moss' | 'krea2' }>(req)
      const status = await trainingManager.installEnv(body.target || 'all')
      return sendJson(res, 200, status)
    }
    if (req.method === 'POST' && pathname === '/api/training/caption-config') {
      const body = await readJsonBody<Partial<VisionCaptionConfig>>(req)
      const saved = saveCaptionConfig(body)
      return sendJson(res, 200, { captionConfig: saved, visionAuth: refreshVisionApiKey() })
    }
    if (req.method === 'POST' && pathname === '/api/training/vision-auth/refresh') {
      return sendJson(res, 200, refreshVisionApiKey())
    }
    if (req.method === 'GET' && pathname === '/api/training/datasets') {
      return sendJson(res, 200, listDatasets())
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets') {
      const body = await readJsonBody<{ name: string; kind: DatasetKind; triggerWord: string }>(req)
      return sendJson(res, 200, createDataset(body.name || '', body.kind === 'style' ? 'style' : 'character', body.triggerWord || ''))
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/training/datasets/')) {
      const id = pathname.slice('/api/training/datasets/'.length)
      return sendJson(res, 200, { ok: deleteDataset(id) })
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/upload') {
      const datasetId = url.searchParams.get('datasetId') || ''
      const filename = path.basename(url.searchParams.get('filename') || 'sample.png')
      const chunks: Buffer[] = []
      let total = 0
      for await (const chunk of req) {
        const b = chunk as Buffer
        total += b.length
        if (total > 50 * 1024 * 1024) return sendJson(res, 413, { error: '单张训练图超过 50 MB 上限。' })
        chunks.push(b)
      }
      const ds = addDatasetImage(datasetId, filename, Buffer.concat(chunks))
      return sendJson(res, 200, ds)
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/import-gallery') {
      const body = await readJsonBody<{ datasetId: string; versionIds: string[] }>(req)
      return sendJson(res, 200, importGalleryToDataset(body.datasetId, Array.isArray(body.versionIds) ? body.versionIds : []))
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/caption') {
      const body = await readJsonBody<{ datasetId: string; filename: string; caption: string }>(req)
      return sendJson(res, 200, updateImageCaption(body.datasetId, body.filename, body.caption || ''))
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/delete-image') {
      const body = await readJsonBody<{ datasetId: string; filename: string }>(req)
      return sendJson(res, 200, deleteDatasetImage(body.datasetId, body.filename))
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/apply-trigger') {
      const body = await readJsonBody<{ datasetId: string; triggerWord: string }>(req)
      return sendJson(res, 200, applyTriggerToDataset(body.datasetId, body.triggerWord || ''))
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/auto-caption') {
      const body = await readJsonBody<{ datasetId: string; overwrite?: boolean }>(req)
      const resCap = await autoCaptionDataset(body.datasetId, Boolean(body.overwrite))
      return sendJson(res, 200, resCap)
    }
    if (req.method === 'POST' && pathname === '/api/training/datasets/meta') {
      const body = await readJsonBody<{ datasetId: string; name?: string; kind?: DatasetKind; triggerWord?: string }>(req)
      return sendJson(res, 200, updateDatasetMeta(body.datasetId, body))
    }
    if (req.method === 'GET' && pathname === '/api/training/runs') {
      return sendJson(res, 200, trainingManager.listRuns())
    }
    if (req.method === 'POST' && pathname === '/api/training/runs') {
      const body = await readJsonBody<TrainRequest>(req)
      if (!body.exportOnly && taskQueue.list().some((t) => t.status === 'running' || t.status === 'queued')) {
        return sendJson(res, 409, { error: '当前单卡生图队列正在运行任务，请等待出图完成后再启动 LoRA 训练。' })
      }
      const run = await trainingManager.startRun(body)
      return sendJson(res, 200, run)
    }
    if (req.method === 'POST' && pathname === '/api/training/runs/cancel') {
      return sendJson(res, 200, { ok: trainingManager.cancelActive() })
    }
    if (req.method === 'POST' && pathname === '/api/training/runs/import-lora') {
      const body = await readJsonBody<{ runId: string; checkpointRel: string; customName?: string; sampleRel?: string }>(req)
      return sendJson(res, 200, trainingManager.importCheckpointToLoraCenter(body.runId, body.checkpointRel, body.customName, body.sampleRel))
    }

    // Recipes
    if (req.method === 'GET' && pathname === '/api/recipes') {
      return sendJson(res, 200, listRecipes())
    }
    if (req.method === 'POST' && pathname === '/api/recipes') {
      const body = await readJsonBody<Omit<StudioRecipe, 'id' | 'createdAt'> & { id?: string }>(req)
      return sendJson(res, 200, saveRecipe(body))
    }
    if (req.method === 'POST' && pathname === '/api/recipes/import') {
      const body = await readJsonBody<{ recipes: StudioRecipe[] }>(req)
      return sendJson(res, 200, importRecipes(Array.isArray(body.recipes) ? body.recipes : []))
    }
    if (req.method === 'DELETE' && pathname.startsWith('/api/recipes/')) {
      const id = pathname.slice('/api/recipes/'.length)
      return sendJson(res, 200, { ok: deleteRecipe(id) })
    }

    // Safe static file serving for outputs, inputs, and LoRA preview images
    if (req.method === 'GET' && pathname.startsWith('/files/models/')) {
      const rest = pathname.slice('/files/models/'.length)
      const [eng, sub, ...fileParts] = rest.split('/')
      if (!['krea2', 'moss', 'tela'].includes(eng) || sub !== 'loras' || fileParts.length === 0) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      const ext = path.extname(fileParts[fileParts.length - 1]).toLowerCase()
      if (!['.webp', '.png', '.jpg', '.jpeg'].includes(ext)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      const loraRoot = path.join(MODEL_DIRS[eng as EngineId], 'loras')
      const full = assertInsideRoot(path.join(loraRoot, ...fileParts), loraRoot, 'LoRA 预览图')
      return serveFile(res, full, req)
    }
    if (req.method === 'GET' && pathname.startsWith('/files/thumbs/')) {
      const fname = path.basename(pathname.slice('/files/thumbs/'.length))
      if (!/^[a-zA-Z0-9_-]+\.webp$/.test(fname)) {
        res.writeHead(400)
        res.end('Bad Request')
        return
      }
      const id = fname.slice(0, -'.webp'.length)
      let thumbPath = path.join(THUMBS_ROOT, fname)
      if (!fs.existsSync(thumbPath)) {
        const ver = getArtworkVersion(id)
        if (ver) {
          const built = await ensureArtworkThumb(ver)
          if (built) thumbPath = built
        }
      }
      if (fs.existsSync(thumbPath)) {
        return serveFile(res, thumbPath, req)
      }
      res.writeHead(404)
      res.end('Not Found')
      return
    }
    if (req.method === 'GET' && pathname.startsWith('/files/outputs/')) {
      const rel = pathname.slice('/files/outputs/'.length)
      const outputRoot = getActiveOutputRoot()
      const full = assertInsideRoot(path.join(outputRoot, rel), outputRoot, '作品文件')
      return serveFile(res, full, req)
    }
    if (req.method === 'GET' && pathname.startsWith('/files/datasets/')) {
      const rest = pathname.slice('/files/datasets/'.length)
      const full = assertInsideRoot(path.join(DATASETS_ROOT, ...rest.split('/')), DATASETS_ROOT, '训练集图片')
      return serveFile(res, full, req)
    }
    if (req.method === 'GET' && pathname.startsWith('/files/training-runs/')) {
      const rest = pathname.slice('/files/training-runs/'.length)
      const full = assertInsideRoot(path.join(TRAINING_RUNS_ROOT, ...rest.split('/')), TRAINING_RUNS_ROOT, '训练样张')
      return serveFile(res, full, req)
    }
    if (req.method === 'GET' && pathname.startsWith('/files/inputs/')) {
      const rel = pathname.slice('/files/inputs/'.length)
      const full = assertInsideRoot(path.join(INPUTS_ROOT, rel), INPUTS_ROOT, '输入素材')
      return serveFile(res, full, req)
    }
    if (req.method === 'GET' && pathname.startsWith('/files/data/')) {
      const rel = pathname.slice('/files/data/'.length)
      const ext = path.extname(rel).toLowerCase()
      const full = assertInsideRoot(path.join(DATA_ROOT, rel), DATA_ROOT, '工坊素材')
      const folder = path.relative(DATA_ROOT, full).split(path.sep)[0].toLowerCase()
      if (folder === 'archives' || !['.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif', '.mp4', '.webm', '.mov', '.mkv'].includes(ext)) {
        res.writeHead(403)
        res.end('Forbidden')
        return
      }
      return serveFile(res, full, req)
    }

    // Serve built Web UI
    if (req.method === 'GET') {
      const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '')
      const target = path.join(WEB_DIST_ROOT, rel)
      if (fs.existsSync(target) && fs.statSync(target).isFile()) {
        return serveFile(res, target, req)
      }
      const fallback = path.join(WEB_DIST_ROOT, 'index.html')
      if (fs.existsSync(fallback)) {
        return serveFile(res, fallback, req)
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end('<h2>DSS-Art-Studio API 运行中</h2><p>请先运行 <code>pnpm run build:ui</code> 构建前端界面。</p>')
      return
    }

    res.writeHead(404)
    res.end('Not Found')
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    sendJson(res, 400, { error: message })
  }
})

// Ensure core data dirs exist on startup
for (const d of [DATA_ROOT, OUTPUTS_ROOT, INPUTS_ROOT]) {
  fs.mkdirSync(d, { recursive: true })
}

server.listen(SERVER_PORT, SERVER_HOST, () => {
  console.log(`[DSS-Art-Studio] 本机艺术工坊服务已启动: http://${SERVER_HOST}:${SERVER_PORT}/`)
})
