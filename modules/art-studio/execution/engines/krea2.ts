import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ENGINE_DIRS, MODEL_DIRS, PROJECT_ROOT } from '../../config.js'
import { ANIME_6B, CONTROL_LORAS, getCatalogEntry, NVFP4_MODEL } from '../../rules/catalog.js'
import { KREA_NVFP4, KREA_TURBO, kreaIdentityEdit } from '../../rules/media-modes.js'
import { assertDataFile, assertEngineBinary, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import { inspectCatalogFile } from '../assets.js'
import { hostRamBudgetGb, loadResidentSettings, residentManager } from '../resident.js'
import { mediaSource, mediaWeights, pngSize, processMedia } from './media.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext, EngineRunResult } from './types.js'

const execFileAsync = promisify(execFile)

// 常驻、单次推理和降档共用同一组参数。FP8 底模在 8 GB 档沿用 K16 实测预算。
function kreaMemoryArgs(request: EngineRunContext['request'], profile: EngineRunContext['profile']) {
  const file = request.diffusionFile?.toLowerCase() || ''
  if (request.characterId && request.mode === 'krea2-ref' && profile.vramGb === 8 &&
      file === KREA_TURBO.diffusionFile && request.width === 832 && request.height === 1248) {
    return ['--mmap', '--backend', 'te=cpu,vae=cpu', '--max-vram', '4.25', '--max-ram', '8',
      '--segmented-compute', 'on', '--vae-tiling', '--threads', '6']
  }
  const nvfp4 = file === KREA_NVFP4
  const lowFp8 = profile.vramGb === 8 && path.basename(file) === getCatalogEntry('krea2-turbo-fp8')!.files[0].filename
  const fixed = nvfp4 || lowFp8 || request.accelerate8Gb
  const vram = fixed ? 4.5 : profile.vramGb > 8 ? profile.gpuBudgetGb : undefined
  const ram = fixed ? 4 : hostRamBudgetGb(profile)
  const identity = kreaIdentityEdit(request)
  const args: string[] = []
  if (ram || identity || (vram && !request.controlType)) args.push('--mmap')
  if (vram) args.push('--max-vram', String(vram))
  if (ram) args.push('--max-ram', String(ram))
  if (nvfp4) args.push('--vae-tile-size', '512', '--attn-type', 'diffusion=sage2')
  else if (request.accelerate8Gb) args.push('--segmented-compute', 'on')
  else if (lowFp8) args.push('--clip-on-cpu', '--offload-to-cpu')
  else {
    if (profile.krea2.offloadToCpu) args.push('--offload-to-cpu')
    if (profile.krea2.clipOnCpu) args.push(...(identity || request.controlType ? ['--backend', 'te=cpu'] : ['--clip-on-cpu']))
  }
  if (nvfp4 || lowFp8 || (!request.controlType && profile.krea2.vaeTiling)) args.push('--vae-tiling')
  return args
}

// 预检与执行用同一份模型组合判断能否复用常驻显存。
export function kreaResidentConfig(request: EngineRunContext['request'], profile: EngineRunContext['profile']) {
  if (request.mode !== 'krea2-txt2img' || request.dryRun || request.accelerate8Gb ||
      request.diffusionFile?.toLowerCase() === KREA_NVFP4 || request.refPaths?.length) return
  const settings = loadResidentSettings()
  if (!settings.enabled || !settings.keepKrea2 || !findEngineBinary('krea2', 'sd-server.exe')) return
  return {
    diffusionPath: assertModelFile('krea2', 'diffusion_models', request.diffusionFile || KREA_TURBO.diffusionFile),
    llmPath: assertModelFile('krea2', 'text_encoders', request.textEncoderFile || KREA_TURBO.textEncoderFile),
    vaePath: assertModelFile('krea2', 'vae', request.vaeFile || KREA_TURBO.vaeFile),
    loraDir: path.join(MODEL_DIRS.krea2, 'loras'),
    mmprojPath: request.mmprojFile ? assertModelFile('krea2', 'mmproj', request.mmprojFile) : null,
    memoryArgs: kreaMemoryArgs(request, profile)
  }
}

export const krea2Adapter: EngineAdapter = {
  async doctor(): Promise<EngineDoctorResult> {
    const exe = findEngineBinary('krea2', 'sd-cli.exe')
    if (!exe) {
      const expected = path.join(ENGINE_DIRS.krea2, 'sd-cli.exe')
      return {
        engine: 'krea2',
        ok: false,
        binaryPath: expected,
        summary: '未安装 sd-cli.exe',
        details: `缺少 ${expected}，请前往「引擎与模型中心」一键下载或手动放入 stable-diffusion.cpp CUDA 版。`
      }
    }
    try {
      const { stdout, stderr } = await execFileAsync(exe, ['--help'], {
        cwd: path.dirname(exe),
        env: { ...process.env, PATH: `${path.dirname(exe)};${ENGINE_DIRS.krea2};${process.env.PATH || ''}` },
        timeout: 10000,
        windowsHide: true
      })
      const preview = [stdout, stderr].filter(Boolean).join('\n').split(/\r?\n/).slice(0, 8).join('\n')
      return {
        engine: 'krea2',
        ok: true,
        binaryPath: exe,
        summary: 'stable-diffusion.cpp (sd-cli.exe) 就绪',
        details: preview
      }
    } catch (err) {
      const e = err as { code?: number | string; message?: string }
      const missingDll = e.code === 3221225781 || e.code === -1073741515
      return {
        engine: 'krea2',
        ok: false,
        binaryPath: exe,
        summary: missingDll ? '缺少 CUDA 12 运行库 DLL (cudart64_12.dll)' : 'sd-cli.exe 启动异常',
        details: missingDll
          ? '请在「引擎与模型中心」点击 stable-diffusion.cpp 的「一键下载」或手动下载 cudart-sd-bin-win-cu12-x64.zip 解压至同目录。'
          : e.message || '无法执行 sd-cli.exe'
      }
    }
  },

  async run(ctx: EngineRunContext): Promise<EngineRunResult> {
    if (ctx.request.mode === 'krea2-control') return processMedia(ctx)
    const exe = assertEngineBinary('krea2', 'sd-cli.exe')
    const { request, profile, outputDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })

    if (request.mode === 'krea2-upscale') {
      const model = assertModelFile('krea2', 'upscale_models', ANIME_6B.filename)
      const status = await inspectCatalogFile(ANIME_6B)
      if (!status.installed) throw new Error(status.error || '请在引擎与模型中安装 RealESRGAN Anime 6B。')
      const input = mediaSource(request.upscaleInputPath!, request.sourceVersionId)
      const output = path.join(outputDir, 'output_4x.png')
      const result = await runSdCli(ctx, exe, [
        '-M', 'upscale', '--upscale-model', model, '--upscale-tile-size', '128', '-i', input, '-o', output
      ], output)
      if (result.dryRunOnly) return result
      return { ...result, imageSize: pngSize(result.outputPath), models: [ANIME_6B.filename] }
    }

    const diffusionFile = request.diffusionFile || KREA_TURBO.diffusionFile
    let textEncoderFile = request.textEncoderFile || KREA_TURBO.textEncoderFile
    const vaeFile = request.vaeFile || KREA_TURBO.vaeFile

    const diffusionPath = assertModelFile('krea2', 'diffusion_models', diffusionFile)
    const nvfp4 = diffusionFile.toLowerCase() === KREA_NVFP4
    if (nvfp4) {
      const status = await inspectCatalogFile(NVFP4_MODEL)
      if (!status.installed) throw new Error(status.error || '请在引擎与模型中安装 Krea2 Turbo NVFP4。')
      onLog('[Krea2] NVFP4 · 已校验 GGUF 量化底模，使用 4.5 GiB 显存预算和 512 像素解码分块。')
    }
    const vaePath = assertModelFile('krea2', 'vae', vaeFile)

    const hasRefs = Boolean(request.refPaths && request.refPaths.length > 0)
    let resolvedMmprojPath: string | null = null
    if (request.mmprojFile) {
      resolvedMmprojPath = assertModelFile('krea2', 'mmproj', request.mmprojFile)
    } else if (hasRefs && textEncoderFile.toLowerCase().endsWith('.gguf')) {
      // Prioritize native FP8 vision-capable encoder first: GGUF + Q8 mmproj in sd-cli causes 16x16 dark block artifacts on Krea2 refs!
      const fp8Candidate = path.join(MODEL_DIRS.krea2, 'text_encoders', 'qwen3vl_4b_fp8_scaled.safetensors')
      if (fs.existsSync(fp8Candidate)) {
        textEncoderFile = 'qwen3vl_4b_fp8_scaled.safetensors'
        onLog('[Krea2] 参考图模式已自动切换为内置完整视觉权重的 qwen3vl_4b_fp8_scaled.safetensors（规避 GGUF + Q8 mmproj 的 16×16 黑块伪影）。')
      } else {
        const mmprojDir = path.join(MODEL_DIRS.krea2, 'mmproj')
        if (fs.existsSync(mmprojDir)) {
          const found = fs.readdirSync(mmprojDir).find((f) => f.toLowerCase().endsWith('.gguf'))
          if (found) {
            resolvedMmprojPath = path.join(mmprojDir, found)
            onLog('[Krea2] 警告：当前使用 GGUF + mmproj 跑参考图，若出现黑块请下载 qwen3vl_4b_fp8_scaled.safetensors。')
          }
        }
        if (!resolvedMmprojPath) {
          throw new Error(
            'Krea2 参考图模式需要视觉编码权重：请在「引擎与模型」下载 qwen3vl_4b_fp8_scaled.safetensors（推荐，无色块）。'
          )
        }
      }
    }

    const llmPath = assertModelFile('krea2', 'text_encoders', textEncoderFile)

    const batchCount = Math.max(1, Math.min(8, Math.round(request.batchCount || 1)))
    const outputFile = path.join(outputDir, batchCount > 1 ? 'output_%03d.png' : 'output.png')
    const width = request.width ?? profile.krea2.defaultWidth
    const height = request.height ?? profile.krea2.defaultHeight
    const steps = request.steps ?? 8
    const cfg = request.cfg ?? 1.0
    const seed = request.seed!

    const loras = request.loras || []
    const applied = { diffusionFile, textEncoderFile, vaeFile, mmprojFile: request.mmprojFile || (resolvedMmprojPath ? path.basename(resolvedMmprojPath) : undefined),
      width, height, steps, cfg, seed, loras }
    const identity = kreaIdentityEdit(request)
    if (request.controlType || identity) {
      const paths = loras.map((l) => assertModelFile('krea2', 'loras', l.file))
      const references = request.refPaths!.map((p) => assertDataFile(p, '参考图片'))
      const guideSteps = Math.floor(steps * 0.7)
      let prompt = request.prompt.trim()
      let models: string[] | undefined
      if (request.controlType) {
        const first = CONTROL_LORAS[request.controlType]
        await mediaWeights('guide-' + request.controlType)
        const guide = await processMedia(ctx)
        models = guide.models
        if (!request.dryRun) references[0] = guide.outputPath
        const hint = request.controlType === 'pose' ? 'Follow the pose in Picture 1 closely. '
          : request.controlType === 'depth' ? 'Follow the depth map in Picture 1. ' : ''
        if (!/picture\s*1/i.test(prompt)) prompt = hint + prompt
        onLog(`[Krea2] 前 ${guideSteps} 步使用 ${first.file}，后 ${steps - guideSteps} 步独立收尾。`)
      } else {
        // SD.cpp 的身份模板要求场景在前、角色在后，保留作品记录中的上传顺序。
        if (request.refRoles![0] === '角色') references.reverse()
        prompt = (references.length === 2 ? '<image:scene>' : '') + '<image:subject>' + prompt
        onLog('[Krea2] 身份编辑 · ' + (references.length === 2 ? '场景和角色分别编码' : '单张角色参考'))
      }
      const settings = {
        model_path: diffusionPath, text_path: llmPath, vae_path: vaePath, vision_path: resolvedMmprojPath || '',
        references, loras: paths, strengths: '[' + loras.map((l) => l.strength.toFixed(6)).join(',') + ']',
        target: outputFile, width, height, seed, steps, scale: cfg.toFixed(6), plain: cfg === 1,
        ...(!identity && { has_styles: loras.length > 1, guide_steps: guideSteps })
      }
      const script = identity ? 'krea-identity.dgl' : 'krea-control.dgl'
      const args = ['-M', 'dgl', '--script', path.join(PROJECT_ROOT, 'scripts/media-tools', script)]
      for (const [key, value] of Object.entries(settings)) {
        args.push('--dgl-arg', key + '=' + (Array.isArray(value) ? JSON.stringify(value) : String(value)))
      }
      // DGL treats an unescaped leading @ as a file input.
      args.push('--dgl-input', 'prompt=' + prompt.replace(/^@/, '@@'),
        '--dgl-input', 'negative=' + (request.negativePrompt || '').trim().replace(/^@/, '@@'))
      args.push(...kreaMemoryArgs(request, profile))
      if (request.dryRun) await execFileAsync(exe, [...args, '--check'], { signal, windowsHide: true })
      return { ...await runSdCli(ctx, exe, args, outputFile), applied, models }
    }
    let promptText = request.prompt.trim()
    if (loras.length > 0) {
      for (const lora of loras) {
        assertModelFile('krea2', 'loras', lora.file)
        const relNormalized = lora.file.replace(/\\/g, '/')
        const ext = path.extname(relNormalized)
        const relStem = ext ? relNormalized.slice(0, -ext.length) : relNormalized
        promptText += ` <lora:${relStem}:${lora.strength}>`
      }
    }

    // Resident warm-cache path via sd-server.exe (txt2img only; auto-falls back to sd-cli on any error)
    const residentCfg = kreaResidentConfig(request, profile)
    if (residentCfg) {
      try {
        const { baseUrl } = await residentManager.ensureKrea2Server(residentCfg, onLog, signal)
        const extraArgs: Record<string, unknown> = {
          sample_params: { sample_steps: steps, guidance: { txt_cfg: cfg } },
          seed
        }
        if (request.negativePrompt?.trim()) {
          extraArgs.negative_prompt = request.negativePrompt.trim()
        }
        const serverPrompt = `${promptText} <sd_cpp_extra_args>${JSON.stringify(extraArgs)}</sd_cpp_extra_args>`
        const cmdPreview = `sd-server.exe (常驻热缓存) POST /v1/images/generations size=${width}x${height} n=${batchCount} steps=${steps} seed=${seed}`
        onLog(`[Krea2 常驻] 开始推理采样（${width}×${height} · ${steps} 步 · 连续 ${batchCount} 张 · seed=${seed}）...`)

        const resp = await fetch(`${baseUrl}/v1/images/generations`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            prompt: serverPrompt,
            n: batchCount,
            size: `${width}x${height}`,
            output_format: 'png'
          }),
          signal
        })
        if (!resp.ok) {
          const errText = await resp.text().catch(() => '')
          throw new Error(`HTTP ${resp.status} ${errText.slice(0, 160)}`)
        }
        const json = (await resp.json()) as { data?: Array<{ b64_json?: string }> }
        const items = json.data || []
        if (items.length === 0 || items.some((d) => !d.b64_json)) {
          throw new Error('sd-server 未返回有效图像数据')
        }
        const savedPaths: string[] = []
        for (let i = 0; i < items.length; i++) {
          const fname = items.length === 1 ? 'output.png' : `output_${String(i + 1).padStart(3, '0')}.png`
          const outPath = path.join(outputDir, fname)
          fs.writeFileSync(outPath, Buffer.from(items[i].b64_json!, 'base64'))
          savedPaths.push(outPath)
        }
        residentManager.touchUsed()
        onLog(`[Krea2 常驻] 生成完成，共输出 ${savedPaths.length} 张图像（模型继续保留热缓存）。`)
        return {
          outputPath: savedPaths[0],
          applied,
          extraOutputPaths: savedPaths.slice(1),
          mediaType: 'image',
          commandPreview: cmdPreview
        }
      } catch (err) {
        if (signal.aborted) {
          await residentManager.unloadAll('终止已取消的生成')
          throw new Error('任务已取消')
        }
        onLog(`[Krea2 常驻] 常驻通道异常（${err instanceof Error ? err.message : String(err)}），自动回退到单次 sd-cli.exe 执行...`)
        await residentManager.unloadAll('常驻调用异常回退')
      }
    }

    const args: string[] = [
      '--diffusion-model', diffusionPath,
      '--llm', llmPath,
      '--vae', vaePath,
      '--lora-model-dir', path.join(MODEL_DIRS.krea2, 'loras'),
      '-p', promptText,
      '-W', String(width),
      '-H', String(height),
      '--steps', String(steps),
      '--cfg-scale', String(cfg),
      '-s', String(seed),
      '-o', outputFile
    ]
    if (batchCount > 1) {
      args.push('-b', String(batchCount))
    }

    if (request.negativePrompt?.trim()) {
      args.push('-n', request.negativePrompt.trim())
    }
    if (resolvedMmprojPath) {
      args.push('--llm_vision', resolvedMmprojPath)
    }
    if (request.refPaths && request.refPaths.length > 0) {
      const ffmpeg = findEngineBinary('tela', 'ffmpeg.exe')
      fs.mkdirSync(ctx.tempDir, { recursive: true })
      for (let i = 0; i < request.refPaths.length; i++) {
        let refPath = assertDataFile(request.refPaths[i], '参考图片')
        // Guardrail: auto-downscale oversized >1280px or >4MB reference images into tempDir so sd-cli won't stall for 8 minutes
        try {
          const stat = fs.statSync(refPath)
          if (ffmpeg && stat.size > 3 * 1024 * 1024) {
            const resized = path.join(ctx.tempDir, `ref_scaled_${i}.png`)
            await execFileAsync(
              ffmpeg,
              [
                '-y',
                '-i',
                refPath,
                '-vf',
                "scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",
                resized
              ],
              { timeout: 15000, windowsHide: true }
            )
            if (fs.existsSync(resized)) {
              onLog(`[Krea2] 参考图 ${i + 1} 体积较大（${(stat.size / 1024 / 1024).toFixed(1)} MB），已自动临时缩至 ≤1280px 以加速推理并防内存飙升。`)
              refPath = resized
            }
          }
        } catch {
          // fallback to original refPath
        }
        args.push('-r', refPath)
      }
    }
    args.push(...kreaMemoryArgs(request, profile))

    return { ...await runSdCli(ctx, exe, args, outputFile), applied }
  }
}

