import './isolated-root.js'
import { execFileSync } from 'node:child_process'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { DATA_ROOT, ENGINE_DIRS, MODEL_DIRS, PROJECT_ROOT } from '../modules/art-studio/config.js'
import { SingleGpuQueue, taskQueue, type StudioTask } from '../modules/art-studio/execution/queue.js'
import { krea2Adapter } from '../modules/art-studio/execution/engines/krea2.js'
import { mossAdapter, portraitInputs } from '../modules/art-studio/execution/engines/moss.js'
import { telaAdapter } from '../modules/art-studio/execution/engines/tela.js'
import { checkResources } from '../modules/art-studio/execution/resources.js'
import {
  createAlbum,
  deleteAlbum,
  listAlbumsForClient,
  lockAllAlbums,
  modifyAlbumItems,
  pruneDeletedArtworkFromAlbums,
  unlockAlbum,
  updateAlbum
} from '../modules/art-studio/execution/albums.js'
import { loadResidentSettings, residentManager, saveResidentSettings } from '../modules/art-studio/execution/resident.js'
import { addDatasetImage, applyTriggerToDataset, createDataset, deleteDataset } from '../modules/art-studio/execution/training-datasets.js'
import { artworkParams, deleteArtworkVersion, getArtworkVersion } from '../modules/art-studio/execution/versions.js'
import { HARDWARE_PROFILES } from '../modules/art-studio/rules/hardware.js'
import { quickDrawing, quickPreset } from '../modules/art-studio/terminal/src/utils/quickDrawing.js'
import { CONTROL_LORAS, MEDIA_ASSETS, RECOMMENDED_PRESETS } from '../modules/art-studio/rules/catalog.js'
import { CONTROL_LABELS, isMediaTool, MOSS_EDIT_LORA, MOSS_FOUR_STEP, mossEditFile } from '../modules/art-studio/rules/media-modes.js'
import { mediaSource, verifyVideo, replaceClip, checkVideo, dubClip } from '../modules/art-studio/execution/engines/media.js'
import type { EngineRunContext } from '../modules/art-studio/execution/engines/types.js'
import { assertInsideRoot, validateGenerationRequest, ValidationError, renderPrompt, type GenerationRequest } from '../modules/art-studio/rules/validator.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
const vram8g = HARDWARE_PROFILES.find((p) => p.id === 'vram-8g')!

