import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { SETTINGS_ROOT, type EngineId } from '../config.js'
import type { LoraSpec, TaskMode } from '../rules/validator.js'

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
  loras: Array<LoraSpec & { enabled?: boolean }>
  promptTemplate?: string
  coverUrl?: string
  note?: string
}

const RECIPES_FILE = path.join(SETTINGS_ROOT, 'recipes.json')
const FAVORITES_FILE = path.join(SETTINGS_ROOT, 'lora-favorites.json')

export function listRecipes(): StudioRecipe[] {
  try {
    if (fs.existsSync(RECIPES_FILE)) {
      const raw = JSON.parse(fs.readFileSync(RECIPES_FILE, 'utf-8'))
      if (Array.isArray(raw)) return raw as StudioRecipe[]
    }
  } catch {
    // ignore
  }
  return []
}

function writeRecipes(list: StudioRecipe[]): void {
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(RECIPES_FILE, JSON.stringify(list, null, 2), 'utf-8')
}

export function saveRecipe(input: Omit<StudioRecipe, 'id' | 'createdAt'> & { id?: string }): StudioRecipe {
  const list = listRecipes()
  const recipe: StudioRecipe = {
    ...input,
    id: input.id || `rcp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`,
    createdAt: new Date().toISOString()
  }
  const idx = list.findIndex((r) => r.id === recipe.id)
  if (idx >= 0) list[idx] = recipe
  else list.unshift(recipe)
  writeRecipes(list)
  return recipe
}

export function deleteRecipe(id: string): boolean {
  const list = listRecipes()
  const next = list.filter((r) => r.id !== id)
  if (next.length === list.length) return false
  writeRecipes(next)
  return true
}

export function importRecipes(incoming: StudioRecipe[]): StudioRecipe[] {
  const existing = listRecipes()
  const byId = new Map(existing.map((r) => [r.id, r]))
  for (const item of incoming) {
    if (!item?.name || !item?.engine) continue
    const id = item.id || `rcp-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
    byId.set(id, { ...item, id, createdAt: item.createdAt || new Date().toISOString() })
  }
  const merged = Array.from(byId.values()).sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  writeRecipes(merged)
  return merged
}

export function listFavoriteLoras(): string[] {
  try {
    if (fs.existsSync(FAVORITES_FILE)) {
      const raw = JSON.parse(fs.readFileSync(FAVORITES_FILE, 'utf-8'))
      if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string')
    }
  } catch {
    // ignore
  }
  return []
}

export function toggleFavoriteLora(key: string): string[] {
  const set = new Set(listFavoriteLoras())
  if (set.has(key)) set.delete(key)
  else set.add(key)
  const list = Array.from(set)
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(FAVORITES_FILE, JSON.stringify(list, null, 2), 'utf-8')
  return list
}
