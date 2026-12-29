import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { MODEL_DIRS, type EngineId } from '../config.js'
import {
  ASSET_CATALOG,
  FRIENDLY_LORA_META,
  RECOMMENDED_PRESETS,
  type CatalogEntry,
  type CatalogFile
} from '../rules/catalog.js'

export interface FileStatus {
  id: string
  filename: string
  targetDir: string
  fullPath: string
  url: string
  guideUrl: string
  installed: boolean
  hasPartial: boolean
  partialBytes: number
  actualSize: number
  expectedSize?: number
  extractZip?: boolean
  verifyRelativePath?: string
  note?: string
  error?: string
}

export interface AssetStatus {
  entry: CatalogEntry
  installed: boolean
  partial: boolean
  totalBytes: number
  files: FileStatus[]
}

export interface DiscoveredModelFile {
  filename: string
  displayName: string
  category?: string
  description?: string
  triggerWords?: string[]
  previewUrl?: string
  sourceUrl?: string
  fullPath: string
  sizeBytes: number
  modifiedAt: string
  inCatalog: boolean
}

export interface EngineLocalModels {
  diffusion_models: DiscoveredModelFile[]
  text_encoders: DiscoveredModelFile[]
  vae: DiscoveredModelFile[]
  loras: DiscoveredModelFile[]
  mmproj: DiscoveredModelFile[]
  config: DiscoveredModelFile[]
  vae_approx: DiscoveredModelFile[]
  upscale_models: DiscoveredModelFile[]
}

const sha256Cache = new Map<string, Promise<string>>()

async function hashFile(filePath: string) {
  const hash = crypto.createHash('sha256')
  for await (const chunk of fs.createReadStream(filePath, { highWaterMark: 2 ** 20 })) hash.update(chunk)
  return hash.digest('hex')
}

export function computeFileSha256Cached(filePath: string): Promise<string> {
  const stat = fs.statSync(filePath)
  const key = `${filePath}|${stat.size}|${stat.mtimeMs}`
  const hit = sha256Cache.get(key)
  if (hit) return hit
  // A scan and a job may request the same multi-GB model at startup.
  const digest = hashFile(filePath).catch((error) => {
    sha256Cache.delete(key)
    throw error
  })
  sha256Cache.set(key, digest)
  return digest
}

export function getPartialPath(file: CatalogFile): string {
  return path.join(file.targetDir, `${file.filename}.dss-part`)
}

function findExtractedMarker(dir: string, markerName: string): string | null {
  const direct = path.join(dir, markerName)
  if (fs.existsSync(direct)) return direct
  const inBin = path.join(dir, 'bin', markerName)
  if (fs.existsSync(inBin)) return inBin
  if (fs.existsSync(dir)) {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory()) continue
      const sub1 = path.join(dir, e.name, markerName)
      if (fs.existsSync(sub1)) return sub1
      const sub2 = path.join(dir, e.name, 'bin', markerName)
      if (fs.existsSync(sub2)) return sub2
    }
  }
  return null
}