describe('DSS-Art-Studio 核心规则与隔离校验', () => {
  it('一键出图只选就绪的绘画搭配，缺件时指出可补齐的搭配，不携带手动参考', () => {
    const presets = RECOMMENDED_PRESETS.map(p => ({ ...p, ready: true, missingAssetIds: [] as string[] })).reverse()
    const first = quickPreset(presets)!
    assert.equal(first.id, 'krea2-turbo-fp8-8g')
    first.ready = false
    first.missingAssetIds = ['engine-sd-cpp']
    assert.equal(quickPreset(presets)?.id, 'moss-sft-8g')
    assert.equal(quickPreset(presets.filter(p => p.id.includes('edit'))), undefined)
    for (const preset of presets.filter(p => p.ready && quickPreset([p]))) {
      const task = quickDrawing(preset, vram8g, '  雪夜  ')
      validateGenerationRequest(task, vram8g)
      assert.equal(task.batchCount, 1)
      assert.equal(task.prompt, '雪夜')
      assert.ok(!('refPaths' in task) && !('refinePrompt' in task))
      assert.deepEqual(task.loras, preset.defaultLoras ?? [])
    }
    const incomplete = presets.map(p => ({ ...p, ready: false, missingAssetIds: p.requiredAssetIds }))
    assert.equal(quickPreset([...incomplete.filter(p => p.id !== first.id), first]), first)
  })

  it('assertInsideRoot 允许目录内路径并拒绝目录穿越与外部路径', () => {
    const inside = path.join(DATA_ROOT, 'inputs', 'test.png')
    assert.equal(assertInsideRoot(inside, DATA_ROOT), path.resolve(inside))

    assert.throws(
      () => assertInsideRoot(path.join(DATA_ROOT, '..', '..', 'Windows', 'win.ini'), DATA_ROOT),
      ValidationError
    )
    assert.throws(() => assertInsideRoot(os.tmpdir(), DATA_ROOT), ValidationError)
  })

  it('validateGenerationRequest 校验 Tela 32px 对齐与 Krea2 16px 对齐', () => {
    assert.doesNotThrow(() =>
      validateGenerationRequest(
        { engine: 'tela', mode: 'tela-image', prompt: 'sunset cat', width: 768, height: 1024, steps: 4 },
        vram8g
      )
    )
    assert.throws(
      () =>
        validateGenerationRequest(
          { engine: 'tela', mode: 'tela-image', prompt: 'sunset cat', width: 1920, height: 1080, steps: 4 },
          vram8g
        ),
      ValidationError
    )
    assert.doesNotThrow(() =>
      validateGenerationRequest(
        { engine: 'krea2', mode: 'krea2-txt2img', prompt: 'anime portrait', width: 768, height: 1024, steps: 8, batchCount: 4 },
        vram8g
      )
    )
    assert.throws(
      () =>
        validateGenerationRequest(
          { engine: 'krea2', mode: 'krea2-txt2img', prompt: '   ', width: 768, height: 1024, steps: 8 },
          vram8g
        ),
      ValidationError
    )
  })

  it('RealESRGAN 4× 直接按原图放大，拒绝空输入、视频和错误的引擎', () => {
    const req = { engine: 'krea2', mode: 'krea2-upscale', prompt: '', upscaleInputPath: 'art.PNG' } as const
    assert.doesNotThrow(() => validateGenerationRequest({ ...req, width: 4097, height: 6144 }, vram8g))
    for (const upscaleInputPath of ['', ' ', 'video.mp4', 'image.png.exe']) {
      assert.throws(() => validateGenerationRequest({ ...req, upscaleInputPath }, vram8g), ValidationError)
    }
    assert.throws(() => validateGenerationRequest({ ...req, engine: 'tela' }, vram8g), ValidationError)
    assert.doesNotThrow(() => validateGenerationRequest({
      engine: 'tela', mode: 'tela-upscale', prompt: '', upscaleInputPath: 'clip.mp4'
    }, vram8g))
  })

  it('控制图、双倍超分和插帧独立运行，限定素材类型与模型目录', () => {
    for (const controlType of Object.keys(CONTROL_LABELS) as (keyof typeof CONTROL_LABELS)[]) {
      const req = { engine: 'krea2', mode: 'krea2-control', prompt: '', controlType, canvasPath: 'ref.png' } as const
      assert.doesNotThrow(() => validateGenerationRequest(req, vram8g))
      assert.throws(() => validateGenerationRequest({ ...req, canvasPath: 'ref.mp4' }, vram8g), ValidationError)
      assert.throws(() => validateGenerationRequest({ ...req, mode: 'krea2-ref', prompt: 'color' }, vram8g), ValidationError)
      const guide = { ...req, mode: 'krea2-ref' as const, canvasPath: undefined, prompt: 'color', refPaths: ['art.png'] }
      assert.doesNotThrow(() => validateGenerationRequest(guide, vram8g))
      assert.throws(() => validateGenerationRequest({ ...guide, steps: 1 }, vram8g), ValidationError)
    }
    assert.equal(CONTROL_LORAS.pose.file, 'krea2_turbo_openpose_controlnet.safetensors')
    const seed = { engine: 'tela', mode: 'tela-seedvr2', prompt: '' } as const
    for (const input of ['clip.mp4', 'original.PNG']) {
      assert.doesNotThrow(() => validateGenerationRequest({ ...seed, upscaleInputPath: input }, vram8g))
    }
    assert.throws(() => validateGenerationRequest(seed, vram8g), ValidationError)
    assert.throws(() => mediaSource(path.join(DATA_ROOT, '../outside.png')), ValidationError)
    const rife = { ...seed, mode: 'tela-interpolate', videoInputPath: 'clip.mov' } as const
    assert.equal(isMediaTool(rife.mode), true)
    assert.doesNotThrow(() => validateGenerationRequest(rife, vram8g))
    assert.throws(() => validateGenerationRequest({ ...rife, videoInputPath: 'clip.png' }, vram8g), ValidationError)
    const assets = MEDIA_ASSETS.flatMap((a) => a.files)
    assert.equal(new Set(assets.map((f) => f.id)).size, 12)
    for (const file of assets) {
      assertInsideRoot(file.targetDir, path.join(DATA_ROOT, 'models'))
      assert.match(file.sha256!, /^[0-9a-f]{64}$/)
    }
  })

  it('视频编辑需要源片和指令，串联精修限制单张，局部精修必须附带蒙版', () => {
    const edit = { engine: 'tela', mode: 'tela-video-edit', prompt: 'change the sky', videoInputPath: 'clip.mp4', frames: 22 } as const
    assert.equal(RECOMMENDED_PRESETS.find((p) => p.engine === 'tela')?.id, 'tela-h3-pih3-4step')
    assert.equal(RECOMMENDED_PRESETS.find((p) => p.id === 'tela-h3-edit-8step')?.defaultSteps, 8)
    assert.doesNotThrow(() => validateGenerationRequest({ ...edit, refPaths: ['sky.png'] }, vram8g))
    assert.throws(() => validateGenerationRequest({ ...edit, refPaths: Array(5).fill('sky.png') }, vram8g), ValidationError)
    assert.throws(() => validateGenerationRequest({ ...edit, prompt: '' }, vram8g), ValidationError)
    assert.throws(() => validateGenerationRequest({ ...edit, videoInputPath: undefined }, vram8g), ValidationError)
    const chain = { engine: 'krea2', mode: 'krea2-txt2img', prompt: 'rose', refinePrompt: 'blue rose' } as const
    assert.doesNotThrow(() => validateGenerationRequest(chain, vram8g))
    assert.throws(() => validateGenerationRequest({ ...chain, batchCount: 2 }, vram8g), ValidationError)
    const patch = { engine: 'moss', mode: 'moss-inpaint', prompt: 'rose', localRefine: true, canvasPath: 'art.png' } as const
    assert.throws(() => validateGenerationRequest(patch, vram8g), ValidationError)
    assert.doesNotThrow(() => validateGenerationRequest({ ...patch, maskPath: 'mask.png' }, vram8g))
  })

  it('versions 读写拒绝非法作品 ID 路径穿越', () => {
    assert.equal(getArtworkVersion('../secret'), undefined)
    assert.equal(getArtworkVersion('a/b'), undefined)
    assert.equal(deleteArtworkVersion('..\\secret'), false)
  })
})

