import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, INPUTS_ROOT, MODEL_DIRS, SETTINGS_ROOT } from '../config.js'
import { CURATED_ONLINE_LORAS } from '../rules/catalog.js'
import { isCharacterLora } from '../rules/character-lora.js'
import { isKreaReferenceLora } from '../rules/media-modes.js'
import { TURN_VIEWS, type TurnView } from '../rules/turnaround.js'
import { assertDataFile, assertInsideRoot, assertModelFile, ValidationError, type GenerationRequest, type LoraSpec } from '../rules/validator.js'
import { scanLocalModels } from './assets.js'
import { resolveLoras } from './reference-inputs.js'

export interface CharacterProfile {
  id: string
  name: string
  engine: 'krea2' | 'moss'
  sheetPath?: string
  portraitPath?: string
  appearance: string
  avoid: string
  loras: LoraSpec[]
  triggerWords: string
  updatedAt: string
}

const profileFile = path.join(SETTINGS_ROOT, 'characters.json')

function checkId(id: unknown): asserts id is string {
  if (typeof id !== 'string' || !/^char-[0-9a-f]{32}$/.test(id)) throw new ValidationError('角色档案编号无效。')
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new ValidationError('角色档案格式错误。')
  return value as Record<string, unknown>
}

function field(value: unknown, label: string): string {
  if (value === undefined) return ''
  if (typeof value !== 'string' || /\0|<\s*(lora|image)\s*:/i.test(value)) {
    throw new ValidationError(label + '请填写纯文本，图片和 LoRA 请在档案中单独选择。')
  }
  return value.trim()
}

function picture(value: unknown, label: string) {
  if (value === undefined || value === '') return undefined
  if (typeof value !== 'string' || !path.isAbsolute(value) || !/\.(png|jpe?g|webp|bmp)$/i.test(value) ||
      /[:\0]/.test(value.slice(path.parse(value).root.length)) || value.split(/[\\/]/).includes('..')) {
    throw new ValidationError(label + '请选择已上传的 PNG、JPEG、WebP 或 BMP 文件。')
  }
  const rel = path.relative(INPUTS_ROOT, value)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) throw new ValidationError(label + '必须来自工坊 data/inputs 目录。')
  return path.resolve(value)
}

function loraList(value: unknown): LoraSpec[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new ValidationError('角色 LoRA 须为文件和强度组成的列表。')
  const seen = new Set<string>()
  return value.map(item => {
    const { file, strength } = asRecord(item)
    if (typeof file !== 'string' || !isCharacterLora(file)) throw new ValidationError('请选择角色或画风 LoRA，不能加入专用权重。')
    if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < -2 || strength > 3) {
      throw new ValidationError('LoRA 强度应在 -2 到 3 之间。')
    }
    const filename = file.replaceAll('\\', '/')
    const key = filename.toLowerCase()
    if (seen.has(key)) throw new ValidationError('同一份 LoRA 不能重复选择。')
    seen.add(key)
    return { file: filename, strength }
  })
}

function fields(data: Record<string, unknown>): Omit<CharacterProfile, 'id' | 'updatedAt'> {
  const name = field(data.name, '角色名')
  if (!name || name.length > 48) throw new ValidationError('角色名须为 1 到 48 个字符。')
  const { engine } = data
  if (engine !== 'krea2' && engine !== 'moss') throw new ValidationError('角色档案请选择 Krea2 或 MOSS。')
  const sheetPath = picture(data.sheetPath, '人设图')
  const portraitPath = picture(data.portraitPath, '全身立绘')
  if (!sheetPath && !portraitPath) throw new ValidationError('请至少上传一张人设图或单人全身立绘。')
  if (sheetPath && portraitPath && !path.relative(sheetPath, portraitPath)) {
    throw new ValidationError('人设图与单人全身立绘不能使用同一文件，请先裁出单人立绘。')
  }
  return {
    name, engine, sheetPath, portraitPath, appearance: field(data.appearance, '外观特征'),
    avoid: field(data.avoid, '禁止变化项'), loras: loraList(data.loras), triggerWords: field(data.triggerWords, '触发词')
  }
}

// 只在保存、使用时核实文件，素材被移动后仍可打开原档案修正。
function checkPicture(file: string, label: string) {
  assertInsideRoot(INPUTS_ROOT, DATA_ROOT, '角色素材目录')
  assertInsideRoot(file, INPUTS_ROOT, label)
  if (!fs.statSync(assertDataFile(file, label)).size) throw new ValidationError(label + '为空，请重新上传。')
}

function checkWeights(profile: CharacterProfile) {
  const { engine, loras } = profile
  assertInsideRoot(MODEL_DIRS[engine], DATA_ROOT, '角色模型目录')
  assertInsideRoot(path.join(MODEL_DIRS[engine], 'loras'), MODEL_DIRS[engine], '角色权重目录')
  if (!loras.length) return
  const local = scanLocalModels(engine).loras
  for (const { file } of loras) {
    const match = local.find(item => item.filename === file)
    const name = path.basename(file).toLowerCase()
    const known = CURATED_ONLINE_LORAS.find(item => item.filename.toLowerCase() === name)
    if (!match?.sizeBytes || (known && known.engine !== engine) || !isCharacterLora(file, match.category, engine)) {
      throw new ValidationError('角色 LoRA 不存在、为空或与 ' + engine + ' 不匹配，请重新选择：' + file)
    }
    assertModelFile(engine, 'loras', file)
  }
}

