import path from 'node:path'
import { ENGINE_DIRS, MODEL_DIRS, MODELS_ROOT, type EngineId } from '../config.js'
import { CONTROL_LABELS, KREA_CONTROL_FILES, KREA_IDENTITY, KREA_NVFP4, KREA_NVFP4_SOURCE, KREA_STYLE, KREA_TURBO, MOSS_EDIT_LORA, MOSS_FOUR_STEP, MOSS_SFT, type ControlType } from './media-modes.js'
import { H3_INT4, TELA_ASSETS } from './tela-catalog.js'

export { KREA_IDENTITY, KREA_STYLE }

export type AssetKind = 'engine' | 'diffusion' | 'text_encoder' | 'vae' | 'lora' | 'mmproj' | 'config' | 'upscaler' | 'processor'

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

export const NVFP4_MODEL: CatalogFile = {
  id: 'krea2-turbo-nvfp4-gguf', filename: KREA_NVFP4, targetDir: krea2ModelDir('diffusion_models'),
  url: 'https://huggingface.co/Comfy-Org/Krea-2/resolve/main/diffusion_models/' + KREA_NVFP4_SOURCE,
  guideUrl: 'https://huggingface.co/Comfy-Org/Krea-2/tree/main/diffusion_models',
  expectedSize: 7673601888, sha256: 'd9ec23e41371b0c7c4138a5e40eb36417a2f1df309385efe9a74d4d5a6d651ce',
  note: '手动下载请保留 krea2_turbo_nvfp4.safetensors 文件名，放入此目录后点本地转换。首次可运行 .\\scripts\\install-media-tools.ps1 -Nvfp4Only 仅安装转换依赖。'
}

export const ANIME_6B: CatalogFile = {
  id: 'realesrgan-anime-6b',
  filename: 'RealESRGAN_x4plus_anime_6B.pth',
  targetDir: krea2ModelDir('upscale_models'),
  url: 'https://github.com/xinntao/Real-ESRGAN/releases/download/v0.2.2.4/RealESRGAN_x4plus_anime_6B.pth',
  guideUrl: 'https://github.com/xinntao/Real-ESRGAN/releases/tag/v0.2.2.4',
  expectedSize: 17938799,
  sha256: 'f872d837d3c90ed2e05227bed711af5671a6fd1c9f7d7e91c911a61f155e99da'
}

function mediaFile(id: string, repo: string, file: string, root: string, expectedSize: number, sha256: string): CatalogFile {
  const guideUrl = 'https://huggingface.co/' + repo
  return { id, filename: path.basename(file), targetDir: path.join(root, path.dirname(file)),
    url: guideUrl + '/resolve/main/' + file, guideUrl, expectedSize, sha256 }
}

const controlDir = krea2ModelDir('controlnet_aux')
export const CONTROL_LORAS = {
  lineart: { file: KREA_CONTROL_FILES.lineart, strength: 0.85, repo: 'Cierpliwy/krea2_lineart_edit',
    size: 457111984, sha256: 'ee6b97415bfcfe84eb3d622b0f1f904f700d655ed2b6403ca09f2d1e2d3f4abd' },
  coarse: { file: KREA_CONTROL_FILES.coarse, strength: 0.6, repo: 'Cierpliwy/krea2_lineart_edit',
    size: 457111992, sha256: 'e3f1f33e559bf9ae6c4c737ffa98c23a7035c0da55063120f6e52237f2d94303' },
  pose: { file: KREA_CONTROL_FILES.pose, strength: 0.6, repo: 'thedeoxen/Krea-2-pose-controlnet',
    size: 228587504, sha256: '0ddc3aafce4abdf7af3309b2f00c1bacdf15df1f2b4fb7adc9ff71795da90ecf' },
  depth: { file: KREA_CONTROL_FILES.depth, strength: 0.8, repo: 'cicalooo/krea2_unidepth_depth',
    size: 914160256, sha256: '7417770ae0f398a6771485b500ccad2d394340624f113cce56c7f4aa5a095948' }
}

