import './isolated-root.js'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { once } from 'node:events'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import path from 'node:path'
import { it, mock } from 'node:test'
import util from 'node:util'
import { DERIVED_ROOT, INPUTS_ROOT, OUTPUTS_ROOT, PROJECT_ROOT, RUNTIME_ROOT } from '../modules/art-studio/config.js'

const python = path.join(RUNTIME_ROOT, 'media-tools/Scripts/python.exe')
const script = path.join(PROJECT_ROOT, 'scripts/media-tools/portrait.py')
const installedPython = path.resolve(import.meta.dirname, '../.runtime/media-tools/Scripts/python.exe')
const installedScript = path.resolve(import.meta.dirname, '../scripts/media-tools/portrait.py')
const source = path.join(INPUTS_ROOT, '角色 & 原稿.png')
const mask = path.join(INPUTS_ROOT, '手修.png')
const temp = path.join(DERIVED_ROOT, 'tmp-test')
const signal = new AbortController().signal
const stats = { method: 'original', width: 3, height: 1, transparent: 1, partial: 1, opaque: 1 }

// 只替换媒体工具的进程边界，保留命令构造、取消、末行解析及文件检查。
let respond: 'local' | ((args: string[]) => string)
function launch(executable: string, argv: string[], options: { cwd: string; signal: AbortSignal; shell?: boolean }) {
  assert.equal(executable, python)
  assert.deepEqual(argv.slice(0, 6), ['-I', '-B', '-X', 'utf8', '-u', script])
  assert.ok(!options.shell)
  assert.ok(options.signal)
  const handler = respond
  if (handler === 'local') {
    return original(execFile)(installedPython, [...argv.slice(0, 5), installedScript, ...argv.slice(6)], options)
  }
  const result = Promise.resolve().then(() => ({ stdout: 'progress\n' + handler(argv.slice(6)) + '\n' }))
  return Object.assign(result, { child: { stderr: null } })
}
const original = util.promisify
const stub = mock.method(util, 'promisify', (fn: typeof execFile) => fn === execFile ? launch : original(fn))
syncBuiltinESMExports()
const { portraitStatus, requirePortraitModels, preparePortraitReference, runPortrait } =
  await import('../modules/art-studio/execution/portrait.js').finally(() => {
    stub.mock.restore()
    syncBuiltinESMExports()
  })
const { PORTRAIT_MODEL_DIR } = await import('../modules/art-studio/rules/catalog.js')
const { allocateVersionDir } = await import('../modules/art-studio/execution/versions.js')

function fixtures() {
  assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
  for (const file of [python, script, source, mask, path.join(PORTRAIT_MODEL_DIR, 'isnetis.onnx')]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    if (!fs.existsSync(file)) fs.writeFileSync(file, 'fixture')
  }
}

function pngHeader(file: string, width: number, height: number) {
  const header = Buffer.alloc(24)
  header.write('89504e470d0a1a0a0000000d49484452', 'hex')
  header.writeUInt32BE(width, 16)
  header.writeUInt32BE(height, 20)
  fs.writeFileSync(file, header, { flag: 'wx' })
}

it('缺工具与损坏的去背权重不计为已安装，生成前预检失败会传回原因', async () => {
  assert.deepEqual(await portraitStatus(), { runtime: false, anime: false, matting: false })
  await assert.rejects(requirePortraitModels('auto'), /install-media-tools/)
  fixtures()
  for (const pkg of ['numpy', 'PIL', 'cv2', 'onnxruntime']) {
    const dir = path.join(RUNTIME_ROOT, 'media-tools/Lib/site-packages', pkg)
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '__init__.py'), '')
    if (pkg === 'numpy') assert.equal((await portraitStatus()).runtime, false)
  }
  assert.deepEqual(await portraitStatus(), { runtime: true, anime: false, matting: false })
  respond = args => {
    assert.deepEqual(args, ['--check', '--method', 'dual', '--models', PORTRAIT_MODEL_DIR])
    throw Object.assign(new Error(), { stderr: '缺少或损坏的去背模型' })
  }
  await assert.rejects(requirePortraitModels('dual'), /缺少或损坏/)
  respond = () => JSON.stringify({ method: 'anime', width: 0, height: 0, transparent: 0, partial: 0, opaque: 0 })
  await requirePortraitModels('auto', signal)
  await assert.rejects(requirePortraitModels('dual', signal), /预检结果/)
})

