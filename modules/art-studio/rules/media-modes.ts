export const TASK_MODES = [
  'krea2-txt2img', 'krea2-ref', 'krea2-control', 'krea2-upscale', 'krea2-cutout', 'krea2-sheet',
  'moss-txt2img', 'moss-img2img', 'moss-inpaint', 'moss-ref-edit',
  'tela-image', 'tela-video', 'tela-video-edit', 'tela-interpolate', 'tela-dub', 'tela-seedvr2', 'tela-upscale'
] as const
export type TaskMode = typeof TASK_MODES[number]

export const isReviewMode = (mode: string) =>
  ['krea2-txt2img', 'krea2-ref', 'moss-txt2img', 'moss-ref-edit', 'tela-image'].includes(mode)

export interface ArtworkReview {
  model: string
  defect?: string
  score: number
  reason: string
  repair: string
  selected: boolean
  index: number
  count: number
  repairedFrom?: string
}

// Tela 0.5.26 的 H3 视频按 24 fps 输出，--frames 向上对齐到 17k + 5。
export const h3FrameCount = (frames: number) => Math.ceil((frames - 5) / 17) * 17 + 5

export const REF_ROLES = ['通用', '角色', '服装', '姿势', '背景', '画风'] as const
export type ReferenceRole = typeof REF_ROLES[number]

export function referenceNumbers(prompt: string): number[] {
  if (typeof prompt !== 'string') return []
  const matches = prompt.matchAll(/(?:(?<!构)图(?:片)?\s*|第(?=[一二三四1-4]张)|\b(?:picture|image|photo)\s*)([一二三四1-4])(?!\d|致|样)|\b(first|second|third|fourth|1st|2nd|3rd|4th)\s+(?:reference\s+)?(?:picture|image|photo)\b/gi)
  return Array.from(matches, ([, n, ordinal]) => n
    ? Number(n) || '一二三四'.indexOf(n) + 1
    : Number(ordinal[0]) || ['first', 'second', 'third', 'fourth'].indexOf(ordinal.toLowerCase()) + 1)
}

interface ReferenceInput {
  mode: TaskMode
  refPaths?: readonly string[]
  refRoles?: readonly ReferenceRole[]
  controlType?: ControlType
}

export function mossPortraitPair({ mode, refPaths, refRoles }: ReferenceInput) {
  return mode === 'moss-ref-edit' && refPaths?.length === 2 && refRoles?.length === 2 &&
    refRoles.includes('角色') && (refRoles.includes('通用') || refRoles.includes('姿势'))
}

export function kreaIdentityPair({ mode, refPaths, refRoles, controlType }: ReferenceInput) {
  return mode === 'krea2-ref' && !controlType && refPaths?.length === 2 && refRoles?.length === 2 &&
    refRoles.includes('角色') && refRoles.includes('通用')
}

export function kreaIdentityEdit(request: ReferenceInput) {
  return kreaIdentityPair(request) || (request.mode === 'krea2-ref' && !request.controlType &&
    request.refPaths?.length === 1 && request.refRoles?.length === 1 && request.refRoles[0] === '角色')
}

export const KREA_IDENTITY = 'krea2_identity_edit_v2_r64.safetensors'
export const KREA_STYLE = 'krea2_style_reference.safetensors'
export const KREA_CONTROL_FILES = {
  lineart: 'krea2_lineart_edit_v1.safetensors', coarse: 'krea2_lineart_coarse_edit_v1.safetensors',
  pose: 'krea2_turbo_openpose_controlnet.safetensors', depth: 'krea2_unidepth_depth_exp_v1.safetensors'
}
const identityFiles = [KREA_IDENTITY, 'krea2_identity_edit_v2.safetensors']
const loraName = (file: string) => file.split(/[\\/]/).pop()!.toLowerCase()

export function isKreaControlLora(file: string) {
  return Object.values(KREA_CONTROL_FILES).includes(loraName(file))
}

