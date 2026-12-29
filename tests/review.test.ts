import './isolated-root.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { ENGINE_DIRS, INPUTS_ROOT, MODEL_DIRS, MODELS_ROOT, RUNTIME_ROOT } from '../modules/art-studio/config.js'
import { krea2Adapter } from '../modules/art-studio/execution/engines/krea2.js'
import { mossAdapter } from '../modules/art-studio/execution/engines/moss.js'
import type { EngineRunContext } from '../modules/art-studio/execution/engines/types.js'
import { SingleGpuQueue, type StudioTask } from '../modules/art-studio/execution/queue.js'
import { detectReferenceStyle, localVision, parseAssessment, reviewStatus } from '../modules/art-studio/execution/review.js'
import { applyAgentStyle, planAgentDrawing } from '../modules/art-studio/mcp/style.js'
import { getArtworkVersion } from '../modules/art-studio/execution/versions.js'
import { getHardwareProfile, saveActiveHardwareProfile } from '../modules/art-studio/rules/hardware.js'
import { KREA_IDENTITY, KREA_STYLE, KREA_TURBO, MOSS_SFT } from '../modules/art-studio/rules/media-modes.js'
import { validateGenerationRequest } from '../modules/art-studio/rules/validator.js'

const sample = async () => ({
  cpuCores: 8, ramTotalGiB: 32, ramFreeGiB: 25, ramUsedGiB: 7, commitFreeGiB: 25, diskFreeGiB: 60,
  gpuAvailable: true, gpuName: 'test', vramTotalMiB: 8192, vramUsedMiB: 1024, vramFreeMiB: 7168,
  gpuUtilPercent: 0, sampledAt: 'test'
})
const paint = { engine: 'krea2', mode: 'krea2-txt2img', prompt: '独自看雪的旅人', seed: 5, batchCount: 2, aiReview: 'select' } as const
const finish = async (queue: SingleGpuQueue, task: StudioTask) => {
  while (task.status === 'queued' || task.status === 'running') await once(queue, 'task')
  return task
}
function file(root: string, rel: string, size = 1) {
  const dst = path.join(root, rel)
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.writeFileSync(dst, 'x')
  if (size > 1) fs.truncateSync(dst, size)
}
async function draw({ request, outputDir }: EngineRunContext) {
  const outputPath = path.join(outputDir, 'output.png')
  fs.writeFileSync(outputPath, String(request.seed))
  return { outputPath, commandPreview: 'test', mediaType: 'image' as const, applied: { seed: request.seed } }
}
const good = { model: 'test', score: 95, reason: '清晰', repair: '' }
const issue = { ...good, score: 54, defect: '重影', reason: '重影', repair: '移除多余人物' }

it('审图拒绝非法分数、指令片段和越界种子，缺件在生成前提示', () => {
  const result = { match: 9, quality: 9, defect: '重影', reason: '两张重叠的脸', repair: '移除重影' }
  assert.equal(parseAssessment(JSON.stringify(result)).score, 70)
  assert.match(parseAssessment(JSON.stringify({ ...result, reason: '画面清晰。左手多指' })).reason, /左手多指$/)
  const moss = { engine: 'moss', mode: 'moss-txt2img', prompt: '雪夜', batchCount: 2 } as const
  assert.throws(() => validateGenerationRequest({ ...moss, seed: 0xffffffff }, getHardwareProfile()), /种子/)
  validateGenerationRequest({ ...moss, seed: 0xfffffffe }, getHardwareProfile())
  for (const extra of [{ quality: -1 }, { match: 11 }, { repair: '<lora:file>' }, { reason: '' }]) {
    assert.throws(() => parseAssessment(JSON.stringify({ ...result, ...extra })))
  }
  assert.throws(() => validateGenerationRequest({ ...paint, seed: 0xffffffff }, getHardwareProfile()), /种子/)
  assert.throws(() => new SingleGpuQueue(sample).submit(paint), /审图组件/)
  for (const lib of ['mtmd', 'llama', 'llama-common', 'ggml', 'ggml-base', 'ggml-cpu-x64', 'libomp']) {
    file(RUNTIME_ROOT, 'review/' + lib + '.dll')
  }
  file(RUNTIME_ROOT, 'review/llama-mtmd-cli.exe')
  file(MODELS_ROOT, 'review/Qwen3VL-2B-Instruct-Q4_K_M.gguf', 1107409952)
  file(MODELS_ROOT, 'review/mmproj-Qwen3VL-2B-Instruct-Q8_0.gguf', 445053216)
  assert.equal(reviewStatus().ready, true)
  assert.throws(() => new SingleGpuQueue(sample).submit({ ...paint, aiReview: 'repair' }), /moss/i)
  file(ENGINE_DIRS.moss, 'moss-infer.exe')
  for (const source of ['diffusion_models/' + MOSS_SFT.diffusionFile, 'text_encoders/' + MOSS_SFT.textEncoderFile,
    'vae/' + MOSS_SFT.vaeFile, 'config/transformer/config.json', 'config/tokenizer/tokenizer.json']) file(MODEL_DIRS.moss, source)
})

