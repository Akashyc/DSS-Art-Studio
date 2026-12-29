import './isolated-root.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { ENGINE_DIRS, MODEL_DIRS, MODELS_ROOT, RUNTIME_ROOT } from '../modules/art-studio/config.js'
import { krea2Adapter } from '../modules/art-studio/execution/engines/krea2.js'
import { mossAdapter } from '../modules/art-studio/execution/engines/moss.js'
import type { EngineRunContext } from '../modules/art-studio/execution/engines/types.js'
import { SingleGpuQueue, type StudioTask } from '../modules/art-studio/execution/queue.js'
import { parseAssessment, reviewStatus } from '../modules/art-studio/execution/review.js'
import { getArtworkVersion } from '../modules/art-studio/execution/versions.js'
import { getHardwareProfile, saveActiveHardwareProfile } from '../modules/art-studio/rules/hardware.js'
import { MOSS_SFT } from '../modules/art-studio/rules/media-modes.js'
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
