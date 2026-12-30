import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { INPUTS_ROOT, MODEL_DIRS, SETTINGS_ROOT } from '../modules/art-studio/config.js'
import { deleteCharacter, getCharacter, listCharacters, planCharacter, saveCharacter } from '../modules/art-studio/execution/characters.js'
import { resolveLoras } from '../modules/art-studio/execution/reference-inputs.js'
import { isCharacterLora } from '../modules/art-studio/rules/character-lora.js'
import { KREA_CONTROL_FILES, KREA_IDENTITY, KREA_STYLE, MOSS_EDIT_LORA, MOSS_FOUR_STEP } from '../modules/art-studio/rules/media-modes.js'

function fixture(root: string, file: string, contents = file) {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, contents)
  return full
}

const sheetPath = fixture(INPUTS_ROOT, '原设.png')
const portraitPath = fixture(INPUTS_ROOT, '全身.png')
const first = { name: '云', engine: 'krea2', sheetPath, portraitPath }
const second = { name: '星', engine: 'moss', portraitPath: fixture(INPUTS_ROOT, '星.jpg') }
const cloud = { file: '角色/云.safetensors', strength: 0.65 }
const style = { file: '画风/Krea2_Lumen.safetensors', strength: 0.3 }
const star = { file: '星.safetensors', strength: 0.45 }
const cloudFile = fixture(MODEL_DIRS.krea2, 'loras/' + cloud.file)
fixture(MODEL_DIRS.krea2, 'loras/' + style.file)
fixture(MODEL_DIRS.moss, 'loras/' + star.file)
const identity = fixture(MODEL_DIRS.krea2, 'loras/' + KREA_IDENTITY)
fixture(MODEL_DIRS.moss, 'loras/' + MOSS_EDIT_LORA)

it('两位角色可建档、修改和切换。重绘锁定当时的角色、立绘、触发词、手选强度及引擎适配器', () => {
  assert.deepEqual(listCharacters(), [])
  const a = saveCharacter({ ...first, appearance: '银色长发', avoid: '加项链', loras: [cloud, style], triggerWords: 'cloud-girl' })
  const b = saveCharacter({ ...second, appearance: '蓝色短发', loras: [star], triggerWords: 'star-girl' })
  assert.deepEqual(listCharacters(), [b, a])
  const draw = planCharacter(a.id, '向左挥手')
  assert.deepEqual([draw.characterId, draw.characterName, draw.engine, draw.mode], [a.id, a.name, 'krea2', 'krea2-ref'])
  assert.deepEqual([draw.width, draw.height, draw.steps, draw.cfg], [832, 1248, 8, 1])
  assert.deepEqual(draw.refPaths, [portraitPath])
  assert.deepEqual(draw.refRoles, ['角色'])
  assert.deepEqual(draw.loras, [{ file: KREA_IDENTITY, strength: 1 }, cloud, style])
  assert.deepEqual(resolveLoras(draw), draw)
  assert.match(draw.prompt, /cloud-girl[\s\S]*银色长发[\s\S]*向左挥手[\s\S]*禁止.*加项链/)
  assert.doesNotMatch(draw.prompt, /star-girl|蓝色短发|正面中立/)
  const other = planCharacter(b.id, '')
  assert.deepEqual([other.characterId, other.characterName, other.engine, other.mode, other.steps, other.cfg],
    [b.id, b.name, 'moss', 'moss-ref-edit', 20, 4])
  assert.deepEqual(other.refPaths, [b.portraitPath])
  assert.deepEqual(other.refRoles, ['角色'])
  assert.deepEqual(other.loras, [{ file: MOSS_EDIT_LORA, strength: 1 }, star])
  assert.match(other.prompt, /star-girl[\s\S]*正面中立[\s\S]*完整入画.*浅色纯底.*无投影/)
  assert.doesNotMatch(other.prompt, /cloud-girl|银色长发/)
  const edited = saveCharacter({ ...a, name: '云朵', loras: [], triggerWords: '' })
  assert.equal(edited.id, a.id)
  assert.notEqual(edited.updatedAt, a.updatedAt)
  assert.deepEqual(getCharacter(a.id), edited)
  assert.deepEqual(getCharacter(b.id), b)
  assert.throws(() => saveCharacter(a), /已更新/)
  assert.throws(() => saveCharacter({ ...b, id: a.id }), /已更新/)
  assert.throws(() => saveCharacter({ ...first, id: a.id }), /已更新/)
  assert.equal(deleteCharacter(a.id), true)
  assert.equal(deleteCharacter(a.id), false)
  assert.throws(() => saveCharacter(edited), /不存在/)
  assert.throws(() => planCharacter(a.id, ''), /不存在/)
  assert.deepEqual(listCharacters(), [b])
  assert.deepEqual(draw.loras, [{ file: KREA_IDENTITY, strength: 1 }, cloud, style])
  assert.equal(draw.characterName, '云')
  for (const file of [sheetPath, portraitPath, cloudFile, identity]) assert.ok(fs.statSync(file).size)
  deleteCharacter(b.id)
})

