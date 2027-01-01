import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DERIVED_ROOT, ENGINE_DIRS, OUTPUTS_ROOT, SETTINGS_ROOT, STUDIO_PREFS_FILE, type EngineId } from '../config.js'
import { findEngineBinary, type GenerationRequest, type TaskMode } from '../rules/validator.js'
import { TURN_LABELS, TURN_VIEWS } from '../rules/turnaround.js'
import { isMediaTool, CONTROL_LABELS } from '../rules/media-modes.js'
import type { EngineRunResult } from './engines/types.js'

export const THUMBS_ROOT = path.join(DERIVED_ROOT, 'thumbs')

function findFfmpeg(): string | null {
  const inTela = findEngineBinary('tela', 'ffmpeg.exe')
  if (inTela) return inTela
  const direct = path.join(ENGINE_DIRS.tela, 'bin', 'ffmpeg.exe')
  if (fs.existsSync(direct)) return direct
  return null
}

const thumbPending = new Map<string, Promise<string | null>>()

export function ensureArtworkThumb(version: ArtworkVersion): Promise<string | null> {
  if (version.mediaType !== 'image' || !fs.existsSync(version.fullPath)) return Promise.resolve(null)
  fs.mkdirSync(THUMBS_ROOT, { recursive: true })
  const dest = path.join(THUMBS_ROOT, `${version.id}.webp`)
  if (fs.existsSync(dest)) return Promise.resolve(dest)
  if (thumbPending.has(version.id)) return thumbPending.get(version.id)!

  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return Promise.resolve(null)

  const p = new Promise<string | null>((resolve) => {
    execFile(
      ffmpeg,
      ['-y', '-i', version.fullPath, '-vf', 'scale=480:-1:flags=lanczos', '-q:v', '82', dest],
      { timeout: 15000, windowsHide: true },
      (err) => {
        thumbPending.delete(version.id)
        if (err || !fs.existsSync(dest)) {
          fs.rmSync(dest, { force: true })
          resolve(null)
          return
        }
        resolve(dest)
      }
    )
  })
  thumbPending.set(version.id, p)
  return p
}

export interface ArtworkVersion {
  portrait?: import('./portrait.js').PortraitInfo
  hardwareProfileId?: string
  ramTierGb?: number | null
  ramGb?: number
  memoryDecision?: import('./resources.js').MemoryDecision
  review?: import('../rules/media-modes.js').ArtworkReview
  id: string
  taskId?: string
  createdAt: string
  engine: EngineId
  mode: TaskMode
  mediaType: 'image' | 'video'
  filename: string
  relativePath: string
  fullPath: string
  sizeBytes: number
  sha256?: string
  durationMs: number
  prompt: string
  params: GenerationRequest
  models?: string[]
  references?: { role: string; path: string }[]
  replay?: 'resolved' | 'settings-only'
  output?: { width: number; height: number; frames?: number; fps?: number; duration?: number; audio?: boolean }
  sourceVersionId?: string
  engineCommand?: string
}

export function artworkReferences(params: GenerationRequest) {
  const references: NonNullable<ArtworkVersion['references']> = []
  const reference = (role: string, file?: string) => {
    if (file) references.push({ role, path: file })
  }
  if (params.mode === 'krea2-sheet') {
    params.turnaround?.inputs?.forEach((id, i) => reference(TURN_LABELS[TURN_VIEWS[i]], path.join(getActiveOutputRoot(), id, 'output.png')))
  }
  reference('底图', params.canvasPath)
  reference(params.mode === 'krea2-cutout' ? '透明蒙版' : params.maskRegions?.find((r) => r.maskPath === params.maskPath)?.name || '重绘区', params.maskPath)
  reference('首帧', params.firstFramePath)
  reference('尾帧', params.lastFramePath)
  reference('原片', params.videoInputPath)
  reference('配音', params.dubPath)
  reference('字幕', params.subtitlePath)
  reference('续写原片', params.extendPath)
  reference('超分原件', params.upscaleInputPath)
  params.refPaths?.forEach((file, i) => {
    const pin = params.refPins?.[i]
    const role = params.refRoles?.[i]
    const label = !i && params.controlType ? CONTROL_LABELS[params.controlType] :
      role && role !== '通用' ? role : '参考图 ' + (i + 1)
    reference(pin == null ? label : label + ' · 帧 ' + pin, file)
  })
  return references
}