export async function inspectCatalogFile(file: CatalogFile): Promise<FileStatus> {
  const checkPath =
    file.extractZip && file.verifyRelativePath
      ? findExtractedMarker(file.targetDir, file.verifyRelativePath) ?? path.join(file.targetDir, file.verifyRelativePath)
      : path.join(file.targetDir, file.filename)
  const partPath = getPartialPath(file)

  let installed = false
  let actualSize = 0
  let error: string | undefined

  if (fs.existsSync(checkPath)) {
    try {
      const stat = fs.statSync(checkPath)
      actualSize = stat.size
      if (!file.extractZip && file.expectedSize && stat.size !== file.expectedSize) {
        error = `文件大小不匹配（当前 ${stat.size} B，期望 ${file.expectedSize} B），请移走不匹配文件后重新扫描。`
      } else if (!file.extractZip && file.sha256) {
        const digest = await computeFileSha256Cached(checkPath)
        if (digest.toLowerCase() !== file.sha256.toLowerCase()) {
          error = 'SHA-256 校验失败，请移走不匹配文件后重新扫描。'
        } else {
          installed = true
        }
      } else if (stat.size > 0) {
        installed = true
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
  }

  let hasPartial = false
  let partialBytes = 0
  if (!installed && fs.existsSync(partPath)) {
    try {
      const pstat = fs.statSync(partPath)
      hasPartial = true
      partialBytes = pstat.size
    } catch {
      // ignore
    }
  }

  return {
    id: file.id,
    filename: file.filename,
    targetDir: file.targetDir,
    fullPath: checkPath,
    url: file.url,
    guideUrl: file.guideUrl,
    installed,
    hasPartial,
    partialBytes,
    actualSize,
    expectedSize: file.expectedSize,
    extractZip: file.extractZip,
    verifyRelativePath: file.verifyRelativePath,
    note: file.note,
    error
  }
}

export async function scanCatalog(): Promise<AssetStatus[]> {
  return Promise.all(ASSET_CATALOG.map(async (entry) => {
    const files = await Promise.all(entry.files.map(inspectCatalogFile))
    const installed = files.every((f) => f.installed)
    const partial = !installed && files.some((f) => f.installed || f.hasPartial)
    const totalBytes = files.reduce((sum, f) => sum + f.actualSize, 0)
    return { entry, installed, partial, totalBytes, files }
  }))
}

const MODEL_EXTS = new Set(['.safetensors', '.gguf', '.ckpt', '.pt', '.pth', '.bin', '.json'])

function extractSidecarInfo(filePath: string, engine: EngineId, relPath: string): {
  triggerWords: string[]
  previewUrl?: string
  metaDesc?: string
  sourceUrl?: string
} {
  const dir = path.dirname(filePath)
  const ext = path.extname(filePath)
  const stem = path.basename(filePath, ext)
  const triggerSet = new Set<string>()
  let metaDesc: string | undefined
  let sourceUrl: string | undefined

  const sourceJsonPath = path.join(dir, `${stem}.source.json`)
  if (fs.existsSync(sourceJsonPath)) {
    try {
      const s = JSON.parse(fs.readFileSync(sourceJsonPath, 'utf-8')) as { guideUrl?: string; sourceUrl?: string }
      if (typeof s.guideUrl === 'string' && /^https?:\/\//i.test(s.guideUrl)) {
        sourceUrl = s.guideUrl
      } else if (typeof s.sourceUrl === 'string' && /^https?:\/\//i.test(s.sourceUrl)) {
        sourceUrl = s.sourceUrl
      }
    } catch {
      // ignore
    }
  }

  const txtPath = path.join(dir, `${stem}.txt`)
  if (fs.existsSync(txtPath)) {
    try {
      const text = fs.readFileSync(txtPath, 'utf-8').trim()
      if (text) {
        for (const part of text.split(/[\r\n,，]+/)) {
          const t = part.trim()
          if (t && t.length <= 120) triggerSet.add(t)
        }
      }
    } catch {
      // ignore
    }
  }

  const metaPath = path.join(dir, `${stem}.metadata.json`)
  if (fs.existsSync(metaPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as Record<string, unknown>
      const civ = raw?.civitai as Record<string, unknown> | undefined
      const trained = (civ?.trainedWords || raw?.trainedWords || raw?.trigger_words) as unknown
      if (Array.isArray(trained)) {
        for (const w of trained) {
          if (typeof w === 'string' && w.trim()) triggerSet.add(w.trim())
        }
      }
      if (typeof raw?.notes === 'string' && raw.notes.trim()) {
        metaDesc = raw.notes.trim().slice(0, 140)
      }
      if (!sourceUrl) {
        const directUrl = (raw?.sourceUrl || raw?.guideUrl || raw?.civitai_url) as unknown
        if (typeof directUrl === 'string' && /^https?:\/\//i.test(directUrl)) {
          sourceUrl = directUrl
        } else {
          const modelId = civ?.modelId ?? raw?.modelId
          const versionId = civ?.id ?? raw?.modelVersionId
          if (typeof modelId === 'number' || (typeof modelId === 'string' && /^\d+$/.test(modelId))) {
            sourceUrl =
              typeof versionId === 'number' || (typeof versionId === 'string' && /^\d+$/.test(versionId))
                ? `https://civitai.com/models/${modelId}?modelVersionId=${versionId}`
                : `https://civitai.com/models/${modelId}`
          }
        }
      }
    } catch {
      // ignore
    }
  }

  let previewUrl: string | undefined
  for (const imgExt of ['.webp', '.png', '.jpg', '.jpeg']) {
    const imgPath = path.join(dir, `${stem}${imgExt}`)
    if (fs.existsSync(imgPath)) {
      const relImg = `${relPath.slice(0, -ext.length)}${imgExt}`.split('/').map(encodeURIComponent).join('/')
      previewUrl = `/files/models/${engine}/loras/${relImg}`
      break
    }
  }

  return {
    triggerWords: Array.from(triggerSet).slice(0, 12),
    previewUrl,
    metaDesc,
    sourceUrl
  }
}

function scanSubdir(dir: string, catalogNames: Set<string>, engine: EngineId, recursive = false): DiscoveredModelFile[] {
  if (!fs.existsSync(dir)) return []
  const items: DiscoveredModelFile[] = []

  const walk = (currentDir: string, relPrefix: string) => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const name = entry.name
      const full = path.join(currentDir, name)
      if (entry.isDirectory()) {
        if (recursive) {
          walk(full, relPrefix ? `${relPrefix}/${name}` : name)
        }
        continue
      }
      if (name.endsWith('.dss-part') || name.endsWith('.part') || name.endsWith('.metadata.json') || name.endsWith('.source.json')) continue
      const ext = path.extname(name).toLowerCase()
      if (!MODEL_EXTS.has(ext)) continue
      try {
        const stat = fs.lstatSync(full)
        if (!stat.isFile() || stat.isSymbolicLink()) continue
        const relPath = relPrefix ? `${relPrefix}/${name}` : name
        const friendly = FRIENDLY_LORA_META[name]
        const folderCategory = relPrefix ? relPrefix.split('/').join(' · ') : undefined
        const sidecar = recursive ? extractSidecarInfo(full, engine, relPath) : { triggerWords: [] }
        const category = friendly?.category || folderCategory || '未分类'
        const baseLabel = path.basename(name, ext)
        const displayName = friendly
          ? friendly.displayName
          : folderCategory
            ? `[${folderCategory}] ${baseLabel}`
            : baseLabel

        const catalogGuide = ASSET_CATALOG.flatMap((c) => c.files).find((f) => f.filename === name)?.guideUrl
        items.push({
          filename: relPath,
          displayName,
          category,
          description: friendly?.description || sidecar.metaDesc,
          triggerWords: sidecar.triggerWords.length > 0 ? sidecar.triggerWords : undefined,
          previewUrl: sidecar.previewUrl,
          sourceUrl: sidecar.sourceUrl || catalogGuide,
          fullPath: full,
          sizeBytes: stat.size,
          modifiedAt: stat.mtime.toISOString(),
          inCatalog: catalogNames.has(name)
        })
      } catch {
        // skip unreadable
      }
    }
  }

  walk(dir, '')
  return items.sort((a, b) => {
    const ca = a.category || ''
    const cb = b.category || ''
    if (ca !== cb) return ca.localeCompare(cb, 'zh-CN')
    return a.displayName.localeCompare(b.displayName, 'zh-CN')
  })
}

