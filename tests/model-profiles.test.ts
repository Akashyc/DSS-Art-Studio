import './isolated-root.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { CACHE_ROOT, ENGINE_DIRS, MODEL_DIRS, PROJECT_ROOT } from '../modules/art-studio/config.js'
import { getFullAssetInventory, inspectCatalogFile } from '../modules/art-studio/execution/assets.js'
import { getCatalogEntry } from '../modules/art-studio/rules/catalog.js'
import { getHardwareProfile, HARDWARE_PROFILES, RAM_TIERS_GB, saveActiveHardwareProfile } from '../modules/art-studio/rules/hardware.js'
import { KREA_NVFP4, KREA_NVFP4_SOURCE, KREA_TURBO } from '../modules/art-studio/rules/media-modes.js'
import { installationFor, presetsForProfile, profileRequest } from '../modules/art-studio/rules/model-profiles.js'
import { validateGenerationRequest, type GenerationRequest } from '../modules/art-studio/rules/validator.js'
import { quickDrawing, quickPreset } from '../modules/art-studio/terminal/src/utils/quickDrawing.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
const krea: GenerationRequest = { engine: 'krea2', mode: 'krea2-txt2img', prompt: '雪夜' }
const moss: GenerationRequest = { engine: 'moss', mode: 'moss-txt2img', prompt: '雪夜' }
const tela: GenerationRequest = { engine: 'tela', mode: 'tela-image', prompt: '雪夜' }
const filename = (id: string) => getCatalogEntry(id)!.files[0].filename

it('四档按引擎固定底模与编码器，8 GB 的 NVFP4 仅供合适的文生图任务', () => {
  for (const { id } of HARDWARE_PROFILES) {
    const profile = getHardwareProfile(id, 48)
    const gb = profile.vramGb
    const kBase = filename(gb >= 16 ? 'krea2-turbo-fp8' : 'krea2-turbo-int8')
    const kText = filename(gb >= 24 ? 'krea2-qwen3vl-bf16' : 'krea2-qwen3vl-fp8')
    const mBase = filename(gb >= 24 ? 'moss-sft-bf16' : 'moss-sft-int8')
    const mText = filename(gb >= 16 ? 'moss-qwen35-9b-int8' : 'moss-qwen35-9b-w4a8')
    const tText = filename(gb >= 24 ? 'tela-h3-encoder-int8' : 'tela-h3-encoder')
    const request = profileRequest(krea, profile, () => true)
    assert.equal(request.diffusionFile, gb === 8 ? KREA_NVFP4 : kBase)
    assert.equal(request.textEncoderFile, kText)
    assert.equal(profileRequest(krea, profile, () => false).diffusionFile, kBase)
    for (const extra of [
      { mode: 'krea2-ref' as const, refPaths: ['person.png'] }, { loras: [{ file: 'art.safetensors', strength: 0.8 }] },
      { width: 1280, height: 1024 }, { mmprojFile: 'vision.gguf' }, { accelerate8Gb: true }
    ]) assert.equal(profileRequest({ ...krea, ...extra }, profile, () => true).diffusionFile, kBase)
    const standard = profileRequest(moss, profile)
    assert.equal(standard.diffusionFile, mBase)
    assert.equal(standard.textEncoderFile, mText)
    for (const steps of [2, 4, 8]) {
      const task = profileRequest({ ...tela, mode: steps === 8 ? 'tela-video-edit' : 'tela-image', steps }, profile)
      assert.equal(task.textEncoderFile, tText)
      assert.equal(task.loras?.[0].file, filename(steps === 8 ? 'tela-h3-edit' : 'tela-h3-' + steps + 'step'))
    }
  }
})

