import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { DERIVED_ROOT, ENGINE_DIRS, MODEL_DIRS } from '../../config.js'
import { assertDataFile, assertEngineBinary, assertInsideRoot, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import { MOSS_SFT, mossPortraitPair } from '../../rules/media-modes.js'
import { hasMossServer, hostRamBudgetGb, loadResidentSettings, residentManager } from '../resident.js'
import { runMossServer, type MossSession } from './moss-server.js'
import { mediaSource, runMediaTool } from './media.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext, EngineRunResult } from './types.js'

const execFileAsync = promisify(execFile)

type Request = EngineRunContext['request']
type Profile = EngineRunContext['profile']
const configDir = path.join(MODEL_DIRS.moss, 'config')
const configs = [path.join(configDir, 'transformer', 'config.json'), path.join(configDir, 'tokenizer', 'tokenizer.json')]

export function canStartMossResident(request: Request, profile: Profile): boolean {
  if (request.engine !== 'moss' || request.mode !== 'moss-txt2img' || request.dryRun || request.accelerate8Gb ||
      request.refPaths?.length || !profile.supportedNow) return false
  const settings = loadResidentSettings()
  return settings.enabled && settings.keepMoss && hasMossServer()
}

function mossFiles(request: Request) {
  const diffusionFile = request.diffusionFile || MOSS_SFT.diffusionFile
  const textEncoderFile = request.textEncoderFile || MOSS_SFT.textEncoderFile
  const vaeFile = request.vaeFile || MOSS_SFT.vaeFile
  return {
    diffusionFile, textEncoderFile, vaeFile,
    diffusionPath: assertModelFile('moss', 'diffusion_models', diffusionFile),
    textEncoderPath: assertModelFile('moss', 'text_encoders', textEncoderFile),
    vaePath: assertModelFile('moss', 'vae', vaeFile),
    loras: (request.loras || []).map(({ file, strength }) => ({
      path: assertModelFile('moss', 'loras', file), strength
    }))
  }
}

function mossSignature(request: Request, profile: Profile, exe: string, files: ReturnType<typeof mossFiles>) {
  const stamp = (file: string) => {
    const { ino, size, mtimeMs } = fs.statSync(file)
    return [file, ino, size, mtimeMs]
  }
  return JSON.stringify([
    [exe, ...configs, files.diffusionPath, files.textEncoderPath, files.vaePath].map(stamp),
    files.loras.map(l => [stamp(l.path), l.strength]), profile.vramGb, profile.gpuBudgetGb, hostRamBudgetGb(profile),
    request.width ?? profile.moss.defaultWidth, request.height ?? profile.moss.defaultHeight,
    request.steps ?? 20, request.cfg ?? 4
  ])
}

export function canReuseMoss(request: Request, profile: Profile): boolean {
  return canStartMossResident(request, profile) && residentManager.canReuseMoss(
    mossSignature(request, profile, assertEngineBinary('moss', 'moss-server.exe'), mossFiles(request)))
}

export function portraitInputs(request: EngineRunContext['request'], maxEdge: number) {
  if (!mossPortraitPair(request)) return
  const portrait = request.refRoles!.indexOf('角色')
  const images = request.refPaths!.map((file) => assertDataFile(file, '参考图片'))
  // 人设只交给视觉编码器，避免半身像叠在原图的空间位置上。
  return {
    references: { images: [images[1 - portrait]], max_edge: maxEdge },
    vision_references: { images: [images[portrait]], max_pixels: 200000 }
  }
}

export const mossAdapter: EngineAdapter = {
  async doctor(): Promise<EngineDoctorResult> {
    const exe = findEngineBinary('moss', 'moss-infer.exe')
    if (!exe) {
      const expected = path.join(ENGINE_DIRS.moss, 'moss-infer.exe')
      return {
        engine: 'moss',
        ok: false,
        binaryPath: expected,
        summary: '未安装 moss-infer.exe',
        details: `缺少 ${expected}，请前往「引擎与模型中心」一键下载或手动放入 MossInfer Windows CUDA 版。`
      }
    }
    try {
      const { stdout, stderr } = await execFileAsync(exe, ['--version'], {
        cwd: path.dirname(exe),
        env: { ...process.env, PATH: `${path.dirname(exe)};${ENGINE_DIRS.moss};${process.env.PATH || ''}` },
        timeout: 10000,
        windowsHide: true
      })
      const preview = [stdout, stderr].filter(Boolean).join('\n').trim()
      return {
        engine: 'moss',
        ok: true,
        binaryPath: exe,
        summary: `MossInfer 就绪 (${preview || 'v2.4.0'})`,
        details: preview || exe
      }
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string }
      return {
        engine: 'moss',
        ok: false,
        binaryPath: exe,
        summary: 'moss-infer.exe 启动异常',
        details: [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim()
      }
    }
  },

  async run(ctx: EngineRunContext): Promise<EngineRunResult> {
    const { request, profile, outputDir, tempDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })
    fs.mkdirSync(tempDir, { recursive: true })

    const files = mossFiles(request)
    const { diffusionFile, textEncoderFile, vaeFile, diffusionPath, textEncoderPath, vaePath, loras } = files
    if (!configs.every(file => fs.existsSync(file))) {
      throw new Error('缺少 MOSS 运行配置与分词器（transformer/config.json 或 tokenizer/tokenizer.json），请前往「引擎与模型中心」点击一键下载补齐。')
    }

    const outputFile = path.join(outputDir, 'output.png')
    const renderFile = request.localRefine ? path.join(tempDir, 'patch.png') : outputFile
    let width = request.width ?? profile.moss.defaultWidth
    let height = request.height ?? profile.moss.defaultHeight
    let canvas = request.mode === 'moss-img2img' || request.mode === 'moss-inpaint'
      ? mediaSource(request.canvasPath!, request.sourceVersionId) : ''
    let mask = request.mode === 'moss-inpaint' ? assertDataFile(request.maskPath!, '重绘蒙版') : ''
    const original = [canvas, mask]
    let imageSize: EngineRunResult['imageSize']
    if (request.localRefine) {
      const crop = path.join(tempDir, 'crop.png')
      const cropMask = path.join(tempDir, 'mask.png')
      const region = JSON.parse(await runMediaTool(ctx, ['crop', canvas, mask, crop, cropMask]))
      imageSize = { width: region.width, height: region.height }
      const ratio = Math.min(width / region.cropWidth, height / region.cropHeight)
      width = Math.max(64, 16 * Math.round(region.cropWidth * ratio / 16))
      height = Math.max(64, 16 * Math.round(region.cropHeight * ratio / 16))
      canvas = crop
      mask = cropMask
      onLog(`[MOSS] 局部精修 ${region.cropWidth}×${region.cropHeight} → ${width}×${height}，保留蒙版外原图。`)
    }
    const steps = request.steps ?? 20
    const cfg = request.cfg ?? 4.0
    const seed = request.seed!
    const memMode = request.accelerate8Gb ? 'balanced' : profile.vramGb <= 8 ? 'min_memory' : profile.vramGb <= 16 ? 'balanced' : 'max_speed'
    const ramBudget = hostRamBudgetGb(profile)

    const maxEdge = Math.max(256, Math.min(1536, Math.floor((request.referenceMaxEdge ?? 1024) / 16) * 16))
    const inputs = portraitInputs(request, maxEdge)
    const applied = { diffusionFile, textEncoderFile, vaeFile, width: request.width ?? profile.moss.defaultWidth,
      height: request.height ?? profile.moss.defaultHeight, denoise: canvas ? request.denoise ?? 0.75 : undefined,
      steps, cfg, seed, loras: request.loras || [] }

    const keep = canStartMossResident(request, profile)
    if (inputs || keep) {
      const server = assertEngineBinary('moss', 'moss-server.exe')
      const commandPreview = 'moss-server.exe ' + (request.dryRun ? 'check' : 'generate') +
        (inputs ? ' · 编辑参考 ' + inputs.references.images[0] + ' · 角色视觉参考 ' + inputs.vision_references.images[0]
          : ` · 常驻文生图 · ${width}×${height} · ${steps} 步 · seed=${seed}`)
      onLog('[MOSS] ' + commandPreview)
      const cache = keep ? assertInsideRoot(path.join(DERIVED_ROOT, 'moss-cache'), DERIVED_ROOT) : tempDir
      if (keep) fs.mkdirSync(cache, { recursive: true })
      const generate = async (session?: MossSession): Promise<EngineRunResult> => {
        const { summary, report } = await runMossServer(ctx, server, {
          model: configDir, dit_file: diffusionPath, text_encoder_file: textEncoderPath, vae_file: vaePath,
          tier: 'high', mode: memMode, vram_budget_bytes: profile.gpuBudgetGb * 1024 ** 3, cache_dir: cache,
          host_ram_budget_bytes: ramBudget ? ramBudget * 1024 ** 3 : undefined
        }, {
          prompt: request.prompt.trim(), negative_prompt: request.negativePrompt?.trim() || '',
          width, height, steps, cfg, seed, uncond_skip_layers: [22], loras, ...inputs,
          output: request.dryRun ? undefined : outputFile
        }, session)
        if (request.dryRun) return { outputPath: '', mediaType: 'image', commandPreview, dryRunOnly: true, stdoutSummary: summary }
        if (!report || (report.references?.count ?? 0) !== (inputs ? 1 : 0) || report.steps_run !== steps ||
            report.loras.length !== loras.length || !fs.statSync(outputFile).size) {
          throw new Error('MOSS 的参考图、采样步数、适配器或成品不完整。')
        }
        const actual = applied.loras.map(({ file }, i) => {
          const used = report.loras[i]
          if (used.file !== path.basename(file) || used.adapters < 1) throw new Error('MOSS 未按预期使用适配器：' + file)
          return { file, strength: used.strength }
        })
        onLog('[MOSS] ' + summary)
        return { outputPath: outputFile, mediaType: 'image', commandPreview,
          applied: { ...applied, referenceMaxEdge: inputs ? maxEdge : undefined, seed: report.seed_used, loras: actual } }
      }
      return keep
        ? residentManager.withMossServer(server, mossSignature(request, profile, server, files), path.basename(diffusionFile), onLog, generate)
        : generate()
    }

    const exe = assertEngineBinary('moss', 'moss-infer.exe')
    // MossInfer 2.4.0 uses `generate` for rendering and `check` for dry-run preflight
    const subcommand = request.dryRun ? 'check' : 'generate'
    const args: string[] = [
      subcommand,
      '--model', configDir,
      '--dit', diffusionPath,
      '--te', textEncoderPath,
      '--vae', vaePath,
      '--tier', 'high',
      '--mode', memMode,
      '--vram-budget', String(request.accelerate8Gb ? 4 : profile.gpuBudgetGb),
      '--cache-dir', tempDir,
      '--prompt', request.prompt.trim(),
      '--width', String(width),
      '--height', String(height),
      '--steps', String(steps),
      '--cfg', String(cfg),
      '--seed', String(seed)
    ]
    if (ramBudget) args.push('--host-ram-budget', String(ramBudget))

    if (!request.dryRun) {
      args.push('-o', renderFile)
    }
    if (request.negativePrompt?.trim()) {
      args.push('--negative', request.negativePrompt.trim())
    }
    if (request.mode === 'moss-img2img' || request.mode === 'moss-inpaint') {
      args.push('--init-image', canvas, '--strength', String(request.denoise ?? 0.75))
      if (request.localRefine) args.push('--resize', 'stretch')
      if (request.mode === 'moss-inpaint') {
        args.push('--mask', mask)
      }
    }
    if (request.mode === 'moss-ref-edit' && request.refPaths && request.refPaths.length > 0) {
      args.push('--reference-max-edge', String(maxEdge), '--skip-layers', '22')
      for (const ref of request.refPaths) {
        args.push('--reference', assertDataFile(ref, '参考图片'))
      }
    }
    for (const lora of loras) args.push('--lora', lora.path, '--lora-scale', String(lora.strength))

    const commandPreview = `moss-infer.exe ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`
    onLog(`[MOSS] 执行命令: ${commandPreview}`)

    let stdoutAll = ''
    let stderrAll = ''
    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn(exe, args, {
        cwd: path.dirname(exe),
        env: { ...process.env, PATH: `${path.dirname(exe)};${ENGINE_DIRS.moss};${process.env.PATH || ''}` },
        windowsHide: true
      })
      const push = (chunk: Buffer, isErr: boolean) => {
        const text = chunk.toString('utf-8')
        if (isErr) stderrAll += text
        else stdoutAll += text
        for (const line of text.split(/\r?\n/)) {
          if (line.trim()) onLog(line.trim())
        }
      }
      child.stdout.on('data', (d) => push(d, false))
      child.stderr.on('data', (d) => push(d, true))
      const onAbort = () => {
        child.kill('SIGTERM')
        reject(new Error('任务已取消'))
      }
      signal.addEventListener('abort', onAbort, { once: true })
      child.on('error', (err) => {
        signal.removeEventListener('abort', onAbort)
        reject(err)
      })
      child.on('close', (exitCode) => {
        signal.removeEventListener('abort', onAbort)
        resolve(exitCode ?? -1)
      })
    })

    if (code !== 0) {
      throw new Error(`MOSS (moss-infer) 执行失败 (exit ${code})：${(stderrAll || stdoutAll).slice(-500)}`)
    }
    if (request.dryRun) {
      return {
        outputPath: '',
        mediaType: 'image',
        commandPreview,
        dryRunOnly: true,
        stdoutSummary: [stdoutAll, stderrAll].filter(Boolean).join('\n').trim()
      }
    }
    if (request.localRefine) {
      await runMediaTool(ctx, ['blend', ...original, renderFile, outputFile])
    }
    if (!fs.existsSync(outputFile)) {
      throw new Error(`MOSS 未生成输出文件：${outputFile}`)
    }
    return { outputPath: outputFile, mediaType: 'image', commandPreview, imageSize, applied }
  }
}
