import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { OUTPUTS_ROOT, SETTINGS_ROOT, STUDIO_PREFS_FILE, type EngineId } from '../config.js'
import type { GenerationRequest, TaskMode } from '../rules/validator.js'

export interface ArtworkVersion {
  id: string
  createdAt: string
  engine: EngineId
  mode: TaskMode
  mediaType: 'image' | 'video'
  filename: string
  relativePath: string
  fullPath: string
  sizeBytes: number
  durationMs: number
  prompt: string
  params: GenerationRequest
  sourceVersionId?: string
  engineCommand?: string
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
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(version, null, 2), 'utf-8')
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
  return true
}
