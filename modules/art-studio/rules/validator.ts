import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, ENGINE_DIRS, MODEL_DIRS, RUNTIME_ROOT, type EngineId } from '../config.js'
import type { HardwareProfile } from './hardware.js'
import { TURN_VIEWS, type TurnaroundTag } from './turnaround.js'
import { CONTROL_LABELS, REF_ROLES, CUTOUT_METHODS, type CutoutMethod, accelerationIssue, controlConflict, h3FrameCount, isKreaReferenceLora, isMediaTool, isMossEditLora, isReviewMode, kreaIdentityEdit, nvfp4Issue, referenceNumbers, type ReferenceRole, TASK_MODES, type TaskMode, type ControlType } from './media-modes.js'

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
  if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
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
  if (!fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
    throw new ValidationError(`${label}不存在：${path.basename(filePath)}`)
  }
  return full
}

export type { ControlType, TaskMode } from './media-modes.js'

export interface LoraSpec {
  file: string
  strength: number
}

export interface GenerationRequest {
  engine: EngineId
  mode: TaskMode
  characterId?: string
  turnaround?: TurnaroundTag
  characterName?: string
  cutout?: CutoutMethod
  maskBaseId?: string
  prompt: string
  negativePrompt?: string
  width?: number
  height?: number
  steps?: number
  cfg?: number
  seed?: number
  /** 单次连续生成张数（1–8，默认 1） */
  batchCount?: number
  accelerate8Gb?: boolean
  autoMemory?: boolean
  memoryTierGb?: number
  aiReview?: 'select' | 'repair'
  stylePlan?: {
    source: 'none' | 'prompt' | 'reference' | 'manual' | 'recipe' | 'version'
    sourceId?: string
    reason: string
    triggerWords: string[]
  }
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
  maskRegions?: Array<{ name: string; maskPath: string; prompt: string }>
  firstFramePath?: string
  lastFramePath?: string
  refPaths?: string[]
  refRoles?: ReferenceRole[]
  refSourceNames?: string[]
  refPins?: Array<number | null>
  editStartFrame?: number
  extendPath?: string
  shots?: Array<{ prompt: string; frames: number; chain?: boolean }>
  upscaleInputPath?: string
  videoInputPath?: string
  dubPath?: string
  subtitlePath?: string
  controlType?: ControlType
  /** Krea2 出图后交给 MOSS 的独立精修指令。 */
  refinePrompt?: string
  /** 只重绘蒙版附近区域，贴回原尺寸底图。 */
  localRefine?: boolean
  /** Tela audio mode: 'off' | 'sync' | 'keep' */
  audioMode?: 'off' | 'sync' | 'keep'
  /** Parent version ID when chained from an existing gallery artwork */
  sourceVersionId?: string
  /** If true, Tela only runs --dry-run preflight without generating */
  dryRun?: boolean
}

// 版本保留可编辑的原提示，执行时才组合用途和当前选区，避免复用时反复追加。
export function renderPrompt(req: GenerationRequest): string {
  if (kreaIdentityEdit(req)) return req.prompt.trim()
  const local = req.maskRegions?.find((r) => r.maskPath === req.maskPath)?.prompt
  const roles = req.refRoles?.flatMap((role, i) => {
    if (role === '通用' || (!i && req.controlType)) return []
    const label = req.engine === 'tela' ? '<Picture ' + (i + 1) + '>' : '参考图 ' + (i + 1)
    return [label + ' 仅参考' + role + '。']
  }) || []
  return [req.prompt, local, ...roles].map((s) => s?.trim()).filter(Boolean).join('\n')
}