it('本地画风识别只接受授权图片和枚举，取消或无效输出不猜测画风', async t => {
  file(INPUTS_ROOT, 'style.png')
  const image = path.join(INPUTS_ROOT, 'style.png')
  let style = ''
  const read = t.mock.method(localVision, 'read', async (files: string[]) => {
    assert.deepEqual(files, [image])
    return JSON.stringify({ style })
  })
  await assert.rejects(detectReferenceStyle(path.join(RUNTIME_ROOT, 'outside.png')), /越界/)
  await assert.rejects(detectReferenceStyle(image, AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(read.mock.callCount(), 0)
  for (style of ['anime', 'dream', '3d', 'photo', 'flat', 'unknown']) {
    assert.equal(await detectReferenceStyle(image), style)
  }
  style = 'photo / anime'
  await assert.rejects(detectReferenceStyle(image), /画风识别失败/)
})

it('Agent 只用已导入的画风图分类，多张选优受就绪状态和明确设置约束', async t => {
  const image = path.join(INPUTS_ROOT, 'reference.png')
  file(INPUTS_ROOT, 'reference.png')
  file(MODEL_DIRS.krea2, 'loras/' + KREA_STYLE)
  file(MODEL_DIRS.krea2, 'loras/BArtstyle-KREA2-V2-1024.safetensors')
  file(MODEL_DIRS.krea2, 'diffusion_models/' + KREA_TURBO.diffusionFile)
  const read = t.mock.method(localVision, 'read', async (files: string[]) => {
    assert.deepEqual(files, [image])
    return '{"style":"anime"}'
  })
  const args = { prompt: '独自看雪的旅人', refPaths: [image], refRoles: ['画风'], batchCount: 2 }
  const { plan, options } = planAgentDrawing(args)
  assert.equal(plan.aiReview, 'select')
  assert.equal(planAgentDrawing({ ...args, batchCount: 1 }).plan.aiReview, undefined)
  assert.equal(planAgentDrawing({ ...args, aiReview: 'repair' }).plan.aiReview, 'repair')
  assert.equal(planAgentDrawing({ ...args, autoStyle: false }).plan.aiReview, undefined)
  assert.equal(planAgentDrawing({ ...args, dryRun: true }).plan.aiReview, undefined)
  const result = await applyAgentStyle(plan, options)
  assert.equal(result.stylePlan?.source, 'reference')
  assert.deepEqual(result.loras?.map(l => l.file), [KREA_STYLE, 'BArtstyle-KREA2-V2-1024.safetensors'])
  assert.equal(read.mock.callCount(), 1)
})

it('审图比较明确的角色与构图参考，保留顺序，重试仅补未完成评分', async t => {
  file(MODEL_DIRS.krea2, 'loras/' + KREA_IDENTITY)
  file(INPUTS_ROOT, 'person.png')
  file(INPUTS_ROOT, 'scene.png', 2)
  const refs = ['person.png', 'scene.png'].map(name => path.join(INPUTS_ROOT, name))
  const render = t.mock.method(krea2Adapter, 'run', draw)
  let count = 0
  t.mock.method(localVision, 'read', async (files: string[], prompt: string) => {
    assert.deepEqual(files.slice(0, -1), refs)
    assert.match(prompt, /角色）<__media__>.*通用）<__media__>.*成品<__media__>/s)
    const first = fs.readFileSync(files.at(-1)!, 'utf8') === '5'
    return JSON.stringify({ referenceHair: '蓝青绿', outputHair: first ? '白银灰' : '蓝青绿',
      appearance: first ? 9 : 10, clothing: first ? 4 : 9, composition: ++count === 2 ? 11 : 9,
      reason: first ? '发色错误，\n衣着不同' : '发色、衣着和姿势符合' })
  })
  const queue = new SingleGpuQueue(sample, async () => good)
  const failed = await finish(queue, queue.submit({ ...paint, mode: 'krea2-ref', refPaths: refs, refRoles: ['角色', '通用'] }))
  assert.equal(failed.step, 'review', failed.error)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.version!.review?.score, 78)
  assert.match(failed.version!.review!.reason, /外貌4、服装4、构图9。发色从蓝青绿变为白银灰。发色错误， 衣着不同/)
  const task = await finish(queue, queue.retry(failed.id))
  assert.equal(task.status, 'completed', task.error)
  assert.equal(task.version?.params.seed, 6)
  assert.equal(task.version?.review?.score, 95)
  assert.equal(count, 3)
  assert.equal(render.mock.callCount(), 2)
})

it('第二张审图中断后从未评分作品继续，选最高分且不重画，原稿被替换后不能误认已完成', async t => {
  const render = t.mock.method(krea2Adapter, 'run', draw)
  const queue = new SingleGpuQueue(sample, async file => {
    if (fs.readFileSync(file, 'utf8') === '5') return issue
    throw new Error('评分中断')
  })
  const failed = await finish(queue, queue.submit(paint))
  assert.equal(failed.status, 'failed')
  assert.equal(failed.step, 'review')
  const first = failed.version!
  assert.equal(getArtworkVersion(first.id)?.review?.score, issue.score)
  let checks = 0
  const restored = new SingleGpuQueue(sample, async () => { checks++; return good })
  const done = await finish(restored, restored.retry(failed.id))
  assert.equal(done.status, 'completed')
  assert.equal(checks, 1)
  assert.equal(render.mock.callCount(), 2)
  assert.equal(done.version?.params.seed, 6)
  assert.equal(done.version?.review?.selected, true)
  assert.equal(done.version?.params.aiReview, undefined)
  assert.equal(done.extraVersions?.[0].review?.selected, false)
  assert.equal(new SingleGpuQueue(sample).get(done.id)?.status, 'completed')
  fs.writeFileSync(first.fullPath, 'x')
  assert.equal(new SingleGpuQueue(sample).get(done.id)?.status, 'unavailable')
})

it('MOSS 只修复推荐稿一次，修复后重新选图，原稿和关联可追溯', async t => {
  const render = t.mock.method(krea2Adapter, 'run', draw)
  const repair = t.mock.method(mossAdapter, 'run', draw)
  for (const improved of [true, false]) {
    const results = [issue, { ...issue, score: 67 }, ...(improved ? [good, good] : [issue])]
    const queue = new SingleGpuQueue(sample, async () => results.shift()!)
    const task = await finish(queue, queue.submit({ ...paint, aiReview: 'repair' }))
    assert.equal(task.status, 'completed', task.error)
    assert.equal(task.version?.review?.score, improved ? good.score : 67)
    const versions = [task.version!, ...task.extraVersions!]
    assert.equal(versions.length, 3)
    const patch = versions.find(v => v.review?.repairedFrom)!
    const source = versions.find(v => v.id === patch.sourceVersionId)!
    assert.equal(patch.review?.selected, improved)
    assert.equal(patch.review?.repairedFrom, source.id)
    assert.equal(patch.params.seed, 6)
    assert.equal(patch.params.canvasPath, source.fullPath)
    assert.equal(patch.params.denoise, 0.86)
    assert.match(String(patch.params.negativePrompt), /重影/)
    assert.equal(getArtworkVersion(source.id)?.review?.selected, !improved)
    assert.equal(fs.readFileSync(source.fullPath, 'utf8'), '6')
    assert.equal(results.length, 0)
  }
  const queue = new SingleGpuQueue(sample, async () => good)
  const clear = await finish(queue, queue.submit({ ...paint, aiReview: 'repair' }))
  assert.equal(clear.status, 'completed')
  assert.equal(clear.version?.params.seed, 5)
  assert.equal(repair.mock.callCount(), 2)
  assert.equal(render.mock.callCount(), 6)
})

it('高档余量不足时沿用大模型和原画幅，作品复现重新应用实际策略', async t => {
  saveActiveHardwareProfile('vram-16g', 32)
  const run = t.mock.method(mossAdapter, 'run', draw)
  const queue = new SingleGpuQueue(async () => ({ ...await sample(), vramTotalMiB: 16384, vramFreeMiB: 5100 }))
  const task = await finish(queue, queue.submit({ mode: 'moss-txt2img', engine: 'moss', prompt: 'snow',
    width: 1280, height: 1024, presetId: 'moss-int8', autoMemory: true }))
  assert.equal(task.status, 'completed', task.error)
  assert.equal(task.memoryDecision?.effectiveVramGb, 8)
  assert.equal(task.version?.params.memoryTierGb, 8)
  assert.equal(task.version?.params.textEncoderFile, 'qwen3.5_9b_int8_convrot.safetensors')
  const replay = await finish(queue, queue.submit(task.version!.params))
  assert.equal(replay.status, 'completed', replay.error)
  assert.deepEqual(run.mock.calls.map(c => c.arguments[0].profile.vramGb), [8, 8])
  assert.equal(replay.version?.params.width, 1280)
})
