import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { INPUTS_ROOT, MODEL_DIRS } from '../modules/art-studio/config.js'
import { planCharacter, saveCharacter } from '../modules/art-studio/execution/characters.js'
import { KREA_IDENTITY, MOSS_EDIT_LORA } from '../modules/art-studio/rules/media-modes.js'
import { TURN_VIEWS, type TurnView } from '../modules/art-studio/rules/turnaround.js'
import { renderPrompt } from '../modules/art-studio/rules/validator.js'

it('三视图只更换视角，沿用单人身份参考、引擎和已选权重，不带入普通立绘动作', () => {
  fs.mkdirSync(INPUTS_ROOT, { recursive: true })
  const portraitPath = path.join(INPUTS_ROOT, '全身.png')
  fs.writeFileSync(portraitPath, 'fixture')
  const lora = { file: '云.safetensors', strength: 0.65 }
  for (const engine of ['krea2', 'moss'] as const) {
    const adapter = engine === 'krea2' ? KREA_IDENTITY : MOSS_EDIT_LORA
    const dir = path.join(MODEL_DIRS[engine], 'loras')
    fs.mkdirSync(dir, { recursive: true })
    for (const file of [adapter, lora.file]) fs.writeFileSync(path.join(dir, file), 'fixture')
    const { id } = saveCharacter({ name: '云', engine, portraitPath, loras: [lora],
      appearance: '银发', avoid: '添加披风', triggerWords: 'cloud-girl' })
    const [front, side, back] = TURN_VIEWS.map(view => {
      const request = planCharacter(id, '抬手挥舞', view)
      assert.equal(request.characterId, id)
      assert.equal(request.engine, engine)
      assert.deepEqual(request.refPaths, [portraitPath])
      assert.deepEqual(request.refRoles, ['角色'])
      assert.deepEqual(request.loras, [{ file: adapter, strength: 1 }, lora])
      const text = renderPrompt(request)
      assert.match(text, /^cloud-girl\n.*全身/)
      assert.match(text, /银发[\s\S]*平视正交.*中立站姿.*鞋底.*水平线[\s\S]*禁止.*添加披风/)
      assert.doesNotMatch(text, /正面中立站姿|抬手挥舞|三视图/)
      return text
    })
    assert.match(front, /正面全身.*正对镜头/)
    assert.match(side, /90° 侧面全身.*画面左侧.*一只眼/)
    assert.match(back, /180° 背面全身.*背向镜头.*不回头/)
    assert.throws(() => planCharacter(id, '', 'sheet' as TurnView), /请选择正面/)
    assert.match(planCharacter(id, '抬手挥舞').prompt, /抬手挥舞/)
  }
})