it('手选、作品回放与独立工具保留原文件和权重，切档不改已提交的参数', () => {
  const low = getHardwareProfile('vram-8g')
  const high = getHardwareProfile('vram-24g')
  const saved = profileRequest({ ...krea, ...KREA_TURBO, seed: 37, width: 960, height: 1024,
    loras: [{ file: '自选/星河.safetensors', strength: 0.73 }] }, low, () => true)
  assert.deepEqual(profileRequest(saved, high), saved)
  assert.equal(profileRequest(krea, high, p => p.diffusionFile === KREA_TURBO.diffusionFile).diffusionFile, KREA_TURBO.diffusionFile)
  assert.equal(profileRequest(moss, high, p => p.id === 'moss-sft-8g').textEncoderFile, filename('moss-qwen35-9b-w4a8'))
  assert.equal(saved.diffusionFile, KREA_TURBO.diffusionFile)
  assert.equal(profileRequest({ ...krea, textEncoderFile: 'other.gguf' }, low, () => true).textEncoderFile, 'other.gguf')
  assert.deepEqual(profileRequest({ ...tela, loras: [] }, high).loras, [])
  const work = { ...krea, mode: 'krea2-upscale' as const, upscaleInputPath: 'source.png' }
  assert.deepEqual(profileRequest(work, high), work)
})

it('两项硬件选择只改变适配模型，实际依赖去重且可下载，工具和备用权重不进清单', () => {
  const plan = (gpu: number, ram: number) => installationFor(presetsForProfile(getHardwareProfile('vram-' + gpu + 'g', ram)))
  const fixed = plan(8, 48)
  assert.deepEqual(fixed.engines, ['engine-sd-cpp', 'engine-moss-infer', 'engine-tela'])
  assert.deepEqual(new Set(fixed.common), new Set([
    'krea2-wan21-vae', 'krea2-identity-edit-v2', 'krea2-style-lora',
    'moss-flux2-vae', 'moss-tokenizer-config', 'moss-4step-lora', 'moss-edit-lora',
    'tela-h3-hybrid', 'tela-h3-video-vae', 'tela-h3-audio-vae', 'tela-h3-4step', 'tela-h3-2step', 'tela-h3-edit'
  ]))
  const light = plan(8, 16)
  assert.deepEqual(light.models.filter(id => id.startsWith('krea2-turbo-')), ['krea2-turbo-nvfp4', 'krea2-turbo-int8'])
  assert.ok(plan(8, 32).models.includes('krea2-turbo-fp8'))
  assert.ok(!light.models.includes('moss-qwen35-9b-int8') && fixed.models.includes('moss-qwen35-9b-int8'))
  assert.ok(!fixed.models.includes('krea2-qwen3vl-bf16') && plan(12, 48).models.includes('krea2-qwen3vl-bf16'))
  assert.ok(!plan(12, 48).models.includes('moss-sft-bf16') && plan(16, 48).models.includes('moss-sft-bf16'))
  assert.ok(!plan(16, 48).models.includes('tela-h3-encoder-int8') && plan(24, 48).models.includes('tela-h3-encoder-int8'))
  for (const { id } of HARDWARE_PROFILES) for (const ram of RAM_TIERS_GB) {
    const profile = getHardwareProfile(id, ram)
    const presets = presetsForProfile(profile)
    const list = installationFor(presets)
    const all = Object.values(list).flat()
    assert.deepEqual(list.engines, fixed.engines)
    assert.deepEqual(new Set(list.common), new Set(fixed.common))
    assert.equal(new Set(all).size, all.length)
    assert.equal(new Set(presets.map(p => p.id)).size, presets.length)
    for (const asset of all) {
      assert.ok(getCatalogEntry(asset)!.files.every(f => f.url && f.guideUrl && f.targetDir), asset)
      assert.doesNotMatch(asset, /control-|guide-|upscale|realesrgan|relayvsr|interpolate|seedvr2|qwen-image-vae/)
    }
    for (const p of presets) {
      const entries = p.requiredAssetIds.map(a => getCatalogEntry(a)!)
      assert.equal(p.vramProfile, id)
      assert.ok(entries.every(e => e.engine === p.engine && all.includes(e.id)))
      const files = entries.flatMap(e => e.files.map(f => f.filename))
      assert.ok(files.includes(p.diffusionFile) && files.includes(p.textEncoderFile!))
      if (p.vaeFile) assert.ok(files.includes(p.vaeFile))
      assert.deepEqual(entries.filter(e => e.kind === 'lora').map(e => e.files[0].filename), (p.defaultLoras ?? []).map(l => l.file))
    }
  }
})