export const PORTRAIT_MODEL_DIR = path.join(MODELS_ROOT, 'portrait')
export const PORTRAIT_ASSETS: CatalogEntry[] = [
  {
    id: 'portrait-anime', engine: 'krea2', kind: 'processor', name: 'Anime Segmentation · 动漫去背',
    version: 'ISNet IS', license: 'Apache-2.0', licenseUrl: 'https://huggingface.co/skytnt/anime-seg',
    description: '提取动漫角色的前景与透明蒙版。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [mediaFile('portrait-anime', 'skytnt/anime-seg', 'isnetis.onnx', PORTRAIT_MODEL_DIR,
      176069933, 'f15622d853e8260172812b657053460e20806f04b9e05147d49af7bed31a6e99')]
  },
  {
    id: 'portrait-matting', engine: 'krea2', kind: 'processor', name: 'BiRefNet Matting · 精细去背',
    version: 'epoch 100', license: 'MIT', licenseUrl: 'https://huggingface.co/ZhengPeng7/BiRefNet-matting',
    description: '细化发丝等半透明边缘。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [{
      id: 'portrait-matting', filename: 'birefnet.onnx', targetDir: PORTRAIT_MODEL_DIR,
      url: 'https://github.com/ZhengPeng7/BiRefNet/releases/download/v1/BiRefNet-matting-epoch_100.onnx',
      guideUrl: 'https://github.com/ZhengPeng7/BiRefNet/releases/tag/v1',
      expectedSize: 972667742, sha256: '6065d27c615ea27308f5b88598dd8db116eb07436c7a323ca40d13b2866c309e',
      note: '手动下载后请将 BiRefNet-matting-epoch_100.onnx 改名为 birefnet.onnx。'
    }]
  }
]

export const MEDIA_ASSETS: CatalogEntry[] = [
  ...(Object.keys(CONTROL_LABELS) as ControlType[]).map((type): CatalogEntry => {
    const model = CONTROL_LORAS[type]
    const id = 'guide-' + type
    return {
      id, engine: 'krea2', kind: 'lora', name: CONTROL_LABELS[type] + '参考 LoRA',
      version: model.file, license: '详见模型卡', licenseUrl: 'https://huggingface.co/' + model.repo,
      description: '用于 Krea2 自动参考。单独提取控制图无需此权重。', recommended: false,
      vramHint: 'Krea2 · 参考图模式',
      files: [mediaFile(id, model.repo, model.file, krea2ModelDir('loras'), model.size, model.sha256)]
    }
  }),
  {
    id: 'tela-seedvr2', engine: 'tela', kind: 'upscaler', name: 'SeedVR2 7B · 2× 细节超分',
    version: '7B INT8 ConvRot', license: '详见模型卡', licenseUrl: 'https://huggingface.co/Comfy-Org/SeedVR2',
    description: '放大照片、绘画和视频。8 GB 档使用 3 GB 预算和分块推理，实际峰值随画幅变化。',
    vramHint: '模型与 VAE 共 8.83 GB', recommended: false,
    files: [
      mediaFile('seedvr2-7b', 'Comfy-Org/SeedVR2', 'diffusion_models/seedvr2_7b_int8_convrot.safetensors',
        MODEL_DIRS.tela, 8334897976, '5aa0d25fc9d35e449b659d0c9a5dcb22e2a4fa04032101b95a39da42b32c1be6'),
      mediaFile('seedvr2-vae', 'Comfy-Org/SeedVR2', 'vae/ema_vae_fp16.safetensors',
        MODEL_DIRS.tela, 501324814, '20678548f420d98d26f11442d3528f8b8c94e57ee046ef93dbb7633da8612ca1')
    ]
  },
  {
    id: 'control-lineart', engine: 'krea2', kind: 'processor', name: '线稿提取 · 精细 / 粗线',
    version: 'sk_model', license: '详见模型卡', licenseUrl: 'https://huggingface.co/lllyasviel/Annotators',
    description: '提取轮廓和内部线条，供线稿上色、构图参考使用。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [
      mediaFile('lineart-fine', 'lllyasviel/Annotators', 'sk_model.pth', path.join(controlDir, 'lllyasviel/Annotators'),
        17173511, 'c686ced2a666b4850b4bb6ccf0748031c3eda9f822de73a34b8979970d90f0c6'),
      mediaFile('lineart-coarse', 'lllyasviel/Annotators', 'sk_model2.pth', path.join(controlDir, 'lllyasviel/Annotators'),
        17173511, '30a534781061f34e83bb9406b4335da4ff2616c95d22a585c1245aa8363e74e0')
    ]
  },
  {
    id: 'control-pose', engine: 'krea2', kind: 'processor', name: 'DWPose · 人物骨架提取',
    version: '384 ONNX', license: '详见模型卡', licenseUrl: 'https://huggingface.co/yzd-v/DWPose',
    description: '检测人物并生成黑底彩色骨架图。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [
      mediaFile('pose-detector', 'yzd-v/DWPose', 'yolox_l.onnx', path.join(controlDir, 'yzd-v/DWPose'),
        216746733, '7860ae79de6c89a3c1eb72ae9a2756c0ccfbe04b7791bb5880afabd97855a411'),
      mediaFile('pose-keypoints', 'yzd-v/DWPose', 'dw-ll_ucoco_384.onnx', path.join(controlDir, 'yzd-v/DWPose'),
        134399116, '724f4ff2439ed61afb86fb8a1951ec39c6220682803b4a8bd4f598cd913b1843')
    ]
  },
  {
    id: 'control-depth', engine: 'krea2', kind: 'processor', name: 'Depth Anything V2 · 深度图',
    version: 'ViT-L', license: 'CC BY-NC 4.0', licenseUrl: 'https://huggingface.co/depth-anything/Depth-Anything-V2-Large',
    description: '提取近亮远暗的相对深度图。Large 权重限非商业用途。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [mediaFile('depth-vitl', 'depth-anything/Depth-Anything-V2-Large', 'depth_anything_v2_vitl.pth',
      path.join(controlDir, 'depth-anything/Depth-Anything-V2-Large'), 1341395338, 'a7ea19fa0ed99244e67b624c72b8580b7e9553043245905be58796a608eb9345')]
  },
  {
    id: 'tela-interpolate', engine: 'tela', kind: 'processor', name: 'RIFE · 视频 2× 插帧',
    version: '4.26', license: '详见模型卡', licenseUrl: 'https://huggingface.co/Comfy-Org/Frame-Interpolation',
    description: '在相邻画面之间生成中间帧，保留片长与原声。', vramHint: '本地 CPU · 需安装媒体工具', recommended: false,
    files: [mediaFile('rife-426', 'Comfy-Org/Frame-Interpolation', 'frame_interpolation/rife_v4.26.safetensors',
      MODEL_DIRS.tela, 22674688, '151874592c877740e5db11522f4514df569eeafb0a0fcb2696f16e9e8d317c94')]
  }
]