export function listCharacters(): CharacterProfile[] {
  assertInsideRoot(SETTINGS_ROOT, DATA_ROOT, '角色档案目录')
  const stat = fs.lstatSync(profileFile, { throwIfNoEntry: false })
  if (!stat) return []
  if (!stat.isFile()) throw new ValidationError('角色档案须为本地文件。')
  const raw = fs.readFileSync(profileFile, 'utf8')
  try {
    const all: unknown = JSON.parse(raw)
    if (!Array.isArray(all)) throw new Error()
    const ids = new Set<string>()
    return all.map(item => {
      const data = asRecord(item)
      const { id, updatedAt } = data
      checkId(id)
      if (ids.has(id) || typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) throw new Error()
      ids.add(id)
      return { id, ...fields(data), updatedAt }
    })
  } catch {
    throw new ValidationError('角色档案文件损坏或编号重复，请检查 data/settings/characters.json。原文件未改动。')
  }
}

function writeCharacters(profiles: CharacterProfile[]) {
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  const temp = profileFile + '.' + randomUUID() + '.tmp'
  const output = fs.openSync(temp, 'wx')
  try {
    try {
      fs.writeFileSync(output, JSON.stringify(profiles, null, 2))
      fs.fsyncSync(output)
    } finally {
      fs.closeSync(output)
    }
    fs.renameSync(temp, profileFile)
  } catch (error) {
    fs.unlinkSync(temp)
    throw error
  }
}

export function getCharacter(id: string): CharacterProfile {
  checkId(id)
  const found = listCharacters().find(item => item.id === id)
  if (!found) throw new ValidationError('角色档案不存在或已删除，请重新选择。')
  return found
}

export function saveCharacter(body: unknown): CharacterProfile {
  const data = asRecord(body)
  const all = listCharacters()
  if (data.id !== undefined) {
    checkId(data.id)
    const old = all.find(item => item.id === data.id)
    if (!old) throw new ValidationError('角色档案不存在或已删除，请重新选择。')
    if (data.updatedAt !== old.updatedAt) throw new ValidationError('角色档案已更新，请重新打开后再编辑。')
  } else if (data.updatedAt !== undefined) throw new ValidationError('编辑角色档案时缺少编号。')
  const id = data.id ?? 'char-' + randomUUID().replaceAll('-', '')
  const updatedAt = new Date(Math.max(Date.now(), all.length ? Date.parse(all[0].updatedAt) + 1 : 0)).toISOString()
  const profile = { id, ...fields(data), updatedAt }
  if (profile.sheetPath) checkPicture(profile.sheetPath, '人设图')
  if (profile.portraitPath) checkPicture(profile.portraitPath, '全身立绘')
  if (profile.loras.length) checkWeights(profile)
  writeCharacters([profile, ...all.filter(item => item.id !== id)])
  return profile
}

export function deleteCharacter(id: string): boolean {
  checkId(id)
  const all = listCharacters()
  const rest = all.filter(profile => profile.id !== id)
  if (rest.length === all.length) return false
  writeCharacters(rest)
  return true
}

const turnDirections: Record<TurnView, string> = {
  front: '正面全身（front view）。头、胸、髋和双脚正对镜头，双眼平视，左右肩齐平。',
  side: '严格 90° 侧面全身（left-facing profile）。头、胸、髋和双脚一致朝向画面左侧，鼻尖与鞋尖向左，只见近侧一只眼，远侧肢体自然遮挡。',
  back: '严格 180° 背面全身（rear view）。人物完全背向镜头，后脑、双肩背部、后腰和鞋跟朝向镜头。头与躯干同向，不回头，不露五官。'
}

export function planCharacter(id: string, prompt: string, view?: TurnView): GenerationRequest {
  if (view !== undefined && !TURN_VIEWS.includes(view)) throw new ValidationError('请选择正面、侧面或背面。')
  const profile = getCharacter(id)
  const { engine, portraitPath, appearance, avoid, triggerWords } = profile
  if (!portraitPath) {
    if (profile.sheetPath) checkPicture(profile.sheetPath, '人设图')
    throw new ValidationError('档案只有人设图，请先从人设图裁出单人全身立绘并保存，不能直接使用九区排版。')
  }
  checkPicture(portraitPath, '全身立绘')
  checkWeights(profile)
  const krea = engine === 'krea2'
  const action = field(prompt, '动作')
  const request = resolveLoras({
    characterId: id, characterName: profile.name,
    engine, mode: krea ? 'krea2-ref' : 'moss-ref-edit', refPaths: [portraitPath], refRoles: ['角色'],
    width: 832, height: 1248, steps: krea ? 8 : 20, cfg: krea ? 1 : 4, loras: profile.loras,
    negativePrompt: krea ? undefined : '人物出框，裁切，额外的首饰，额外的肢体，拼贴，多人，文字，投影',
    prompt: [
      triggerWords,
      view && turnDirections[view],
      view ? '按指定视角重新绘制单人全身立绘，替换参考图的姿势与朝向。保持同一角色的体型比例、发型发色、服装配色、配饰位置与画风。只画此视角可见的特征。'
        : '只画参考图中同一位角色的单人全身立绘，保持五官、发型发色、体型比例、服装配色与配饰一致。',
      appearance && '外观特征为' + appearance,
      view ? '平视正交投影，只画一个视角。中立站姿，双臂自然下垂稍离躯干，双腿不交叉，双脚平行，鞋底落在同一水平线上。'
        : action || '正面中立站姿，双手自然垂下，双脚平行稍分开，双腿不交叉。',
      avoid && '禁止变化项为' + avoid,
      '镜头稍拉远，单人居中，人物高度约占画面八成。从头顶到鞋底完整入画，发梢、衣摆和原有的附属结构与画框四边都留有空隙，不增加配饰或肢体。浅色纯底，无投影、文字、边框或分格。'
    ].filter(Boolean).join('\n')
  })
  if (krea) request.loras = request.loras?.map(l => isKreaReferenceLora(l.file) ? { ...l, strength: 1 } : l)
  return request
}
