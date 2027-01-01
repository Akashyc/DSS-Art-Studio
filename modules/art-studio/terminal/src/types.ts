export type EngineId = 'krea2' | 'moss' | 'tela'

import type { TaskMode } from '../../rules/validator'
import type { TurnaroundTag, TurnaroundSet as Views } from '../../rules/turnaround'
export type { TurnView, TurnaroundRequest } from '../../rules/turnaround'
export type TurnaroundTask = Pick<StudioTask, 'id' | 'status' | 'progress' | 'stage' | 'step' | 'error'> & {
  version?: Pick<ArtworkVersion, 'id' | 'relativePath'>
}
export type TurnaroundSet = Views<TurnaroundTask>
export type { CharacterProfile } from '../../execution/characters'
export type { PortraitRequest, CutoutMethod } from '../../rules/media-modes'
export type { TaskMode, ControlType } from '../../rules/validator'

export interface FileStatus {
  id: string
  filename: string
  targetDir: string
  fullPath: string
  url: string
  guideUrl: string
  installed: boolean
  hasPartial: boolean
  partialBytes: number
  actualSize: number
  expectedSize?: number
  extractZip?: boolean
  verifyRelativePath?: string
  note?: string
  error?: string
}

export interface CatalogEntry {
  id: string
  engine: EngineId
  kind: string
  name: string
  version: string
  license: string
  licenseUrl: string
  description: string
  vramHint: string
  recommended: boolean
  files: FileStatus[]
}

export interface AssetStatus {
  entry: CatalogEntry
  installed: boolean
  partial: boolean
  totalBytes: number
  files: FileStatus[]
}

export interface DiscoveredModelFile {
  filename: string
  displayName?: string
  category?: string
  description?: string
  triggerWords?: string[]
  previewUrl?: string
  sourceUrl?: string
  fullPath: string
  sizeBytes: number
  modifiedAt: string
  inCatalog: boolean
}

export interface OnlineLoraItem {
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
  installed: boolean
  installedRelPath?: string
  previewUrl?: string
  downloadsCount?: number
  likes?: number
  earlyAccess?: boolean
  source: 'curated' | 'huggingface' | 'civitai'
}

export interface StudioRecipe {
  id: string
  name: string
  createdAt: string
  engine: EngineId
  mode: TaskMode
  presetId?: string
  accelerate8Gb?: boolean
  autoMemory?: boolean
  memoryTierGb?: number
  diffusionFile?: string
  textEncoderFile?: string
  vaeFile?: string
  width: number
  height: number
  steps: number
  cfg: number
  frames?: number
  denoise?: number
  audioMode?: 'off' | 'sync' | 'keep'
  loras: Array<{ file: string; strength: number; enabled?: boolean }>
  promptTemplate?: string
  coverUrl?: string
  note?: string
}

export interface LoraDownloadJob {
  id: string
  engine: EngineId
  filename: string
  status: 'downloading' | 'completed' | 'failed' | 'cancelled'
  downloadedBytes: number
  totalBytes: number
  speedBytesPerSec: number
  error?: string
}

export interface EngineLocalModels {
  diffusion_models: DiscoveredModelFile[]
  text_encoders: DiscoveredModelFile[]
  vae: DiscoveredModelFile[]
  loras: DiscoveredModelFile[]
  mmproj: DiscoveredModelFile[]
  config: DiscoveredModelFile[]
  vae_approx: DiscoveredModelFile[]
  upscale_models: DiscoveredModelFile[]
}

export interface PresetStatus {
  quickRank?: number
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
  ready: boolean
  missingAssetIds: string[]
}

export interface DownloadState {
  assetId: string
  name: string
  status: 'queued' | 'downloading' | 'extracting' | 'verifying' | 'paused' | 'completed' | 'cancelled' | 'failed'
  currentFile?: string
  fileIndex: number
  fileCount: number
  downloadedBytes: number
  totalBytes: number
  speedBytesPerSec: number
  error?: string
  updatedAt: string
}

export interface ProxySettings {
  proxy: string
  useHfMirror: boolean
}

export interface AssetInventoryResponse {
  profileId?: string
  mossServerReady?: boolean
  nvfp4Source?: boolean
  ramTierGb?: number | null
  ramGb?: number
  installation?: { engines: string[]; models: string[]; common: string[] }
  drawingFeatures?: { turnaround?: boolean; portrait?: boolean; kreaIdentity?: boolean; accelerate8Gb?: boolean; autoMemory?: boolean; aiReview?: boolean; nvfp4?: boolean; mossResident?: boolean; hardwareProfiles?: boolean }
  review?: { ready: boolean; missing: string[] }
  catalog: AssetStatus[]
  presets: PresetStatus[]
  localModels: Record<EngineId, EngineLocalModels>
  downloads: DownloadState[]
  proxy: ProxySettings
}

export interface HardwareOptions {
  active: HardwareProfile
  profiles: HardwareProfile[]
  modelNames: string[]
  ramTiers: number[]
  detectedRamGb: number
}

