import path from 'node:path'

export const PROJECT_ROOT = (process.env.NODE_TEST_CONTEXT && process.env.DSS_ART_TEST_ROOT) ||
  path.resolve(import.meta.dirname, '..', '..')
export const MODULE_ROOT = path.resolve(import.meta.dirname)
export const RUNTIME_ROOT = path.join(PROJECT_ROOT, '.runtime')
export const ENGINES_ROOT = path.join(RUNTIME_ROOT, 'engines')
export const TRAINERS_ROOT = path.join(RUNTIME_ROOT, 'trainers')
export const CACHE_ROOT = path.join(RUNTIME_ROOT, 'cache')

export const DATA_ROOT = path.join(PROJECT_ROOT, 'data')
export const MODELS_ROOT = path.join(DATA_ROOT, 'models')
export const SETTINGS_ROOT = path.join(DATA_ROOT, 'settings')
export const OUTPUTS_ROOT = path.join(DATA_ROOT, 'outputs')
export const INPUTS_ROOT = path.join(DATA_ROOT, 'inputs')
export const DERIVED_ROOT = path.join(DATA_ROOT, 'derived')
export const DATASETS_ROOT = path.join(DATA_ROOT, 'datasets')
export const TRAINING_RUNS_ROOT = path.join(DATA_ROOT, 'training-runs')
export const WEB_DIST_ROOT = path.join(PROJECT_ROOT, 'dist', 'web')

export const PROXY_FILE = path.join(SETTINGS_ROOT, 'download-proxy.txt')
export const HARDWARE_PROFILE_FILE = path.join(SETTINGS_ROOT, 'hardware-profile.json')
export const STUDIO_PREFS_FILE = path.join(SETTINGS_ROOT, 'studio-prefs.json')

export const ENGINE_DIRS = {
  tela: path.join(ENGINES_ROOT, 'tela'),
  krea2: path.join(ENGINES_ROOT, 'sd-cpp'),
  moss: path.join(ENGINES_ROOT, 'moss-infer')
} as const

export const MODEL_DIRS = {
  tela: path.join(MODELS_ROOT, 'tela'),
  krea2: path.join(MODELS_ROOT, 'krea2'),
  moss: path.join(MODELS_ROOT, 'moss')
} as const

export const SERVER_HOST = '127.0.0.1'
export const SERVER_PORT = Number(process.env.DSS_ART_STUDIO_PORT || 8736)

export type EngineId = 'krea2' | 'moss' | 'tela'
