import fs from 'node:fs'
import { HARDWARE_PROFILE_FILE, SETTINGS_ROOT } from '../config.js'

export type HardwareProfileId = 'vram-8g' | 'vram-12g' | 'vram-16g' | 'vram-24g'

export interface HardwareProfile {
  id: HardwareProfileId
  name: string
  vramGb: number
  supportedNow: boolean
  description: string
  maxConcurrentJobs: number
  minFreeVramMiB: number
  minFreeDiskGiB: number
  krea2: {
    offloadToCpu: boolean
    clipOnCpu: boolean
    vaeTiling: boolean
    defaultWidth: number
    defaultHeight: number
    maxPixels: number
  }
  moss: {
    layerStreaming: boolean
    defaultWidth: number
    defaultHeight: number
    maxPixels: number
  }
  tela: {
    useDiskOffload: boolean
    defaultImageWidth: number
    defaultImageHeight: number
    defaultVideoWidth: number
    defaultVideoHeight: number
    defaultVideoFrames: number
    maxVideoFrames: number
  }
}

export const HARDWARE_PROFILES: HardwareProfile[] = [
  {
    id: 'vram-8g',
    name: '8 GB 显存 · 轻量串行档（当前实测适配）',
    vramGb: 8,
    supportedNow: true,
    description:
      '针对 8 GB 显存笔记本/桌面卡优化：全局单任务串行，Krea2 启用权重内存分担与 VAE 分块，MOSS 分批送入显存，Tela 使用 INT4 编码器与磁盘暂存。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 2048,
    minFreeDiskGiB: 15,
    krea2: {
      offloadToCpu: true,
      clipOnCpu: true,
      vaeTiling: true,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 1536 * 1536
    },
    moss: {
      layerStreaming: true,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 1536 * 1536
    },
    tela: {
      useDiskOffload: true,
      defaultImageWidth: 768,
      defaultImageHeight: 1024,
      defaultVideoWidth: 864,
      defaultVideoHeight: 480,
      defaultVideoFrames: 73,
      maxVideoFrames: 121
    }
  },
  {
    id: 'vram-12g',
    name: '12 GB 显存 · 平衡档（预留）',
    vramGb: 12,
    supportedNow: false,
    description: '预留档位：减少 CPU 内存分担，提升生图与短视频吞吐。后续实测后开放。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 3072,
    minFreeDiskGiB: 15,
    krea2: {
      offloadToCpu: true,
      clipOnCpu: false,
      vaeTiling: false,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 2048 * 2048
    },
    moss: {
      layerStreaming: true,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 2048 * 2048
    },
    tela: {
      useDiskOffload: true,
      defaultImageWidth: 1024,
      defaultImageHeight: 1024,
      defaultVideoWidth: 960,
      defaultVideoHeight: 544,
      defaultVideoFrames: 97,
      maxVideoFrames: 169
    }
  },
  {
    id: 'vram-16g',
    name: '16 GB 显存 · 高效档（预留）',
    vramGb: 16,
    supportedNow: false,
    description: '预留档位：主流生图模型常驻显存，支持更高分辨率与更长视频。后续实测后开放。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 4096,
    minFreeDiskGiB: 20,
    krea2: {
      offloadToCpu: false,
      clipOnCpu: false,
      vaeTiling: false,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 2048 * 2048
    },
    moss: {
      layerStreaming: false,
      defaultWidth: 1024,
      defaultHeight: 1024,
      maxPixels: 2048 * 2048
    },
    tela: {
      useDiskOffload: false,
      defaultImageWidth: 1024,
      defaultImageHeight: 1024,
      defaultVideoWidth: 1280,
      defaultVideoHeight: 720,
      defaultVideoFrames: 121,
      maxVideoFrames: 241
    }
  },
  {
    id: 'vram-24g',
    name: '24 GB+ 显存 · 旗舰档（预留）',
    vramGb: 24,
    supportedNow: false,
    description: '预留档位：支持更大精度编码器（如 H3 INT8）与高帧长视频。后续实测后开放。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 6144,
    minFreeDiskGiB: 30,
    krea2: {
      offloadToCpu: false,
      clipOnCpu: false,
      vaeTiling: false,
      defaultWidth: 1280,
      defaultHeight: 1280,
      maxPixels: 2560 * 2560
    },
    moss: {
      layerStreaming: false,
      defaultWidth: 1280,
      defaultHeight: 1280,
      maxPixels: 2560 * 2560
    },
    tela: {
      useDiskOffload: false,
      defaultImageWidth: 1280,
      defaultImageHeight: 1280,
      defaultVideoWidth: 1280,
      defaultVideoHeight: 720,
      defaultVideoFrames: 169,
      maxVideoFrames: 361
    }
  }
]

export function getHardwareProfile(id?: string): HardwareProfile {
  return HARDWARE_PROFILES.find((p) => p.id === id) ?? HARDWARE_PROFILES[0]
}

export function loadActiveHardwareProfile(): HardwareProfile {
  try {
    if (fs.existsSync(HARDWARE_PROFILE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(HARDWARE_PROFILE_FILE, 'utf-8'))
      if (raw?.profileId) {
        return getHardwareProfile(raw.profileId)
      }
    }
  } catch {
    // fallback to 8G
  }
  return HARDWARE_PROFILES[0]
}

export function saveActiveHardwareProfile(profileId: HardwareProfileId): HardwareProfile {
  const profile = getHardwareProfile(profileId)
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(
    HARDWARE_PROFILE_FILE,
    JSON.stringify({ profileId: profile.id, updatedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  )
  return profile
}
