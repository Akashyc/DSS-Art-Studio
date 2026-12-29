import type { GenerationRequest } from '../../../rules/validator'
import type { HardwareProfile, PresetStatus } from '../types'

// 只选能独立出单张图片的搭配，避免误用视频编辑或预览权重。
const choices = ['krea2-turbo-fp8-8g', 'moss-sft-8g', 'krea2-turbo-fp8-local', 'tela-h3-pih3-4step']

export function quickPreset(presets: PresetStatus[]): PresetStatus | undefined {
  let closest: PresetStatus | undefined
  const ranked = presets.filter(p => p.quickRank !== undefined).sort((a, b) => a.quickRank! - b.quickRank!)
  for (const id of ranked.length ? ranked.map(p => p.id) : choices) {
    const preset = presets.find(p => p.id === id)
    if (preset?.ready) return preset
    if (preset && (!closest || preset.missingAssetIds.length < closest.missingAssetIds.length)) closest = preset
  }
  return closest
}

export function quickDrawing(preset: PresetStatus, hardware: HardwareProfile, prompt: string) {
  const { id, engine, diffusionFile, textEncoderFile, vaeFile, defaultSteps, defaultCfg, defaultLoras } = preset
  return {
    engine, mode: engine === 'tela' ? 'tela-image' : engine === 'moss' ? 'moss-txt2img' : 'krea2-txt2img',
    presetId: id, prompt: prompt.trim(), diffusionFile, textEncoderFile, vaeFile,
    width: engine === 'tela' ? hardware.tela.defaultImageWidth : hardware[engine].defaultWidth,
    height: engine === 'tela' ? hardware.tela.defaultImageHeight : hardware[engine].defaultHeight,
    steps: defaultSteps, cfg: defaultCfg, loras: defaultLoras ?? [], batchCount: 1
  } satisfies GenerationRequest
}