export function artworkParams(request: GenerationRequest, result: EngineRunResult, index: number) {
  const params = { ...request, ...result.applied, batchCount: 1 }
  delete params.aiReview
  delete params.autoMemory
  const references = artworkReferences(params)
  const models = [params.diffusionFile, params.textEncoderFile, params.vaeFile, params.mmprojFile, ...(result.models || [])]
    .filter((name): name is string => !!name)
  // sd.cpp 43c763e generation.cpp 为原生批次中的每张图使用 base_seed + i。
  const seed = result.applied?.seed
  params.seed = seed && seed > 0 && (!index || request.engine === 'krea2') ? seed + index : undefined
  const deterministic = isMediaTool(request.mode) && request.mode !== 'tela-seedvr2'
  const replay: ArtworkVersion['replay'] = models.length && (deterministic || params.seed) ? 'resolved' : 'settings-only'
  return { params, references, models, replay, output: result.imageSize, portrait: result.portrait }
}

export function getActiveOutputRoot(): string {
  try {
    if (fs.existsSync(STUDIO_PREFS_FILE)) {
      const raw = JSON.parse(fs.readFileSync(STUDIO_PREFS_FILE, 'utf-8'))
      if (typeof raw?.outputDir === 'string' && raw.outputDir.trim()) {
        return path.resolve(raw.outputDir.trim())
      }
    }
  } catch {
    // fallback to default
  }
  return OUTPUTS_ROOT
}

export function saveActiveOutputRoot(dirPath: string): string {
  const trimmed = dirPath.trim()
  const resolved = trimmed ? path.resolve(trimmed) : OUTPUTS_ROOT
  fs.mkdirSync(resolved, { recursive: true })
  // Test write permission
  const probe = path.join(resolved, `.dss-write-test-${Date.now()}`)
  fs.writeFileSync(probe, 'ok')
  fs.rmSync(probe, { force: true })

  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  let existing: Record<string, unknown> = {}
  try {
    if (fs.existsSync(STUDIO_PREFS_FILE)) {
      existing = JSON.parse(fs.readFileSync(STUDIO_PREFS_FILE, 'utf-8'))
    }
  } catch {
    // ignore
  }
  existing.outputDir = resolved
  existing.updatedAt = new Date().toISOString()
  fs.writeFileSync(STUDIO_PREFS_FILE, JSON.stringify(existing, null, 2), 'utf-8')
  return resolved
}

export function allocateVersionDir(): { id: string; dir: string; root: string } {
  const root = getActiveOutputRoot()
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const short = crypto.randomBytes(3).toString('hex')
  const id = `art-${stamp}-${short}`
  const dir = path.join(root, id)
  fs.mkdirSync(dir, { recursive: true })
  return { id, dir, root }
}

export function saveArtworkMeta(version: ArtworkVersion): void {
  const dir = path.dirname(version.fullPath)
  const temp = path.join(dir, 'meta.json.tmp')
  fs.writeFileSync(temp, JSON.stringify(version, null, 2), { flush: true })
  fs.renameSync(temp, path.join(dir, 'meta.json'))
  if (version.mediaType === 'image') {
    void ensureArtworkThumb(version)
  }
}

export function listArtworkVersions(): ArtworkVersion[] {
  const root = getActiveOutputRoot()
  if (!fs.existsSync(root)) return []
  const results: ArtworkVersion[] = []
  for (const name of fs.readdirSync(root)) {
    const metaPath = path.join(root, name, 'meta.json')
    if (!fs.existsSync(metaPath)) continue
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as ArtworkVersion
      if (meta?.fullPath && fs.existsSync(meta.fullPath)) {
        results.push(meta)
      }
    } catch {
      // skip corrupt
    }
  }
  return results.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

export function getArtworkVersion(id: string): ArtworkVersion | undefined {
  if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) return undefined
  const root = getActiveOutputRoot()
  const metaPath = path.join(root, id, 'meta.json')
  if (!fs.existsSync(metaPath)) return undefined
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as ArtworkVersion
  } catch {
    return undefined
  }
}

export function deleteArtworkVersion(id: string): boolean {
  if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) return false
  const root = getActiveOutputRoot()
  const dir = path.join(root, id)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  fs.rmSync(path.join(THUMBS_ROOT, `${id}.webp`), { force: true })
  return true
}