async function runSdCli(ctx: EngineRunContext, exe: string, args: string[], outputFile: string): Promise<EngineRunResult> {
  const { request, outputDir, signal, onLog } = ctx
  const label = request.mode === 'krea2-upscale' ? 'RealESRGAN Anime 6B' : 'Krea2'
  const commandPreview = `sd-cli.exe ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`
  onLog(`[${label}] 执行命令: ${commandPreview}`)

  if (request.dryRun) {
    return {
      outputPath: '',
      mediaType: 'image',
      commandPreview,
      dryRunOnly: true,
      stdoutSummary: `${label} 参数与模型文件校验通过（dry-run）。`
    }
  }

  signal.throwIfAborted()
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(exe, args, {
      cwd: path.dirname(exe),
      env: { ...process.env, PATH: `${path.dirname(exe)};${ENGINE_DIRS.krea2};${process.env.PATH || ''}` },
      windowsHide: true
    })
    const push = (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
        if (line.trim()) onLog(line.trim())
      }
    }
    child.stdout.on('data', push)
    child.stderr.on('data', push)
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
    throw new Error(`${label} (sd-cli) 执行失败，退出码 ${code}`)
  }
  const produced = fs
    .readdirSync(outputDir)
    .filter((f) => /^output.*\.png$/i.test(f))
    .sort()
    .map((f) => path.join(outputDir, f))
  if (produced.length === 0) {
    throw new Error(`${label} 未生成输出文件：${outputFile}`)
  }
  return {
    outputPath: produced[0],
    extraOutputPaths: produced.slice(1),
    mediaType: 'image',
    commandPreview
  }
}
