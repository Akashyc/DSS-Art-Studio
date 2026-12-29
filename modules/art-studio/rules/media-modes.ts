export const TASK_MODES = [
  'krea2-txt2img', 'krea2-ref', 'krea2-control', 'krea2-upscale',
  'moss-txt2img', 'moss-img2img', 'moss-inpaint', 'moss-ref-edit',
  'tela-image', 'tela-video', 'tela-video-edit', 'tela-interpolate', 'tela-dub', 'tela-seedvr2', 'tela-upscale'
] as const
export type TaskMode = typeof TASK_MODES[number]

// Tela 0.5.26 的 H3 视频按 24 fps 输出，--frames 向上对齐到 17k + 5。
export const h3FrameCount = (frames: number) => Math.ceil((frames - 5) / 17) * 17 + 5

export const REF_ROLES = ['通用', '角色', '服装', '姿势', '背景', '画风'] as const
export type ReferenceRole = typeof REF_ROLES[number]

export function mossPortraitPair({ mode, refPaths, refRoles }: {
  mode: TaskMode; refPaths?: readonly string[]; refRoles?: readonly ReferenceRole[]
}) {
  return mode === 'moss-ref-edit' && refPaths?.length === 2 && refRoles?.length === 2 &&
    refRoles.includes('角色') && (refRoles.includes('通用') || refRoles.includes('姿势'))
}

export const MOSS_EDIT_LORA = 'moss_image_edit_lora_rank_64_bf16.safetensors'

export function isMossEditLora(file: string): boolean {
  const name = file.split(/[\\/]/).pop()?.toLowerCase()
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

export const MEDIA_TOOLS = {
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

export function mediaTitle(mode: TaskMode, control?: unknown) {
  if (mode === 'krea2-control' && typeof control === 'string' && Object.hasOwn(CONTROL_LABELS, control)) {
    return CONTROL_LABELS[control as ControlType]
  }
  if (mode === 'tela-video-edit') return 'H3 视频编辑'
  return isMediaTool(mode) ? MEDIA_TOOLS[mode].title : ''
}