function tierModel(id: string, engine: 'moss' | 'krea2', kind: 'diffusion' | 'text_encoder', name: string,
  filename: string, expectedSize: number, sha256: string): CatalogEntry {
  const repo = 'https://huggingface.co/Comfy-Org/' + (engine === 'krea2' ? 'Krea-2' : 'MOSS-Image')
  const folder = kind === 'diffusion' ? 'diffusion_models' : 'text_encoders'
  return {
    id, name, kind, engine, version: filename, recommended: false, license: '详见模型卡', licenseUrl: repo,
    description: name + '，按所选档位下载，切档保留已有文件。', vramHint: `文件 ${(expectedSize / 1e9).toFixed(2)} GB`,
    files: [{ id: id + '-file', filename, expectedSize, sha256, targetDir: path.join(MODEL_DIRS[engine], folder),
      url: repo + '/resolve/main/' + folder + '/' + filename, guideUrl: repo + '/tree/main/' + folder }]
  }
}

export const ASSET_CATALOG: CatalogEntry[] = [
  tierModel('krea2-turbo-fp8', 'krea2', 'diffusion', 'Krea2 Turbo FP8 底模',
    'krea2_turbo_fp8_scaled.safetensors', 13141730784, 'eb4dd8c612cfd10f64f25b057e6e6bbcb5737c94a7372177e456dbf7579502f1'),
  tierModel('krea2-qwen3vl-bf16', 'krea2', 'text_encoder', 'Qwen3-VL 4B BF16 编码器',
    'qwen3vl_4b_bf16.safetensors', 8875719384, '36f3ff447ef59201722e8f9ce6020c9819fdcfba6aa2608c4e09b1c0ce114e34'),
  tierModel('moss-qwen35-9b-int8', 'moss', 'text_encoder', 'Qwen3.5 9B INT8 编码器',
    'qwen3.5_9b_int8_convrot.safetensors', 9748121532, '32e3787472f708fa5f83624acbf5ef23f7fc89c439e05065ea57cfe5a97f025a'),
  tierModel('moss-sft-bf16', 'moss', 'diffusion', 'MOSS-Image SFT BF16 底模',
    'moss_image_sft_bf16.safetensors', 10164655808, 'f96738d8116d78b7316b57c663d8c98591ddafab7488f48e3099b7655e34ab6f'),
  // ===================== ENGINES =====================
  {
    id: 'engine-tela',
    engine: 'tela',
    kind: 'engine',
    name: 'Tela',
    version: '0.5.26 · CUDA 13.4 + FFmpeg',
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
    name: 'stable-diffusion.cpp',
    version: 'master-1300-43c763e · CUDA 12',
    license: 'MIT',
    licenseUrl: 'https://github.com/leejet/stable-diffusion.cpp/blob/master-1300-43c763e/LICENSE',
    description: '支持 Krea2 生图、参考图和 RealESRGAN 独立图片超分。',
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
    name: 'MossInfer',
    version: '2.4.0 · CUDA 13',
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
        note: 'RTX 50 系 / CUDA 13 驱动选 mossinfer-2.4.0-windows-cu13-x86_64.zip（自带完整 CUDA 运行库，无需系统安装 CUDA）。旧版 CUDA 12 驱动可选 mossinfer-2.4.0-windows-cu12-x86_64.zip。请保留完整目录结构。常规生成使用 moss-infer.exe，双图复刻另需同包的 moss-server.exe。'
      }
    ]
  },

  // ===================== KREA2 MODELS =====================
  {
    id: ANIME_6B.id,
    engine: 'krea2',
    kind: 'upscaler',
    name: 'RealESRGAN Anime 6B · 动漫 4× 超分',
    version: 'v0.2.2.4',
    license: 'BSD-3-Clause',
    licenseUrl: 'https://github.com/xinntao/Real-ESRGAN/blob/master/LICENSE',
    description: '将立绘、插画和线稿按原图宽高各放大 4 倍。只需 sd.cpp 引擎和此模型，无需 Krea2 底模。',
    vramHint: '128 像素分块推理',
    recommended: true,
    files: [ANIME_6B]
  },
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
    id: 'krea2-turbo-nvfp4', engine: 'krea2', kind: 'diffusion',
    name: 'Krea2 Turbo NVFP4 底模', version: 'NVFP4 · GGUF v3',
    license: 'Krea-2 License', licenseUrl: 'https://huggingface.co/Comfy-Org/Krea-2',
    description: '4 位文生图底模。首次转换前安装 uv，运行 .\\scripts\\install-media-tools.ps1 -Nvfp4Only。下载后自动转换，保留 INT8。',
    vramHint: '8 GB 档 · 底模 7.67 GB，转换需约 16 GB 可用磁盘', recommended: false, files: [NVFP4_MODEL]
  },
  {
    id: 'krea2-qwen3vl-fp8',
    engine: 'krea2',
    kind: 'text_encoder',
    name: 'Qwen3-VL 4B FP8 编码器',
    version: 'fp8-scaled',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/Comfy-Org/Krea-2',
    description: '内置视觉权重，用于文生图与参考图，可减少使用独立视觉投影时出现的黑块。',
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
    id: 'krea2-wan21-vae',
    engine: 'krea2',
    kind: 'vae',
    name: 'Wan 2.1 VAE',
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
        filename: KREA_STYLE,
        targetDir: krea2ModelDir('loras'),
        url: 'https://huggingface.co/ostris/krea2_turbo_style_reference/resolve/main/krea2_style_reference.safetensors',
        guideUrl: 'https://huggingface.co/ostris/krea2_turbo_style_reference/tree/main'
      }
    ]
  },
  {
    id: 'krea2-identity-edit-v2',
    engine: 'krea2',
    kind: 'lora',
    name: 'Krea2 Identity Edit v2 · r64',
    version: 'v2-r64',
    license: 'Apache-2.0',
    licenseUrl: 'https://huggingface.co/conradlocke/krea2-identity-edit',
    description: '专为 Krea2 人物参考与换景换装训练的身份编辑 LoRA（r64 轻量版适配 8 GB 显存），配合参考图可有效抑制 16×16 黑块。',
    vramHint: '约 450 MB',
    recommended: true,
    files: [
      {
        id: 'krea2-identity-edit-v2-r64',
        filename: KREA_IDENTITY,
        targetDir: krea2ModelDir('loras'),
        url: 'https://huggingface.co/conradlocke/krea2-identity-edit/resolve/main/krea2_identity_edit_v2_r64.safetensors',
        guideUrl: 'https://huggingface.co/conradlocke/krea2-identity-edit/tree/main'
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
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/diffusion_models/moss_image_sft_int8_convrot.safetensors',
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
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/text_encoders/qwen3.5_9b_w4a8_gptq.safetensors',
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
        url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/vae/flux2-vae.safetensors',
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
        filename: MOSS_EDIT_LORA,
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
    name: 'MOSS 四步加速 LoRA',
    version: 'v2-600-rank72',
    license: 'Community',
    licenseUrl: 'https://huggingface.co/Kijai/MOSS-image_experimental',
    description: '少步加速 LoRA，加速出图；与编辑 LoRA 叠加使用时建议先小图验证。',
    vramHint: '327 MB',
    recommended: false,
    files: [
      {
        id: 'moss-4step-lora-file',
        filename: MOSS_FOUR_STEP,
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
    name: 'MOSS 运行配置与分词器',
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
  ...TELA_ASSETS,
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
  },
  ...MEDIA_ASSETS,
  ...PORTRAIT_ASSETS
]

export const RECOMMENDED_PRESETS: RecommendedPreset[] = [
  {
    id: 'krea2-turbo-fp8-8g',
    engine: 'krea2',
    name: 'Krea2 Turbo · INT8 + FP8',
    description: 'Krea2 Turbo INT8 + Qwen3-VL 4B FP8（内置视觉权重）+ Wan 2.1 VAE。',
    vramProfile: 'vram-8g',
    ...KREA_TURBO,
    defaultSteps: 8,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-sd-cpp', 'krea2-turbo-int8', 'krea2-qwen3vl-fp8', 'krea2-wan21-vae']
  },
  {
    id: 'krea2-turbo-nvfp4-8g', engine: 'krea2', name: 'Krea2 Turbo · NVFP4 量化文生图',
    description: '4 位底模、FP8 编码器、Wan 2.1 VAE。限 1024² 像素内文生图，不叠加 LoRA。画面与 INT8 会有差异。',
    vramProfile: 'vram-8g', ...KREA_TURBO, diffusionFile: KREA_NVFP4, defaultSteps: 8, defaultCfg: 1,
    requiredAssetIds: ['engine-sd-cpp', 'krea2-turbo-nvfp4', 'krea2-qwen3vl-fp8', 'krea2-wan21-vae']
  },
  {
    id: 'krea2-turbo-fp8-local',
    engine: 'krea2',
    name: 'Krea2 Turbo 8步 · FP8 + Qwen VAE 备选搭配',
    description: 'Krea2 Turbo INT8 + Qwen3-VL FP8 + Qwen Image VAE。',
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
    name: 'MOSS-Image SFT · INT8 + W4A8',
    description: 'MOSS SFT INT8 + Qwen3.5 9B W4A8 + FLUX.2 VAE，适合精准改图、蒙版重绘与多图参考。',
    vramProfile: 'vram-8g',
    ...MOSS_SFT,
    defaultSteps: 20,
    defaultCfg: 4.0,
    requiredAssetIds: ['engine-moss-infer', 'moss-sft-int8', 'moss-qwen35-9b-w4a8', 'moss-flux2-vae', 'moss-tokenizer-config']
  },
  {
    id: 'tela-h3-pih3-4step',
    engine: 'tela',
    name: 'Tela H3 · pi-H3 1.5 四步推荐搭配',
    description: 'H3 INT8 混合底模 + Qwen3-VL 32B INT4 + pi-H3 4 步加速，单帧生图与 3 秒短片均衡档。',
    vramProfile: 'vram-8g',
    diffusionFile: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    textEncoderFile: H3_INT4,
    defaultLoras: [{ file: 'pi_h3_1_5_4step_dwd_adapter_int8_convrot.safetensors', strength: 1.0 }],
    defaultSteps: 4,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-tela', 'tela-h3-hybrid', 'tela-h3-encoder', 'tela-h3-4step']
  },
  {
    id: 'tela-h3-pih3-2step',
    engine: 'tela',
    name: 'Tela H3 · pi-H3 1.5 两步极速预览',
    description: '用 2 步适配器快速验证构图和动作走向，满意后再换 4 步或直接超分。',
    vramProfile: 'vram-8g',
    diffusionFile: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    textEncoderFile: H3_INT4,
    defaultLoras: [{ file: 'pi_h3_1_5_2step_dwd_adapter_int8_convrot.safetensors', strength: 1.0 }],
    defaultSteps: 2,
    defaultCfg: 1.0,
    requiredAssetIds: ['engine-tela', 'tela-h3-hybrid', 'tela-h3-encoder', 'tela-h3-2step']
  },
  {
    id: 'tela-h3-edit-8step',
    engine: 'tela',
    name: 'H3 Flex · 视频编辑 8 步',
    description: '将原片用作第一个视频参考，可叠加图片参考。默认保留原片音轨。',
    vramProfile: 'vram-8g',
    diffusionFile: 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors',
    textEncoderFile: H3_INT4,
    defaultLoras: [{ file: 'pika_h3_flex_turbo_8step_hd_ref2va.safetensors', strength: 1 }],
    defaultSteps: 8,
    defaultCfg: 1,
    requiredAssetIds: ['engine-tela', 'tela-h3-hybrid', 'tela-h3-encoder', 'tela-h3-video-vae', 'tela-h3-edit']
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
  [MOSS_EDIT_LORA]: {
    displayName: '[编辑] MOSS 参考图与指令编辑适配器',
    category: '编辑',
    description: '多图参考编辑（1–4 张）和按指令精准改图必需，推荐强度 1.0。'
  },
  [MOSS_FOUR_STEP]: {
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
  [KREA_STYLE]: {
    displayName: '[参考] Krea2 画风参考适配器',
    category: '参考',
    description: '搭配参考图使用，用于提取单张或双张参考图的笔触与色调。'
  },
  [KREA_IDENTITY]: {
    displayName: '[参考] Krea 2 Identity Edit v2 (人物身份参考)',
    category: '参考',
    description: 'Krea2 人物身份保持与跨场景编辑专用适配器（r64 轻量版），推荐强度 0.8–1.0。'
  },
  'krea2_identity_edit_v2.safetensors': {
    displayName: '[参考] Krea 2 Identity Edit v2 (完整版)',
    category: '参考',
    description: 'Krea2 人物身份保持与跨场景编辑完整版适配器，推荐强度 0.8–1.0。'
  },
  'krea2_general_edit_v2_r64.safetensors': {
    displayName: '[参考] Krea 2 General Edit v2 (通用改图)',
    category: '参考',
    description: 'Krea2 通用换装/换背景编辑适配器（r64 轻量版），推荐强度 0.8–1.0。'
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
  [KREA_CONTROL_FILES.lineart]: {
    displayName: '[控制] 精细线稿重绘控制',
    category: '控制',
    description: '按精细线稿约束构图进行上色或重绘（需配合参考图使用）。'
  },
  [KREA_CONTROL_FILES.coarse]: {
    displayName: '[控制] 粗线稿构图控制',
    category: '控制',
    description: '按粗略草图/线稿引导大形构图，保留更高自由度。'
  },
  'depth-control-lora.safetensors': {
    displayName: '[控制] 深度图 · ComfyUI 专用',
    category: '控制',
    description: '需要扩展输入投影的专用节点，工坊 sd.cpp 无法直接加载。'
  },
  [KREA_CONTROL_FILES.depth]: {
    displayName: '[控制] UniDepth 深度参考 · 试用',
    category: '控制',
    description: '用于 Krea2 深度参考。原模型面向 Raw，Turbo 的构图跟随程度受画幅、提示词影响。'
  },
  'DWPoseKrea2Astro_epoch_15.safetensors': {
    displayName: '[控制] DWPose 文字生成骨架',
    category: '控制',
    description: '按文字描述生成骨架图。已有骨架图时请选 OpenPose 人物姿势控制。'
  },
  [KREA_CONTROL_FILES.pose]: {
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
    url: 'https://huggingface.co/Comfy-Org/MOSS-Image/resolve/main/loras/moss_image_color_depth_control.safetensors',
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
