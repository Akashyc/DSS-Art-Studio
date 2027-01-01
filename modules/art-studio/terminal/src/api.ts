import type {
  AlbumsListResponse,
  ArtworkVersion,
  AssetInventoryResponse,
  CharacterProfile, PortraitRequest, TurnaroundRequest, TurnaroundSet,
  DownloadState,
  EngineDoctorResult,
  EngineId,
  GalleryAlbum,
  HardwareProfile, HardwareOptions,
  LoraDownloadJob,
  OnlineLoraItem,
  ProxySettings,
  ResidentSettings,
  StudioRecipe,
  StudioTask,
  SystemResources
} from './types'

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
    ...init
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error(data?.error || `请求失败 (${res.status})`)
  }
  return data as T
}

export const api = {
  getAssets: () => requestJson<AssetInventoryResponse>('/api/assets'),
  scanAssets: () => requestJson<AssetInventoryResponse>('/api/assets/scan', { method: 'POST' }),
  startDownload: (assetId: string) =>
    requestJson<DownloadState>('/api/assets/download', { method: 'POST', body: JSON.stringify({ assetId }) }),
  pauseDownload: (assetId: string) =>
    requestJson('/api/assets/pause', { method: 'POST', body: JSON.stringify({ assetId }) }),
  cancelDownload: (assetId: string) =>
    requestJson('/api/assets/cancel', { method: 'POST', body: JSON.stringify({ assetId }) }),
  deleteAsset: (assetId: string) =>
    requestJson('/api/assets/delete', { method: 'POST', body: JSON.stringify({ assetId }) }),
  saveProxy: (settings: ProxySettings) =>
    requestJson<ProxySettings>('/api/settings/proxy', { method: 'POST', body: JSON.stringify(settings) }),
  testProxy: (settings: ProxySettings) =>
    requestJson<{ ok: boolean; latencyMs: number; bytes: number; url: string; error?: string }>(
      '/api/settings/proxy/test',
      { method: 'POST', body: JSON.stringify(settings) }
    ),
  getHardware: () => requestJson<HardwareOptions>('/api/hardware'),
  setHardware: (profileId: HardwareProfile['id'], ramTierGb: number | null) =>
    requestJson<{ active: HardwareProfile }>('/api/hardware', { method: 'POST', body: JSON.stringify({ profileId, ramTierGb }) }),
  getResources: () => requestJson<SystemResources>('/api/resources'),
  doctorEngines: () => requestJson<Record<EngineId, EngineDoctorResult>>('/api/engines/doctor'),
  getMcpConfig: () =>
    requestJson<{
      serviceUrl: string
      entryPath: string
      genericJson: Record<string, unknown>
      codexCmd: string
      tools: Array<{ name: string; desc: string }>
    }>('/api/mcp/config'),
  getOutputDir: () => requestJson<{ outputDir: string; defaultOutputDir: string }>('/api/settings/output-dir'),
  saveOutputDir: (outputDir: string) =>
    requestJson<{ outputDir: string; defaultOutputDir: string }>('/api/settings/output-dir', {
      method: 'POST',
      body: JSON.stringify({ outputDir })
    }),
  openOutputDir: () => requestJson<{ ok: boolean; outputDir: string }>('/api/settings/output-dir/open', { method: 'POST' }),
  getCivitaiAuth: () =>
    requestJson<{ configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string }>(
      '/api/settings/civitai-auth'
    ),
  refreshCivitaiAuth: () =>
    requestJson<{ configured: boolean; source: 'env' | 'windows-credential' | 'none'; targetName: string }>(
      '/api/settings/civitai-auth/refresh',
      { method: 'POST' }
    ),
  openCredentialManager: () =>
    requestJson<{ ok: boolean }>('/api/settings/civitai-auth/open-manager', { method: 'POST' }),
  getResidentStatus: () => requestJson<import('./types').ResidentStatus>('/api/settings/resident'),
  saveResidentSettings: (settings: Partial<ResidentSettings>) =>
    requestJson<import('./types').ResidentStatus>('/api/settings/resident', {
      method: 'POST',
      body: JSON.stringify(settings)
    }),
  unloadResident: () =>
    requestJson<{ unloaded: boolean; status: import('./types').ResidentStatus }>('/api/settings/resident/unload', {
      method: 'POST'
    }),
  uploadInput: (dataUrl: string, kind: 'input' | 'mask' = 'input') =>
    requestJson<{ filename: string; fullPath: string; url: string; sizeBytes: number }>('/api/inputs/upload', {
      method: 'POST',
      body: JSON.stringify({ dataUrl, kind })
    }),
  listCharacters: () => requestJson<CharacterProfile[]>('/api/characters'),
  saveCharacter: (body: Omit<CharacterProfile, 'id' | 'updatedAt'> & { id?: string; updatedAt?: string }) =>
    requestJson<CharacterProfile>('/api/characters', { method: 'POST', body: JSON.stringify(body) }),
  deleteCharacter: (id: string) => requestJson('/api/characters/' + encodeURIComponent(id), { method: 'DELETE' }),
  characterImage: (path: string) => {
    const parts = path.replaceAll('\\', '/').split(/\/data\/inputs\//i)
    return '/files/inputs/' + parts.at(-1)!.split('/').map(encodeURIComponent).join('/')
  },
  uploadCharacterImage: async (file: File) => {
    const { fullPath } = await requestJson<{ fullPath: string }>('/api/inputs/upload-file?filename=' + encodeURIComponent(file.name), {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' }, body: file
    })
    return { path: fullPath }
  },
  portraitStatus: () => requestJson<{ runtime: boolean; anime: boolean; matting: boolean }>('/api/portraits/status'),
  submitPortrait: (body: PortraitRequest) =>
    requestJson<StudioTask>('/api/portraits', { method: 'POST', body: JSON.stringify(body) }),
  getTurnaround: (characterId: string) =>
    requestJson<TurnaroundSet | null>('/api/turnarounds?characterId=' + encodeURIComponent(characterId)),
  submitTurnaround: (body: TurnaroundRequest) =>
    requestJson<TurnaroundSet>('/api/turnarounds', { method: 'POST', body: JSON.stringify(body) }),
  listTasks: () => requestJson<StudioTask[]>('/api/tasks'),
  getTask: (id: string) => requestJson<StudioTask>('/api/tasks/' + encodeURIComponent(id)),
  retryTask: (id: string) => requestJson<StudioTask>('/api/tasks/' + encodeURIComponent(id) + '/retry', { method: 'POST' }),
  submitTask: (payload: Record<string, unknown>) =>
    requestJson<StudioTask>('/api/tasks', { method: 'POST', body: JSON.stringify(payload) }),
  cancelTask: (id: string) => requestJson('/api/tasks/' + encodeURIComponent(id) + '/cancel', { method: 'POST' }),
  removeTask: (id: string) => requestJson('/api/tasks/' + encodeURIComponent(id), { method: 'DELETE' }),
  clearFinishedTasks: () => requestJson<{ ok: boolean; removed: number }>('/api/tasks/clear', { method: 'POST' }),
  listGallery: () => requestJson<ArtworkVersion[]>('/api/gallery'),
  deleteGalleryItem: (id: string) =>
    requestJson('/api/gallery/' + encodeURIComponent(id), { method: 'DELETE' }),
  listAlbums: (tokens: string[] = []) =>
    requestJson<AlbumsListResponse>('/api/albums', {
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined
    }),
  createAlbum: (payload: { name: string; description?: string; hidden?: boolean; password?: string }, tokens: string[] = []) =>
    requestJson<AlbumsListResponse & { album: GalleryAlbum }>('/api/albums', {
      method: 'POST',
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined,
      body: JSON.stringify(payload)
    }),
  updateAlbum: (
    id: string,
    payload: {
      name?: string
      description?: string
      hidden?: boolean
      coverArtworkId?: string | null
      password?: string
      currentPassword?: string
      removePassword?: boolean
    },
    tokens: string[] = []
  ) =>
    requestJson<AlbumsListResponse & { album: GalleryAlbum }>('/api/albums/' + encodeURIComponent(id), {
      method: 'PATCH',
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined,
      body: JSON.stringify(payload)
    }),
  deleteAlbum: (id: string, tokens: string[] = []) =>
    requestJson<AlbumsListResponse & { ok: boolean }>('/api/albums/' + encodeURIComponent(id), {
      method: 'DELETE',
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined
    }),
  modifyAlbumItems: (id: string, action: 'add' | 'remove', artworkIds: string[], tokens: string[] = []) =>
    requestJson<AlbumsListResponse & { album: GalleryAlbum }>(`/api/albums/${encodeURIComponent(id)}/items`, {
      method: 'POST',
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined,
      body: JSON.stringify({ action, artworkIds })
    }),
  unlockAlbum: (id: string, password: string, tokens: string[] = []) =>
    requestJson<AlbumsListResponse & { ok: boolean; token?: string; album?: GalleryAlbum }>(
      `/api/albums/${encodeURIComponent(id)}/unlock`,
      {
        method: 'POST',
        headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined,
        body: JSON.stringify({ password })
      }
    ),
  lockAllAlbums: (tokens: string[] = []) =>
    requestJson<AlbumsListResponse & { ok: boolean }>('/api/albums/lock-all', {
      method: 'POST',
      headers: tokens.length ? { 'X-Album-Tokens': tokens.join(',') } : undefined
    }),
  getCuratedLoras: (engine?: EngineId) =>
    requestJson<{ items: OnlineLoraItem[]; downloads: LoraDownloadJob[] }>(
      '/api/loras/curated' + (engine ? `?engine=${engine}` : '')
    ),
  searchOnlineLoras: (
    engine: EngineId,
    q: string,
    source: 'all' | 'civitai' | 'huggingface' = 'all',
    sort: 'Most Downloaded' | 'Highest Rated' | 'Newest' = 'Most Downloaded',
    cursor?: string,
    period: 'AllTime' | 'Month' | 'Week' | 'Day' = 'Month',
    baseModel = 'all'
  ) =>
    requestJson<{ items: OnlineLoraItem[]; nextCursor?: string; hasMore: boolean; downloads: LoraDownloadJob[] }>(
      `/api/loras/search?engine=${engine}&q=${encodeURIComponent(q)}&source=${source}&sort=${encodeURIComponent(sort)}&period=${period}&baseModel=${encodeURIComponent(baseModel)}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
    ),
  deleteLocalLora: (engine: EngineId, filename: string) =>
    requestJson<{ ok: boolean; removed: string[] }>('/api/loras/delete', {
      method: 'POST',
      body: JSON.stringify({ engine, filename })
    }),
  batchDeleteLoras: (engine: EngineId, filenames: string[]) =>
    requestJson<{ ok: boolean; deletedCount: number }>('/api/loras/batch-delete', {
      method: 'POST',
      body: JSON.stringify({ engine, filenames })
    }),
  batchMoveLoras: (engine: EngineId, filenames: string[], targetCategory: string) =>
    requestJson<{ ok: boolean; movedCount: number }>('/api/loras/batch-move', {
      method: 'POST',
      body: JSON.stringify({ engine, filenames, targetCategory })
    }),
  downloadOnlineLora: (payload: {
    id: string
    engine: EngineId
    url: string
    filename: string
    targetSubdir?: string
    triggerWords?: string[]
    previewUrl?: string
    guideUrl?: string
  }) => requestJson<LoraDownloadJob>('/api/loras/download', { method: 'POST', body: JSON.stringify(payload) }),
  cancelOnlineLora: (id: string) =>
    requestJson('/api/loras/cancel', { method: 'POST', body: JSON.stringify({ id }) }),
  getFavoriteLoras: () => requestJson<string[]>('/api/loras/favorites'),
  toggleFavoriteLora: (key: string) =>
    requestJson<string[]>('/api/loras/favorites/toggle', { method: 'POST', body: JSON.stringify({ key }) }),
  listRecipes: () => requestJson<StudioRecipe[]>('/api/recipes'),
  saveRecipe: (payload: Omit<StudioRecipe, 'id' | 'createdAt'> & { id?: string }) =>
    requestJson<StudioRecipe>('/api/recipes', { method: 'POST', body: JSON.stringify(payload) }),
  deleteRecipe: (id: string) => requestJson('/api/recipes/' + encodeURIComponent(id), { method: 'DELETE' }),
  importRecipes: (recipes: StudioRecipe[]) =>
    requestJson<StudioRecipe[]>('/api/recipes/import', { method: 'POST', body: JSON.stringify({ recipes }) }),
  getTrainingEnv: () => requestJson<import('./types').TrainerEnvStatus>('/api/training/env'),
  installTrainingEnv: (target: 'all' | 'moss' | 'krea2' = 'all') =>
    requestJson<import('./types').TrainerEnvStatus>('/api/training/env/install', {
      method: 'POST',
      body: JSON.stringify({ target })
    }),
  saveCaptionConfig: (cfg: Partial<import('./types').VisionCaptionConfig>) =>
    requestJson<{ captionConfig: import('./types').VisionCaptionConfig; visionAuth: { configured: boolean; source: string; targetName: string } }>(
      '/api/training/caption-config',
      { method: 'POST', body: JSON.stringify(cfg) }
    ),
  refreshVisionAuth: () =>
    requestJson<{ configured: boolean; source: string; targetName: string }>('/api/training/vision-auth/refresh', {
      method: 'POST'
    }),
  listDatasets: () => requestJson<import('./types').TrainingDataset[]>('/api/training/datasets'),
  createDataset: (name: string, kind: 'character' | 'style', triggerWord: string) =>
    requestJson<import('./types').TrainingDataset>('/api/training/datasets', {
      method: 'POST',
      body: JSON.stringify({ name, kind, triggerWord })
    }),
  deleteDataset: (id: string) =>
    requestJson<{ ok: boolean }>('/api/training/datasets/' + encodeURIComponent(id), { method: 'DELETE' }),
  importGalleryToDataset: (datasetId: string, versionIds: string[]) =>
    requestJson<{ dataset: import('./types').TrainingDataset; imported: number }>('/api/training/datasets/import-gallery', {
      method: 'POST',
      body: JSON.stringify({ datasetId, versionIds })
    }),
  updateImageCaption: (datasetId: string, filename: string, caption: string) =>
    requestJson<import('./types').TrainingDataset>('/api/training/datasets/caption', {
      method: 'POST',
      body: JSON.stringify({ datasetId, filename, caption })
    }),
  deleteDatasetImage: (datasetId: string, filename: string) =>
    requestJson<import('./types').TrainingDataset>('/api/training/datasets/delete-image', {
      method: 'POST',
      body: JSON.stringify({ datasetId, filename })
    }),
  applyTriggerToDataset: (datasetId: string, triggerWord: string) =>
    requestJson<import('./types').TrainingDataset>('/api/training/datasets/apply-trigger', {
      method: 'POST',
      body: JSON.stringify({ datasetId, triggerWord })
    }),
  autoCaptionDataset: (datasetId: string, overwrite = false) =>
    requestJson<{ dataset: import('./types').TrainingDataset; updated: number; errors: string[] }>(
      '/api/training/datasets/auto-caption',
      { method: 'POST', body: JSON.stringify({ datasetId, overwrite }) }
    ),
  listTrainingRuns: () => requestJson<import('./types').TrainingRun[]>('/api/training/runs'),
  startTrainingRun: (payload: Record<string, unknown>) =>
    requestJson<import('./types').TrainingRun>('/api/training/runs', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  cancelTrainingRun: () => requestJson<{ ok: boolean }>('/api/training/runs/cancel', { method: 'POST' }),
  importCheckpointToLoraCenter: (runId: string, checkpointRel: string, customName?: string, sampleRel?: string) =>
    requestJson<{ destFile: string; relPath: string }>('/api/training/runs/import-lora', {
      method: 'POST',
      body: JSON.stringify({ runId, checkpointRel, customName, sampleRel })
    })
}
