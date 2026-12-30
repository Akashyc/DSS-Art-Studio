import './isolated-root.js'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { it, type TestContext } from 'node:test'
import { INPUTS_ROOT, MODEL_DIRS, OUTPUTS_ROOT, PROJECT_ROOT, SETTINGS_ROOT } from '../modules/art-studio/config.js'
import { listCharacters, saveCharacter } from '../modules/art-studio/execution/characters.js'
import { portraitRequest } from '../modules/art-studio/execution/portrait-request.js'
import { artworkReferences } from '../modules/art-studio/execution/versions.js'
import { handleToolCall } from '../modules/art-studio/mcp/server.js'
import { KREA_IDENTITY, type PortraitRequest } from '../modules/art-studio/rules/media-modes.js'
import type { GenerationRequest } from '../modules/art-studio/rules/validator.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
const mode = 'krea2-cutout'
const original = 'art-20261230000000-123abc'
const gallery = path.join(OUTPUTS_ROOT, original, 'output.png')
const portraitPath = path.join(INPUTS_ROOT, 'portrait.png')
const sheetPath = path.join(INPUTS_ROOT, 'sheet.png')
const external = path.join(PROJECT_ROOT, '原图.png')
const uploaded = path.join(INPUTS_ROOT, '导入.png')
const lora = { file: 'cloud.safetensors', strength: 0.65 }
const weights = path.join(MODEL_DIRS.krea2, 'loras')
for (const dir of [INPUTS_ROOT, path.dirname(gallery), weights]) fs.mkdirSync(dir, { recursive: true })
for (const file of [portraitPath, sheetPath, gallery, external]) fs.writeFileSync(file, Buffer.from('89504e470d0a1a0a0000000d', 'hex'))
for (const file of [KREA_IDENTITY, lora.file]) fs.writeFileSync(path.join(weights, file), 'fixture')
fs.writeFileSync(path.join(path.dirname(gallery), 'meta.json'), JSON.stringify({ id: original, fullPath: gallery, mediaType: 'image' }))
const characterId = saveCharacter({ name: '云', engine: 'krea2', portraitPath, loras: [lora], triggerWords: 'cloud-girl' }).id
const sheetId = saveCharacter({ name: '星', engine: 'moss', sheetPath }).id

// 只替换 HTTP 传输与排队，在隔离目录中使用实际的角色、原稿和 LoRA 解析。
function service(t: TestContext) {
  const state = {
    paths: [] as string[], bodies: [] as PortraitRequest[], features: { portrait: true }, task: {} as unknown,
    status: { runtime: true, anime: true, matting: true, privatePath: PROJECT_ROOT }
  }
  t.mock.method(globalThis, 'fetch', async (url: string, options: RequestInit) => {
    const { pathname } = new URL(url)
    state.paths.push(pathname)
    switch (pathname) {
      case '/api/assets': return Response.json({ drawingFeatures: state.features, catalog: [], presets: [], localModels: {} })
      case '/api/health': return Response.json({ drawingFeatures: state.features })
      case '/api/hardware':
      case '/api/resources': return Response.json({})
      case '/api/characters': return Response.json(listCharacters())
      case '/api/portraits/status': return Response.json(state.status)
      case '/api/inputs/upload-file':
        assert.equal(options.redirect, 'error')
        assert.ok(options.body instanceof Blob)
        fs.writeFileSync(uploaded, Buffer.from(await options.body.arrayBuffer()))
        return Response.json({ fullPath: uploaded })
      case '/api/portraits': {
        assert.equal(options.method, 'POST')
        const body: PortraitRequest = JSON.parse(String(options.body))
        state.bodies.push(body)
        try {
          return Response.json({ request: portraitRequest(body) })
        } catch (e) {
          return Response.json({ error: (e as Error).message }, { status: 400 })
        }
      }
      case '/api/tasks': return Response.json({ request: JSON.parse(String(options.body)) })
      case '/api/tasks/result': return Response.json(state.task)
      default: throw new Error('意外请求 ' + pathname)
    }
  })
  return state
}

const draw = (args: Record<string, unknown>) => handleToolCall('art_generate', args) as Promise<{
  request: GenerationRequest
  materials: { phase: string; references: unknown[]; loras: unknown[] }
}>

it('旧服务不读取档案、不上传图片。普通生图保留原接口，支持立绘时能力摘要仅列必要信息', async t => {
  const state = service(t)
  state.features.portrait = false
  const old = await handleToolCall('art_capabilities', {})
  assert.ok(!Object.hasOwn(old as object, 'characters'))
  await assert.rejects(draw({ mode, refPaths: [external] }), /重启/)
  await draw({ mode: 'krea2-txt2img', prompt: '夜景', autoStyle: false })
  assert.deepEqual(state.paths, ['/api/assets', '/api/hardware', '/api/resources', '/api/health', '/api/tasks'])
  state.features.portrait = true
  const info = await handleToolCall('art_capabilities', {}) as { characters: unknown[]; portrait: object }
  assert.deepEqual(info.characters, [
    { id: sheetId, name: '星', engine: 'moss', hasPortrait: false },
    { id: characterId, name: '云', engine: 'krea2', hasPortrait: true }
  ])
  assert.deepEqual(info.portrait, { runtime: true, anime: true, matting: true })
})