export function isKreaReferenceLora(file: string) {
  const name = loraName(file)
  return name === KREA_STYLE || identityFiles.includes(name)
}

type ReferenceLora = { file: string; strength: number }
export function kreaReferencePlan({ refRoles: roles = [], loras: selected = [], controlType }: {
  refRoles?: readonly ReferenceRole[]; loras?: readonly ReferenceLora[]; controlType?: ControlType
}, files: readonly { filename: string; sizeBytes?: number }[]): {
  loras: ReferenceLora[]; error?: string; auto?: ReferenceLora
} {
  const loras = [...selected]
  const conflict = controlConflict(controlType || '', roles[0])
  if (conflict) return { loras, error: conflict }
  if (roles[0] === '姿势' && !controlType) return { loras, error: '首图标为姿势时需要提取人物骨架，请指定 controlType="pose"。' }
  if (roles[1] === '姿势') return { loras, error: 'Krea2 只从首图提取姿势。请同时调整图片和用途顺序，或改用 MOSS。' }
  const identity = roles.includes('角色')
  const style = roles.includes('画风')
  if (identity && style) {
    return { loras, error: '角色和画风分属不同图片，请用 MOSS 分别指定用途。' }
  }
  if (identity && roles.length === 2 && !controlType && !roles.includes('通用')) {
    return { loras, error: 'Krea2 身份编辑需要一张人设图和一张通用原图。其他组合请用 MOSS 多图参考编辑。' }
  }
  if (style && (roles.includes('背景') || roles.includes('服装'))) {
    return { loras, error: '画风与服装或背景分开参考时，请用 MOSS 多图参考编辑。' }
  }
  const need = identity ? identityFiles : style ? [KREA_STYLE] : undefined
  const controls = loras.filter(({ file }) => isKreaControlLora(file))
  const control = controls[0]
  if (controls.length > 1 || (control && controlType && control.file !== KREA_CONTROL_FILES[controlType]) ||
      (control && !controlType && need)) {
    return { loras, error: '控制 LoRA 与参考用途冲突。请只保留与首图控制类型一致的权重。' }
  }
  if (control && control.strength <= 0) return { loras, error: '控制图所需的 LoRA 强度须大于 0：' + control.file }
  const references = loras.filter(({ file }) => isKreaReferenceLora(file))
  if (references.length > 1) return { loras, error: '参考适配器重复或冲突。人物身份和画风参考只能选择其中一份。' }
  if (references.length) {
    const { file, strength } = references[0]
    if (strength <= 0 || (need && !need.includes(loraName(file)))) {
      return { loras, error: '参考适配器与用途或强度冲突：' + file + '。请核对图片用途或让工坊自动选择。' }
    }
    return { loras }
  }
  if (!need) {
    if (!controlType && !control && !loras.some(l => /identity_edit|style_reference|general_edit/i.test(l.file) && l.strength > 0)) {
      return { loras, error: 'Krea2 需要明确参考用途。请标为角色、画风或姿势，通用改图可选 MOSS。' }
    }
    return { loras }
  }
  const candidates = files.filter(f => f.sizeBytes !== 0 && need.includes(loraName(f.filename)))
  const file = need.find(name => candidates.some(f => f.filename === name)) ??
    (candidates.length === 1 ? candidates[0].filename : undefined)
  if (!file) return { loras, error: 'Krea2 ' + (identity ? '人物' : '画风') + '参考适配器缺失或重名，请核对 ' + need[0] }
  const auto = { file, strength: 0.9 }
  return { loras: [auto, ...loras], auto }
}

