import fs from 'node:fs'
import { totalmem } from 'node:os'
import { HARDWARE_PROFILE_FILE, SETTINGS_ROOT } from '../config.js'

export type HardwareProfileId = 'vram-8g' | 'vram-12g' | 'vram-16g' | 'vram-24g'

export const RAM_TIERS_GB = [16, 24, 32, 48, 64]
export const detectedRamGb = Math.round(totalmem() / 1024 ** 3)

export interface HardwareProfile {
  ramTierGb: number | null
  ramGb: number
  id: HardwareProfileId
  name: string
  vramGb: number
  gpuBudgetGb: number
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
    ramTierGb: null, ramGb: detectedRamGb,
    id: 'vram-8g',
    name: '8 GB 显存 · 轻量档',
    vramGb: 8,
    gpuBudgetGb: 8,
    supportedNow: true,
    description: '按系统内存匹配底模与编码器。',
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
    ramTierGb: null, ramGb: detectedRamGb,
    id: 'vram-12g',
    name: '12 GB 显存 · 平衡档',
    vramGb: 12,
    gpuBudgetGb: 9,
    supportedNow: true,
    description: '按系统内存匹配底模与编码器。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 9 * 1024,
    minFreeDiskGiB: 15,
    krea2: {
      offloadToCpu: true,
      clipOnCpu: false,
      vaeTiling: true,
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
    ramTierGb: null, ramGb: detectedRamGb,
    id: 'vram-16g',
    name: '16 GB 显存 · 高效档',
    vramGb: 16,
    gpuBudgetGb: 12,
    supportedNow: true,
    description: '按系统内存匹配底模与编码器。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 12 * 1024,
    minFreeDiskGiB: 20,
    krea2: {
      offloadToCpu: true,
      clipOnCpu: false,
      vaeTiling: true,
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
      defaultVideoWidth: 1280,
      defaultVideoHeight: 720,
      defaultVideoFrames: 121,
      maxVideoFrames: 241
    }
  },
  {
    ramTierGb: null, ramGb: detectedRamGb,
    id: 'vram-24g',
    name: '24 GB+ 显存 · 高精度档',
    vramGb: 24,
    gpuBudgetGb: 18,
    supportedNow: true,
    description: '按系统内存匹配底模与编码器。',
    maxConcurrentJobs: 1,
    minFreeVramMiB: 18 * 1024,
    minFreeDiskGiB: 30,
    krea2: {
      offloadToCpu: true,
      clipOnCpu: false,
      vaeTiling: true,
      defaultWidth: 1280,
      defaultHeight: 1280,
      maxPixels: 2560 * 2560
    },
    moss: {
      layerStreaming: true,
      defaultWidth: 1280,
      defaultHeight: 1280,
      maxPixels: 2560 * 2560
    },
    tela: {
      useDiskOffload: true,
      defaultImageWidth: 1280,
      defaultImageHeight: 1280,
      defaultVideoWidth: 1280,
      defaultVideoHeight: 720,
      defaultVideoFrames: 169,
      maxVideoFrames: 361
    }
  }
]

export function getHardwareProfile(id?: string, ramTierGb: number | null = null): HardwareProfile {
  const profile = HARDWARE_PROFILES.find(p => p.id === id) ?? HARDWARE_PROFILES[0]
  if (ramTierGb === null) return profile
  if (!RAM_TIERS_GB.includes(ramTierGb)) throw new Error('系统内存档位无效，请选择自动或列表中的容量。')
  return { ...profile, ramTierGb, ramGb: ramTierGb }
}

export function loadActiveHardwareProfile(): HardwareProfile {
  try {
    if (fs.existsSync(HARDWARE_PROFILE_FILE)) {
      const raw = JSON.parse(fs.readFileSync(HARDWARE_PROFILE_FILE, 'utf-8'))
      if (raw?.profileId) {
        return getHardwareProfile(raw.profileId, raw.ramTierGb)
      }
    }
  } catch {
    // fallback to 8G
  }
  return HARDWARE_PROFILES[0]
}

export function saveActiveHardwareProfile(profileId: HardwareProfileId, ramTierGb: number | null = null): HardwareProfile {
  if (!HARDWARE_PROFILES.some(p => p.id === profileId)) throw new Error('显存档位无效，请选择 8、12、16 或 24 GB。')
  const profile = getHardwareProfile(profileId, ramTierGb)
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(
    HARDWARE_PROFILE_FILE,
    JSON.stringify({ profileId: profile.id, ramTierGb, updatedAt: new Date().toISOString() }, null, 2),
    'utf-8'
  )
  return profile
}
