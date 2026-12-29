import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { DATA_ROOT, OUTPUTS_ROOT, PROJECT_ROOT, SETTINGS_ROOT, STUDIO_PREFS_FILE } from '../modules/art-studio/config.js'
import { listStyleRecipes, readStyleSource } from '../modules/art-studio/mcp/style-source.js'
import { KREA_CONTROL_FILES, KREA_IDENTITY, KREA_STYLE, MOSS_EDIT_LORA, MOSS_FOUR_STEP } from '../modules/art-studio/rules/media-modes.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
const style = { file: '画风/ink.safetensors', strength: 0.72 }
const light = { file: 'light.safetensors', strength: 0.38 }
const save = (name: string, records: unknown) => fs.writeFileSync(path.join(SETTINGS_ROOT, name), JSON.stringify(records))

it('网页配方只列出可用摘要，精确按 ID 复用生效的画风和强度，不带提示词、模型或专用权重', () => {
  const recipe = { id: 'first', name: '同名配方', engine: 'krea2', mode: 'krea2-ref', promptTemplate: '旧提示词',
    diffusionFile: 'old.safetensors', loras: [
      { ...style, enabled: true, note: '旧信息' }, { file: 'off', enabled: false, strength: 1 }, light,
      ...[KREA_IDENTITY, KREA_STYLE, KREA_CONTROL_FILES.pose, 'krea2_general_edit_v2_r64.safetensors']
        .map(file => ({ file: '专用/' + file, strength: 0.9 }))
    ] }
  save('recipes.json', [recipe, { ...recipe, id: 'second', engine: 'moss', mode: 'moss-txt2img', loras: [light] },
    { ...recipe, id: 'none', loras: [{ file: MOSS_FOUR_STEP, strength: 1 }] },
    { ...recipe, id: 'other', engine: 'tela', mode: 'tela-image' },
    { ...recipe, id: 'duplicate' }, { ...recipe, id: 'duplicate' },
    { ...recipe, id: 'repeat', loras: [style, { ...style, file: '画风\\INK.safetensors' }] }])
  const summary = { id: 'first', name: recipe.name, engine: 'krea2' }
  assert.deepEqual(listStyleRecipes(), [summary, { ...summary, id: 'second', engine: 'moss' }])
  assert.deepEqual(readStyleSource('first', undefined), { ...summary, kind: 'recipe', loras: [style, light] })
  assert.equal(readStyleSource(undefined, undefined), undefined)
  assert.throws(() => readStyleSource('first', 'art-1'), /只指定/)
  assert.throws(() => readStyleSource('', undefined), /配方 ID/)
  assert.throws(() => readStyleSource('duplicate', undefined), /重复/)
  assert.throws(() => readStyleSource('repeat', undefined), /重复/)
  assert.throws(() => readStyleSource('none', undefined), /没有可复用/)
  assert.throws(() => readStyleSource('other', undefined), /Krea2/)
  assert.throws(() => readStyleSource(recipe.name, undefined), /找不到/)
})

it('只从当前作品目录读所选图片的实际搭配，已删除或目录不符时拒绝', () => {
  const id = 'art-20261230000000-abc123'
  const dir = path.join(OUTPUTS_ROOT, id)
  const filename = 'output.png'
  const fullPath = path.join(dir, filename)
  const params = { engine: 'moss', mode: 'moss-ref-edit', seed: 123, prompt: '旧提示词', refPaths: ['private.png'],
    loras: [{ file: MOSS_EDIT_LORA, strength: 1 }, style, { file: MOSS_FOUR_STEP, strength: 1 }] }
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'meta.json'), JSON.stringify({
    id, filename, fullPath, sizeBytes: 7, engine: 'moss', mode: params.mode, mediaType: 'image', params
  }))
  const read = () => readStyleSource(undefined, id)
  assert.throws(() => readStyleSource(undefined, '../outside'), /版本 ID/)
  assert.throws(read, /删除/)
  fs.writeFileSync(fullPath, 'changed fixture')
  assert.throws(read, /更改/)
  fs.writeFileSync(fullPath, 'fixture')
  assert.deepEqual(read(), { kind: 'version', id, name: '作品 ' + id, engine: 'moss', loras: [style] })
  fs.writeFileSync(STUDIO_PREFS_FILE, JSON.stringify({ outputDir: path.join(DATA_ROOT, 'other') }))
  assert.throws(read, /当前作品目录/)
})

it('隐藏、锁定、缺少权限信息或相册索引损坏时，不读取作品搭配', () => {
  const id = 'art-restricted'
  const album = { id: 'album', name: '相册', artworkIds: [id], hidden: false, locked: false }
  const read = () => readStyleSource(undefined, id)
  for (const restriction of [{ hidden: true }, { locked: true }]) {
    save('albums.json', [album, { ...album, id: 'private', ...restriction }])
    assert.throws(read, /隐藏或锁定/)
  }
  save('albums.json', [{ ...album, hidden: undefined }])
  assert.throws(read, /相册权限/)
  fs.writeFileSync(path.join(SETTINGS_ROOT, 'albums.json'), '{')
  assert.throws(read, /相册权限/)
})
