import './isolated-root.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { krea2Adapter } from '../modules/art-studio/execution/engines/krea2.js'
import { mossAdapter } from '../modules/art-studio/execution/engines/moss.js'
import type { EngineRunContext } from '../modules/art-studio/execution/engines/types.js'
import { SingleGpuQueue, type StudioTask } from '../modules/art-studio/execution/queue.js'
import { planMemory, withMemoryTier, type SystemResources } from '../modules/art-studio/execution/resources.js'
import { getArtworkVersion } from '../modules/art-studio/execution/versions.js'
import { getHardwareProfile, HARDWARE_PROFILES, loadActiveHardwareProfile, saveActiveHardwareProfile } from '../modules/art-studio/rules/hardware.js'
import { KREA_NVFP4, MOSS_FOUR_STEP } from '../modules/art-studio/rules/media-modes.js'
import type { GenerationRequest } from '../modules/art-studio/rules/validator.js'

const profile = getHardwareProfile('vram-8g')
const ample: SystemResources = {
  cpuCores: 8, ramTotalGiB: 32, ramFreeGiB: 12, ramUsedGiB: 20, commitFreeGiB: 24, diskFreeGiB: 45,
  gpuAvailable: true, gpuName: 'test', vramTotalMiB: 8192, vramUsedMiB: 2048, vramFreeMiB: 6144,
  gpuUtilPercent: 0, sampledAt: '2026-12-29T12:00:00Z'
}
const krea: GenerationRequest = { engine: 'krea2', mode: 'krea2-txt2img', autoMemory: true, prompt: '雪夜', seed: 75 }
const moss: GenerationRequest = { ...krea, engine: 'moss', mode: 'moss-txt2img', steps: 4, cfg: 1,
  loras: [{ file: MOSS_FOUR_STEP, strength: 1 }] }

it('动态显存按本次读数重选，保留原始请求、种子、步数和权重', () => {
  const fast = planMemory(ample, profile, moss, false)
  assert.equal(fast.decision?.accelerate8Gb, true)
  assert.equal(fast.request.accelerate8Gb, true)
  assert.ok(!('autoMemory' in fast.request))
  const tight = { ...ample, vramFreeMiB: 2500, sampledAt: '2026-12-29T12:00:30Z' }
  const stable = planMemory(tight, profile, moss, false)
  assert.equal(stable.decision?.vramFreeMiB, tight.vramFreeMiB)
  assert.equal(stable.decision?.sampledAt, tight.sampledAt)
  assert.match(stable.decision!.reason, /最低显存/)
  assert.deepEqual(stable.request, { ...fast.request, accelerate8Gb: false })
  const { accelerate8Gb, ...params } = stable.request
  assert.equal(accelerate8Gb, false)
  assert.deepEqual({ ...params, autoMemory: true }, moss)
  assert.equal(planMemory({ ...ample, commitFreeGiB: 7 }, profile, moss, false).request.accelerate8Gb, false)
})

it('冷热常驻分开预检，常规冷启动更耗内存时选分段，资源不足时不启动', () => {
  assert.equal(planMemory(ample, profile, krea, false).request.accelerate8Gb, true)
  assert.equal(planMemory(ample, profile, krea, false, true).request.accelerate8Gb, false)
  assert.equal(planMemory({ ...ample, commitFreeGiB: 9 }, profile, krea, false, true).request.accelerate8Gb, true)
  const hot = planMemory({ ...ample, vramFreeMiB: 50 }, profile, krea, true)
  assert.equal(hot.request.accelerate8Gb, false)
  assert.match(hot.decision!.reason, /复用/)
  assert.throws(() => planMemory({ ...ample, vramFreeMiB: 4700 }, profile, krea, false), /4800/)
  assert.throws(() => planMemory({ ...ample, commitFreeGiB: 2 }, profile, moss, false), /可提交内存/)
  assert.throws(() => planMemory({ ...ample, diskFreeGiB: 1 }, profile, moss, false), /暂存磁盘/)
})

