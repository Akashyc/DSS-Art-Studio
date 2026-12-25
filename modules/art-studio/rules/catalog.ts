import path from 'node:path'
import { ENGINE_DIRS, MODEL_DIRS, type EngineId } from '../config.js'

export type AssetKind = 'engine' | 'diffusion' | 'text_encoder' | 'vae' | 'lora' | 'mmproj' | 'config' | 'upscaler'

export interface CatalogFile {
  id: string
  filename: string
  /** Target directory relative to PROJECT_ROOT (for display) and absolute path */
  targetDir: string
  /** Direct download URL (official) */
  url: string
  /** Optional human-readable download page (for manual download guide) */
  guideUrl: string
  /** Optional known byte size (used for verification if > 0) */
  expectedSize?: number
  /** Optional known SHA-256 (verified if present) */
  sha256?: string
  /** If true, downloaded ZIP will be extracted into targetDir */
  extractZip?: boolean
  /** For extracted ZIPs, marker executable/file inside targetDir to confirm installation */
  verifyRelativePath?: string
  note?: string
}

export interface CatalogEntry {
  id: string
  engine: EngineId
  kind: AssetKind
  name: string
  version: string
  license: string
  licenseUrl: string
  description: string
  vramHint: string
  /** Whether this asset is part of the recommended stack for 8GB */
  recommended: boolean
  /** Files belonging to this asset entry */
  files: CatalogFile[]
}

export interface RecommendedPreset {
  id: string
  engine: EngineId
  name: string
  description: string
  vramProfile: string
  diffusionFile: string
  textEncoderFile?: string
  vaeFile?: string
  mmprojFile?: string
  defaultLoras?: Array<{ file: string; strength: number }>
  defaultSteps: number
  defaultCfg: number
  requiredAssetIds: string[]
}

const krea2ModelDir = (sub: string) => path.join(MODEL_DIRS.krea2, sub)
const mossModelDir = (sub: string) => path.join(MODEL_DIRS.moss, sub)
const telaModelDir = (sub: string) => path.join(MODEL_DIRS.tela, sub)

