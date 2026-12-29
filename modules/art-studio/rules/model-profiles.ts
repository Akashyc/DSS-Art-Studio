import fs from 'node:fs'
import path from 'node:path'
import type { HardwareProfile } from './hardware.js'
import { getCatalogEntry, RECOMMENDED_PRESETS, type RecommendedPreset } from './catalog.js'
import { isMediaTool, KREA_NVFP4, nvfp4Issue } from './media-modes.js'
import type { GenerationRequest } from './validator.js'

type TierPreset = RecommendedPreset & { quickRank?: number }

// GB。按实测负载留出系统余量，用于推荐，不阻止手动选用或回放。INT8 + FP8、INT8 + W4A8 和 H3 INT4 始终保留。
const minRam = {
  'vram-8g':  { kreaFp8: 32, kreaBf16: 64, mossInt8: 48, mossBf16: Infinity, h3Int8: 64 },
  'vram-12g': { kreaFp8: 24, kreaBf16: 48, mossInt8: 32, mossBf16: Infinity, h3Int8: 64 },
  'vram-16g': { kreaFp8: 16, kreaBf16: 32, mossInt8: 24, mossBf16: 48, h3Int8: 64 },
  'vram-24g': { kreaFp8: 16, kreaBf16: 24, mossInt8: 24, mossBf16: 32, h3Int8: 48 }
}

export function presetsForProfile({ id, vramGb: gpu, ramGb: ram }: HardwareProfile): TierPreset[] {
  const min = minRam[id]
  const presets: TierPreset[] = []
  function add(base: RecommendedPreset, rank?: number, key = base.id, label = '', diffusion?: string, encoder?: string) {
    const next: TierPreset = { ...base, id: key, vramProfile: id, quickRank: rank }
    if (label) {
      next.name = base.engine === 'tela' ? base.name + ' · ' + label : base.name.split(' · ')[0] + ' · ' + label
      next.description = base.engine === 'tela' ? base.description.replace('32B INT4', '32B ' + label)
        : next.name + (base.engine === 'krea2' ? '，搭配 Wan 2.1 VAE。' : '，搭配 FLUX.2 VAE。')
    }
    next.requiredAssetIds = base.requiredAssetIds.map(assetId => {
      const kind = getCatalogEntry(assetId)!.kind
      if (diffusion && kind === 'diffusion') {
        next.diffusionFile = getCatalogEntry(diffusion)!.files[0].filename
        return diffusion
      }
      if (encoder && kind === 'text_encoder') {
        next.textEncoderFile = getCatalogEntry(encoder)!.files[0].filename
        return encoder
      }
      return assetId
    })
    presets.push(next)
  }
  for (const p of RECOMMENDED_PRESETS) {
    if (p.id === 'krea2-turbo-fp8-local') continue
    if (p.diffusionFile === KREA_NVFP4) {
      if (gpu === 8) add(p, 0)
    } else if (p.engine === 'krea2') {
      add(p, gpu < 16 ? 1 : 3)
      if (ram >= min.kreaFp8) {
        add(p, gpu < 16 ? 2 : gpu === 16 ? 1 : 2, 'krea2-fp8', 'FP8 + FP8', 'krea2-turbo-fp8')
      }
      if (ram >= min.kreaBf16) {
        add(p, gpu === 24 ? 1 : gpu === 16 ? 2 : 3, 'krea2-fp8-bf16', 'FP8 + BF16', 'krea2-turbo-fp8', 'krea2-qwen3vl-bf16')
      }
    } else if (p.engine === 'moss') {
      add(p, gpu < 16 ? 4 : 6)
      if (ram >= min.mossInt8) {
        add(p, gpu === 16 ? 4 : 5, 'moss-int8', 'INT8 + INT8', undefined, 'moss-qwen35-9b-int8')
      }
      if (ram >= min.mossBf16) {
        add(p, gpu === 24 ? 4 : 5, 'moss-bf16', 'BF16 + INT8', 'moss-sft-bf16', 'moss-qwen35-9b-int8')
      }
    } else {
      const four = p.defaultSteps === 4
      const high = ram >= min.h3Int8
      if (high) add(p, four ? 7 : undefined, p.id + '-int8', 'INT8', undefined, 'tela-h3-encoder-int8')
      add(p, four ? 8 : undefined, p.id, high ? 'INT4' : '')
    }
  }
  return presets.sort((a, b) => (a.quickRank ?? 9) - (b.quickRank ?? 9))
}

export function installationFor(presets: TierPreset[]) {
  const ids = new Set(presets.flatMap(p => p.requiredAssetIds))
  // 自动附加的权重由参考图、步数与音频参数触发，不在基础搭配内。
  for (const id of ['krea2-identity-edit-v2', 'krea2-style-lora', 'moss-4step-lora', 'moss-edit-lora', 'tela-h3-audio-vae']) ids.add(id)
  const list: { engines: string[]; models: string[]; common: string[] } = { engines: [], models: [], common: [] }
  for (const id of ids) {
    const { kind } = getCatalogEntry(id)!
    if (kind === 'engine') list.engines.push(id)
    else if (kind === 'text_encoder' || (kind === 'diffusion' && id !== 'tela-h3-hybrid')) list.models.push(id)
    else list.common.push(id)
  }
  return list
}

// 只比较随硬件变化的文件，公用件由对应引擎预检。实际加载前仍校验 NVFP4 摘要。
function localPair(preset: TierPreset) {
  return preset.requiredAssetIds.every(id => {
    const { kind, files } = getCatalogEntry(id)!
    if (kind !== 'diffusion' && kind !== 'text_encoder') return true
    return files.every(f => {
      const stat = fs.statSync(path.join(f.targetDir, f.filename), { throwIfNoEntry: false })
      return !!stat?.isFile() && stat.size > 0 && (!f.expectedSize || f.expectedSize === stat.size)
    })
  })
}

// 只为没有点名的模型优先选用已安装项。提交后锁定实际文件，重试和回放不随档位变化。
export function profileRequest(req: GenerationRequest, profile: HardwareProfile, available = localPair): GenerationRequest {
  if (isMediaTool(req.mode)) return req
  const options = presetsForProfile(profile).filter(p => p.engine === req.engine)
  const compatible = options.filter(p => {
    if (p.engine === 'tela') return p.defaultSteps === (req.mode === 'tela-video-edit' ? 8 : req.steps === 2 ? 2 : 4)
    return p.diffusionFile !== KREA_NVFP4 || (!req.accelerate8Gb && !req.diffusionFile &&
      !req.mmprojFile && !nvfp4Issue({ ...req, diffusionFile: KREA_NVFP4 }))
  })
  const preset = options.find(p => p.id === req.presetId) ?? compatible.find(p =>
    (!req.diffusionFile || p.diffusionFile === req.diffusionFile) &&
    (!req.textEncoderFile || p.textEncoderFile === req.textEncoderFile) && available(p)) ??
    compatible.find(p => p.diffusionFile !== KREA_NVFP4)
  if (!preset) return req
  const useDwd = req.engine === 'tela' && (!req.steps || req.steps === preset.defaultSteps) && !req.diffusionFile
  return {
    ...req,
    diffusionFile: req.diffusionFile || preset.diffusionFile,
    textEncoderFile: req.textEncoderFile || preset.textEncoderFile,
    vaeFile: req.vaeFile || preset.vaeFile,
    loras: req.loras ?? (useDwd ? preset.defaultLoras : undefined)
  }
}