describe('DSS-Art-Studio 常驻热缓存配置', () => {
  const backup = loadResidentSettings()
  const settingsPath = path.join(DATA_ROOT, 'settings', 'resident-settings.json')
  const existedBefore = fs.existsSync(settingsPath)

  after(() => {
    if (existedBefore) {
      saveResidentSettings(backup)
    } else {
      fs.rmSync(settingsPath, { force: true })
    }
  })

  it('可正确保存并读取 Krea2/Tela 常驻开关与闲置时长', () => {
    const saved = saveResidentSettings({ enabled: true, idleUnloadMinutes: 10, keepKrea2: true, keepTela: false })
    assert.equal(saved.enabled, true)
    assert.equal(saved.idleUnloadMinutes, 10)
    assert.equal(saved.keepKrea2, true)
    assert.equal(saved.keepTela, false)

    const status = residentManager.getStatus()
    assert.equal(status.settings.idleUnloadMinutes, 10)
    assert.equal(status.activeEngine, null)
  })
})

describe('图像视频任务恢复、复现与交付', () => {
  const resources = {
    cpuCores: 8, ramTotalGiB: 16, ramFreeGiB: 6, ramUsedGiB: 10, commitFreeGiB: 22, diskFreeGiB: 45,
    gpuAvailable: true, gpuName: 'test', vramTotalMiB: 8192, vramUsedMiB: 1024, vramFreeMiB: 7168,
    gpuUtilPercent: 0, sampledAt: 'test'
  }
  const sample = async () => resources
  const paint = { engine: 'krea2', mode: 'krea2-txt2img', prompt: 'rose' } as const
  const finish = (queue: SingleGpuQueue, task: StudioTask) => new Promise<StudioTask>((resolve) => {
    const done = (current: StudioTask) => {
      if (current.id === task.id && current.status !== 'running' && current.status !== 'queued') {
        queue.off('task', done)
        resolve(current)
      }
    }
    queue.on('task', done)
    done(task)
  })

  it('MOSS 参考编辑入队、重试与作品记录都使用两张图和唯一的强度 1 编辑适配器', async (t) => {
    const queue = new SingleGpuQueue(sample)
    const dir = path.join(MODEL_DIRS.moss, 'loras')
    fs.mkdirSync(dir, { recursive: true })
    const refPaths = ['pose.png', 'character.png'].map((name) => path.join(DATA_ROOT, name))
    const req = { engine: 'moss', mode: 'moss-ref-edit', prompt: '雨夜', refPaths,
      refRoles: ['姿势', '角色'] } satisfies GenerationRequest
    assert.throws(() => queue.submit({ ...req, mode: 'moss-txt2img' }), /不会读取参考图/)
    assert.throws(() => queue.submit({ ...req, canvasPath: refPaths[0] }), /底图/)
    fs.writeFileSync(refPaths[0], 'pose')
    assert.throws(() => queue.submit(req), /参考图 2（角色）不存在/)
    fs.writeFileSync(refPaths[1], 'character')
    const split = {
      references: { images: [refPaths[0]], max_edge: 768 },
      vision_references: { images: [refPaths[1]], max_pixels: 200000 }
    }
    assert.deepEqual(portraitInputs(req, 768), split)
    assert.deepEqual(portraitInputs({ ...req, refPaths: [...refPaths].reverse(), refRoles: ['角色', '通用'] }, 768), split)
    assert.equal(portraitInputs({ ...req, refRoles: ['服装', '角色'] }, 768), undefined)
    fs.writeFileSync(path.join(dir, 'fake_' + MOSS_EDIT_LORA), 'other')
    assert.throws(() => queue.submit(req), /缺少编辑适配器/)
    const copies = ['a/', 'b/'].map((dir) => ({ filename: dir + MOSS_EDIT_LORA }))
    assert.equal(mossEditFile(copies), undefined)
    assert.equal(mossEditFile([...copies, { filename: MOSS_EDIT_LORA }]), MOSS_EDIT_LORA)
    const style = { file: 'style.safetensors', strength: 0.68 }
    const edit = { file: MOSS_EDIT_LORA, strength: 1 }
    fs.writeFileSync(path.join(dir, edit.file), 'adapter')
    assert.throws(() => queue.submit({ ...req, loras: [style] }), /缺少模型文件/)
    fs.writeFileSync(path.join(dir, style.file), 'style')
    assert.throws(() => queue.submit({ ...req, loras: [style, style] }), /重复/)
    assert.throws(() => queue.submit({ ...req, refPaths: [refPaths[0], refPaths[0]] }), /同一文件/)
    assert.throws(() => queue.submit(req), /moss-server\.exe/)
    fs.mkdirSync(ENGINE_DIRS.moss, { recursive: true })
    fs.writeFileSync(path.join(ENGINE_DIRS.moss, 'moss-server.exe'), 'fixture')
    let first = true
    t.mock.method(mossAdapter, 'run', async ({ request, outputDir }: EngineRunContext) => {
      assert.deepEqual(request.refPaths, refPaths)
      assert.match(request.prompt, /参考图 1 仅参考姿势。\n参考图 2 仅参考角色。/)
      assert.deepEqual(request.loras, [edit, style])
      if (first) { first = false; throw new Error('interrupted') }
      const outputPath = path.join(outputDir, 'output.png')
      fs.writeFileSync(outputPath, 'test')
      return { outputPath, mediaType: 'image', commandPreview: 'mock', applied: { loras: request.loras } }
    })
    const task = await finish(queue, queue.submit({ ...req, loras: [style] }))
    assert.equal(task.error, 'interrupted')
    task.request.loras = [style, { ...edit, strength: 0 }, edit]
    const retry = await finish(queue, queue.retry(task.id))
    assert.equal(retry.status, 'completed', retry.error)
    assert.deepEqual(retry.version?.params.loras, [edit, style])
    assert.deepEqual(retry.version?.references, refPaths.map((path, i) => ({ path, role: req.refRoles[i] })))
    queue.clearFinished()
  })

  it('超过 30 项可按原号查回，重启保留中断状态且不自动重算', async (t) => {
    const engine = t.mock.method(krea2Adapter, 'run', async () => ({
      outputPath: '', mediaType: 'image', commandPreview: 'test', dryRunOnly: true
    }))
    const queue = new SingleGpuQueue(sample)
    const tasks = Array.from({ length: 32 }, () => queue.submit({ ...paint, dryRun: true }))
    assert.ok(queue.list().some((item) => item.id === tasks[0].id))
    const interrupted = new SingleGpuQueue(sample)
    assert.equal(interrupted.get(tasks[0].id)?.interrupted, true)
    assert.equal(interrupted.get(tasks[31].id)?.status, 'failed')
    assert.equal(engine.mock.callCount(), 0)
    await finish(queue, tasks[31])
    const restored = new SingleGpuQueue(sample)
    assert.equal(restored.list().length, 30)
    assert.equal(restored.get(tasks[0].id)?.status, 'completed')
    // 只执行请求处理函数，避免监听端口或碰到日常工坊。
    let route: http.RequestListener
    t.mock.method(http, 'createServer', (handler: http.RequestListener) => {
      route = handler
      return { listen() {} }
    })
    t.mock.method(taskQueue, 'get', restored.get.bind(restored))
    await import('../modules/art-studio/server/index.js')
    let response: StudioTask
    await route!({ method: 'GET', url: '/api/tasks/' + tasks[0].id } as http.IncomingMessage,
      { writeHead() {}, end(body: string) { response = JSON.parse(body) } } as unknown as http.ServerResponse)
    assert.equal(response!.id, tasks[0].id)
    assert.throws(() => restored.retry(tasks[0].id), /只能重试/)
    assert.equal(engine.mock.callCount(), 32)
    restored.remove(tasks[0].id)
    assert.equal(new SingleGpuQueue(sample).get(tasks[0].id), undefined)
    restored.clearFinished()
    assert.deepEqual(new SingleGpuQueue(sample).list(), [])
  })

  it('精修失败后重启只重试 MOSS，同一任务重复点击不重复运行，原稿保留', async (t) => {
    const draw = t.mock.method(krea2Adapter, 'run', async ({ outputDir, request }: EngineRunContext) => {
      const outputPath = path.join(outputDir, 'original.png')
      fs.writeFileSync(outputPath, 'original')
      return { outputPath, commandPreview: 'krea', mediaType: 'image', applied: { seed: request.seed, diffusionFile: 'krea' } }
    })
    let fail = true
    const refine = t.mock.method(mossAdapter, 'run', async ({ outputDir, request }: EngineRunContext) => {
      if (fail) throw new Error('模拟精修失败')
      assert.equal(fs.readFileSync(request.canvasPath!, 'utf8'), 'original')
      const outputPath = path.join(outputDir, 'refined.png')
      fs.writeFileSync(outputPath, 'refined')
      return { outputPath, commandPreview: 'moss', mediaType: 'image', applied: { seed: request.seed, diffusionFile: 'moss' } }
    })
    const queue = new SingleGpuQueue(sample)
    const failed = await finish(queue, queue.submit({ ...paint, seed: 0, refinePrompt: 'blue rose' }))
    assert.equal(failed.status, 'failed')
    assert.equal(failed.step, 'refine')
    assert.ok(failed.version!.params.seed! > 0)
    fail = false
    const restored = new SingleGpuQueue(sample)
    fs.writeFileSync(failed.version!.fullPath, 'modified')
    assert.throws(() => restored.retry(failed.id), /原稿内容已更改/)
    fs.writeFileSync(failed.version!.fullPath, 'original')
    const retry = restored.retry(failed.id)
    assert.equal(restored.retry(failed.id), retry)
    const result = await finish(restored, retry)
    assert.equal(result.status, 'completed')
    assert.equal(draw.mock.callCount(), 1)
    assert.equal(refine.mock.callCount(), 2)
    assert.equal(result.version?.sourceVersionId, failed.version?.id)
    assert.equal(result.version?.references?.[0].role, '底图')
    assert.equal(result.version?.params.seed, failed.version?.params.seed)
    assert.equal(result.extraVersions?.[0].id, failed.version?.id)
    assert.equal(fs.readFileSync(failed.version!.fullPath, 'utf8'), 'original')
    fs.unlinkSync(result.version!.fullPath)
    const missing = new SingleGpuQueue(sample)
    assert.equal(missing.get(result.id)?.status, 'unavailable')
    assert.throws(() => missing.retry(result.id), /只能重试/)
  })

  function installKreaFixture() {
    for (const file of [
      path.join(ENGINE_DIRS.krea2, 'sd-cli.exe'), path.join(ENGINE_DIRS.krea2, 'sd-server.exe'),
      path.join(MODEL_DIRS.krea2, 'diffusion_models', 'krea2_turbo_int8_convrot.safetensors'),
      path.join(MODEL_DIRS.krea2, 'text_encoders', 'qwen3vl_4b_fp8_scaled.safetensors'),
      path.join(MODEL_DIRS.krea2, 'vae', 'wan_2.1_vae.safetensors'), path.join(MODEL_DIRS.krea2, 'loras', 'style.safetensors')
    ]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'fixture')
    }
  }

  it('常驻批次逐张记录实际种子、默认底模、LoRA 和独立单张配方', async (t) => {
    installKreaFixture()
    saveResidentSettings({ enabled: true, keepKrea2: true })
    t.mock.method(residentManager, 'ensureKrea2Server', async () => ({ baseUrl: 'http://mock.invalid', reused: true }))
    const send = t.mock.method(globalThis, 'fetch', async (_url: unknown, body: RequestInit) => {
      const { prompt, n } = JSON.parse(String(body.body))
      assert.match(prompt, /"seed":123/)
      assert.match(prompt, /"sample_params":\{"sample_steps":8,"guidance":\{"txt_cfg":1\}/)
      return Response.json({ data: Array.from({ length: n }, () => ({ b64_json: 'cG5n' })) })
    })
    const queue = new SingleGpuQueue(sample)
    const loras = [{ file: 'style.safetensors', strength: 0.65 }]
    const task = await finish(queue, queue.submit({ ...paint, batchCount: 3, seed: 123, loras }))
    assert.equal(task.status, 'completed', task.error)
    assert.equal(send.mock.callCount(), 1)
    const output = [task.version!, ...task.extraVersions!].map((v) => getArtworkVersion(v.id)!)
    assert.deepEqual(output.map((v) => v.params.seed), [123, 124, 125])
    assert.ok(output.every((v) => v.params.batchCount === 1 && v.replay === 'resolved'))
    assert.equal(output[2].params.diffusionFile, 'krea2_turbo_int8_convrot.safetensors')
    assert.deepEqual(output[1].params.loras, loras)
  })

  it('8 GB 加速只接受实测的单张搭配，独立进程不能借常驻绕过预检', async () => {
    const fast = { ...paint, accelerate8Gb: true, seed: 122912 }
    const moss: GenerationRequest = { ...fast, engine: 'moss', mode: 'moss-txt2img', steps: 4, cfg: 1,
      loras: [{ file: 'local/' + MOSS_FOUR_STEP, strength: 1 }] }
    validateGenerationRequest(fast, vram8g)
    validateGenerationRequest(moss, vram8g)
    for (const bad of [{ ...fast, vaeFile: 'alt' }, { ...fast, batchCount: 2 }, { ...fast, width: 1536 }, { ...fast, prompt: '<lora:style:1>' },
      { ...moss, steps: 20 }, { ...moss, loras: [] }, { ...moss, loras: [{ file: MOSS_FOUR_STEP, strength: 0.5 }] }]) {
      assert.throws(() => validateGenerationRequest(bad, vram8g), /8 GB/)
    }
    assert.throws(() => validateGenerationRequest(fast, { ...vram8g, vramGb: 16 }), /8 GB/)
    assert.throws(() => checkResources({ ...resources, vramFreeMiB: 4000 }, vram8g, fast, true), /显存.*等待/)
    assert.throws(() => checkResources({ ...resources, commitFreeGiB: 7 }, vram8g, moss, false), /可提交内存.*取消 8 GB/)
    assert.throws(() => checkResources({ ...resources, commitFreeGiB: 12 }, vram8g,
      { ...paint, mode: 'krea2-ref', refPaths: ['a.png'], refRoles: ['角色'] }, true), /可提交内存/)
    installKreaFixture()
    const preview = (request: GenerationRequest) => krea2Adapter.run({ request: { ...request, dryRun: true },
      taskId: 'preview', profile: vram8g, tempDir: DATA_ROOT, outputDir: DATA_ROOT,
      signal: new AbortController().signal, onLog() {} })
    const accelerated = await preview(fast)
    assert.match(accelerated.commandPreview, /--mmap --max-vram 4\.5 --max-ram 4 --segmented-compute on --vae-tiling/)
    assert.doesNotMatch(accelerated.commandPreview, /--offload-to-cpu|--clip-on-cpu/)
    assert.equal(artworkParams(fast, accelerated, 0).params.accelerate8Gb, true)
    const original = await preview(paint)
    assert.match(original.commandPreview, /--offload-to-cpu --clip-on-cpu --vae-tiling/)
    assert.equal(artworkParams(paint, original, 0).params.accelerate8Gb, undefined)
  })

  it('资源不足停在预检，明确原因和重试方案，CPU 插帧不要求空闲显存', () => {
    const video = { engine: 'tela', mode: 'tela-video', prompt: 'rose', frames: 73 } as const
    const short = { ...resources, diskFreeGiB: 1, commitFreeGiB: 0, vramFreeMiB: 5 }
    assert.throws(() => checkResources(short, vram8g, video, false), /暂存磁盘.*可提交内存.*显存.*等待.*缩短/)
    assert.equal(video.frames, 73)
    assert.doesNotThrow(() => checkResources({ ...resources, vramFreeMiB: 0 }, vram8g, { ...video, mode: 'tela-interpolate' }, false))
    assert.match(checkResources({ ...resources, commitFreeGiB: null }, vram8g, video, false), /未能读取/)
    const room = { ...resources, diskFreeGiB: vram8g.minFreeDiskGiB + 0.3, commitFreeGiB: 0.55 }
    const shots = [{prompt: 'a', frames: 72}, {prompt: 'b', frames: 72}]
    const shot = { ...video, width: 864, height: 480 }
    assert.doesNotThrow(() => checkResources(room, vram8g, shot, true))
    assert.throws(() => checkResources(room, vram8g, { ...shot, shots }, true), /暂存磁盘/)
    assert.doesNotThrow(() => checkResources({ ...room, diskFreeGiB: room.diskFreeGiB + 1 }, vram8g, { ...shot, shots }, true))
  })

  it('没有实际参数的旧结果只复用配置，保留参考用途且不猜测随机种子', () => {
    const incomplete = artworkParams({ ...paint, mode: 'krea2-ref', seed: 0, refPaths: ['pose.png', 'style.png'], controlType: 'pose' },
      { outputPath: 'file.png', commandPreview: 'test', mediaType: 'image' }, 0)
    assert.equal(incomplete.params.seed, undefined)
    assert.equal(incomplete.replay, 'settings-only')
    assert.deepEqual(incomplete.references.map((r) => r.role), ['人物骨架', '参考图 2'])
  })

  it('选区指令只加入一次，角色用途和中间关键帧可以随作品回读', () => {
    const masks = ['领口', '鞋'].map((name) => ({ name, maskPath: path.join(DATA_ROOT, name + '.png'), prompt: name + '改蓝' }))
    const local = { engine: 'moss', mode: 'moss-inpaint', prompt: '保留原构图', canvasPath: 'canvas.png',
      maskRegions: masks, maskPath: masks[1].maskPath } satisfies GenerationRequest
    validateGenerationRequest(local, vram8g)
    assert.equal(renderPrompt(local), '保留原构图\n鞋改蓝')
    assert.equal(local.prompt, '保留原构图')
    assert.throws(() => validateGenerationRequest({ ...local, maskPath: 'stale.png' }, vram8g), /选区/)
    assert.throws(() => validateGenerationRequest({ ...local, maskRegions: [masks[1], masks[1]] }, vram8g), /选区/)
    const scene = { engine: 'tela', mode: 'tela-video', prompt: 'turn', frames: 22,
      firstFramePath: 'a.png', lastFramePath: 'b.png', refPaths: ['girl.png', 'scene.png'],
      refRoles: ['角色', '背景'], refPins: [null, 10] } satisfies GenerationRequest
    validateGenerationRequest(scene, vram8g)
    assert.equal(renderPrompt(scene), 'turn\n<Picture 1> 仅参考角色。\n<Picture 2> 仅参考背景。')
    const version = artworkParams(scene, { outputPath: 'out.mp4', mediaType: 'video', commandPreview: '' }, 0)
    assert.deepEqual(version.references.map((r) => r.role), ['首帧', '尾帧', '角色', '背景 · 帧 10'])
    assert.equal(renderPrompt(version.params), renderPrompt(scene))
    for (const refPins of [[1], [4, 4], [0, null], [12, 21], [0.2, 3]]) {
      assert.throws(() => validateGenerationRequest({ ...scene, refPins }, vram8g), /关键帧/)
    }
    assert.throws(() => validateGenerationRequest({ ...scene, audioMode: 'keep' }, vram8g), /原声/)
    assert.throws(() => validateGenerationRequest({ ...scene, extendPath: 'clip.mp4' }, vram8g), /续写/)
    assert.throws(() => validateGenerationRequest({ ...scene, refRoles: ['角色'] }, vram8g), /用途/)
    const shots = [{ prompt: 'turn', frames: 21 }, { prompt: 'run', frames: 23 }]
    const storyboard = { ...scene, refPins: undefined, shots }
    validateGenerationRequest(storyboard, vram8g)
    assert.throws(() => validateGenerationRequest({ ...scene, shots }, vram8g), /关键帧/)
    const clip = { frames: 61, width: 864, height: 480, fps: 24, duration: 61 / 24, audio: false, audioDuration: undefined }
    verifyVideo({ request: storyboard, profile: vram8g }, clip)
    assert.throws(() => verifyVideo({ request: storyboard, profile: vram8g }, { ...clip, frames: 22 }), /预期 61/)
  })

  it('选段重做保留整片 30fps、画幅和原声，静音及越界均可核实', { skip: !process.env.DSS_ART_MEDIA_BIN }, async () => {
    fs.mkdirSync(ENGINE_DIRS.tela, { recursive: true })
    for (const exe of ['ffmpeg.exe', 'ffprobe.exe']) {
      fs.copyFileSync(path.join(process.env.DSS_ART_MEDIA_BIN!, exe), path.join(ENGINE_DIRS.tela, exe), fs.constants.COPYFILE_EXCL)
    }
    const create = (name: string, ...args: string[]) => {
      const file = path.join(DATA_ROOT, name + '.mp4')
      execFileSync(path.join(ENGINE_DIRS.tela, 'ffmpeg.exe'), ['-v', 'error', '-nostdin', '-n', '-f', 'lavfi', '-i', ...args,
        '-pix_fmt', 'yuv420p', '-c:v', 'libx264', file], { windowsHide: true })
      return file
    }
    const source = create('source', 'color=black:size=160x96:rate=30:duration=3', '-f', 'lavfi', '-i', 'anullsrc=r=48000:d=3')
    const original = fs.readFileSync(source)
    const patch = create('patch', 'color=white:size=320x192:rate=24:duration=1', '-frames:v', '22')
    const ctx = { taskId: 'test', profile: vram8g, outputDir: DATA_ROOT, tempDir: DATA_ROOT, signal: new AbortController().signal,
      onLog: () => {}, request: { engine: 'tela', mode: 'tela-video-edit', prompt: 'light', editStartFrame: 24, width: 320,
        height: 192, videoInputPath: source, frames: 22, audioMode: 'keep' } } satisfies EngineRunContext
    for (const audioMode of ['keep', 'off'] as const) {
      const run = { ...ctx, request: { ...ctx.request, audioMode } }
      const output = path.join(DATA_ROOT, audioMode + '.mp4')
      await replaceClip(run, source, patch, output)
      const result = await checkVideo(run, output)
      assert.deepEqual([result.width, result.height, result.frames, result.fps, result.audio], [160, 96, 90, 30, audioMode === 'keep'])
    }
    const inputs = path.join(DATA_ROOT, 'inputs')
    fs.mkdirSync(inputs, { recursive: true })
    const dubPath = path.join(inputs, 'voice.wav')
    const subtitlePath = path.join(inputs, 'script.srt')
    execFileSync(path.join(ENGINE_DIRS.tela, 'ffmpeg.exe'), ['-v', 'error', '-n', '-f', 'lavfi', '-i',
      'anullsrc=r=24000:cl=mono:d=2', '-c:a', 'pcm_s16le', dubPath], { windowsHide: true })
    fs.writeFileSync(subtitlePath, '1\r\n00:00:00,050 --> 00:00:00,600\r\n甲：好。\r\n\r\n2\r\n00:00:00,700 --> 00:00:01,450\r\n乙：走吧。')
    for (const includeAudio of [true, false]) {
      const outputDir = fs.mkdtempSync(path.join(DATA_ROOT, 'dub-'))
      const run = { ...ctx, outputDir, request: { engine: 'tela', mode: 'tela-dub', prompt: '', videoInputPath: source,
        dubPath: includeAudio ? dubPath : undefined, subtitlePath } } satisfies EngineRunContext
      validateGenerationRequest(run.request, vram8g)
      const output = await dubClip(run)
      const result = await checkVideo(run, output.outputPath)
      assert.deepEqual([result.frames, result.audio, result.subtitles], [90, true, true])
    }
    fs.writeFileSync(subtitlePath, '1\n00:00:00,020 --> 00:00:03,600\n超长')
    await assert.rejects(dubClip({ ...ctx, request: { engine: 'tela', mode: 'tela-dub', prompt: '',
      videoInputPath: source, subtitlePath } }), /字幕格式/)
    assert.deepEqual(fs.readFileSync(source), original)
    ctx.request.editStartFrame = 51
    await assert.rejects(replaceClip(ctx, source, patch, path.join(DATA_ROOT, 'over.mp4')), /超出原片/)
  })

  it('生视频按 H3 实际帧格核验帧数、帧率、时长、画幅与音轨', () => {
    const request = { engine: 'tela', mode: 'tela-video', prompt: 'rose', frames: 72, audioMode: 'sync' } as const
    const ctx = { request, profile: vram8g }
    const clip = { frames: 73, fps: 24, duration: 73 / 24, width: 864, height: 480, audio: true, audioDuration: 3.04 }
    assert.doesNotThrow(() => verifyVideo(ctx, clip))
    for (const diff of [{ frames: 1 }, { fps: 25 }, { width: 512 }, { height: 320 }, { duration: 1 }, { audio: false }, { audioDuration: 1 }]) {
      assert.throws(() => verifyVideo(ctx, { ...clip, ...diff }))
    }
    assert.throws(() => verifyVideo({ ...ctx, request: { ...request, audioMode: 'off' } }, clip), /意外音轨/)
  })

  it('异常视频不入库，重启后只重试成片核验', async (t) => {
    const render = t.mock.method(telaAdapter, 'run', async ({ outputDir }: EngineRunContext) => {
      const outputPath = path.join(outputDir, 'invalid.mp4')
      fs.writeFileSync(outputPath, 'invalid')
      return { outputPath, mediaType: 'video', commandPreview: 'test' }
    })
    const queue = new SingleGpuQueue(sample)
    const failed = await finish(queue, queue.submit({ engine: 'tela', mode: 'tela-video', prompt: 'rose', loras: [] }))
    assert.equal(failed.status, 'failed')
    assert.equal(failed.step, 'verify')
    assert.equal(failed.version, undefined)
    const restored = new SingleGpuQueue(sample)
    const retry = await finish(restored, restored.retry(failed.id))
    assert.equal(render.mock.callCount(), 1)
    assert.equal(retry.version, undefined)
    assert.equal(retry.status, 'failed')
  })
})

