import { isKreaControlLora, isKreaReferenceLora, isMossEditLora, isMossFourStep } from './media-modes.js'

// 编辑器和服务端共用。档案只记录手选的外观权重，参考适配器在重绘时按引擎补齐。
export function isCharacterLora(file: string, category = '', engine?: 'krea2' | 'moss'): boolean {
  const parts = file.split(/[\\/]/)
  if (file !== file.trim() || /[:\0]|\.\./.test(file) || parts.some(part => !part || part === '.')) return false
  const name = parts.pop()!
  if (!/\.(safetensors|gguf|ckpt|pt|pth|bin)$/i.test(name)) return false
  if (engine === 'moss' && /krea[-_ ]?2/i.test(name)) return false
  if (engine === 'krea2' && /(?:^|[^a-z])moss(?:[^a-z]|$)/i.test(name)) return false
  if (/^(参考|编辑|控制|加速|微调)/.test(category) || parts.some(dir => /^(参考|编辑|控制|加速|微调)$/.test(dir))) return false
  if (isKreaControlLora(name) || isKreaReferenceLora(name) || isMossEditLora(name) || isMossFourStep(name)) return false
  return !/identity_edit|general_edit|style_reference|controlnet|depth[-_]control|dwpose|dwd_adapter|ref2va|moss_image_turbo|age_slider_krea2|dry_meter_krea2/i.test(name)
}