export const MOSS_EDIT_LORA = 'moss_image_edit_lora_rank_64_bf16.safetensors'
export const MOSS_FOUR_STEP = 'moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors'
export const isMossFourStep = (file: string) => loraName(file) === MOSS_FOUR_STEP
export const KREA_TURBO = {
  diffusionFile: 'krea2_turbo_int8_convrot.safetensors',
  textEncoderFile: 'qwen3vl_4b_fp8_scaled.safetensors',
  vaeFile: 'wan_2.1_vae.safetensors'
}
export const KREA_NVFP4 = 'krea2_turbo_nvfp4.gguf'
export const KREA_NVFP4_SOURCE = 'krea2_turbo_nvfp4.safetensors'
export function nvfp4Issue(req: {mode: string; diffusionFile?: string; mmprojFile?: string; width?: number; height?: number;
  textEncoderFile?: string; vaeFile?: string; loras?: readonly ReferenceLora[]; prompt: string }) {
  const file = req.diffusionFile?.toLowerCase()
  if (file === KREA_NVFP4_SOURCE) return '请在引擎与模型中完成 NVFP4 格式转换，不能直接使用原始 safetensors。'
  if (file !== KREA_NVFP4) return ''
  if (req.mode !== 'krea2-txt2img' || req.mmprojFile || req.loras?.length || /<lora:/i.test(req.prompt) ||
      (req.textEncoderFile && req.textEncoderFile !== KREA_TURBO.textEncoderFile) ||
      (req.vaeFile && req.vaeFile !== KREA_TURBO.vaeFile) ||
      (req.width ?? 1024) * (req.height ?? 1024) > 1024 ** 2) {
    return 'NVFP4 搭配使用 Krea2 文生图、FP8 编码器和 Wan 2.1 VAE，总像素不超过 1024 × 1024。参考图或附加 LoRA 请选 INT8。'
  }
  return ''
}
export const MOSS_SFT = {
  diffusionFile: 'moss_image_sft_int8_convrot.safetensors',
  textEncoderFile: 'qwen3.5_9b_w4a8_gptq.safetensors',
  vaeFile: 'flux2-vae.safetensors'
}

export function accelerationIssue(req: Partial<typeof KREA_TURBO> & {
  mode: string; prompt: string; steps?: number; cfg?: number; width?: number; height?: number
  batchCount?: number; loras?: readonly ReferenceLora[]
}, vramGb: number): string {
  const krea = req.mode === 'krea2-txt2img'
  if (vramGb !== 8 || (!krea && req.mode !== 'moss-txt2img')) return '8 GB 加速仅适用于 8 GB 档的 Krea2 或 MOSS 文生图。'
  if ((req.batchCount ?? 1) !== 1 || (req.width ?? 1024) * (req.height ?? 1024) > 1024 * 1024) {
    return '8 GB 加速请单张出图，总像素不超过 1024 × 1024。'
  }
  const stack = krea ? KREA_TURBO : MOSS_SFT
  const match = (['diffusionFile', 'textEncoderFile', 'vaeFile'] as const).every(key =>
    !req[key] || (typeof req[key] === 'string' && loraName(req[key]) === stack[key]))
  const loras = req.loras ?? []
  if (krea) {
    return match && (req.steps ?? 8) === 8 && (req.cfg ?? 1) === 1 && !loras.length && !/<lora:/i.test(req.prompt)
      ? '' : '8 GB 加速需要 Krea2 Turbo 推荐搭配（FP8、Wan 2.1），8 步、CFG 1，不附加 LoRA。'
  }
  return match && req.steps === 4 && req.cfg === 1 && loras.length === 1 &&
    isMossFourStep(loras[0].file) && loras[0].strength === 1
    ? '' : '8 GB 加速需要 MOSS SFT 标准搭配、4 步、CFG 1，且只启用强度 1 的 MOSS 四步 LoRA。'
}

export function isMossEditLora(file: string): boolean {
  const name = loraName(file)
  return name === MOSS_EDIT_LORA || name === 'moss_image_edit_lora.safetensors'
}

export function mossEditFile(files: readonly { filename: string; sizeBytes?: number }[]): string | undefined {
  const matches = files.filter(({ filename, sizeBytes }) => sizeBytes !== 0 && isMossEditLora(filename))
  return matches.find(({ filename }) => filename === MOSS_EDIT_LORA)?.filename ??
    (matches.length === 1 ? matches[0].filename : undefined)
}