it('保留原始透明度或使用上传蒙版，原件只读，版本内固定输出两份 PNG', async () => {
  fixtures()
  for (const edit of [undefined, mask]) {
    const { dir } = allocateVersionDir()
    const expected = { ...stats, method: edit ? 'mask' : 'original' }
    respond = args => {
      const output = path.join(dir, 'output.png')
      const alpha = path.join(dir, 'mask.png')
      assert.deepEqual(args, ['--input', source, '--output', output, '--mask-out', alpha, '--method', 'dual',
        '--models', PORTRAIT_MODEL_DIR, ...(edit ? ['--mask-in', edit] : [])])
      for (const file of [output, alpha]) pngHeader(file, 3, 1)
      return JSON.stringify(expected)
    }
    assert.deepEqual(await runPortrait(source, dir, 'dual', edit, signal, false), expected)
    assert.deepEqual(fs.readdirSync(dir).sort(), ['mask.png', 'output.png'])
    assert.equal(fs.readFileSync(source, 'utf8'), 'fixture')
  }
})

it('预检允许推理前计数为空，参考图只写入任务目录且不使用去背参数', async () => {
  fixtures()
  const unknown = { ...stats, method: 'anime', transparent: 0, partial: 0, opaque: 0 }
  respond = args => {
    assert.ok(args.includes('--check'))
    return JSON.stringify(unknown)
  }
  assert.deepEqual(await runPortrait(source, temp, 'auto', undefined, signal, true), unknown)
  assert.deepEqual(fs.readdirSync(temp), [])
  const ref = path.join(temp, 'reference.png')
  respond = args => {
    assert.deepEqual(args, ['--reference', '--input', source, '--output', ref])
    pngHeader(ref, 832, 1248)
    return JSON.stringify({ ...unknown, method: 'reference', width: 832, height: 1248, opaque: 832 * 1248 })
  }
  await preparePortraitReference(source, ref, signal)
})

it('拒绝越界、取消、无效统计和不匹配的蒙版', async () => {
  fixtures()
  const { dir } = allocateVersionDir()
  const run = () => runPortrait(source, dir, 'auto', undefined, signal, false)
  await assert.rejects(runPortrait(source, temp, 'auto', undefined, signal, false), /越界/)
  await assert.rejects(runPortrait(source, dir, 'auto', path.join(OUTPUTS_ROOT, 'x.png'), signal, false), /越界/)
  await assert.rejects(preparePortraitReference(source, path.join(dir, 'ref.png'), signal), /越界/)
  await assert.rejects(runPortrait(source, dir, 'auto', undefined, AbortSignal.abort(), false), { name: 'AbortError' })
  const task = new AbortController()
  respond = () => { task.abort(); throw new Error('stopped') }
  await assert.rejects(runPortrait(source, dir, 'auto', undefined, task.signal, false), /任务已取消/)
  respond = () => 'invalid'
  await assert.rejects(run(), /处理结果/)
  respond = () => JSON.stringify({ ...stats, partial: 8 })
  await assert.rejects(run(), /透明度/)
  respond = () => {
    pngHeader(path.join(dir, 'output.png'), 3, 1)
    pngHeader(path.join(dir, 'mask.png'), 2, 1)
    return JSON.stringify(stats)
  }
  await assert.rejects(run(), /尺寸不符/)
})

