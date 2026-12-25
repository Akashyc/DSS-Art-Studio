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
}

const sha256Cache = new Map<string, string>()

export function computeFileSha256Cached(filePath: string): string {
  const stat = fs.statSync(filePath)
  const key = `${filePath}|${stat.size}|${stat.mtimeMs}`
  const hit = sha256Cache.get(key)
  if (hit) return hit
  const hash = crypto.createHash('sha256')
  const fd = fs.openSync(filePath, 'r')
  const buf = Buffer.allocUnsafe(4 * 1024 * 1024)
  try {
    let bytesRead = 0
    while ((bytesRead = fs.readSync(fd, buf, 0, buf.length, null)) > 0) {
      hash.update(bytesRead === buf.length ? buf : buf.subarray(0, bytesRead))
    }
  } finally {
    fs.closeSync(fd)
  }
  const digest = hash.digest('hex')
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

export function inspectCatalogFile(file: CatalogFile): FileStatus {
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
        const digest = computeFileSha256Cached(checkPath)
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

export function scanCatalog(): AssetStatus[] {
  return ASSET_CATALOG.map((entry) => {
    const files = entry.files.map(inspectCatalogFile)
    const installed = files.every((f) => f.installed)
    const partial = !installed && files.some((f) => f.installed || f.hasPartial)
    const totalBytes = files.reduce((sum, f) => sum + f.actualSize, 0)
    return { entry, installed, partial, totalBytes, files }
  })
}

const MODEL_EXTS = new Set(['.safetensors', '.gguf', '.ckpt', '.pt', '.pth', '.bin', '.json'])

function scanSubdir(dir: string, catalogNames: Set<string>): DiscoveredModelFile[] {
  if (!fs.existsSync(dir)) return []
  const items: DiscoveredModelFile[] = []
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.dss-part')) continue
    const ext = path.extname(name).toLowerCase()
    if (!MODEL_EXTS.has(ext)) continue
    const full = path.join(dir, name)
    try {
      const stat = fs.lstatSync(full)
      if (!stat.isFile() || stat.isSymbolicLink()) continue
      const friendly = FRIENDLY_LORA_META[name]
      items.push({
        filename: name,
        displayName: friendly ? friendly.displayName : path.basename(name, ext),
        category: friendly?.category,
        description: friendly?.description,
        fullPath: full,
        sizeBytes: stat.size,
        modifiedAt: stat.mtime.toISOString(),
        inCatalog: catalogNames.has(name)
      })
    } catch {
      // skip unreadable
    }
  }
  return items.sort((a, b) => a.filename.localeCompare(b.filename))
}

export function scanLocalModels(engine: EngineId): EngineLocalModels {
  const root = MODEL_DIRS[engine]
  const catalogNames = new Set(
    ASSET_CATALOG.filter((e) => e.engine === engine).flatMap((e) => e.files.map((f) => f.filename))
  )
  return {
    diffusion_models: scanSubdir(path.join(root, 'diffusion_models'), catalogNames),
    text_encoders: scanSubdir(path.join(root, 'text_encoders'), catalogNames),
    vae: scanSubdir(path.join(root, 'vae'), catalogNames),
    loras: scanSubdir(path.join(root, 'loras'), catalogNames),
    mmproj: scanSubdir(path.join(root, 'mmproj'), catalogNames),
    config: scanSubdir(path.join(root, 'config'), catalogNames),
    vae_approx: scanSubdir(path.join(root, 'vae_approx'), catalogNames)
  }
}

export function getFullAssetInventory() {
  const catalog = scanCatalog()
  const installedIds = new Set(catalog.filter((c) => c.installed).map((c) => c.entry.id))
  const presets = RECOMMENDED_PRESETS.map((preset) => ({
    ...preset,
    ready: preset.requiredAssetIds.every((id) => installedIds.has(id)),
    missingAssetIds: preset.requiredAssetIds.filter((id) => !installedIds.has(id))
  }))
  return {
    catalog,
    presets,
    localModels: {
      krea2: scanLocalModels('krea2'),
      moss: scanLocalModels('moss'),
      tela: scanLocalModels('tela')
    }
  }
}
