import path from 'node:path'
import { MODEL_DIRS } from '../config.js'
import type { CatalogEntry } from './catalog.js'

export const H3_INT4 = 'qwen3vl_32b_minimax_h3_int4.safetensors'
export const H3_INT8 = 'qwen3vl_32b_minimax_h3_int8_convrot.safetensors'

const folders = { diffusion: 'diffusion_models', text_encoder: 'text_encoders', vae: 'vae', lora: 'loras' }

function h3(
  entry: Pick<CatalogEntry, 'id' | 'name' | 'version' | 'description' | 'recommended'> & { kind: keyof typeof folders },
  fileId: string, repo: string, source: string, expectedSize: number, sha256: string
): CatalogEntry {
  const guideUrl = 'https://huggingface.co/' + repo
  return {
    ...entry, engine: 'tela', license: '详见模型卡', licenseUrl: guideUrl,
    vramHint: `文件 ${(expectedSize / 1e9).toFixed(2)} GB`,
    files: [{
      id: fileId, filename: path.basename(source), targetDir: path.join(MODEL_DIRS.tela, folders[entry.kind]),
      url: guideUrl + '/resolve/main/' + source, guideUrl, expectedSize, sha256
    }]
  }
}

export const TELA_ASSETS: CatalogEntry[] = [
  h3({
    id: 'tela-h3-hybrid', kind: 'diffusion', name: 'MiniMax-H3 INT8 混合底模', version: 'b25-49-int8', recommended: true,
    description: '用于单帧出图、首尾帧视频和参考编辑。低显存档需预留磁盘暂存空间。'
  }, 'h3-hybrid-file', 'smhfacct/Minimax-H3-fl2va-ref2va-hybrid-models',
  'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors', 20970379632,
  'a629cfea8d89a071b140c6e1935dc9a23e72de6badc18975a2bb9e6d1423d76d'),
  h3({
    id: 'tela-h3-encoder', kind: 'text_encoder', name: 'H3 · Qwen3-VL 32B INT4 编码器', version: 'int4', recommended: true,
    description: '使用 W4A8 量化，降低系统内存占用。'
  }, 'h3-encoder-file', 'sfumato-ai/MiniMax-H3-INT4', 'text_encoders/' + H3_INT4, 14725124160,
  '55aa13b2a012ca32f09f1c898e93f66344f3b897559068d11733dabff6ac0a6b'),
  h3({
    id: 'tela-h3-encoder-int8', kind: 'text_encoder', name: 'H3 · Qwen3-VL 32B INT8 编码器', version: 'int8', recommended: false,
    description: '需额外系统内存和暂存空间，内存紧张可改选 INT4。'
  }, 'h3-encoder-int8-file', 'Comfy-Org/MiniMax-H3', 'text_encoders/' + H3_INT8, 27141342152,
  'bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923'),
  h3({
    id: 'tela-h3-video-vae', kind: 'vae', name: 'H3 视频 VAE', version: 'fp16', recommended: false,
    description: '用于参考素材、首尾帧、续写、视频编辑和未使用 DWD 的画面解码。'
  }, 'h3-video-vae', 'Comfy-Org/MiniMax-H3', 'vae/minimax_h3_video_vae_fp16.safetensors', 5207808496,
  '7c1f131492e7eddacaac9069a61b81bdd39de5cc96561e677c5eab1cdce5e522'),
  h3({
    id: 'tela-h3-audio-vae', kind: 'vae', name: 'H3 音频 VAE', version: 'fp32', recommended: false,
    description: '用于生成新片声音。静音和剪辑保留原声音轨时可省略。'
  }, 'h3-audio-vae', 'Comfy-Org/MiniMax-H3', 'vae/minimax_h3_audio_vae_fp32.safetensors', 605254808,
  '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48'),
  h3({
    id: 'tela-h3-4step', kind: 'lora', name: 'pi-H3 1.5 四步加速 DWD', version: '1.5', recommended: true,
    description: '用于四步生成。无参考素材时可直接解码画面。'
  }, 'pih3-4step', 'Lakonik/pi-H3', 'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors', 2192176240,
  '107f17aa1b6e4e228f0fdfd7620090546c6b23fdc6a90d515a33dcfff7b7f3a6'),
  h3({
    id: 'tela-h3-2step', kind: 'lora', name: 'pi-H3 1.5 两步加速 DWD', version: '1.5', recommended: false,
    description: '用于两步预览。无参考素材时可直接解码画面。'
  }, 'pih3-2step', 'Lakonik/pi-H3', 'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors', 2192176240,
  '486ec7a69badeafadc12876c6a45321f83dcbfb55775dd4f222e04657a3a9a5c'),
  h3({
    id: 'tela-h3-edit', kind: 'lora', name: 'Pika H3 Flex 八步参考编辑', version: '8step-hd', recommended: false,
    description: '用于带参考素材的八步视频编辑，需搭配视频 VAE。'
  }, 'pika-8step', 'Pika-Labs/Pika-H3-Flex-Turbo-LoRA', 'pika_h3_flex_turbo_8step_hd_ref2va.safetensors', 3912311400,
  'dfe46d972408d1094053ff1f30c720bf16176ec334962009767ab0fff29e6de2')
]