describe('DSS-Art-Studio 训练集管理与触发词写入', () => {
  let dsId = ''
  after(() => {
    if (dsId) deleteDataset(dsId)
  })

  it('可创建训练集、添加图片、批量写入触发词并安全清理', () => {
    const ds = createDataset('测试人物集', 'character', 'test_oc_v1')
    dsId = ds.id
    assert.equal(ds.imageCount, 0)

    const updated = addDatasetImage(ds.id, 'sample1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'smiling portrait')
    assert.equal(updated.imageCount, 1)
    assert.equal(updated.captionedCount, 1)
    assert.match(updated.images[0].caption, /^test_oc_v1, smiling portrait$/)

    const triggered = applyTriggerToDataset(ds.id, 'new_trig')
    assert.match(triggered.images[0].caption, /new_trig/)
  })
})

describe('DSS-Art-Studio 作品相册、隐藏与密码加密保护', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-art-albums-'))
  const albumsFile = path.join(tmpDir, 'albums.json')

  after(() => {
    lockAllAlbums()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  it('支持新建普通/隐藏/加密相册，未解锁时不泄露封面与作品 ID，解锁与一键上锁生效', () => {
    const pub = createAlbum({ name: '角色立绘', description: '公开角色合集' }, albumsFile)
    const vault = createAlbum({ name: '私密收藏', hidden: true, password: 'my-secret-pass' }, albumsFile)

    assert.equal(pub.locked, false)
    assert.equal(vault.hidden, true)
    assert.equal(vault.locked, true)
    assert.equal(vault.unlocked, false)

    modifyAlbumItems(pub.id, 'add', ['art-001', 'art-002'], [], albumsFile)
    // 即使加密相册未解锁，仍支持直接把作品收入相册
    modifyAlbumItems(vault.id, 'add', ['art-003', 'art-004'], [], albumsFile)

    // 未解锁前：隐藏/加密相册里的作品被列入 protectedArtworkIds，且加密相册不返回真实 artworkIds 与封面
    const lockedList = listAlbumsForClient([], albumsFile)
    assert.equal(lockedList.hiddenCount, 1)
    assert.deepEqual(new Set(lockedList.protectedArtworkIds), new Set(['art-003', 'art-004']))
    const lockedVault = lockedList.albums.find((a) => a.id === vault.id)!
    assert.equal(lockedVault.artworkCount, 2)
    assert.deepEqual(lockedVault.artworkIds, [])
    assert.equal(lockedVault.coverArtworkId, undefined)

    // 错误密码被拒
    const bad = unlockAlbum(vault.id, 'wrong-pass', albumsFile)
    assert.equal(bad.ok, false)

    // 正确密码解锁后拿到会话 token 并可见作品列表
    const ok = unlockAlbum(vault.id, 'my-secret-pass', albumsFile)
    assert.equal(ok.ok, true)
    assert.ok(ok.token)
    assert.deepEqual(ok.album?.artworkIds, ['art-003', 'art-004'])

    const unlockedList = listAlbumsForClient([ok.token!], albumsFile)
    assert.equal(unlockedList.unlockedCount, 1)
    assert.equal(unlockedList.albums.find((a) => a.id === vault.id)?.unlocked, true)

    // 作品删除时同步清理相册引用
    pruneDeletedArtworkFromAlbums('art-004', albumsFile)
    assert.deepEqual(listAlbumsForClient([ok.token!], albumsFile).albums.find((a) => a.id === vault.id)?.artworkIds, ['art-003'])

    // 修改密码 / 取消加密
    updateAlbum(vault.id, { name: '私密画册', removePassword: true }, [ok.token!], albumsFile)
    const afterRemovePwd = listAlbumsForClient([], albumsFile).albums.find((a) => a.id === vault.id)!
    assert.equal(afterRemovePwd.name, '私密画册')
    assert.equal(afterRemovePwd.locked, false)

    // 一键上锁 & 删除相册
    lockAllAlbums()
    assert.equal(deleteAlbum(pub.id, [], undefined, albumsFile), true)
    assert.equal(listAlbumsForClient([], albumsFile).albums.length, 1)
  })
})