export const ASSET_CATALOG: CatalogEntry[] = [
  // ===================== ENGINES =====================
  {
    id: 'engine-tela',
    engine: 'tela',
    kind: 'engine',
    name: 'Tela 推理引擎 (Windows x64 CUDA 13.4 + FFmpeg)',
    version: '0.5.26',
    license: 'Business Source License 1.1',
    licenseUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/LICENSE',
    description: 'MiniMax-H3 单帧生图、视频生成与 RelayVSR 超分独立引擎，含 ffmpeg / ffprobe。',
    vramHint: 'NVIDIA RTX 8 GB 起',
    recommended: true,
    files: [
      {
        id: 'tela-bin',
        filename: 'tela-windows-x86_64-cu134.zip',
        targetDir: ENGINE_DIRS.tela,
        url: 'https://github.com/sfumato-ai/tela/releases/download/v0.5.26/tela-windows-x86_64-cu134.zip',
        guideUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
        extractZip: true,
        verifyRelativePath: 'tela.exe',
        note: '解压后需包含 tela.exe 及配套 DLL；也可从本地 Tela 发布包直接导入。'
      }
    ]
  },
  {
    id: 'engine-sd-cpp',
    engine: 'krea2',
    kind: 'engine',
    name: 'stable-diffusion.cpp 引擎 (Windows x64 CUDA 12)',
    version: 'master-1300-43c763e',
    license: 'MIT',
    licenseUrl: 'https://github.com/leejet/stable-diffusion.cpp/blob/master-1300-43c763e/LICENSE',
    description: 'Krea2 专用原生推理引擎（sd-cli.exe），支持 INT8 ConvRot、权重内存分担与多 LoRA。',
    vramHint: 'NVIDIA RTX 8 GB 起（自动内存分担）',
    recommended: true,
    files: [
      {
        id: 'sd-cpp-bin',
        filename: 'sd-master-43c763e-bin-win-cuda12-x64.zip',
        targetDir: ENGINE_DIRS.krea2,
        url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1300-43c763e/sd-master-43c763e-bin-win-cuda12-x64.zip',
        guideUrl: 'https://github.com/leejet/stable-diffusion.cpp/releases/tag/master-1300-43c763e',
        expectedSize: 450326547,
        extractZip: true,
        verifyRelativePath: 'sd-cli.exe',
        note: '主程序包（含 sd-cli.exe、ggml-cuda.dll）。'
      },
      {
        id: 'sd-cpp-cudart12',
        filename: 'cudart-sd-bin-win-cu12-x64.zip',
        targetDir: ENGINE_DIRS.krea2,
        url: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1300-43c763e/cudart-sd-bin-win-cu12-x64.zip',
        guideUrl: 'https://github.com/leejet/stable-diffusion.cpp/releases/tag/master-1300-43c763e',
        expectedSize: 563452046,
        extractZip: true,
        verifyRelativePath: 'cudart64_12.dll',
        note: 'CUDA 12 运行库（cudart64_12.dll / cublas64_12.dll），必须解压到与 sd-cli.exe 同一目录，否则 sd-cli.exe 会因缺少 DLL 闪退。'
      }
    ]
  },
  {
    id: 'engine-moss-infer',
    engine: 'moss',
    kind: 'engine',
    name: 'MossInfer 推理引擎 (Windows x64 CUDA 13)',
    version: '2.4.0',
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/AIGCPP/mossimage.cpp/blob/v2.4.0/LICENSE',
    description: 'MOSS-Image 独立推理引擎（moss-infer.exe），内置 CUDA 13 运行库，开箱即用，支持文生图、图生图、蒙版局部重绘与多图参考编辑。',
    vramHint: 'NVIDIA RTX 8 GB 起（分批送入显存）',
    recommended: true,
    files: [
      {
        id: 'moss-infer-bin',
        filename: 'mossinfer-2.4.0-windows-cu13-x86_64.zip',
        targetDir: ENGINE_DIRS.moss,
        url: 'https://github.com/AIGCPP/mossimage.cpp/releases/download/v2.4.0/mossinfer-2.4.0-windows-cu13-x86_64.zip',
        guideUrl: 'https://github.com/AIGCPP/mossimage.cpp/releases/tag/v2.4.0',
        expectedSize: 371344189,
        extractZip: true,
        verifyRelativePath: 'moss-infer.exe',
        note: 'RTX 50 系 / CUDA 13 驱动选 mossinfer-2.4.0-windows-cu13-x86_64.zip（自带完整 CUDA 运行库，无需系统安装 CUDA）；旧版 CUDA 12 驱动可选 mossinfer-2.4.0-windows-cu12-x86_64.zip。解压到下方目录确保包含 moss-infer.exe。'
      }
    ]
  },

  // ===================== KREA2 MODELS =====================
  {
    id: 'krea2-turbo-int8',
    engine: 'krea2',
    kind: 'diffusion',
    name: 'Krea2 Turbo INT8 底模',
    version: 'int8-convrot',
    license: 'Krea-2 License',
    licenseUrl: 'https://huggingface.co/Comfy-Org/Krea-2',
    description: '8 步极速出图底模，适合原画、立绘与快速出稿。',
    vramHint: '13.5 GB 文件 · 8 GB 显存需内存分担',
    recommended: true,
    files: [
      {
        id: 'krea2-turbo-safetensors',
        filename: 'krea2_turbo_int8_convrot.safetensors',
        targetDir: krea2ModelDir('diffusion_models'),
        url: 'https://huggingface.co/Comfy-Org/Krea-2/resolve/main/diffusion_models/krea2_turbo_int8_convrot.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/Krea-2/tree/main/diffusion_models'
      }
    ]
  },
  {
    id: 'krea2-qwen3vl-q4km',
    engine: 'krea2',
    kind: 'text_encoder',
    name: 'Qwen3-VL 4B Q4_K_M 编码器（上游模板推荐）',
    version: 'Q4_K_M',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF',
    description: 'stable-diffusion.cpp 官方 Krea2 模板推荐的 4-bit 文本编码器，8 GB 显存更省内存。',
    vramHint: '约 2.5 GB',
    recommended: true,
    files: [
      {
        id: 'qwen3vl-4b-q4km-gguf',
        filename: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
        targetDir: krea2ModelDir('text_encoders'),
        url: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/Qwen3VL-4B-Instruct-Q4_K_M.gguf',
        guideUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/tree/main'
      }
    ]
  },
  {
    id: 'krea2-qwen3vl-fp8',
    engine: 'krea2',
    kind: 'text_encoder',
    name: 'Qwen3-VL 4B FP8 编码器（参考图首选 · 无色块）',
    version: 'fp8-scaled',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/Krea-2',
    description: '内置完整原生视觉权重的 FP8 编码器，Krea2 参考图模式会自动优先使用它，彻底避免 GGUF + Q8 mmproj 的黑块伪影。',
    vramHint: '5.24 GB',
    recommended: true,
    files: [
      {
        id: 'qwen3vl-4b-fp8-safetensors',
        filename: 'qwen3vl_4b_fp8_scaled.safetensors',
        targetDir: krea2ModelDir('text_encoders'),
        url: 'https://huggingface.co/Comfy-Org/Krea-2/resolve/main/text_encoders/qwen3vl_4b_fp8_scaled.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/Krea-2/tree/main/text_encoders'
      }
    ]
  },
  {
    id: 'krea2-qwen3vl-mmproj',
    engine: 'krea2',
    kind: 'mmproj',
    name: 'Qwen3-VL 4B 视觉投影 (mmproj Q8_0 · 备选)',
    version: 'Q8_0',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF',
    description: '仅作极低内存备选：实测在 sd-cli 的 Krea2 参考图模式下易出现 16×16 黑块噪点，推荐优先使用上方 FP8 编码器。',
    vramHint: '约 450 MB',
    recommended: false,
    files: [
      {
        id: 'qwen3vl-4b-mmproj-q8',
        filename: 'mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf',
        targetDir: krea2ModelDir('mmproj'),
        url: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/resolve/main/mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf',
        guideUrl: 'https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF/tree/main'
      }
    ]
  },
  {
    id: 'krea2-wan21-vae',
    engine: 'krea2',
    kind: 'vae',
    name: 'Wan 2.1 VAE（上游模板推荐）',
    version: 'wan-2.1',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged',
    description: 'stable-diffusion.cpp 官方 Krea2 模板推荐的 VAE。',
    vramHint: '254 MB',
    recommended: true,
    files: [
      {
        id: 'wan-2.1-vae',
        filename: 'wan_2.1_vae.safetensors',
        targetDir: krea2ModelDir('vae'),
        url: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/resolve/main/split_files/vae/wan_2.1_vae.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/Wan_2.1_ComfyUI_repackaged/tree/main/split_files/vae'
      }
    ]
  },
  {
    id: 'krea2-qwen-image-vae',
    engine: 'krea2',
    kind: 'vae',
    name: 'Qwen Image VAE（备选/本地已备）',
    version: 'qwen-image',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/Krea-2',
    description: 'ComfyUI Krea2 工作流配套 VAE，可在自由搭配模式选用。',
    vramHint: '254 MB',
    recommended: false,
    files: [
      {
        id: 'qwen-image-vae',
        filename: 'qwen_image_vae.safetensors',
        targetDir: krea2ModelDir('vae'),
        url: 'https://huggingface.co/Comfy-Org/Krea-2/resolve/main/vae/qwen_image_vae.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/Krea-2/tree/main/vae'
      }
    ]
  },
  {
    id: 'krea2-style-lora',
    engine: 'krea2',
    kind: 'lora',
    name: 'Krea2 画风参考 LoRA',
    version: 'turbo-style-ref',
    license: 'Community',
    licenseUrl: 'https://huggingface.co/ostris/krea2_turbo_style_reference',
    description: '支持单图或双图画风参考，在 Krea2 Turbo 上控制画面笔触与色调。',
    vramHint: '457 MB',
    recommended: true,
    files: [
      {
        id: 'krea2-style-ref-lora',
        filename: 'krea2_style_reference.safetensors',
        targetDir: krea2ModelDir('loras'),
        url: 'https://huggingface.co/ostris/krea2_turbo_style_reference/resolve/main/krea2_style_reference.safetensors',
        guideUrl: 'https://huggingface.co/ostris/krea2_turbo_style_reference/tree/main'
      }
    ]
  },

  // ===================== MOSS MODELS =====================
  {
    id: 'moss-sft-int8',
    engine: 'moss',
    kind: 'diffusion',
    name: 'MOSS-Image SFT INT8 底模',
    version: 'sft-int8',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image',
    description: 'MOSS-Image 主底模，兼顾文生图、图生图与精细局部重绘。',
    vramHint: '5.41 GB',
    recommended: true,
    files: [
      {
        id: 'moss-sft-int8-file',
        filename: 'moss_image_sft_int8_convrot.safetensors',
        targetDir: mossModelDir('diffusion_models'),
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/split_files/diffusion_models/moss_image_sft_int8_convrot.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image/tree/main'
      }
    ]
  },
  {
    id: 'moss-qwen35-9b-w4a8',
    engine: 'moss',
    kind: 'text_encoder',
    name: 'Qwen3.5 9B W4A8 GPTQ 文本编码器',
    version: 'w4a8-gptq',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image',
    description: 'MOSS-Image 专用 9B 量化文本编码器，8 GB 显存可分批送入。',
    vramHint: '7.34 GB',
    recommended: true,
    files: [
      {
        id: 'moss-qwen35-file',
        filename: 'qwen3.5_9b_w4a8_gptq.safetensors',
        targetDir: mossModelDir('text_encoders'),
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/split_files/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image/tree/main'
      }
    ]
  },
  {
    id: 'moss-flux2-vae',
    engine: 'moss',
    kind: 'vae',
    name: 'FLUX.2 VAE',
    version: 'flux2',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image',
    description: 'MOSS-Image 配套完整 VAE 解码器。',
    vramHint: '336 MB',
    recommended: true,
    files: [
      {
        id: 'moss-flux2-vae-file',
        filename: 'flux2-vae.safetensors',
        targetDir: mossModelDir('vae'),
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/split_files/vae/flux2-vae.safetensors',
        guideUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image/tree/main'
      }
    ]
  },
  {
    id: 'moss-edit-lora',
    engine: 'moss',
    kind: 'lora',
    name: 'MOSS-Image 编辑适配器 LoRA',
    version: 'rank-64-bf16',
    license: 'Community',
    licenseUrl: 'https://huggingface.co/chinoll/Moss-Image-Edit',
    description: '用于多图参考编辑（1–4 张参考图）与指令改图。',
    vramHint: '297 MB',
    recommended: true,
    files: [
      {
        id: 'moss-edit-lora-file',
        filename: 'moss_image_edit_lora_rank_64_bf16.safetensors',
        targetDir: mossModelDir('loras'),
        url: 'https://huggingface.co/chinoll/Moss-Image-Edit/resolve/main/adapter_model.safetensors',
        guideUrl: 'https://huggingface.co/chinoll/Moss-Image-Edit/tree/main',
        note: '上游原文件名为 adapter_model.safetensors，下载或手动放入时请命名为 moss_image_edit_lora_rank_64_bf16.safetensors。'
      }
    ]
  },
  {
    id: 'moss-4step-lora',
    engine: 'moss',
    kind: 'lora',
    name: 'MOSS 4 步加速 LoRA (Kijai)',
    version: 'v2-600-rank72',
    license: 'Community',
    licenseUrl: 'https://huggingface.co/Kijai/MOSS-image_experimental',
    description: '少步加速 LoRA，加速出图；与编辑 LoRA 叠加使用时建议先小图验证。',
    vramHint: '327 MB',
    recommended: false,
    files: [
      {
        id: 'moss-4step-lora-file',
        filename: 'moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors',
        targetDir: mossModelDir('loras'),
        url: 'https://huggingface.co/Kijai/MOSS-image_experimental/resolve/main/loras/moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors',
        guideUrl: 'https://huggingface.co/Kijai/MOSS-image_experimental/tree/main/loras'
      }
    ]
  },
  {
    id: 'moss-tokenizer-config',
    engine: 'moss',
    kind: 'config',
    name: 'MOSS 运行配置与分词器（完整 Bundle 结构）',
    version: 'moss-image-sft-config',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT',
    description: 'MossInfer 加载单文件底模、文本编码器和 VAE 必需的结构配置、采样器配置与 Qwen3.5 分词器（约 20 MB）。',
    vramHint: '约 20 MB',
    recommended: true,
    files: [
      {
        id: 'moss-model-index',
        filename: 'model_index.json',
        targetDir: mossModelDir('config'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/model_index.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main'
      },
      {
        id: 'moss-scheduler-cfg',
        filename: 'scheduler_config.json',
        targetDir: path.join(mossModelDir('config'), 'scheduler'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/scheduler/scheduler_config.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/scheduler'
      },
      {
        id: 'moss-transformer-cfg',
        filename: 'config.json',
        targetDir: path.join(mossModelDir('config'), 'transformer'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/transformer/config.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/transformer'
      },
      {
        id: 'moss-te-cfg',
        filename: 'config.json',
        targetDir: path.join(mossModelDir('config'), 'text_encoder'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/text_encoder/config.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/text_encoder'
      },
      {
        id: 'moss-vae-cfg',
        filename: 'config.json',
        targetDir: path.join(mossModelDir('config'), 'vae'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/vae/config.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/vae'
      },
      {
        id: 'moss-tokenizer-json',
        filename: 'tokenizer.json',
        targetDir: path.join(mossModelDir('config'), 'tokenizer'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/tokenizer/tokenizer.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/tokenizer'
      },
      {
        id: 'moss-tokenizer-config-json',
        filename: 'tokenizer_config.json',
        targetDir: path.join(mossModelDir('config'), 'tokenizer'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/tokenizer/tokenizer_config.json',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/tokenizer'
      },
      {
        id: 'moss-chat-template',
        filename: 'chat_template.jinja',
        targetDir: path.join(mossModelDir('config'), 'tokenizer'),
        url: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/resolve/main/tokenizer/chat_template.jinja',
        guideUrl: 'https://huggingface.co/OpenMOSS-Team/MOSS-Image-SFT/tree/main/tokenizer'
      }
    ]
  },

  // ===================== TELA / H3 MODELS =====================
  {
    id: 'tela-h3-hybrid',
    engine: 'tela',
    kind: 'diffusion',
    name: 'MiniMax-H3 INT8 混合底模',
    version: 'b25-49-int8',
    license: 'MiniMax-H3 License',
    licenseUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
    description: '同时支持单帧出图（--frames 1）与文生/图生/首尾帧视频生成的混合底模。',
    vramHint: '20.97 GB · 8 GB 显存需磁盘暂存',
    recommended: true,
    files: [
      {
        id: 'h3-hybrid-file',
        filename: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
        targetDir: telaModelDir('diffusion_models'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/diffusion_models/minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md#model-directory--weights',
        note: '本地 Sources 发布包已包含此文件。'
      }
    ]
  },
  {
    id: 'tela-h3-encoder',
    engine: 'tela',
    kind: 'text_encoder',
    name: 'Qwen3-VL 32B MiniMax-H3 INT4 编码器',
    version: 'int4',
    license: 'Apache-2.0',
    licenseUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
    description: 'H3 专用多模态文本编码器（INT4 量化，适配 8 GB 显存与常规内存）。',
    vramHint: '14.73 GB',
    recommended: true,
    files: [
      {
        id: 'h3-encoder-file',
        filename: 'qwen3vl_32b_minimax_h3_int4.safetensors',
        targetDir: telaModelDir('text_encoders'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md#model-directory--weights'
      }
    ]
  },
  {
    id: 'tela-h3-vaes',
    engine: 'tela',
    kind: 'vae',
    name: 'MiniMax-H3 音视频 VAE 与预览解码器',
    version: 'fp16-fp32-taeh3',
    license: 'MiniMax-H3 License',
    licenseUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
    description: '包含 H3 视频 VAE、音频 VAE 以及轻量实时预览解码器 TAEH3。',
    vramHint: '共 5.82 GB',
    recommended: true,
    files: [
      {
        id: 'h3-video-vae',
        filename: 'minimax_h3_video_vae_fp16.safetensors',
        targetDir: telaModelDir('vae'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/vae/minimax_h3_video_vae_fp16.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md#model-directory--weights'
      },
      {
        id: 'h3-audio-vae',
        filename: 'minimax_h3_audio_vae_fp32.safetensors',
        targetDir: telaModelDir('vae'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/vae/minimax_h3_audio_vae_fp32.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md#model-directory--weights'
      },
      {
        id: 'h3-taeh3-approx',
        filename: 'taeh3_decoder_int8.safetensors',
        targetDir: telaModelDir('vae_approx'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/vae_approx/taeh3_decoder_int8.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md#model-directory--weights'
      }
    ]
  },
  {
    id: 'tela-h3-loras',
    engine: 'tela',
    kind: 'lora',
    name: 'H3 加速适配器套装 (pi-H3 1.5 2/4步 + Ref2VA 8步)',
    version: 'pih3-1.5',
    license: 'MiniMax-H3 / pi-H3 License',
    licenseUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
    description: 'pi-H3 2 步/4 步极速出片适配器，以及 Pika Ref2VA 8 步高清参考 LoRA。',
    vramHint: '共 8.30 GB',
    recommended: true,
    files: [
      {
        id: 'pih3-2step',
        filename: 'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors',
        targetDir: telaModelDir('loras'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/loras/pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md'
      },
      {
        id: 'pih3-4step',
        filename: 'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors',
        targetDir: telaModelDir('loras'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/loras/pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md'
      },
      {
        id: 'pika-8step',
        filename: 'pika_h3_flex_turbo_8step_hd_ref2va.safetensors',
        targetDir: telaModelDir('loras'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/loras/pika_h3_flex_turbo_8step_hd_ref2va.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/docs/cli.md'
      }
    ]
  },
  {
    id: 'tela-relayvsr-x2',
    engine: 'tela',
    kind: 'upscaler',
    name: 'RelayVSR 2x 高清超分辨率组件',
    version: 'x2-lightx2v-int8',
    license: 'RelayVSR License',
    licenseUrl: 'https://github.com/sfumato-ai/tela/releases/tag/v0.5.26',
    description: '对已有图片或视频直接进行 2 倍高清放大，无需重新生成镜头。',
    vramHint: '共 5.29 GB',
    recommended: true,
    files: [
      {
        id: 'relayvsr-model',
        filename: 'relayvsr_x2_lightx2v_int8_convrot.safetensors',
        targetDir: telaModelDir('diffusion_models'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/README.md#native-2d3d-upscaling---upscaler--relayvsr--seedvr2'
      },
      {
        id: 'relayvsr-vae',
        filename: 'relayvsr_flash_vae_x2_fp32.safetensors',
        targetDir: telaModelDir('vae'),
        url: 'https://huggingface.co/sfumato-ai/minimax-h3/resolve/main/vae/relayvsr_flash_vae_x2_fp32.safetensors',
        guideUrl: 'https://github.com/sfumato-ai/tela/blob/v0.5.26/README.md#native-2d3d-upscaling---upscaler--relayvsr--seedvr2'
      }
    ]
  }
]

export const RECOMMENDED_PRESETS: RecommendedPreset[] = [
  {
    id: 'krea2-turbo-upstream-8g',
    engine: 'krea2',
    name: 'Krea2 Turbo 8步 · 上游推荐搭配 (8G)',
    description: 'Krea2 Turbo INT8 + Qwen3-VL Q4_K_M + Wan 2.1 VAE，最省内存、出图快。',
    vramProfile: 'vram-8g',
    diffusionFile: 'krea2_turbo_int8_convrot.safetensors',
    textEncoderFile: 'Qwen3VL-4B-Instruct-Q4_K_M.gguf',
    vaeFile: 'wan_2.1_vae.safetensors',
    defaultSteps: 8,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-sd-cpp', 'krea2-turbo-int8', 'krea2-qwen3vl-q4km', 'krea2-wan21-vae']
  },
  {
    id: 'krea2-turbo-fp8-local',
    engine: 'krea2',
    name: 'Krea2 Turbo 8步 · 本地 FP8 搭配',
    description: 'Krea2 Turbo INT8 + Qwen3-VL FP8 + Qwen Image VAE（直接复用本地已备权重）。',
    vramProfile: 'vram-8g',
    diffusionFile: 'krea2_turbo_int8_convrot.safetensors',
    textEncoderFile: 'qwen3vl_4b_fp8_scaled.safetensors',
    vaeFile: 'qwen_image_vae.safetensors',
    defaultSteps: 8,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-sd-cpp', 'krea2-turbo-int8', 'krea2-qwen3vl-fp8', 'krea2-qwen-image-vae']
  },
  {
    id: 'moss-sft-8g',
    engine: 'moss',
    name: 'MOSS-Image SFT 标准编辑搭配 (8G)',
    description: 'MOSS SFT INT8 + Qwen3.5 9B W4A8 + FLUX.2 VAE，适合精准改图、蒙版重绘与多图参考。',
    vramProfile: 'vram-8g',
    diffusionFile: 'moss_image_sft_int8_convrot.safetensors',
    textEncoderFile: 'qwen3.5_9b_w4a8_gptq.safetensors',
    vaeFile: 'flux2-vae.safetensors',
    defaultSteps: 20,
    defaultCfg: 4.0,
    requiredAssetIds: ['engine-moss-infer', 'moss-sft-int8', 'moss-qwen35-9b-w4a8', 'moss-flux2-vae', 'moss-tokenizer-config']
  },
  {
    id: 'tela-h3-pih3-4step',
    engine: 'tela',
    name: 'Tela H3 · pi-H3 1.5 四步推荐搭配 (8G)',
    description: 'H3 INT8 混合底模 + Qwen3-VL 32B INT4 + pi-H3 4 步加速，单帧生图与 3 秒短片均衡档。',
    vramProfile: 'vram-8g',
    diffusionFile: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    textEncoderFile: 'qwen3vl_32b_minimax_h3_int4.safetensors',
    vaeFile: 'minimax_h3_video_vae_fp16.safetensors',
    defaultLoras: [{ file: 'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors', strength: 1.0 }],
    defaultSteps: 4,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-tela', 'tela-h3-hybrid', 'tela-h3-encoder', 'tela-h3-vaes', 'tela-h3-loras']
  },
  {
    id: 'tela-h3-pih3-2step',
    engine: 'tela',
    name: 'Tela H3 · pi-H3 1.5 两步极速预览 (8G)',
    description: '用 2 步适配器快速验证构图和动作走向，满意后再换 4 步或直接超分。',
    vramProfile: 'vram-8g',
    diffusionFile: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    textEncoderFile: 'qwen3vl_32b_minimax_h3_int4.safetensors',
    vaeFile: 'minimax_h3_video_vae_fp16.safetensors',
    defaultLoras: [{ file: 'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors', strength: 1.0 }],
    defaultSteps: 2,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-tela', 'tela-h3-hybrid', 'tela-h3-encoder', 'tela-h3-vaes', 'tela-h3-loras']
  }
]

export function getCatalogEntry(id: string): CatalogEntry | undefined {
  return ASSET_CATALOG.find((e) => e.id === id)
}

export interface FriendlyModelMeta {
  displayName: string
  category: string
  description: string
}

export const FRIENDLY_LORA_META: Record<string, FriendlyModelMeta> = {
  // Tela / H3
  'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors': {
    displayName: '[加速] pi-H3 1.5 两步极速预览',
    category: '加速',
    description: '2 步快速验证构图和动态趋势，出图最快（建议步数填 2）。'
  },
  'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors': {
    displayName: '[加速] pi-H3 1.5 四步均衡版（推荐）',
    category: '加速',
    description: '4 步兼顾画面精致度与速度，单帧生图和 3 秒短片首选（建议步数填 4）。'
  },
  'pika_h3_flex_turbo_8step_hd_ref2va.safetensors': {
    displayName: '[高清参考] Pika Ref2VA 八步高清',
    category: '参考',
    description: '8 步高清多参考融合适配器，适合精细人物/物体参考（建议步数填 8）。'
  },
  // MOSS
  'moss_image_edit_lora_rank_64_bf16.safetensors': {
    displayName: '[编辑] MOSS 参考图与指令编辑适配器',
    category: '编辑',
    description: '多图参考编辑（1–4 张）和按指令精准改图必需，推荐强度 1.0。'
  },
  'moss_image_sft_4_steps_lora_v2_600_avg_rank_72_bf16.safetensors': {
    displayName: '[加速] MOSS 四步极速出图 LoRA',
    category: '加速',
    description: '把 MOSS 采样压缩到 4 步快速出图（建议步数填 4、CFG 填 1.0）。'
  },
  // Krea2
  'BArtstyle-KREA2-V2-1024.safetensors': {
    displayName: '[画风] BArtstyle 精致二次元插画风',
    category: '画风',
    description: '色彩通透、线条细腻的二次元插画画风增强，推荐强度 0.6–0.9。'
  },
  'Krea2_Lumen.safetensors': {
    displayName: '[画风] Lumen 柔光通透光影增强',
    category: '画风',
    description: '强化通透柔光、氛围层次与立体光影质感，推荐强度 0.5–0.8。'
  },
  'krea2_retroanime.safetensors': {
    displayName: '[画风] 复古赛璐璐动画风',
    category: '画风',
    description: '90 年代手绘赛璐璐动画质感与复古胶片色调，推荐强度 0.6–1.0。'
  },
  'krea2_vintagetarot.safetensors': {
    displayName: '[画风] 复古塔罗牌插画风',
    category: '画风',
    description: '古典版画纹样与塔罗牌装饰风格，推荐强度 0.6–1.0。'
  },
  'krea2_style_reference.safetensors': {
    displayName: '[参考] Krea2 画风参考适配器',
    category: '参考',
    description: '搭配参考图使用，用于提取单张或双张参考图的笔触与色调。'
  },
  'age_slider_krea2.safetensors': {
    displayName: '[微调] 人物年龄滑块（正值成熟 / 负值减龄）',
    category: '微调',
    description: '细调画面人物的年龄感，正值更成熟、负值更年轻（建议 -1.0 ~ 1.0）。'
  },
  'dry_meter_krea2.safetensors': {
    displayName: '[微调] 画面质感干湿滑块',
    category: '微调',
    description: '调节皮肤/画面光泽与湿润感（建议 -1.0 ~ 1.0）。'
  },
  'krea2_lineart_edit_v1.safetensors': {
    displayName: '[控制] 精细线稿重绘控制',
    category: '控制',
    description: '按精细线稿约束构图进行上色或重绘（需配合参考图使用）。'
  },
  'krea2_lineart_coarse_edit_v1.safetensors': {
    displayName: '[控制] 粗线稿构图控制',
    category: '控制',
    description: '按粗略草图/线稿引导大形构图，保留更高自由度。'
  },
  'depth-control-lora.safetensors': {
    displayName: '[控制] 深度图空间控制',
    category: '控制',
    description: '按深度图控制前后景空间纵深关系。'
  },
  'DWPoseKrea2Astro_epoch_15.safetensors': {
    displayName: '[控制] DWPose 人物姿势控制',
    category: '控制',
    description: '按 DWPose 骨架图控制人物肢体动作。'
  },
  'krea2_turbo_openpose_controlnet.safetensors': {
    displayName: '[控制] OpenPose 人物姿势控制',
    category: '控制',
    description: '按 OpenPose 姿态图引导人物站姿与手势。'
  },
  // Krea2 画风（从 Downloads 整合）
  'Krea2Rella_c1-st8000.safetensors': {
    displayName: '[画风] Rella 唯美通透二次元画风',
    category: '画风',
    description: '极高光影通透感与精致日系插画笔触，推荐强度 0.6–0.9。'
  },
  'wlop_c1-st4000.safetensors': {
    displayName: '[画风] WLOP 鬼刀厚涂光影画风',
    category: '画风',
    description: '强烈体积光、厚涂笔触与史诗氛围感，推荐强度 0.6–0.9。'
  },
  'light_c1-st2000.safetensors': {
    displayName: '[画风] Light 氛围光影增强',
    category: '画风',
    description: '强化逆光、柔光与电影级光影层次，推荐强度 0.5–0.8。'
  },
  'KREA_MIDJ_1.safetensors': {
    displayName: '[画风] Midjourney 电影美学画风',
    category: '画风',
    description: '浓郁电影构图、高级色彩与质感细节，推荐强度 0.6–0.9。'
  },
  'si_(wooupp)_000001000.safetensors': {
    displayName: '[画风] wooupp 日系插画画风',
    category: '画风',
    description: '清透柔和的日系二次元插画风格，推荐强度 0.6–0.9。'
  },
  'z3zz4-k2-4_c1-st5000.safetensors': {
    displayName: '[画风] z3zz4 二次元插画画风',
    category: '画风',
    description: '风格鲜明的二次元插画线条与色彩表现，推荐强度 0.6–0.9。'
  },
  'HermitST_AIGirls_SixCast_Krea2_v1.0.safetensors': {
    displayName: '[角色·AI娘] AI 娘六人组角色合集',
    category: '角色 · AI娘',
    description: 'AI 娘角色专属 LoRA，建议搭配对应角色触发词使用。'
  },
  'deepseek_whale_girl_moss_image_base_epoch10.safetensors': {
    displayName: '[角色·AI娘] DeepSeek 鲸娘（MOSS）',
    category: '角色 · AI娘',
    description: 'DeepSeek 鲸娘 MOSS 底模专属角色 LoRA。'
  }
}

export interface CuratedOnlineLora {
  id: string
  engine: EngineId
  name: string
  category: string
  repo: string
  filename: string
  targetSubdir: string
  url: string
  guideUrl: string
  triggerWords?: string[]
  description: string
  recommendedStrength: number
}

export const CURATED_ONLINE_LORAS: CuratedOnlineLora[] = [
  {
    id: 'online-krea2-cel-daytime',
    engine: 'krea2',
    name: 'Cel Shaded Daytime Anime（日系清爽赛璐璐）',
    category: '画风',
    repo: 'ilkerzgi/krea-2-cel-shaded-daytime-anime-lora',
    filename: 'krea-2-cel-shaded-daytime-anime-lora.safetensors',
    targetSubdir: '画风',
    url: 'https://huggingface.co/ilkerzgi/krea-2-cel-shaded-daytime-anime-lora/resolve/main/krea-2-cel-shaded-daytime-anime-lora.safetensors',
    guideUrl: 'https://huggingface.co/ilkerzgi/krea-2-cel-shaded-daytime-anime-lora',
    triggerWords: ['cel shaded daytime anime style'],
    description: '明快干净的日系白天赛璐璐动画画风，线条利落、色彩清透。',
    recommendedStrength: 1.0
  },
  {
    id: 'online-krea2-misty-cinematic',
    engine: 'krea2',
    name: 'Misty Anime Cinematic（雾气电影感动画）',
    category: '画风',
    repo: 'ilkerzgi/krea-2-misty-anime-cinematic-lora',
    filename: 'krea-2-misty-anime-cinematic-lora.safetensors',
    targetSubdir: '画风',
    url: 'https://huggingface.co/ilkerzgi/krea-2-misty-anime-cinematic-lora/resolve/main/krea-2-misty-anime-cinematic-lora.safetensors',
    guideUrl: 'https://huggingface.co/ilkerzgi/krea-2-misty-anime-cinematic-lora',
    triggerWords: ['misty anime cinematic style'],
    description: '带有朦胧薄雾与新海诚式氛围光感的唯美电影动画风。',
    recommendedStrength: 1.0
  },
  {
    id: 'online-krea2-neon-midnight',
    engine: 'krea2',
    name: 'Neon Midnight Anime（赛博霓虹午夜动画）',
    category: '画风',
    repo: 'ilkerzgi/krea-2-neon-midnight-anime-lora',
    filename: 'krea-2-neon-midnight-anime-lora.safetensors',
    targetSubdir: '画风',
    url: 'https://huggingface.co/ilkerzgi/krea-2-neon-midnight-anime-lora/resolve/main/krea-2-neon-midnight-anime-lora.safetensors',
    guideUrl: 'https://huggingface.co/ilkerzgi/krea-2-neon-midnight-anime-lora',
    triggerWords: ['neon midnight anime style'],
    description: '深邃夜色与霓虹辉光交织的赛博机能动画风，极配机能风角色。',
    recommendedStrength: 1.0
  },
  {
    id: 'online-krea2-muted-everyday',
    engine: 'krea2',
    name: 'Muted Anime Everyday（淡彩日常动画风）',
    category: '画风',
    repo: 'ilkerzgi/krea-2-muted-anime-everyday-lora',
    filename: 'krea-2-muted-anime-everyday-lora.safetensors',
    targetSubdir: '画风',
    url: 'https://huggingface.co/ilkerzgi/krea-2-muted-anime-everyday-lora/resolve/main/krea-2-muted-anime-everyday-lora.safetensors',
    guideUrl: 'https://huggingface.co/ilkerzgi/krea-2-muted-anime-everyday-lora',
    triggerWords: ['muted anime everyday style'],
    description: '低饱和温柔日常系日漫质感，适合治愈系生活场景。',
    recommendedStrength: 1.0
  },
  {
    id: 'online-krea2-hanfu',
    engine: 'krea2',
    name: 'DreamWeave Hanfu（国风汉服二次元）',
    category: '画风',
    repo: 'WarmBloodAban/Krea2-Anime-Style-Collection',
    filename: 'Krea2_DreamWeaveHanfu.safetensors',
    targetSubdir: '画风',
    url: 'https://huggingface.co/WarmBloodAban/Krea2-Anime-Style-Collection/resolve/main/Krea2_DreamWeaveHanfu.safetensors',
    guideUrl: 'https://huggingface.co/WarmBloodAban/Krea2-Anime-Style-Collection',
    triggerWords: ['hanfu', 'chinese style'],
    description: '华丽飘逸的国风汉服纹样与仙侠二次元插画风格。',
    recommendedStrength: 0.85
  },
  {
    id: 'online-moss-color-depth',
    engine: 'moss',
    name: 'MOSS 官方色彩与深度控制适配器',
    category: '控制',
    repo: 'Comfy-Org/MOSS-Image',
    filename: 'moss_image_color_depth_control.safetensors',
    targetSubdir: '控制',
    url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/split_files/loras/moss_image_color_depth_control.safetensors',
    guideUrl: 'https://huggingface.co/Comfy-Org/MOSS-Image/tree/main/split_files/loras',
    description: 'MOSS-Image 官方色彩分布与深度图控制 LoRA。',
    recommendedStrength: 1.0
  },
  {
    id: 'online-moss-turbo',
    engine: 'moss',
    name: 'MOSS Image Turbo（15 步提速画质均衡）',
    category: '加速',
    repo: 'Coffmeteor/MOSS-Image-Turbo',
    filename: 'MOSS_Image_Turbo_LoRA.safetensors',
    targetSubdir: '加速',
    url: 'https://huggingface.co/Coffmeteor/MOSS-Image-Turbo/resolve/main/MOSS%20Image%20Turbo%20LoRA.safetensors',
    guideUrl: 'https://huggingface.co/Coffmeteor/MOSS-Image-Turbo',
    description: '社区高好评 MOSS 加速 LoRA，约 12–15 步即可保持极高画质。',
    recommendedStrength: 1.0
  }
]