export interface HardwareProfile {
  ramTierGb: number | null
  ramGb: number
  id: 'vram-8g' | 'vram-12g' | 'vram-16g' | 'vram-24g'
  name: string
  vramGb: number
  supportedNow: boolean
  description: string
  maxConcurrentJobs: number
  minFreeVramMiB: number
  minFreeDiskGiB: number
  krea2: { defaultWidth: number; defaultHeight: number; maxPixels: number }
  moss: { defaultWidth: number; defaultHeight: number; maxPixels: number }
  tela: {
    defaultImageWidth: number
    defaultImageHeight: number
    defaultVideoWidth: number
    defaultVideoHeight: number
    defaultVideoFrames: number
    maxVideoFrames: number
  }
}

export interface SystemResources {
  cpuCores: number
  ramTotalGiB: number
  ramUsedGiB: number
  ramFreeGiB: number
  gpuAvailable: boolean
  gpuName: string
  vramTotalMiB: number
  vramUsedMiB: number
  vramFreeMiB: number
  gpuUtilPercent: number
  diskFreeGiB: number | null
  commitFreeGiB: number | null
  sampledAt: string
}

export interface ArtworkVersion {
  portrait?: import('../../execution/portrait').PortraitInfo
  hardwareProfileId?: string
  ramTierGb?: number | null
  ramGb?: number
  memoryDecision?: import('../../execution/resources').MemoryDecision
  review?: import('../../rules/media-modes').ArtworkReview
  id: string
  replay?: 'resolved' | 'settings-only'
  output?: { width: number; height: number; fps?: number; frames?: number; duration?: number; audio?: boolean; subtitles?: boolean }
  models?: string[]
  references?: { role: string; path: string }[]
  createdAt: string
  engine: EngineId
  mode: TaskMode
  mediaType: 'image' | 'video'
  filename: string
  relativePath: string
  fullPath: string
  sizeBytes: number
  durationMs: number
  prompt: string
  params: Record<string, unknown>
  sourceVersionId?: string
  engineCommand?: string
}

export interface GalleryAlbum {
  id: string
  name: string
  description: string
  coverArtworkId?: string
  artworkIds: string[]
  artworkCount: number
  hidden: boolean
  locked: boolean
  unlocked: boolean
  createdAt: string
  updatedAt: string
}

export interface AlbumsListResponse {
  albums: GalleryAlbum[]
  protectedArtworkIds: string[]
  hiddenCount: number
  unlockedCount: number
}

export interface StudioTask {
  id: string
  step: 'generate' | 'cutout' | 'review' | 'refine' | 'verify' | 'save'
  memoryDecision?: import('../../execution/resources').MemoryDecision
  interrupted?: boolean
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unavailable'
  progress?: number
  stage?: string
  request: Record<string, unknown> & { engine: EngineId; mode: TaskMode; prompt: string; dryRun?: boolean; turnaround?: TurnaroundTag }
  hardwareProfileId: string
  ramTierGb?: number | null
  ramGb?: number
  logs: string[]
  error?: string
  version?: ArtworkVersion
  extraVersions?: ArtworkVersion[]
  dryRunOutput?: string
  commandPreview?: string
}

export interface ResidentSettings {
  enabled: boolean
  idleUnloadMinutes: number
  keepKrea2: boolean
  keepTela: boolean
  keepMoss: boolean
}

export interface ResidentStatus {
  settings: ResidentSettings
  activeEngine: EngineId | null
  pid: number | null
  port: number | null
  loadedModelLabel: string | null
  startedAt: string | null
  lastUsedAt: string | null
  sdServerAvailable: boolean
  telaServerAvailable: boolean
  mossServerAvailable: boolean
}

export interface EngineDoctorResult {
  engine: string
  ok: boolean
  binaryPath: string
  summary: string
  details: string
}

export interface DatasetImageItem {
  filename: string
  url: string
  caption: string
  sizeBytes: number
}

export interface TrainingDataset {
  id: string
  name: string
  kind: 'character' | 'style'
  triggerWord: string
  createdAt: string
  updatedAt: string
  imageCount: number
  captionedCount: number
  images: DatasetImageItem[]
}

export interface VisionCaptionConfig {
  mode: 'local' | 'openai-api'
  apiBaseUrl: string
  apiModel: string
  localModelId: string
  language: 'en' | 'zh'
}

export interface TrainerEnvStatus {
  trainersRoot: string
  venvReady: boolean
  pythonPath: string | null
  aiToolkitReady: boolean
  musubiReady: boolean
  installing: boolean
  installLogs: string[]
  installError?: string
  captionConfig?: VisionCaptionConfig
  visionAuth?: { configured: boolean; source: string; targetName: string }
}

export interface TrainingRun {
  id: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'exported'
  request: {
    name: string
    engine: 'moss' | 'krea2'
    datasetId: string
    presetKind: 'character' | 'style'
    triggerWord: string
    steps: number
    rank: number
    learningRate: number
    resolution: number
    saveEvery: number
    sampleEvery: number
    samplePrompt?: string
    blocksToSwap?: number
    exportOnly?: boolean
  }
  currentStep: number
  totalSteps: number
  loss?: number
  stage: string
  logs: string[]
  error?: string
  runDir: string
  checkpoints: Array<{ filename: string; sizeBytes: number; step?: number; imported?: boolean }>
  samples: Array<{ filename: string; url: string }>
}
