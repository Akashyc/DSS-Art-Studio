import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, ENGINE_DIRS, MODEL_DIRS, RUNTIME_ROOT, type EngineId } from '../config.js'
import type { HardwareProfile } from './hardware.js'

export class ValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ValidationError'
  }
}

/**
 * Ensures targetPath stays strictly inside allowedRoot and is not a symlink escaping the sandbox.
 * Mirrors DSS-Chara-Presence's strict isolation rule.
 */
export function assertInsideRoot(targetPath: string, allowedRoot: string, label = '路径'): string {
  const resolvedRoot = path.resolve(allowedRoot)
  const resolvedTarget = path.resolve(targetPath)
  const rel = path.relative(resolvedRoot, resolvedTarget)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new ValidationError(`${label}越界：只允许访问工坊独立目录内的文件，禁止引用外部模型库。`)
  }
  if (fs.existsSync(resolvedTarget)) {
    const stat = fs.lstatSync(resolvedTarget)
    if (stat.isSymbolicLink()) {
      throw new ValidationError(`${label}不允许使用符号链接，请直接将文件放入工坊独立目录。`)
    }
    const realTarget = fs.realpathSync(resolvedTarget)
    const realRoot = fs.existsSync(resolvedRoot) ? fs.realpathSync(resolvedRoot) : resolvedRoot
    const realRel = path.relative(realRoot, realTarget)
    if (realRel.startsWith('..') || path.isAbsolute(realRel)) {
      throw new ValidationError(`${label}真实指向超出工坊独立目录，已拒绝。`)
    }
  }
  return resolvedTarget
}

export function assertModelFile(engine: EngineId, subdir: string, filename: string): string {
  const normalized = (filename || '').replace(/\\/g, '/').trim()
  if (!normalized || normalized.startsWith('/') || normalized.includes('..') || /^[a-zA-Z]:/.test(normalized)) {
    throw new ValidationError(`非法模型文件名：${filename}`)
  }
  const full = path.join(MODEL_DIRS[engine], subdir, ...normalized.split('/'))
  assertInsideRoot(full, MODEL_DIRS[engine], `模型文件 ${filename}`)
  if (!fs.existsSync(full)) {
    throw new ValidationError(`缺少模型文件：${engine}/${subdir}/${filename}`)
  }
  return full
}

export function findEngineBinary(engine: EngineId, exeName: string): string | null {
  const root = ENGINE_DIRS[engine]
  const candidates = [path.join(root, exeName), path.join(root, 'bin', exeName)]
  for (const c of candidates) {
    if (fs.existsSync(c)) return c
  }
  if (fs.existsSync(root)) {
    for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const sub1 = path.join(root, entry.name, exeName)
      if (fs.existsSync(sub1)) return sub1
      const sub2 = path.join(root, entry.name, 'bin', exeName)
      if (fs.existsSync(sub2)) return sub2
    }
  }
  return null
}

export function assertEngineBinary(engine: EngineId, exeName: string): string {
  const found = findEngineBinary(engine, exeName)
  if (!found) {
    throw new ValidationError(`尚未安装 ${engine} 引擎程序（缺少 ${exeName}），请前往「引擎与模型中心」一键下载或手动放入。`)
  }
  assertInsideRoot(found, RUNTIME_ROOT, `引擎程序 ${exeName}`)
  return found
}

export function assertDataFile(filePath: string, label = '输入文件'): string {
  const full = assertInsideRoot(filePath, DATA_ROOT, label)
  if (!fs.existsSync(full)) {
    throw new ValidationError(`${label}不存在：${path.basename(filePath)}`)
  }
  return full
}

export type TaskMode =
  | 'krea2-txt2img'
  | 'krea2-ref'
  | 'moss-txt2img'
  | 'moss-img2img'
  | 'moss-inpaint'
  | 'moss-ref-edit'
  | 'tela-image'
  | 'tela-video'
  | 'tela-upscale'

export interface LoraSpec {
  file: string
  strength: number
}