it('一键出图按档位优先就绪搭配，跳过预览与视频编辑，保留推荐尺寸和权重', () => {
  for (const profile of HARDWARE_PROFILES) {
    const presets = presetsForProfile(profile).map(p => ({ ...p, ready: true, missingAssetIds: [] as string[] })).reverse()
    const expected = presets.filter(p => p.engine !== 'tela' || p.defaultSteps === 4).map(p => p.engine).sort()
    assert.deepEqual([...new Set(expected)], ['krea2', 'moss', 'tela'])
    for (const [i, engine] of expected.entries()) {
      const preset = quickPreset(presets)!
      assert.equal(preset.engine, engine)
      const task = quickDrawing(preset, profile, ' 雪夜 ')
      validateGenerationRequest(task, profile)
      assert.equal(task.diffusionFile === KREA_NVFP4, !i && profile.vramGb === 8)
      assert.equal(task.prompt, '雪夜')
      assert.equal(task.width, task.engine === 'tela' ? profile.tela.defaultImageWidth : profile[task.engine].defaultWidth)
      assert.equal(task.steps, engine === 'krea2' ? 8 : engine === 'tela' ? 4 : 20)
      assert.deepEqual(task.loras, preset.defaultLoras ?? [])
      assert.deepEqual(profileRequest(task, profile, () => true), task)
      preset.ready = false
      preset.missingAssetIds = preset.requiredAssetIds
    }
    assert.equal(quickPreset(presets.filter(p => p.ready)), undefined)
    const closest = presets.find(p => p.engine === 'moss')!
    closest.missingAssetIds = ['engine-moss-infer']
    assert.equal(quickPreset(presets), closest)
  }
})

it('隔离扫描按当前档位重算清单和缺件，保留个人 LoRA，区分 NVFP4 源文件与可用底模', async () => {
  const empty = await getFullAssetInventory()
  assert.ok(empty.presets.every(p => !p.ready && p.missingAssetIds.length === p.requiredAssetIds.length))
  const engine = ENGINE_DIRS.krea2
  const custom = path.join(MODEL_DIRS.krea2, 'loras', '自选', '星河.safetensors')
  for (const file of [path.join(engine, 'sd-cli.exe'), path.join(engine, 'cudart64_12.dll'), custom,
    path.join(MODEL_DIRS.krea2, 'diffusion_models', KREA_NVFP4_SOURCE)]) {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, 'fixture')
  }
  for (const profile of HARDWARE_PROFILES) {
    saveActiveHardwareProfile(profile.id)
    const inventory = await getFullAssetInventory()
    assert.equal(inventory.profileId, profile.id)
    assert.deepEqual(inventory.installation, installationFor(presetsForProfile(profile)))
    assert.equal(inventory.ramGb, profile.ramGb)
    assert.ok(inventory.catalog.some(row => row.entry.id === 'control-depth'))
    assert.ok(!inventory.catalog.some(row => row.entry.id === 'krea2-qwen-image-vae'))
    for (const preset of inventory.presets) {
      assert.deepEqual(preset.missingAssetIds, preset.requiredAssetIds.filter(id => id !== 'engine-sd-cpp'))
      assert.equal(preset.ready, false)
    }
    assert.equal(inventory.localModels.krea2.loras[0].filename, '自选/星河.safetensors')
    assert.equal(inventory.localModels.krea2.diffusion_models.length, 0)
  }
  assert.equal(fs.readFileSync(custom, 'utf8'), 'fixture')
})

it('模型校验记录只在同一文件未发生变化时复用，等长替换也要重新检查', async () => {
  const file = { ...getCatalogEntry('tela-h3-hybrid')!.files[0], filename: 'checksum-fixture.bin', expectedSize: 4,
    sha256: createHash('sha256').update('good').digest('hex') }
  const target = path.join(file.targetDir, file.filename)
  fs.mkdirSync(file.targetDir, { recursive: true })
  fs.writeFileSync(target, 'good')
  assert.ok((await inspectCatalogFile(file)).installed)
  assert.ok(fs.existsSync(path.join(CACHE_ROOT, 'verified-weights', file.sha256)))
  fs.writeFileSync(target, 'oops')
  fs.utimesSync(target, 1, 1)
  assert.match((await inspectCatalogFile(file)).error!, /SHA-256/)
})