it('九区人设允许单独建档，裁出单人立绘后方可重绘。素材和适配器失效可重新选择', () => {
  const sheet = saveCharacter({ ...first, portraitPath: undefined })
  assert.throws(() => planCharacter(sheet.id, ''), /裁出单人全身立绘/)
  const image = fixture(INPUTS_ROOT, '裁出.png')
  const special = fixture(MODEL_DIRS.krea2, 'loras/暂用.safetensors')
  const saved = saveCharacter({ ...sheet, portraitPath: image, loras: [{ file: '暂用.safetensors', strength: 1 }] })
  assert.deepEqual(planCharacter(saved.id, '').refPaths, [image])
  fs.renameSync(image, image + '.moved')
  assert.throws(() => planCharacter(saved.id, ''), /全身立绘不存在/)
  const fixed = saveCharacter({ ...getCharacter(saved.id), portraitPath })
  fs.renameSync(special, special + '.moved')
  assert.throws(() => planCharacter(fixed.id, ''), /LoRA.*不存在/)
  saveCharacter({ ...getCharacter(fixed.id), loras: [cloud] })
  fs.renameSync(identity, identity + '.moved')
  try {
    assert.throws(() => planCharacter(fixed.id, ''), /适配器缺失/)
  } finally {
    fs.renameSync(identity + '.moved', identity)
  }
  assert.deepEqual(planCharacter(fixed.id, '').loras, [{ file: KREA_IDENTITY, strength: 1 }, cloud])
  deleteCharacter(saved.id)
})

it('拒绝越界、空文件、错配引擎和专用权重，避免编号异常或损坏文件覆盖档案', () => {
  assert.throws(() => saveCharacter({ ...first, id: '../other' }), /编号/)
  assert.throws(() => deleteCharacter(''), /编号/)
  assert.throws(() => saveCharacter({ ...first, engine: 'tela' }), /Krea2 或 MOSS/)
  assert.throws(() => saveCharacter({ name: first.name, engine: first.engine }), /至少上传/)
  assert.throws(() => saveCharacter({ ...first, sheetPath: portraitPath }), /同一文件/)
  assert.throws(() => saveCharacter({ ...first, portraitPath: fixture(SETTINGS_ROOT, 'outside.png') }), /inputs/)
  assert.throws(() => saveCharacter({ ...first, portraitPath: fixture(INPUTS_ROOT, 'empty.png', '') }), /为空/)
  assert.throws(() => saveCharacter({ ...first, triggerWords: '<lora:star:1>' }), /纯文本/)
  assert.throws(() => saveCharacter({ ...first, loras: [star] }), /不匹配/)
  const misplaced = { file: 'Krea2_Lumen.safetensors', strength: 0.3 }
  fixture(MODEL_DIRS.moss, 'loras/' + misplaced.file)
  assert.throws(() => saveCharacter({ ...second, loras: [misplaced] }), /不匹配/)
  assert.throws(() => saveCharacter({ ...first, loras: [cloud, cloud] }), /重复/)
  assert.throws(() => saveCharacter({ ...first, loras: [{ ...cloud, strength: 4 }] }), /强度/)
  assert.equal(isCharacterLora(cloud.file, '角色'), true)
  assert.equal(isCharacterLora(cloud.file, '加速'), false)
  for (const file of [KREA_IDENTITY, KREA_STYLE, KREA_CONTROL_FILES.pose, MOSS_EDIT_LORA, MOSS_FOUR_STEP,
    'moss_image_color_depth_control.safetensors', 'MOSS_Image_Turbo_LoRA.safetensors', '../outside.safetensors']) {
    assert.equal(isCharacterLora(file), false)
    assert.throws(() => saveCharacter({ ...first, loras: [{ file, strength: 1 }] }), /专用权重/)
  }
  assert.deepEqual(listCharacters(), [])
  const data = fixture(SETTINGS_ROOT, 'characters.json', '{')
  try {
    assert.throws(() => saveCharacter(first), /损坏/)
    assert.equal(fs.readFileSync(data, 'utf8'), '{')
  } finally {
    fs.writeFileSync(data, '[]')
  }
})