export interface GenerationRequest {
  engine: EngineId
  mode: TaskMode
  prompt: string
  negativePrompt?: string
  width?: number
  height?: number
  steps?: number
  cfg?: number
  seed?: number
  /** 单次连续生成张数（1–8，默认 1） */
  batchCount?: number
  /** MOSS 参考图最大边长（512 / 768 / 1024，默认 1024） */
  referenceMaxEdge?: number
  frames?: number
  fps?: number
  denoise?: number
  /** Preset ID if using recommended stack, or 'custom' for free pairing */
  presetId?: string
  diffusionFile?: string
  textEncoderFile?: string
  vaeFile?: string
  mmprojFile?: string
  loras?: LoraSpec[]
  /** Input media file paths (relative to data/ or absolute inside DATA_ROOT) */
  canvasPath?: string
  maskPath?: string
  firstFramePath?: string
  lastFramePath?: string
  refPaths?: string[]
  upscaleInputPath?: string
  /** Tela audio mode: 'off' | 'sync' | 'keep' */
  audioMode?: 'off' | 'sync' | 'keep'
  /** Parent version ID when chained from an existing gallery artwork */
  sourceVersionId?: string
  /** If true, Tela only runs --dry-run preflight without generating */
  dryRun?: boolean
}

export function validateGenerationRequest(req: GenerationRequest, profile: HardwareProfile): void {
  if (!['krea2', 'moss', 'tela'].includes(req.engine)) {
    throw new ValidationError(`未知引擎：${req.engine}`)
  }
  if (req.mode !== 'tela-upscale' && (!req.prompt || !req.prompt.trim())) {
    throw new ValidationError('请填写创作提示词（Prompt）。')
  }
  const w = req.width ?? (req.engine === 'tela' ? profile.tela.defaultImageWidth : profile.krea2.defaultWidth)
  const h = req.height ?? (req.engine === 'tela' ? profile.tela.defaultImageHeight : profile.krea2.defaultHeight)
  if (w < 256 || h < 256 || w > 4096 || h > 4096) {
    throw new ValidationError(`画幅尺寸 ${w}×${h} 超出合理范围（256–4096）。`)
  }
  const align = req.engine === 'tela' ? 32 : 16
  if (req.mode !== 'tela-upscale' && (w % align !== 0 || h % align !== 0)) {
    const rw = Math.round(w / align) * align
    const rh = Math.round(h / align) * align
    throw new ValidationError(
      `${req.engine.toUpperCase()} 要求宽高必须为 ${align} 的倍数（当前 ${w}×${h} 不满足，建议改为 ${rw}×${rh}）。`
    )
  }
  if (req.engine === 'krea2' && w * h > profile.krea2.maxPixels) {
    throw new ValidationError(`当前硬件档位（${profile.name}）下 Krea2 单图最大像素为 ${profile.krea2.maxPixels}，请适当调小尺寸。`)
  }
  if (req.engine === 'moss' && w * h > profile.moss.maxPixels) {
    throw new ValidationError(`当前硬件档位（${profile.name}）下 MOSS 单图最大像素为 ${profile.moss.maxPixels}，请适当调小尺寸。`)
  }
  if (req.mode === 'tela-video') {
    const frames = req.frames ?? profile.tela.defaultVideoFrames
    if (frames < 9 || frames > profile.tela.maxVideoFrames) {
      throw new ValidationError(`当前硬件档位（${profile.name}）下视频帧数应在 9–${profile.tela.maxVideoFrames} 之间。`)
    }
  }
  if (req.mode === 'moss-inpaint') {
    if (!req.canvasPath || !req.maskPath) {
      throw new ValidationError('蒙版局部重绘需要同时提供底图和蒙版。')
    }
  }
  if (req.mode === 'moss-img2img' && !req.canvasPath) {
    throw new ValidationError('图生图需要提供原图（底图）。')
  }
  if (req.mode === 'moss-ref-edit' && (!req.refPaths || req.refPaths.length === 0 || req.refPaths.length > 4)) {
    throw new ValidationError('MOSS 多图参考编辑需要 1–4 张参考图。')
  }
  if (req.mode === 'tela-upscale' && !req.upscaleInputPath) {
    throw new ValidationError('超分辨率放大需要指定已有图片或视频。')
  }
  if (req.loras) {
    for (const l of req.loras) {
      if (l.strength < -2 || l.strength > 3) {
        throw new ValidationError(`LoRA ${l.file} 强度应在 -2.0 到 3.0 之间。`)
      }
    }
  }
}
