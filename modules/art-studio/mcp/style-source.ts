import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, SETTINGS_ROOT } from '../config.js'
import { listRecipes, type StudioRecipe } from '../execution/recipes.js'
import { getActiveOutputRoot, getArtworkVersion } from '../execution/versions.js'
import { CURATED_ONLINE_LORAS, FRIENDLY_LORA_META } from '../rules/catalog.js'
import { isMossEditLora, isMediaTool, TASK_MODES, type TaskMode } from '../rules/media-modes.js'
import { assertInsideRoot, type LoraSpec } from '../rules/validator.js'

type StyleRecipe = { id: string; name: string; engine: 'moss' | 'krea2' }
type StyleSource = StyleRecipe & { kind: 'recipe' | 'version'; loras: LoraSpec[] }

// 参考、控制、编辑和加速权重由新任务的用途决定，不能把上次的适配器一起带过来。
const dedicated = new Set([
  ...Object.entries(FRIENDLY_LORA_META).map(([filename, meta]) => ({ filename, category: meta.category })),
  ...CURATED_ONLINE_LORAS
].filter(m => /^(参考|编辑|控制|加速|角色)/.test(m.category)).map(m => m.filename.toLowerCase()))

function drawingEngine(engine: string, mode: TaskMode): StyleRecipe['engine'] {
  if ((engine !== 'moss' && engine !== 'krea2') || !TASK_MODES.includes(mode) ||
      !mode.startsWith(engine + '-') || isMediaTool(mode)) {
    throw new Error('只能复用 Krea2 或 MOSS 绘画的 LoRA 搭配。')
  }
  return engine
}

function styleWeights(items?: StudioRecipe['loras']): LoraSpec[] {
  const result: LoraSpec[] = []
  const seen = new Set<string>()
  if (items !== undefined && !Array.isArray(items)) throw new Error('所选搭配的 LoRA 列表无效。')
  for (const item of items ?? []) {
    if (item?.enabled === false) continue
    if (!item || (item.enabled !== undefined && item.enabled !== true) || typeof item.file !== 'string' ||
        !item.file || item.file !== item.file.trim() || /[:\0]/.test(item.file) ||
        item.file.split(/[\\/]/).some(p => !p || p === '.' || p === '..') ||
        !Number.isFinite(item.strength) || item.strength < -2 || item.strength > 3) {
      throw new Error('所选搭配的 LoRA 文件名或强度无效。')
    }
    const key = item.file.replace(/\\/g, '/').toLowerCase()
    const name = path.basename(key)
    if (!item.strength || isMossEditLora(name) || dedicated.has(name) ||
        /identity_edit|general_edit|style_reference|controlnet|dwd_adapter/.test(name)) continue
    if (seen.has(key)) throw new Error('所选搭配重复指定了同一 LoRA，请核对原配置。')
    seen.add(key)
    result.push({ file: item.file, strength: item.strength })
  }
  if (!result.length) throw new Error('所选作品或配方没有可复用的画风 LoRA，请另选搭配或取消指定。')
  return result
}

function recipeIndex() {
  const index = new Map<string, StudioRecipe | null>()
  for (const r of listRecipes()) {
    if (typeof r?.id === 'string' && r.id.trim()) index.set(r.id, index.has(r.id) ? null : r)
  }
  return index
}

function fromRecipe(r: StudioRecipe): StyleSource {
  if (typeof r.name !== 'string' || !r.name.trim()) throw new Error('所选配方名称无效。')
  return { kind: 'recipe', id: r.id, name: r.name, engine: drawingEngine(r.engine, r.mode), loras: styleWeights(r.loras) }
}

export function listStyleRecipes(): StyleRecipe[] {
  const result: StyleRecipe[] = []
  for (const recipe of recipeIndex().values()) {
    if (!recipe) continue
    try {
      const { id, name, engine } = fromRecipe(recipe)
      result.push({ id, name, engine })
    } catch {
      // 不可用的配方不参与推荐。明确指定时由 readStyleSource 返回具体原因。
    }
  }
  return result
}

// 相册界面允许损坏的索引回退为空列表。Agent 无解锁权限，不能把读失败当作公开。
function assertPublic(id: string) {
  let restricted: boolean
  try {
    const file = assertInsideRoot(path.join(SETTINGS_ROOT, 'albums.json'), DATA_ROOT)
    if (!fs.lstatSync(file, { throwIfNoEntry: false })) return
    const albums = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!Array.isArray(albums) || albums.some(a => typeof a?.id !== 'string' || !a.id.trim() ||
      typeof a.name !== 'string' || !Array.isArray(a.artworkIds) ||
      a.artworkIds.some((key: unknown) => typeof key !== 'string' || !key || key !== key.trim()) ||
      typeof a.hidden !== 'boolean' || typeof a.locked !== 'boolean')) throw new Error()
    restricted = albums.some(a => (a.hidden || a.locked) && a.artworkIds.includes(id))
  } catch {
    throw new Error('无法确认相册权限，请先核对相册记录。')
  }
  if (restricted) throw new Error('不能复用隐藏或锁定相册中的作品。')
}

export function readStyleSource(recipeId: unknown, styleVersionId: unknown): StyleSource | undefined {
  if (recipeId === undefined && styleVersionId === undefined) return
  if (recipeId !== undefined && styleVersionId !== undefined) throw new Error('请只指定一个配方 ID 或作品版本 ID。')
  if (recipeId !== undefined) {
    if (typeof recipeId !== 'string' || !recipeId.trim()) throw new Error('请提供有效的配方 ID。')
    const r = recipeIndex().get(recipeId)
    if (r === null) throw new Error('配方 ID 重复，请核对网页中保存的配方。')
    if (!r) throw new Error('找不到所选配方，请检查配方 ID 或确认配方是否已删除。')
    return fromRecipe(r)
  }
  const id = styleVersionId
  if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('请提供有效的作品版本 ID。')
  assertPublic(id)
  const root = getActiveOutputRoot()
  const dir = assertInsideRoot(path.join(root, id), root)
  assertInsideRoot(path.join(dir, 'meta.json'), root)
  const version = getArtworkVersion(id)
  if (version?.id !== id || typeof version.fullPath !== 'string' || path.dirname(version.fullPath) !== dir ||
      path.basename(version.fullPath) !== version.filename) {
    throw new Error('当前作品目录中找不到该版本，作品可能已删除或记录不完整。')
  }
  const stat = fs.statSync(assertInsideRoot(version.fullPath, dir), { throwIfNoEntry: false })
  if (!stat?.isFile() || !stat.size || (version.sizeBytes !== undefined && stat.size !== version.sizeBytes)) {
    throw new Error('原作品已删除或更改，请重新选择作品。')
  }
  const { engine, mode, params } = version
  if (version.mediaType !== 'image' || params?.engine !== engine || params.mode !== mode) {
    throw new Error('所选作品并非有效的绘画版本，请另选作品。')
  }
  return { kind: 'version', id, name: '作品 ' + id, engine: drawingEngine(engine, mode), loras: styleWeights(params.loras) }
}
