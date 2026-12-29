import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { ENGINE_DIRS, INPUTS_ROOT, MODEL_DIRS, SETTINGS_ROOT } from '../modules/art-studio/config.js'
import { applyAgentStyle, planAgentDrawing } from '../modules/art-studio/mcp/style.js'
import { KREA_IDENTITY, KREA_NVFP4, KREA_TURBO, MOSS_EDIT_LORA, MOSS_FOUR_STEP, MOSS_SFT } from '../modules/art-studio/rules/media-modes.js'

const portrait = '线上下载/Moss-画风-光泽角色立绘.safetensors'
const detail = 'moss-masterpieces-moss-timestep.safetensors'
const bart = 'BArtstyle-KREA2-V2-1024.safetensors'
const lumen = 'Krea2_Lumen.safetensors'
const prompt = '精致二次元角色立绘'
const refs = ['source.png', 'hero.png'].map(f => path.join(INPUTS_ROOT, f))
function fixture(root: string, file: string, content = 'file') {
  const dst = path.join(root, file)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, content)
}
fixture(ENGINE_DIRS.moss, 'moss-server.exe')
for (const [engine, model, files] of [
  ['moss', MOSS_SFT, [MOSS_EDIT_LORA, MOSS_FOUR_STEP, portrait, detail]],
  ['krea2', KREA_TURBO, [KREA_IDENTITY, bart, lumen]]
] as const) {
  fixture(MODEL_DIRS[engine], 'diffusion_models/' + model.diffusionFile)
  fixture(MODEL_DIRS[engine], 'text_encoders/' + model.textEncoderFile)
  for (const file of files) fixture(MODEL_DIRS[engine], 'loras/' + file)
}
async function drawing(args: Record<string, unknown>) {
  const { plan, options } = planAgentDrawing({ prompt, ...args })
  return applyAgentStyle(plan, options)
}

it('MOSS 复刻保留原图和角色顺序，编辑适配器前置，只轻叠人像画风', async () => {
  const r = await drawing({ intent: 'recreate', refPaths: [...refs].reverse(), refRoles: ['角色', '通用'] })
  assert.deepEqual(r.refPaths, refs)
  assert.deepEqual(r.loras, [{ file: MOSS_EDIT_LORA, strength: 1 }, { file: portrait, strength: 0.45 }])
  assert.equal(r.stylePlan?.source, 'prompt')
  assert.deepEqual(r.stylePlan?.triggerWords, ['@shiyinstyle'])
  assert.ok(r.prompt.startsWith('@shiyinstyle, ' + prompt))
  const plain = await drawing({ mode: 'moss-txt2img', prompt: '@shiyinstyle, ' + prompt })
  assert.deepEqual(plain.loras?.map(l => l.file), [portrait, detail])
  assert.equal(plain.prompt.match(/@shiyinstyle/g)?.length, 1)
  assert.ok(plain.prompt.includes('masterpiece, very aesthetic'))
})

it('Krea2 柔光叠加、身份参考和明确的快速搭配互不干扰', async () => {
  const txt = { mode: 'krea2-txt2img', prompt: '梦幻柔光二次元插画' }
  const r = await drawing({ ...txt, batchCount: 2 })
  assert.deepEqual(r.loras, [{ file: bart, strength: 0.6 }, { file: lumen, strength: 0.5 }])
  assert.equal(r.aiReview, undefined)
  assert.equal((await drawing({ ...txt, prompt: '柔光写实摄影' })).loras, undefined)
  const id = await drawing({ engine: 'krea2', refPaths: [refs[1]], refRoles: ['角色'] })
  assert.deepEqual(id.loras?.map(l => l.file), [KREA_IDENTITY, bart])
  assert.equal((await drawing({ ...txt, diffusionFile: KREA_NVFP4 })).loras, undefined)
  const fast = [{ file: MOSS_FOUR_STEP, strength: 1 }]
  assert.deepEqual((await drawing({ mode: 'moss-txt2img', loras: fast, steps: 4 })).loras, fast)
})

it('保留手选的文件与强度，关闭、缺件、否定、未知底模和不确定画风不加权重', async () => {
  const mode = 'moss-txt2img'
  const loras = [{ file: portrait, strength: 0.23 }]
  const manual = await drawing({ mode, loras })
  assert.deepEqual(manual.loras, loras)
  assert.equal(manual.stylePlan?.source, 'manual')
  assert.equal((await drawing({ mode, autoStyle: false, loras })).prompt, prompt)
  assert.deepEqual((await drawing({ mode, loras: [] })).loras, [])
  for (const fields of [{ autoStyle: false }, { prompt: '不要二次元，日落' }, { prompt: '海岸' },
    { prompt: '二次元插画，不用 LoRA' }, { prompt: '3D 渲染' }, { diffusionFile: 'other.safetensors' }]) {
    const r = await drawing({ mode, ...fields })
    assert.equal(r.stylePlan?.source, 'none')
    assert.equal(r.loras, undefined)
  }
  assert.throws(() => planAgentDrawing({ mode, prompt, autoStyle: 'false' }), /布尔/)
})

it('指定配方仅取画风，并重新匹配当前参考所需的编辑权重', async () => {
  const recipe = { id: 'preferred', name: '红围巾', engine: 'moss', mode: 'moss-txt2img',
    promptTemplate: '旧图专用', loras: [{ file: portrait, strength: 0.38 }] }
  fixture(SETTINGS_ROOT, 'recipes.json', JSON.stringify([recipe]))
  const args = { recipeId: recipe.id, prompt: '海边看日落' }
  const r = await drawing({ ...args, refPaths: [refs[1]], refRoles: ['角色'] })
  assert.deepEqual(r.loras, [{ file: MOSS_EDIT_LORA, strength: 1 }, ...recipe.loras])
  assert.equal(r.prompt, '@shiyinstyle, ' + args.prompt)
  assert.equal(r.stylePlan?.sourceId, recipe.id)
  assert.throws(() => planAgentDrawing({ ...args, engine: 'krea2' }), /不兼容/)
  assert.throws(() => planAgentDrawing({ ...args, loras: [] }), /手选/)
})