it('档案重绘只提交动作和档案参数，回执展示实际参考图和权重，缺件时不切换角色或退回普通绘画', async t => {
  const state = service(t)
  const result = await draw({ characterId, prompt: '挥手', seed: 0, dryRun: true, cutout: 'dual' })
  assert.deepEqual(state.bodies, [{ operation: 'generate', characterId, prompt: '挥手', seed: 0, dryRun: true, method: 'dual' }])
  assert.match(result.request.prompt, /cloud-girl[\s\S]*挥手/)
  assert.match(result.materials.phase, /未生成/)
  assert.deepEqual(result.materials.references, [{ role: '角色', path: portraitPath }])
  assert.deepEqual(result.materials.loras, [{ file: KREA_IDENTITY, strength: 1 }, lora])
  await assert.rejects(draw({ characterId: sheetId }), /单人全身/)
  state.status.matting = false
  await assert.rejects(draw({ characterId, cutout: 'dual' }), /去背模型/)
  await draw({ characterId })
  state.status.anime = false
  await assert.rejects(draw({ characterId }), /去背模型/)
  state.status.runtime = false
  await assert.rejects(draw({ mode, refPaths: [external] }), /install-media-tools/)
  assert.ok(!state.paths.includes('/api/tasks') && !state.paths.includes('/api/inputs/upload-file'))
})

it('去背兼容档案原稿、本机附件、已上传输入和公开作品，已有透明度无需先装模型', async t => {
  const state = service(t)
  state.status.anime = state.status.matting = false
  assert.equal((await draw({ mode, characterId })).request.canvasPath, portraitPath)
  await draw({ mode, refPaths: [external], refRoles: ['角色'], dryRun: true })
  assert.deepEqual(fs.readFileSync(uploaded), fs.readFileSync(external))
  await draw({ mode, canvasPath: uploaded })
  assert.equal((await draw({ mode, sourceVersionId: original })).request.canvasPath, gallery)
  assert.deepEqual(state.bodies, [
    { operation: 'extract', characterId, method: 'auto' },
    { operation: 'extract', canvasPath: uploaded, method: 'auto', dryRun: true },
    { operation: 'extract', canvasPath: uploaded, method: 'auto' },
    { operation: 'extract', sourceVersionId: original, method: 'auto' }
  ])
  fs.writeFileSync(path.join(SETTINGS_ROOT, 'albums.json'), JSON.stringify([
    { id: 'hidden', name: '私密', hidden: true, locked: false, artworkIds: [original] }
  ]))
  await assert.rejects(draw({ mode, sourceVersionId: original }), /隐藏/)
  await assert.rejects(draw({ mode, refPaths: [gallery] }), /sourceVersionId/)
  assert.equal(state.paths.filter(p => p === '/api/inputs/upload-file').length, 1)
})

it('互斥来源、缺少原图和不适用的参数在导入或提交前明确报错', async t => {
  const state = service(t)
  for (const args of [
    { mode }, { mode, refPaths: [external, portraitPath] }, { mode, refPaths: [external], refRoles: ['姿势'] },
    { mode, refPaths: [external], characterId }, { mode, canvasPath: portraitPath, sourceVersionId: original },
    { mode, characterId, prompt: '挥手' }, { mode, characterId, seed: 1 }, { mode, characterId, refRoles: ['角色'] },
    { characterId, refPaths: [external] }, { characterId, engine: 'moss' }, { characterId, loras: [] },
    { characterId, mode: 'krea2-ref' }, { characterId, cutout: 'invalid' }, { characterId, dryRun: 'true' }
  ]) await assert.rejects(draw(args))
  assert.deepEqual(state.paths, [])
})

it('状态区分尚未去背的原稿和已入库的立绘，保留原稿版本、真实权重、透明度和蒙版路径', async t => {
  const state = service(t)
  const { request } = await draw({ characterId })
  const source = { id: original, mode: request.mode, params: request, references: artworkReferences(request), fullPath: gallery }
  const status = () => handleToolCall('art_task_status', { taskId: 'result' }) as Promise<{
    materials: { phase: string; versions: Array<Record<string, unknown>> }
  }>
  state.task = { request, version: source }
  assert.match((await status()).materials.phase, /透明立绘尚未完成/)
  const portrait = { method: 'anime', width: 10, height: 10, transparent: 20, partial: 10, opaque: 70 }
  const dir = path.join(OUTPUTS_ROOT, 'result')
  state.task = { request, extraVersions: [source], version: {
    id: 'result', mode, params: { canvasPath: gallery, cutout: 'auto' }, sourceVersionId: original,
    fullPath: path.join(dir, 'output.png'), portrait
  } }
  const [result, saved] = (await status()).materials.versions
  assert.equal(result.sourceVersionId, saved.id)
  assert.equal(result.maskPath, path.join(dir, 'mask.png'))
  assert.deepEqual(result.portrait, portrait)
  assert.deepEqual(saved.references, source.references)
  assert.deepEqual(saved.loras, request.loras)
})