it('读数未知或未测搭配不启用快档，手动档和旧任务保持原预检', () => {
  for (const missing of [{ gpuAvailable: false }, { commitFreeGiB: null }, { diskFreeGiB: null }]) {
    const plan = planMemory({ ...ample, ...missing }, profile, moss, false)
    assert.equal(plan.request.accelerate8Gb, false)
    assert.match(plan.warning, /未能读取/)
  }
  assert.equal(planMemory(ample, profile, { ...krea, steps: 12 }, false).request.accelerate8Gb, false)
  const { autoMemory, ...legacy } = moss
  const manual = { ...legacy, accelerate8Gb: true }
  assert.deepEqual(planMemory(ample, profile, legacy, false), { request: legacy, profile, warning: '' })
  assert.deepEqual(planMemory(ample, profile, manual, false), { request: manual, profile, warning: '' })
  assert.throws(() => planMemory({ ...ample, commitFreeGiB: 7 }, profile, manual, false), /可提交内存/)
  assert.throws(() => planMemory(ample, profile, { ...manual, autoMemory }, false), /不能同时/)
})

it('显存和内存可分别保存，非法档位不覆盖设置，切档后精修重试和作品保留提交档位', async (t) => {
  assert.equal(loadActiveHardwareProfile().id, 'vram-8g')
  assert.equal(loadActiveHardwareProfile().ramTierGb, null)
  assert.ok(loadActiveHardwareProfile().ramGb > 0)
  assert.deepEqual(HARDWARE_PROFILES.map(p => [p.vramGb, p.gpuBudgetGb]), [[8, 8], [12, 9], [16, 12], [24, 18]])
  for (const p of HARDWARE_PROFILES) {
    assert.ok(p.supportedNow && p.maxConcurrentJobs === 1 && p.krea2.vaeTiling)
    assert.equal(saveActiveHardwareProfile(p.id).id, p.id)
    assert.equal(loadActiveHardwareProfile().id, p.id)
  }
  for (const ram of [16, 24, 32, 48, 64]) {
    assert.equal(saveActiveHardwareProfile('vram-24g', ram).ramGb, ram)
    assert.equal(loadActiveHardwareProfile().ramTierGb, ram)
  }
  assert.throws(() => saveActiveHardwareProfile('vram-32g' as never), /档位无效/)
  assert.throws(() => saveActiveHardwareProfile('vram-8g', 40), /内存档位无效/)
  assert.equal(loadActiveHardwareProfile().id, 'vram-24g')
  assert.equal(loadActiveHardwareProfile().ramGb, 64)

  const finish = async (queue: SingleGpuQueue, task: StudioTask) => {
    while (task.status === 'queued' || task.status === 'running') await once(queue, 'task')
    return task
  }
  const simulate = async ({ outputDir, request, profile }: EngineRunContext) => {
    assert.equal(profile.id, 'vram-8g')
    assert.equal(profile.ramGb, 24)
    const outputPath = path.join(outputDir, 'output.png')
    fs.writeFileSync(outputPath, request.engine)
    return { outputPath, mediaType: 'image' as const, commandPreview: 'stub', applied: { seed: request.seed } }
  }
  t.mock.method(krea2Adapter, 'run', simulate)
  let fail = true
  t.mock.method(mossAdapter, 'run', async (ctx: EngineRunContext) => {
    if (fail) throw new Error('模拟精修中断')
    return simulate(ctx)
  })
  saveActiveHardwareProfile('vram-8g', 24)
  const queue = new SingleGpuQueue(async () => ample)
  const task = queue.submit({ ...krea, autoMemory: false, refinePrompt: '蓝色' })
  saveActiveHardwareProfile('vram-24g', 64)
  assert.equal((await finish(queue, task)).error, '模拟精修中断')
  fail = false
  const restored = new SingleGpuQueue(async () => ample)
  const done = await finish(restored, restored.retry(task.id))
  assert.equal(done.status, 'completed', done.error)
  assert.ok(done.version && done.extraVersions?.[0])
  for (const item of [done, getArtworkVersion(done.version.id), getArtworkVersion(done.extraVersions[0].id)]) {
    assert.equal(item?.hardwareProfileId, 'vram-8g')
    assert.equal(item?.ramGb, 24)
    assert.equal(item?.ramTierGb, 24)
  }
  assert.equal(saveActiveHardwareProfile('vram-8g', null).ramTierGb, null)
})