it('本机媒体工具与桥接联调，只在隔离目录处理三像素样本', { skip: !fs.existsSync(installedPython) }, async () => {
  fixtures()
  respond = 'local'
  const input = path.join(INPUTS_ROOT, '三像素 & 样本.png')
  const edit = path.join(INPUTS_ROOT, '三像素蒙版.png')
  fs.writeFileSync(input, 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAYAAAAb4BS0AAAAFUlEQVR4nGMQERFhEBERSREREfkPAAfsAhhPuxNMAAAAAElFTkSuQmCC', 'base64')
  fs.writeFileSync(edit, 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABCAAAAAA+i0toAAAADElEQVR4nGPgCjgBAAGKASOVY9FWAAAAAElFTkSuQmCC', 'base64')
  await assert.rejects(requirePortraitModels('auto', signal), /去背模型/)
  assert.deepEqual(await runPortrait(input, allocateVersionDir().dir, 'dual', undefined, signal, false), stats)
  assert.deepEqual(await runPortrait(input, allocateVersionDir().dir, 'auto', edit, signal, false),
    { ...stats, method: 'mask', transparent: 0, partial: 3, opaque: 0 })
  await preparePortraitReference(input, path.join(temp, '本机参考.png'), signal)
})

const resources = {
  cpuCores: 8, ramTotalGiB: 64, ramFreeGiB: 32, ramUsedGiB: 32, commitFreeGiB: 30, diskFreeGiB: 60,
  gpuAvailable: true, gpuName: 'test', vramTotalMiB: 8192, vramFreeMiB: 7168, vramUsedMiB: 1024,
  gpuUtilPercent: 0, sampledAt: 'test'
}
const wait = async (queue: import('../modules/art-studio/execution/queue.js').SingleGpuQueue, id: string) => {
  const task = queue.get(id)!
  while (task.status === 'queued' || task.status === 'running') await once(queue, 'task')
  return task
}

it('重绘后去背失败可在重启后续做，保留原稿、提交时的角色与权重，修正不重新合成底色', async t => {
  fixtures()
  const { MODEL_DIRS } = await import('../modules/art-studio/config.js')
  const { KREA_IDENTITY } = await import('../modules/art-studio/rules/media-modes.js')
  const { saveCharacter } = await import('../modules/art-studio/execution/characters.js')
  const { portraitRequest } = await import('../modules/art-studio/execution/portrait-request.js')
  const { krea2Adapter } = await import('../modules/art-studio/execution/engines/krea2.js')
  const { SingleGpuQueue } = await import('../modules/art-studio/execution/queue.js')
  const identity = path.join(MODEL_DIRS.krea2, 'loras', KREA_IDENTITY)
  fs.mkdirSync(path.dirname(identity), { recursive: true })
  fs.writeFileSync(identity, 'identity')
  const profile = saveCharacter({ name: '岚', engine: 'krea2', portraitPath: source })
  const body = { operation: 'generate', characterId: profile.id, updatedAt: profile.updatedAt } as const
  assert.throws(() => portraitRequest({ ...body, canvasPath: source }), /重绘只使用/)
  assert.throws(() => portraitRequest({ operation: 'extract', canvasPath: path.join(OUTPUTS_ROOT, 'missing.png') }))
  const request = portraitRequest(body)
  saveCharacter({ ...profile, name: '已更新' })
  assert.throws(() => portraitRequest(body), /已更新/)
  const engine = t.mock.method(krea2Adapter, 'run', async ({ request, outputDir, tempDir, onLog, taskId }: import('../modules/art-studio/execution/engines/types.js').EngineRunContext) => {
    assert.deepEqual(request.refPaths, [path.join(tempDir, 'portrait-reference.png')])
    onLog('loading VAE 100%')
    assert.equal(queue.get(taskId)?.progress, 15)
    onLog('|==========>             | 4/8 -  23.31s/it - ETA 02:16')
    onLog('loading split weights for DiT')
    assert.equal(queue.get(taskId)?.progress, 54)
    assert.match(queue.get(taskId)!.stage, /重绘立绘.*4\/8/)
    assert.deepEqual(request.loras, [{ file: KREA_IDENTITY, strength: 1 }])
    const outputPath = path.join(outputDir, 'raw.png')
    pngHeader(outputPath, 3, 1)
    return { outputPath, mediaType: 'image', commandPreview: 'test', applied: { seed: request.seed } }
  })
  const queue = new SingleGpuQueue(async () => resources)
  const blank = { width: 0, height: 0, opaque: 0, transparent: 0, partial: 0 }
  respond = args => {
    if (args.includes('--check')) return JSON.stringify({ ...blank, method: 'dual' })
    if (args.includes('--reference')) {
      pngHeader(args[args.indexOf('--output') + 1], 832, 1248)
      return JSON.stringify({ ...blank, method: 'reference', width: 832, height: 1248, opaque: 832 * 1248 })
    }
    throw new Error('去背中断')
  }
  const first = await wait(queue, queue.submit(request).id)
  assert.equal(first.step, 'cutout', first.error)
  assert.match(first.error!, /去背中断/)
  assert.equal(first.version?.params.characterName, '岚')
  assert.deepEqual(first.version?.params.refPaths, [source])
  assert.ok(first.version?.sha256)

  const restored = new SingleGpuQueue(async () => ({ ...resources, gpuAvailable: false, vramFreeMiB: 0 }))
  const inputPaths: string[] = []
  respond = args => {
    inputPaths.push(args[args.indexOf('--input') + 1])
    for (const key of ['--output', '--mask-out']) pngHeader(args[args.indexOf(key) + 1], 3, 1)
    return JSON.stringify({ ...stats, method: args.includes('--mask-in') ? 'mask' : 'dual' })
  }
  const final = await wait(restored, restored.retry(first.id).id)
  assert.equal(final.status, 'completed', final.error)
  assert.equal(final.version?.portrait?.method, 'dual')
  assert.equal(final.version?.sourceVersionId, first.version.id)
  assert.equal(final.extraVersions?.[0]?.id, first.version.id)
  const fix = portraitRequest({ operation: 'extract', sourceVersionId: final.version!.id, maskPath: mask })
  const updated = await wait(restored, restored.submit(fix).id)
  assert.equal(updated.version?.portrait?.method, 'mask', updated.error)
  assert.deepEqual(inputPaths, [first.version.fullPath, final.version!.fullPath])
  assert.equal(updated.version?.sourceVersionId, first.version.id)
  assert.notEqual(updated.version?.id, final.version!.id)
  assert.equal(engine.mock.callCount(), 1)
})

for (const engine of ['moss', 'krea2'] as const) it(engine + ' 三视图逐张入库，重启后仅重做侧面，确认当前三张后排版', async t => {
  fixtures()
  const { MODEL_DIRS } = await import('../modules/art-studio/config.js')
  const { KREA_IDENTITY, MOSS_EDIT_LORA } = await import('../modules/art-studio/rules/media-modes.js')
  const { saveCharacter } = await import('../modules/art-studio/execution/characters.js')
  const { krea2Adapter } = await import('../modules/art-studio/execution/engines/krea2.js')
  const { mossAdapter } = await import('../modules/art-studio/execution/engines/moss.js')
  const { SingleGpuQueue } = await import('../modules/art-studio/execution/queue.js')
  const { submitTurnaround, turnaroundPreview } = await import('../modules/art-studio/execution/turnaround.js')
  const { TURN_VIEWS } = await import('../modules/art-studio/rules/turnaround.js')
  const weight = engine === 'krea2' ? KREA_IDENTITY : MOSS_EDIT_LORA
  const identity = path.join(MODEL_DIRS[engine], 'loras', weight)
  fs.mkdirSync(path.dirname(identity), { recursive: true })
  fs.writeFileSync(identity, 'identity')
  const profile = saveCharacter({ name: '岚 · 三视图', engine, portraitPath: source })
  const start = { characterId: profile.id, updatedAt: profile.updatedAt, action: 'start', method: 'auto' } as const
  const order: string[] = []
  const layouts: string[][] = []
  let failSide = true
  t.mock.method(engine === 'krea2' ? krea2Adapter : mossAdapter, 'run', async ({ request, outputDir, onLog, taskId }: import('../modules/art-studio/execution/engines/types.js').EngineRunContext) => {
    const view = request.turnaround!.view
    order.push(view)
    assert.equal(request.characterName, profile.name)
    assert.equal(request.loras?.[0].file, weight)
    if (engine === 'moss' && view === 'front') {
      onLog('VAE: untiled decode.')
      assert.equal(queue.get(taskId)?.progress, 15)
      onLog('step 7/20  3.11 s/step')
      assert.equal(queue.get(taskId)?.progress, 44)
      assert.match(queue.get(taskId)!.stage, /MOSS.*7\/20/)
    }
    if (view === 'side' && failSide) throw new Error('侧面中断')
    const outputPath = path.join(outputDir, 'raw.png')
    pngHeader(outputPath, 3, 1)
    return { outputPath, mediaType: 'image', commandPreview: 'test' }
  })
  respond = args => {
    const output = args[args.indexOf('--output') + 1]
    if (args[0] === '--check') return JSON.stringify({ method: 'anime', width: 0, height: 0, transparent: 0, partial: 0, opaque: 0 })
    if (args[0] === '--reference') {
      pngHeader(output, 832, 1248)
      return JSON.stringify({ ...stats, method: 'reference', width: 832, height: 1248, transparent: 0, partial: 0, opaque: 832 * 1248 })
    }
    if (args[0] === '--sheet') {
      layouts.push(args.slice(1, 4))
      pngHeader(output, 2496, 1248)
      return JSON.stringify({ method: 'sheet', width: 2496, height: 1248 })
    }
    pngHeader(output, 3, 1)
    pngHeader(args[args.indexOf('--mask-out') + 1], 3, 1)
    return JSON.stringify({ ...stats, method: 'anime' })
  }
  const queue = new SingleGpuQueue(async () => resources)
  assert.throws(() => submitTurnaround(queue, { ...start, updatedAt: '' }), /档案已更新/)
  const group = submitTurnaround(queue, start)
  assert.throws(() => submitTurnaround(queue, start), /制作中/)
  assert.equal(new Set(TURN_VIEWS.map(view => group.views[view]!.request.seed)).size, 1)
  const back = await wait(queue, group.views.back!.id)
  assert.equal(back.status, 'completed', back.error)
  assert.deepEqual(order, TURN_VIEWS)
  assert.equal(group.views.side!.status, 'failed')
  assert.deepEqual(layouts, [])
  const restored = new SingleGpuQueue(async () => resources)
  const run = (body: import('../modules/art-studio/rules/turnaround.js').TurnaroundRequest) => submitTurnaround(restored, body)
  const target = { characterId: profile.id, groupId: group.id }
  const confirm = (versionIds: string[]) => run({ action: 'confirm', ...target, versionIds })
  assert.throws(() => confirm([]), /重新确认/)
  failSide = false
  const old = await wait(restored, restored.retry(group.views.side!.id).id)
  assert.equal(old.status, 'completed', old.error)
  const previous = restored.turnaround(profile.id)!
  const oldIds = TURN_VIEWS.map(view => previous.views[view]!.version!.id)
  saveCharacter({ ...profile, name: '新档案' })
  const redo = { action: 'redo', ...target, view: 'side', taskId: old.id } as const
  const next = run(redo)
  assert.throws(() => run(redo), /视角已更新/)
  const side = await wait(restored, next.views.side!.id)
  assert.equal(side.status, 'completed', side.error)
  assert.ok(fs.existsSync(old.version!.fullPath))
  const ids = TURN_VIEWS.map(view => next.views[view]!.version!.id)
  assert.notEqual(ids[1], oldIds[1])
  assert.deepEqual(ids, [oldIds[0], side.version!.id, oldIds[2]])
  assert.throws(() => confirm(oldIds), /重新确认/)
  assert.throws(() => confirm([...ids].reverse()), /重新确认/)
  assert.deepEqual(layouts, [])
  const { SETTINGS_ROOT } = await import('../modules/art-studio/config.js')
  const albums = path.join(SETTINGS_ROOT, 'albums.json')
  fs.writeFileSync(albums, JSON.stringify([{ id: 'private', name: '隐藏', hidden: true, locked: false, artworkIds: [ids[1]] }]))
  const preview = turnaroundPreview(next)!
  assert.equal(preview.views.front?.version?.id, ids[0])
  assert.equal(preview.views.side?.status, 'unavailable')
  assert.ok(!JSON.stringify(preview).includes(ids[1]))
  assert.throws(() => confirm(ids), /隐藏或锁定/)
  fs.writeFileSync(albums, '[]')
  const sheet = await wait(restored, confirm(ids).sheet!.id)
  assert.equal(sheet.status, 'completed', sheet.error)
  assert.deepEqual(sheet.version?.output, { width: 2496, height: 1248 })
  assert.equal(confirm(ids).sheet!.id, sheet.id)
  assert.deepEqual(layouts, [TURN_VIEWS.map(view => next.views[view]!.version!.fullPath)])
  assert.deepEqual(order, ['front', 'side', 'back', 'side', 'side'])
  const newer = run({ ...redo, taskId: side.id })
  assert.equal(newer.sheet, undefined)
  assert.throws(() => confirm(ids), /重新确认/)
  assert.equal((await wait(restored, newer.views.side!.id)).status, 'completed')
  fs.appendFileSync(newer.views.side!.version!.fullPath, 'changed')
  assert.throws(() => confirm(TURN_VIEWS.map(view => newer.views[view]!.version!.id)), /图片已改变/)
  assert.equal(layouts.length, 1)
})