export function scanLocalModels(engine: EngineId): EngineLocalModels {
  const root = MODEL_DIRS[engine]
  const catalogNames = new Set(
    ASSET_CATALOG.filter((e) => e.engine === engine).flatMap((e) => e.files.map((f) => f.filename))
  )
  return {
    diffusion_models: scanSubdir(path.join(root, 'diffusion_models'), catalogNames, engine, false),
    text_encoders: scanSubdir(path.join(root, 'text_encoders'), catalogNames, engine, false),
    vae: scanSubdir(path.join(root, 'vae'), catalogNames, engine, false),
    loras: scanSubdir(path.join(root, 'loras'), catalogNames, engine, true),
    mmproj: scanSubdir(path.join(root, 'mmproj'), catalogNames, engine, false),
    config: scanSubdir(path.join(root, 'config'), catalogNames, engine, false),
    vae_approx: scanSubdir(path.join(root, 'vae_approx'), catalogNames, engine, false),
    upscale_models: scanSubdir(path.join(root, 'upscale_models'), catalogNames, engine)
  }
}

export const drawingFeatures = { kreaIdentity: true, accelerate8Gb: true }

export async function getFullAssetInventory() {
  const catalog = await scanCatalog()
  const installedIds = new Set(catalog.filter((c) => c.installed).map((c) => c.entry.id))
  const presets = RECOMMENDED_PRESETS.map((preset) => ({
    ...preset,
    ready: preset.requiredAssetIds.every((id) => installedIds.has(id)),
    missingAssetIds: preset.requiredAssetIds.filter((id) => !installedIds.has(id))
  }))
  return {
    drawingFeatures,
    catalog,
    presets,
    localModels: {
      krea2: scanLocalModels('krea2'),
      moss: scanLocalModels('moss'),
      tela: scanLocalModels('tela')
    }
  }
}