export function withMossEdit(loras: readonly { file: string; strength: number }[], file: string) {
  return [{ file, strength: 1 }, ...loras.filter((lora) => !isMossEditLora(lora.file))]
}

export const CONTROL_LABELS = {
  lineart: '精细线稿', coarse: '粗线稿', pose: '人物骨架', depth: '深度图'
} as const

export type ControlType = keyof typeof CONTROL_LABELS

export function controlConflict(control: ControlType | '', role?: ReferenceRole) {
  if (!control || !role || role === '通用' || (control === 'pose' && role === '姿势')) return ''
  return '首图会转成控制图，无法同时保留该图的' + role + '。请将控制图放在首位、人设图放第二位，或切回「使用原图」。'
}

export const CUTOUT_METHODS = ['auto', 'anime', 'matting', 'dual'] as const
export type CutoutMethod = typeof CUTOUT_METHODS[number]
export interface PortraitRequest {
  operation: 'generate' | 'extract'
  method?: CutoutMethod
  characterId?: string
  updatedAt?: string
  prompt?: string
  seed?: number
  canvasPath?: string
  sourceVersionId?: string
  maskPath?: string
  dryRun?: boolean
}

export const MEDIA_TOOLS = {
  'krea2-sheet': { title: '角色三视图', asset: '', scale: 1, hint: '用已确认的正面、侧面、背面立绘排版。' },
  'krea2-cutout': { title: '透明立绘', asset: '', scale: 1, hint: '本机提取透明 PNG 和蒙版，保留原图。' },
  'krea2-upscale': { title: 'RealESRGAN Anime 6B · 4×', asset: 'realesrgan-anime-6b', scale: 4,
    hint: '适合立绘、插画和线稿。按原图宽高各放大 4 倍，另存为 PNG。' },
  'krea2-control': { title: '提取控制图', asset: '', scale: 1,
    hint: '保留原图尺寸，另存为 PNG。也可在「画风 / 人物参考」里自动提取，再用作首张参考图。' },
  'tela-upscale': { title: 'RelayVSR · 2×', asset: 'tela-relayvsr-x2', scale: 2,
    hint: '适合快速放大图片和视频，视频保留原声。' },
  'tela-seedvr2': { title: 'SeedVR2 7B · 2×', asset: 'tela-seedvr2', scale: 2,
    hint: '重建图片或视频细节。8 GB 档使用 3 GB 显存预算，实际峰值随画幅变化。' },
  'tela-dub': { title: '配音与字幕', asset: '', scale: 1,
    hint: '从语音室导入 WAV 或 SRT。配音会替换原声，短于画面部分补静音。仅加字幕时保留原声，另存新片。' },
  'tela-interpolate': { title: 'RIFE · 2× 插帧', asset: 'tela-interpolate', scale: 1,
    hint: '在相邻两帧之间补一帧，例如 24 → 48 fps。保持原片时长，保留原声。' }
} as const

export function isMediaTool(mode: TaskMode): mode is keyof typeof MEDIA_TOOLS {
  return Object.hasOwn(MEDIA_TOOLS, mode)
}

export function artworkLabel(item: { mode: TaskMode; engine: string }, includeMode = false) {
  if (item.mode === 'krea2-cutout' || item.mode === 'krea2-sheet') return MEDIA_TOOLS[item.mode].title
  return item.engine.toUpperCase() + (includeMode ? ' · ' + item.mode : '')
}

export function mediaTitle(mode: TaskMode, control?: unknown) {
  if (mode === 'krea2-control' && typeof control === 'string' && Object.hasOwn(CONTROL_LABELS, control)) {
    return CONTROL_LABELS[control as ControlType]
  }
  if (mode === 'tela-video-edit') return 'H3 视频编辑'
  return isMediaTool(mode) ? MEDIA_TOOLS[mode].title : ''
}
