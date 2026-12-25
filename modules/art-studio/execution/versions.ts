import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { OUTPUTS_ROOT, type EngineId } from '../config.js'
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

export function allocateVersionDir(): { id: string; dir: string } {
  const stamp = new Date().toISOString().replace(/[-:T.Z]/g, '').slice(0, 14)
  const short = crypto.randomBytes(3).toString('hex')
  const id = `art-${stamp}-${short}`
  const dir = path.join(OUTPUTS_ROOT, id)
  fs.mkdirSync(dir, { recursive: true })
  return { id, dir }
}

export function saveArtworkMeta(version: ArtworkVersion): void {
  const dir = path.dirname(version.fullPath)
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify(version, null, 2), 'utf-8')
}

export function listArtworkVersions(): ArtworkVersion[] {
  if (!fs.existsSync(OUTPUTS_ROOT)) return []
  const results: ArtworkVersion[] = []
  for (const name of fs.readdirSync(OUTPUTS_ROOT)) {
    const metaPath = path.join(OUTPUTS_ROOT, name, 'meta.json')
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
  const metaPath = path.join(OUTPUTS_ROOT, id, 'meta.json')
  if (!fs.existsSync(metaPath)) return undefined
  try {
    return JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as ArtworkVersion
  } catch {
    return undefined
  }
}

export function deleteArtworkVersion(id: string): boolean {
  if (!id || id.includes('..') || id.includes('/') || id.includes('\\')) return false
  const dir = path.join(OUTPUTS_ROOT, id)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}