export function validateGenerationRequest(req: GenerationRequest, profile: HardwareProfile): void {
  if (!['krea2', 'moss', 'tela'].includes(req.engine)) {
    throw new ValidationError(`未知引擎：${req.engine}`)
  }
  if (!TASK_MODES.includes(req.mode) || !req.mode.startsWith(req.engine + '-')) {
    throw new ValidationError('创作模式与引擎不匹配。')
  }
  if (req.seed !== undefined && (!Number.isSafeInteger(req.seed) || req.seed < -1 || req.seed > 0xffffffff)) {
    throw new ValidationError('种子须为整数，0 或 -1 表示随机。')
  }
  if (req.batchCount !== undefined && (!Number.isInteger(req.batchCount) || req.batchCount < 1 || req.batchCount > 8)) {
    throw new ValidationError('请为连续出图选择 1–8 张。')
  }
  if (!isMediaTool(req.mode) && !req.mode.startsWith('tela-video') && (req.seed ?? 0) + (req.batchCount ?? 1) - 1 > 0xffffffff) {
    throw new ValidationError('连续出图的种子超出范围，请调低起始种子。')
  }
  if (req.refPaths !== undefined && (!Array.isArray(req.refPaths) || req.refPaths.some((p) => typeof p !== 'string'))) {
    throw new ValidationError('参考图必须是图片路径列表。')
  }
  const refs = req.refPaths || []
  if (req.refSourceNames !== undefined && (!Array.isArray(req.refSourceNames) || req.refSourceNames.length !== refs.length ||
      req.refSourceNames.some((name) => typeof name !== 'string' || !name || /[\\/]/.test(name)))) {
    throw new ValidationError('导入的图片名与参考图不对应。')
  }
  if (req.refRoles !== undefined && (!Array.isArray(req.refRoles) || req.refRoles.length !== refs.length ||
      req.refRoles.some((role) => !REF_ROLES.includes(role)))) throw new ValidationError('每张参考图需要一个有效的用途，按相同顺序填写 refPaths 和 refRoles。')
  if (refs.length && !['krea2-ref', 'moss-ref-edit', 'tela-image', 'tela-video', 'tela-video-edit'].includes(req.mode)) {
    throw new ValidationError('当前模式不会读取参考图。请选 moss-ref-edit 或 krea2-ref，局部重绘请先完成参考编辑再传底图与蒙版。')
  }
  if (refs.some((p) => !/\.(png|jpe?g|webp|bmp)$/i.test(p))) throw new ValidationError('参考图须提供 PNG、JPEG、WebP 或 BMP 文件。')
  if (req.mode === 'krea2-ref' && !refs.length) throw new ValidationError('Krea2 参考模式缺少参考图，请补充 refPaths。')
  if (kreaIdentityEdit(req)) {
    if (/<image\s*:/i.test([req.prompt, req.negativePrompt].join('\n'))) {
      throw new ValidationError('请在参考图中指定场景与角色，身份编辑会自动填写图像标记。')
    }
    if (refs.length === 2 && !path.relative(refs[0], refs[1])) throw new ValidationError('原图与人设图不能使用同一文件。')
    const numbers = referenceNumbers(req.prompt)
    if (numbers.some(n => n > refs.length)) throw new ValidationError('提示词中的图号超过了实际上传的参考图数量。')
    if (refs.length === 2 && req.refRoles![0] === '角色' && numbers.length) {
      throw new ValidationError('提示词包含图号，请把原图放第一位、人设图放第二位，并核对图号。')
    }
  }
  const turn = req.turnaround
  if (turn !== undefined || req.mode === 'krea2-sheet') {
    if (!turn || !req.characterId || typeof turn.id !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/.test(turn.id) ||
        typeof turn.updatedAt !== 'string' || !Number.isFinite(Date.parse(turn.updatedAt)) || req.dryRun) {
      throw new ValidationError('请从角色档案提交三视图任务。')
    }
    if (req.mode === 'krea2-sheet') {
      const ids = turn.inputs
      if (turn.view !== 'sheet' || !Array.isArray(ids) || ids.length !== 3 || new Set(ids).size !== 3 ||
          ids.some(id => typeof id !== 'string' || !/^art-\d{14}-[0-9a-f]{6}$/.test(id)) ||
          req.cutout || req.aiReview || req.refinePrompt || (req.batchCount ?? 1) !== 1) {
        throw new ValidationError('请先确认同一组的正面、侧面和背面立绘。')
      }
    } else if (turn.view === 'sheet' || !TURN_VIEWS.includes(turn.view) || turn.inputs || !req.cutout) {
      throw new ValidationError('三视图任务缺少有效的视角或去背方式。')
    }
  }
  if (req.mode !== 'krea2-sheet' && (req.cutout !== undefined || req.mode === 'krea2-cutout' || req.characterId !== undefined)) {
    if (!req.cutout || !CUTOUT_METHODS.includes(req.cutout) || (req.batchCount ?? 1) !== 1 || req.aiReview || req.refinePrompt !== undefined) {
      throw new ValidationError('透明立绘需选择一种去背方式，每次制作单张，不与审图或精修串联。')
    }
    if (req.mode !== 'krea2-cutout' && (!req.characterId || !['krea2-ref', 'moss-ref-edit'].includes(req.mode) ||
        refs.length !== 1 || req.refRoles?.[0] !== '角色')) throw new ValidationError('重绘立绘需要角色档案中的一张全身参考。')
  }
  if (req.canvasPath && !['moss-inpaint', 'moss-img2img', 'krea2-control', 'krea2-cutout'].includes(req.mode)) {
    throw new ValidationError('此模式不会读取底图。多图复刻请将原图与人设图一起放入 refPaths，并逐张标明用途。')
  }
  if (req.maskPath && req.mode !== 'moss-inpaint' && req.mode !== 'krea2-cutout') throw new ValidationError('只有 MOSS 蒙版重绘会读取蒙版。请先完成参考编辑，再用成图做局部重绘。')
  if (req.upscaleInputPath && !['krea2-upscale', 'tela-upscale', 'tela-seedvr2'].includes(req.mode)) {
    throw new ValidationError('只有超分会读取 upscaleInputPath。绘画参考图请放入 refPaths，并逐张标明用途。')
  }
  if (req.videoInputPath && !['tela-video-edit', 'tela-interpolate', 'tela-dub'].includes(req.mode)) {
    throw new ValidationError('此模式不会读取 videoInputPath。请选视频编辑、插帧或配音。')
  }
  if (req.loras !== undefined) {
    if (!Array.isArray(req.loras)) throw new ValidationError('LoRA 必须是文件名和强度组成的列表。')
    if (req.loras.length && isMediaTool(req.mode)) throw new ValidationError('此后处理模式不会使用附加 LoRA，请在绘图步骤指定。')
    for (const l of req.loras) {
      if (!l || typeof l.file !== 'string' || !l.file.trim()) throw new ValidationError('请填写 LoRA 文件名。')
      if (!Number.isFinite(l.strength) || l.strength < -2 || l.strength > 3) {
        throw new ValidationError(`LoRA ${l.file} 强度应在 -2.0 到 3.0 之间。`)
      }
      if (req.mode.endsWith('-txt2img') && (isMossEditLora(l.file) || isKreaReferenceLora(l.file))) {
        throw new ValidationError('使用参考适配器却没有图片，请提交真实参考图及用途。')
      }
    }
  }
  if (req.accelerate8Gb !== undefined && typeof req.accelerate8Gb !== 'boolean') throw new ValidationError('8 GB 加速开关须为布尔值。')
  if (req.autoMemory !== undefined && typeof req.autoMemory !== 'boolean') throw new ValidationError('动态显存开关须为布尔值。')
  if (req.autoMemory && req.accelerate8Gb) throw new ValidationError('动态显存与手动 8 GB 加速不能同时启用。')
  if (req.memoryTierGb !== undefined && (!['krea2-txt2img', 'moss-txt2img'].includes(req.mode) ||
      req.autoMemory || req.accelerate8Gb || ![8, 12, 16, 24].includes(req.memoryTierGb) || req.memoryTierGb > profile.vramGb)) {
    throw new ValidationError('原作显存策略与当前设置不兼容，请重新选择显存档位或使用动态显存。')
  }
  if (req.diffusionFile !== undefined && typeof req.diffusionFile !== 'string') throw new ValidationError('请提供有效的底模文件名。')
  const precisionIssue = nvfp4Issue({ ...req, width: req.width ?? profile.krea2.defaultWidth, height: req.height ?? profile.krea2.defaultHeight })
  if (precisionIssue) throw new ValidationError(precisionIssue)
  if (req.autoMemory && !['krea2-txt2img', 'moss-txt2img'].includes(req.mode)) throw new ValidationError('动态显存仅用于 Krea2 或 MOSS 文生图。')
  if (req.accelerate8Gb) {
    const issue = accelerationIssue(req, profile.vramGb)
    if (issue) throw new ValidationError(issue)
  }
  if ((req.mode === 'krea2-ref' && refs.length > 2) || (req.engine === 'tela' && refs.length > 4)) {
    throw new ValidationError('参考图过多，请先确定角色与姿势，再另用一次局部重绘处理服饰或背景。')
  }
  if (req.maskRegions !== undefined) {
    if (req.mode !== 'moss-inpaint' || !Array.isArray(req.maskRegions) ||
        req.maskRegions.some((r) => !r || typeof r.name !== 'string' || !r.name.trim() ||
          typeof r.prompt !== 'string' || typeof r.maskPath !== 'string' || !r.maskPath.trim()) ||
        !req.maskRegions.some((r) => r.maskPath === req.maskPath) ||
        new Set(req.maskRegions.map((r) => r.maskPath)).size !== req.maskRegions.length) {
      throw new ValidationError('请选择与底图匹配的已保存选区。')
    }
    for (const r of req.maskRegions) assertInsideRoot(r.maskPath, DATA_ROOT, '选区蒙版')
  }
  if (req.editStartFrame !== undefined && (req.mode !== 'tela-video-edit' || !Number.isSafeInteger(req.editStartFrame) || req.editStartFrame < 0)) {
    throw new ValidationError('重做起点须为从 0 开始的整数帧。')
  }
  if (req.mode !== 'tela-video' && [req.extendPath, req.refPins, req.shots, req.firstFramePath, req.lastFramePath].some((v) => v !== undefined)) {
    throw new ValidationError('首尾帧、分镜、续写和帧定位仅用于 H3 视频生成。')
  }
  if (req.mode === 'tela-video') {
    if (req.audioMode !== undefined && !['off', 'sync'].includes(req.audioMode)) throw new ValidationError('生成新片可选静音或同步生成。保留原声请用视频编辑。')
    if ([req.firstFramePath, req.lastFramePath, ...refs].some((p) => p !== undefined &&
        (typeof p !== 'string' || !/\.(png|jpe?g|webp|bmp)$/i.test(p)))) throw new ValidationError('关键帧和造型参考须为图片。')
    if (req.extendPath !== undefined && (typeof req.extendPath !== 'string' || !/\.(mp4|mov|webm|mkv)$/i.test(req.extendPath) ||
        req.firstFramePath || req.shots)) throw new ValidationError('续写使用原片结尾，请移除首帧和分镜后再试。')
    if (req.shots !== undefined && (!Array.isArray(req.shots) || req.shots.length < 2 || req.shots.length > 64 ||
        req.shots.some((s) => !s || typeof s.prompt !== 'string' || !s.prompt.trim() || !Number.isInteger(s.frames) ||
          s.frames < 9 || s.frames > profile.tela.maxVideoFrames || (s.chain !== undefined && typeof s.chain !== 'boolean')))) {
      throw new ValidationError('分镜需 2–64 段，每段填写提示词并使用当前硬件允许的帧数。')
    }
    if (req.refPins !== undefined) {
      const count = h3FrameCount(req.frames ?? profile.tela.defaultVideoFrames)
      if (req.shots || !Array.isArray(req.refPins) || req.refPins.length !== refs.length ||
          req.refPins.some((pin, i, all) => pin !== null && (!Number.isInteger(pin) || pin < (req.extendPath ? 5 : 1) ||
            pin >= count - 1 || all.indexOf(pin) !== i))) {
        throw new ValidationError('中间关键帧应在首尾之间且互不重叠。分镜请分段设定，续写前 5 帧留给原片。')
      }
    }
  }
  if (req.controlType !== undefined || req.mode === 'krea2-control') {
    if (!['krea2-control', 'krea2-ref'].includes(req.mode) ||
        !Object.hasOwn(CONTROL_LABELS, req.controlType || '')) {
      throw new ValidationError('请选择精细线稿、粗线稿、人物骨架或深度图。')
    }
    const input = req.mode === 'krea2-control' ? req.canvasPath : req.refPaths?.[0]
    if (!input || !/\.(png|jpe?g|webp|bmp)$/i.test(input)) throw new ValidationError('提取控制图需要一张静态图片。')
    if (req.mode === 'krea2-ref') {
      const conflict = controlConflict(req.controlType!, req.refRoles?.[0])
      if (conflict) throw new ValidationError(conflict)
      const steps = req.steps ?? 8
      if (!Number.isInteger(steps) || steps < 2 || steps > 100) throw new ValidationError('控制图分两段绘制，需设置 2–100 步。')
      if (req.refPaths!.length > 2) throw new ValidationError('自动控制最多接受一张原图和一张参考图。')
    }
  }
  if (req.aiReview !== undefined) {
    if (!isReviewMode(req.mode) || (req.aiReview !== 'select' && req.aiReview !== 'repair')) {
      throw new ValidationError('AI 审图仅支持文生图、Krea2 参考或 MOSS 参考编辑，请选择选图或选图并修复。')
    }
    if (req.refinePrompt !== undefined) throw new ValidationError('AI 审图与手动串联精修不能同时使用。')
  }
  if (req.refinePrompt !== undefined &&
      (!['krea2-ref', 'krea2-txt2img'].includes(req.mode) || typeof req.refinePrompt !== 'string' || !req.refinePrompt.trim() || (req.batchCount ?? 1) !== 1)) {
    throw new ValidationError('串联精修需要单张 Krea2 出图和一条 MOSS 精修指令。')
  }
  if (req.localRefine && req.mode !== 'moss-inpaint') throw new ValidationError('局部精修需要选择 MOSS 蒙版重绘。')
  if (req.mode !== 'tela-dub' && (req.dubPath !== undefined || req.subtitlePath !== undefined)) throw new ValidationError('请先切换到配音与字幕。')
  if (req.mode === 'tela-dub' || req.mode === 'tela-interpolate' || req.mode === 'tela-video-edit') {
    if (!req.videoInputPath || !/\.(mp4|mov|webm|mkv)$/i.test(req.videoInputPath)) throw new ValidationError('请指定要处理的原视频。')
    if (req.mode === 'tela-video-edit' && (req.refPaths?.length ?? 0) > 4) throw new ValidationError('视频编辑最多可附加 4 张参考图。')
  }
  if (req.mode === 'tela-dub') {
    if (!(req.dubPath || req.subtitlePath) ||
      (req.dubPath !== undefined && (typeof req.dubPath !== 'string' || !/\.wav$/i.test(req.dubPath))) ||
      (req.subtitlePath !== undefined && (typeof req.subtitlePath !== 'string' || !/\.srt$/i.test(req.subtitlePath)))) {
      throw new ValidationError('请指定 WAV 配音或 SRT 字幕。')
    }
    return
  }
  if (req.mode === 'krea2-sheet') return
  if (req.mode === 'krea2-cutout') {
    if (typeof req.canvasPath !== 'string' || !/\.(png|jpe?g|webp|bmp)$/i.test(req.canvasPath)) {
      throw new ValidationError('透明立绘需要一张 PNG、JPEG、WebP 或 BMP 原图。')
    }
    if (req.maskPath !== undefined && (typeof req.maskPath !== 'string' || !/\.png$/i.test(req.maskPath))) {
      throw new ValidationError('修正蒙版需要与原图同尺寸的 PNG。')
    }
    return
  }
  if (req.mode === 'krea2-control' || req.mode === 'tela-interpolate') return
  if (req.mode === 'tela-seedvr2' || req.mode === 'tela-upscale') {
    if (!req.upscaleInputPath || !/\.(png|jpe?g|webp|bmp|mp4|mov|webm|mkv)$/i.test(req.upscaleInputPath)) {
      throw new ValidationError('请指定要放大的原图或原片。')
    }
    return
  }
  if (req.mode === 'krea2-upscale') {
    if (!req.upscaleInputPath?.trim()) throw new ValidationError('请指定要放大的原图或原片。')
    if (!/\.(png|jpe?g|webp|bmp)$/i.test(req.upscaleInputPath)) {
      throw new ValidationError('RealESRGAN Anime 6B 仅支持 PNG、JPEG、WebP 和 BMP 静态图片。')
    }
    return
  }
  if (typeof req.prompt !== 'string' || (!req.prompt.trim() && !req.shots && !req.maskRegions?.some((r) => r.maskPath === req.maskPath && r.prompt.trim()))) {
    throw new ValidationError('请填写创作提示词（Prompt）。')
  }
  const w = req.width ?? (req.engine === 'tela' ? profile.tela.defaultImageWidth : profile[req.engine].defaultWidth)
  const h = req.height ?? (req.engine === 'tela' ? profile.tela.defaultImageHeight : profile[req.engine].defaultHeight)
  if (w < 256 || h < 256 || w > 4096 || h > 4096) {
    throw new ValidationError(`画幅尺寸 ${w}×${h} 超出合理范围（256–4096）。`)
  }
  const align = req.engine === 'tela' ? 32 : 16
  if (w % align !== 0 || h % align !== 0) {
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
  if (req.mode === 'tela-video' || req.mode === 'tela-video-edit') {
    const frames = req.frames ?? profile.tela.defaultVideoFrames
    if (!Number.isInteger(frames) || frames < 9 || frames > profile.tela.maxVideoFrames) {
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
}