it('高档可预览，真实生成核对物理总量，常驻和动态回退不能绕过，CPU 任务不占显存', () => {
  const large = getHardwareProfile('vram-8g', 48)
  assert.doesNotThrow(() => planMemory({ ...ample, commitFreeGiB: 1 }, large, { ...moss, dryRun: true }, false))
  assert.throws(() => planMemory({ ...ample, commitFreeGiB: 80 }, large, moss, false), /物理内存.*48 GB/)
  assert.throws(() => planMemory({ ...ample, ramTotalGiB: NaN }, large, moss, true), /读取.*物理内存/)
  const fit = getHardwareProfile('vram-8g', 32)
  assert.doesNotThrow(() => planMemory({ ...ample, ramTotalGiB: 31.8 }, fit, moss, false))
  assert.throws(() => planMemory({ ...ample, commitFreeGiB: 1 }, fit, moss, false), /可提交内存/)
  const restored = { ...profile, ramGb: Math.max(48, profile.ramGb + 1) }
  assert.throws(() => planMemory(ample, restored, moss, false), /物理内存/)
  for (const high of HARDWARE_PROFILES.slice(1)) {
    const manual = { ...krea, autoMemory: false }
    assert.doesNotThrow(() => planMemory(ample, high, { ...manual, dryRun: true }, false))
    assert.throws(() => planMemory(ample, high, manual, false), /总显存.*改用 8 GB/)
    assert.throws(() => planMemory(ample, high, moss, false), /总显存/)
    assert.throws(() => planMemory(ample, high, moss, true), /总显存/)
    assert.throws(() => planMemory({ ...ample, gpuAvailable: false }, high, manual, false), /驱动/)
    const eligible = { ...ample, vramTotalMiB: high.vramGb * 1024 - 300, vramFreeMiB: high.gpuBudgetGb * 1024 }
    assert.equal(planMemory(eligible, high, manual, false).profile, high)
    assert.throws(() => planMemory({ ...eligible, vramFreeMiB: 1024 }, high, manual, false), /空闲显存/)
    assert.doesNotThrow(() => planMemory({ ...ample, gpuAvailable: false }, high, { engine: 'tela', mode: 'tela-interpolate', prompt: '' }, false))
  }
})

it('动态高档根据实时余量调整策略，保留原模型、画幅、常驻和 NVFP4 独立预算', () => {
  const high = getHardwareProfile('vram-24g', 32)
  const card = { ...ample, vramTotalMiB: 24576, vramFreeMiB: 21000 }
  const selected = { ...moss, width: 1280, diffusionFile: 'selected.safetensors' }
  for (const [free, commit, expected] of [[19, 24, 24], [13, 24, 16], [19, 10, 12], [6, 6, 8]]) {
    const result = planMemory({ ...card, vramFreeMiB: free * 1024, commitFreeGiB: commit }, high, selected, false)
    assert.equal(result.decision?.requestedVramGb, 24)
    assert.equal(result.decision?.effectiveVramGb, expected)
    assert.equal(result.decision?.ramTierGb, 32)
    assert.equal(result.decision?.ramGb, 32)
    assert.equal(result.decision?.ramTotalGiB, card.ramTotalGiB)
    assert.equal(result.decision?.ramFreeGiB, card.ramFreeGiB)
    assert.equal(result.decision?.commitFreeGiB, commit)
    assert.equal(result.profile.ramGb, 32)
    assert.equal(result.profile.ramTierGb, 32)
    assert.equal(result.profile.id, high.id)
    assert.equal(result.profile.gpuBudgetGb, getHardwareProfile(`vram-${expected}g`).gpuBudgetGb)
    assert.equal(result.profile.moss.defaultHeight, high.moss.defaultHeight)
    assert.equal(result.request.diffusionFile, selected.diffusionFile)
    assert.equal(result.request.width, selected.width)
    assert.equal(result.request.accelerate8Gb, false)
  }
  const warm = withMemoryTier(high, getHardwareProfile('vram-12g'))
  assert.equal(planMemory(card, warm, moss, true).profile, warm)
  assert.throws(() => planMemory({ ...card, vramFreeMiB: 1500 }, high, moss, false), /空闲显存/)
  const nvfp4 = { ...krea, diffusionFile: KREA_NVFP4 }
  assert.throws(() => planMemory({ ...card, vramFreeMiB: 4899 }, high, nvfp4, false), /4900/)
  assert.equal(planMemory({ ...card, vramFreeMiB: 4900 }, high, nvfp4, false).request.diffusionFile, KREA_NVFP4)
})
