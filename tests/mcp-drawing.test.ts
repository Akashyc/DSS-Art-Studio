import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { DATA_ROOT, ENGINE_DIRS, MODEL_DIRS, PROJECT_ROOT } from '../modules/art-studio/config.js'
import { planDrawing, importReferences } from '../modules/art-studio/mcp/drawing.js'
import { CONTROL_LORAS, KREA_IDENTITY, KREA_STYLE } from '../modules/art-studio/rules/catalog.js'
import { MOSS_EDIT_LORA } from '../modules/art-studio/rules/media-modes.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
const refPaths = ['source.png', 'character.png'].map((name) => path.join(DATA_ROOT, name))
const pair = { intent: 'recreate', prompt: '雨夜', refPaths, refRoles: ['通用', '角色'] }
for (const [engine, files] of [
  ['moss', [MOSS_EDIT_LORA]], ['krea2', [KREA_IDENTITY, KREA_STYLE, CONTROL_LORAS.pose.file]]
] as const) {
  const dir = path.join(MODEL_DIRS[engine], 'loras')
  fs.mkdirSync(dir, { recursive: true })
  for (const file of files) fs.writeFileSync(path.join(dir, file), 'fixture')
}

it('复刻按用途排列原图与人设图，原有图号冲突时不悄悄换图', () => {
  assert.throws(() => planDrawing(pair), /moss-server\.exe/)
  fs.mkdirSync(path.join(ENGINE_DIRS.moss, 'bin'), { recursive: true })
  fs.writeFileSync(path.join(ENGINE_DIRS.moss, 'bin', 'moss-server.exe'), 'fixture')
  const req = planDrawing({ ...pair, refPaths: [...refPaths].reverse(), refRoles: ['角色', '通用'] })
  assert.equal(req.mode, 'moss-ref-edit')
  assert.deepEqual(req.refPaths, refPaths)
  assert.deepEqual(req.refRoles, pair.refRoles)
  assert.match(req.prompt, /参考图 1 的构图.*参考图 2 的人设/)
  assert.deepEqual(req.loras, [{ file: MOSS_EDIT_LORA, strength: 1 }])
  assert.throws(() => planDrawing({ ...pair, refRoles: ['角色', '通用'], prompt: '图一人物，图二构图' }), /图号/)
  assert.throws(() => planDrawing({ ...pair, refPaths: [refPaths[0]] }), /角色/)
  assert.throws(() => planDrawing({ ...pair, refPaths: [refPaths[0], refPaths[0]] }), /同一文件/)
  assert.throws(() => planDrawing({ ...pair, refRoles: ['通用', '画风'] }), /人设图/)
  assert.throws(() => planDrawing({ ...pair, mode: 'moss-img2img', canvasPath: refPaths[0] }), /不会读取/)
  assert.throws(() => planDrawing({ ...pair, upscaleInputPath: refPaths[0] }), /超分/)
  assert.throws(() => planDrawing({ ...pair, videoInputPath: 'old.mp4' }), /视频/)
  assert.throws(() => planDrawing({ ...pair, loras: [{ file: MOSS_EDIT_LORA, strength: 0 }] }), /固定为 1.0/)
  assert.throws(() => planDrawing({ mode: 'moss-ref-edit', prompt: '雨夜', refPaths }), /逐张标明用途/)
  assert.deepEqual(planDrawing({ prompt: '雨夜', refPaths, refRoles: ['角色', '姿势'] }).refRoles, ['姿势', '角色'])
  assert.equal(planDrawing({ ...pair, intent: undefined, refRoles: ['服装', '背景'] }).mode, 'moss-ref-edit')
})

it('单张图按角色、画风、姿势选适配器，普通文生图不附加 LoRA', () => {
  const single = { refPaths: [refPaths[0]], prompt: '雨夜' }
  for (const [role, file] of [['角色', KREA_IDENTITY], ['画风', KREA_STYLE], ['姿势', CONTROL_LORAS.pose.file]]) {
    const req = planDrawing({ ...single, refRoles: [role] })
    assert.equal(req.mode, 'krea2-ref')
    assert.equal(req.controlType, role === '姿势' ? 'pose' : undefined)
    assert.deepEqual(req.loras, [{ file, strength: role === '姿势' ? 0.6 : 0.9 }])
  }
  const identity = { ...single, refRoles: ['角色'] }
  const loras = [{ file: KREA_IDENTITY, strength: 0.84 }]
  assert.deepEqual(planDrawing({ ...identity, loras }).loras, loras)
  assert.throws(() => planDrawing({ ...identity, controlType: 'pose' }), /控制图/)
  assert.throws(() => planDrawing({ ...single, mode: 'krea2-ref' }), /明确参考用途/)
  assert.throws(() => planDrawing({ ...identity, prompt: '<lora:style:1>' }), /loras 列表/)
  assert.throws(() => planDrawing({ ...identity, loras: [{ file: KREA_STYLE, strength: 1 }] }), /冲突/)
  const text = { engine: 'moss', mode: 'moss-txt2img', prompt: '画一张新角色的人设图' }
  assert.equal(planDrawing(text).loras, undefined)
  assert.equal(planDrawing({ ...text, prompt: '不用参考图，保持构图一致' }).mode, 'moss-txt2img')
  assert.equal(planDrawing({ ...text, prompt: '不要使用人设图，构图一样' }).mode, 'moss-txt2img')
  assert.throws(() => planDrawing({ ...text, prompt: '用人设图复刻原图' }), /两张/)
  assert.throws(() => planDrawing({ ...text, prompt: '按参考图绘制' }), /没有收到/)
  assert.throws(() => planDrawing({ ...identity, prompt: '按图二绘制' }), /只收到 1 张/)
  const dir = path.join(MODEL_DIRS.krea2, 'loras')
  fs.mkdirSync(path.join(dir, 'people'))
  fs.renameSync(path.join(dir, KREA_IDENTITY), path.join(dir, 'people', KREA_IDENTITY))
  assert.equal(planDrawing(identity).loras?.[0].file, 'people/' + KREA_IDENTITY)
})

it('只向本机导入明确指定的静态图，先检查所有文件，缺图、伪装文件和远程服务不上传', async (t) => {
  const source = path.join(PROJECT_ROOT, 'source.png')
  const second = path.join(PROJECT_ROOT, 'second.png')
  const uploaded = path.join(DATA_ROOT, 'imported.png')
  fs.writeFileSync(source, Buffer.from('89504e470d0a1a0a0000000d', 'hex'))
  fs.writeFileSync(refPaths[1], 'already imported')
  const send = t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.redirect, 'error')
    fs.writeFileSync(uploaded, Buffer.from(await options.body.arrayBuffer()))
    return Response.json({ fullPath: uploaded })
  })
  const local = 'http://127.0.0.1:12345'
  const req = planDrawing({ ...pair, refPaths: [source, second] })
  await assert.rejects(importReferences(req, local), /角色.*不存在/)
  fs.writeFileSync(second, 'not an image')
  await assert.rejects(importReferences(req, local), /格式不符/)
  await assert.rejects(importReferences(req, 'https://example.invalid'), /本机/)
  assert.equal(send.mock.callCount(), 0)
  const result = await importReferences({ ...req, refPaths: [source, refPaths[1]] }, local)
  assert.deepEqual(result.refPaths, [uploaded, refPaths[1]])
  assert.deepEqual(result.refSourceNames, ['source.png', 'character.png'])
  assert.deepEqual(fs.readFileSync(uploaded), fs.readFileSync(source))
  assert.equal(send.mock.callCount(), 1)
})
