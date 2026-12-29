import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { DERIVED_ROOT, ENGINE_DIRS, MODEL_DIRS } from '../../config.js'
import { h3FrameCount } from '../../rules/media-modes.js'
import { H3_INT4, H3_INT8 } from '../../rules/tela-catalog.js'
import { assertDataFile, assertEngineBinary, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import { hostRamBudgetGb, loadResidentSettings, residentManager } from '../resident.js'
import { mediaSource, mediaWeights, pngSize, probeClip, processMedia, replaceClip, dubClip } from './media.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext, EngineRunResult } from './types.js'

const execFileAsync = promisify(execFile)

function buildIsolatedTelaEnv(exeDir: string, tempDir?: string): NodeJS.ProcessEnv {
  const telaDir = ENGINE_DIRS.tela
  const cacheDir = path.join(DERIVED_ROOT, 'tela-cache')
  fs.mkdirSync(cacheDir, { recursive: true })
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${exeDir};${telaDir};${process.env.PATH || ''}`,
    // Strict model & cache isolation per architecture spec
    COMFYUI_MODELS: 'off',
    HF_HUB_CACHE: 'off',
    TELA_MODELS: MODEL_DIRS.tela,
    TELA_CACHE: cacheDir
  }
  if (tempDir) {
    env.TELA_SPILL_DIR = path.join(tempDir, 'spill')
    env.TEMP = tempDir
    env.TMP = tempDir
  }
  return env
}

function runProcess(
  exe: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  cwd: string,
  signal: AbortSignal,
  onLog: (line: string) => void
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { cwd, env, windowsHide: true })
    let stdout = ''
    let stderr = ''

    const pushLines = (chunk: Buffer, isErr: boolean) => {
      const text = chunk.toString('utf-8')
      if (isErr) stderr += text
      else stdout += text
      for (const line of text.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) onLog(trimmed)
      }
    }

    child.stdout.on('data', (d) => pushLines(d, false))
    child.stderr.on('data', (d) => pushLines(d, true))

    const onAbort = () => {
      child.kill('SIGTERM')
      setTimeout(() => {
        if (!child.killed) child.kill('SIGKILL')
      }, 2000)
      reject(new Error('任务已取消'))
    }
    signal.addEventListener('abort', onAbort, { once: true })

    child.on('error', (err) => {
      signal.removeEventListener('abort', onAbort)
      reject(err)
    })
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort)
      resolve({ code: code ?? -1, stdout, stderr })
    })
  })
}

export const telaAdapter: EngineAdapter = {
  async doctor(): Promise<EngineDoctorResult> {
    const exe = findEngineBinary('tela', 'tela.exe')
    if (!exe) {
      const expected = path.join(ENGINE_DIRS.tela, 'bin', 'tela.exe')
      return {
        engine: 'tela',
        ok: false,
        binaryPath: expected,
        summary: '未安装 tela.exe',
        details: `缺少 ${expected}，请前往「引擎与模型中心」一键下载或导入 Tela 引擎包。`
      }
    }
    try {
      const { stdout, stderr } = await execFileAsync(
        exe,
        ['doctor', '--models', MODEL_DIRS.tela],
        { env: buildIsolatedTelaEnv(path.dirname(exe)), timeout: 15000, windowsHide: true }
      )
      const combined = [stdout, stderr].filter(Boolean).join('\n').trim()
      return {
        engine: 'tela',
        ok: true,
        binaryPath: exe,
        summary: 'Tela 诊断通过（已锁定工坊独立模型目录）',
        details: combined
      }
    } catch (err) {
      const e = err as { stdout?: string; stderr?: string; message?: string }
      return {
        engine: 'tela',
        ok: false,
        binaryPath: exe,
        summary: 'Tela 诊断未通过',
        details: [e.stdout, e.stderr, e.message].filter(Boolean).join('\n').trim()
      }
    }
  },

  async run(ctx: EngineRunContext): Promise<EngineRunResult> {
    if (ctx.request.mode === 'tela-dub') return dubClip(ctx)
    if (ctx.request.mode === 'tela-interpolate') return processMedia(ctx)
    const exe = assertEngineBinary('tela', 'tela.exe')
    const { request, profile, outputDir, tempDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })
    fs.mkdirSync(tempDir, { recursive: true })

    const spillDir = path.join(tempDir, 'spill')
    fs.mkdirSync(spillDir, { recursive: true })
    const editing = request.mode === 'tela-video-edit'
    const seedVR = request.mode === 'tela-seedvr2'
    const post = seedVR || request.mode === 'tela-upscale'
    const light = profile.vramGb <= 8 && (editing || post)
    const ramBudget = hostRamBudgetGb(profile)
    const source = editing ? mediaSource(request.videoInputPath!, request.sourceVersionId) : undefined
    const splice = request.editStartFrame !== undefined
    let audioSource = editing && request.audioMode !== 'off' ? source : undefined
    const silentFile = path.join(tempDir, 'silent.mp4')
    const args: string[] = [
      'render',
      '--models',
      MODEL_DIRS.tela,
      '--offline',
      '--vram-budget',
      light ? '3gb' : `${profile.gpuBudgetGb}gb`,
      '--spill-dir',
      spillDir
    ]
    if (ramBudget) args.push('--ram-budget', `${ramBudget}gb`)
    let mediaType: 'image' | 'video' = 'image'
    let outputFile = path.join(outputDir, 'output.png')
    let applied: EngineRunResult['applied']
    let models: string[] = []

    if (post) {
      const inputPath = mediaSource(request.upscaleInputPath!, request.sourceVersionId)
      const ext = path.extname(inputPath).toLowerCase()
      mediaType = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext) ? 'video' : 'image'
      outputFile = path.join(outputDir, mediaType === 'video' ? 'output_2x.mp4' : 'output_2x.png')
      let upscaler = 'relayvsr'
      if (seedVR) {
        const [model, vae] = await mediaWeights('tela-seedvr2')
        models = [path.basename(model), path.basename(vae)]
        upscaler = `${model}:x2:vae=${vae}:tile=256:batch=5:seed=${request.seed}`
        applied = { seed: request.seed }
      } else {
        models = ['relayvsr_x2_lightx2v_int8_convrot.safetensors', 'relayvsr_flash_vae_x2_fp32.safetensors']
        assertModelFile('tela', 'diffusion_models', models[0])
        assertModelFile('tela', 'vae', models[1])
      }
      // Tela 0.5.26 RelayVSR can return one video frame and a full audio track.
      let visualInput = inputPath
      if (mediaType === 'video' && !seedVR && (await probeClip(inputPath, signal)).audio && !request.dryRun) {
        audioSource = inputPath
        visualInput = path.join(tempDir, 'visual.mkv')
        await execFileAsync(assertEngineBinary('tela', 'ffmpeg.exe'), ['-v', 'error', '-i', inputPath,
          '-map', '0:v:0', '-an', '-c:v', 'copy', visualInput], { signal, windowsHide: true })
      }
      args.push('-i', visualInput, '--upscaler', upscaler, '-o', audioSource ? silentFile : outputFile)
    } else {
      // Ensure core H3 weights exist and pass explicitly so default.txt preset doesn't mismatch
      const diffusion = request.diffusionFile || 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors'
      const diffusionPath = assertModelFile('tela', 'diffusion_models', diffusion)
      args.push('--checkpoint', diffusionPath)
      // Legacy requests without an encoder keep Tela's auto selection.
      const textEncoderFile = request.textEncoderFile || (editing ? (profile.vramGb >= 24 ? H3_INT8 : H3_INT4) : undefined)
      if (textEncoderFile) {
        args.push('--text-encoder', assertModelFile('tela', 'text_encoders', textEncoderFile))
        if (textEncoderFile === H3_INT8) args.push('--quant', 'text=int8')
        if (textEncoderFile === H3_INT4) args.push('--quant', 'text=w4a8')
      }

      const isVideo = request.mode === 'tela-video' || editing
      mediaType = isVideo ? 'video' : 'image'
      outputFile = path.join(outputDir, isVideo ? 'output.mp4' : 'output.png')

      const width = request.width ?? (isVideo ? profile.tela.defaultVideoWidth : profile.tela.defaultImageWidth)
      const height = request.height ?? (isVideo ? profile.tela.defaultVideoHeight : profile.tela.defaultImageHeight)
      const steps = request.steps ?? (editing ? 8 : 4)
      const seed = request.seed!
      const loras = request.loras ?? (editing ? [{ file: 'pika_h3_flex_turbo_8step_hd_ref2va.safetensors', strength: 1 }] : [])
      const reference = editing || request.refPaths?.length || request.firstFramePath || request.lastFramePath || request.extendPath
      const vaeFile = reference ? 'minimax_h3_video_vae_fp16.safetensors' : undefined
      if (vaeFile) {
        assertModelFile('tela', 'vae', vaeFile)
        args.push('--quant', 'vae-video-enc=fp16')
      }
      const audioMode = editing ? (request.audioMode === 'off' ? 'off' : 'keep')
        : isVideo && request.audioMode === 'sync' ? 'sync' : 'off'
      if (audioMode === 'sync') {
        models.push('minimax_h3_audio_vae_fp32.safetensors')
        assertModelFile('tela', 'vae', models[0])
      }
      applied = { diffusionFile: diffusion, textEncoderFile,
        vaeFile, width, height, steps, cfg: 1, seed, audioMode,
        loras: loras.map((l) => l.file.includes('dwd_adapter') ? { ...l, strength: 1 } : l) }

      // tela serve cannot bind a per-request text encoder.
      const residentCfg = loadResidentSettings()
      const hasRefsOrLoras = Boolean((request.refPaths && request.refPaths.length > 0) || (request.loras && request.loras.length > 0))
      if (!isVideo && !request.dryRun && !textEncoderFile && !hasRefsOrLoras && residentCfg.enabled && residentCfg.keepTela) {
        try {
          const { baseUrl } = await residentManager.ensureTelaServer(diffusionPath, profile.gpuBudgetGb, ramBudget, onLog, signal)
          const cmdPreview = `tela.exe serve (常驻热缓存) POST /v1/images/generations size=${width}x${height} steps=${steps} seed=${seed}`
          onLog(`[Tela 常驻] 开始单帧生图推理（${width}×${height} · ${steps} 步 · seed=${seed}）...`)
          const resp = await fetch(`${baseUrl}/v1/images/generations`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              prompt: request.prompt.trim(),
              size: `${width}x${height}`,
              steps,
              seed,
              response_format: 'b64_json'
            }),
            signal
          })
          if (!resp.ok) {
            const errText = await resp.text().catch(() => '')
            throw new Error(`HTTP ${resp.status} ${errText.slice(0, 160)}`)
          }
          const json = (await resp.json()) as { data?: Array<{ b64_json?: string }> }
          const b64 = json.data?.[0]?.b64_json
          if (!b64) throw new Error('tela serve 未返回有效图像数据')
          fs.writeFileSync(outputFile, Buffer.from(b64, 'base64'))
          residentManager.touchUsed()
          onLog('[Tela 常驻] 单帧生图完成（模型继续保留热缓存）。')
          return { outputPath: outputFile, mediaType: 'image', commandPreview: cmdPreview,
            applied: { ...applied, textEncoderFile: undefined, negativePrompt: undefined } }
        } catch (err) {
          if (signal.aborted) throw new Error('任务已取消')
          onLog(`[Tela 常驻] 常驻通道异常（${err instanceof Error ? err.message : String(err)}），自动回退到 tela.exe render 执行...`)
          await residentManager.unloadAll('Tela 常驻异常回退')
        }
      }

      if (request.shots) {
        const file = path.join(tempDir, 'storyboard.json')
        fs.writeFileSync(file, JSON.stringify(request.shots.map((shot, i) => ({
          prompt: [request.prompt.trim(), shot.prompt.trim()].filter(Boolean).join('\n'),
          frames: h3FrameCount(shot.frames), chain: i > 0 && shot.chain !== false, seed: seed + i
        }))), { flag: 'wx' })
        args.push('--shots', '@' + file)
      } else {
        args.push('--prompt', request.prompt.trim())
      }
      args.push(
        '-o',
        audioSource || splice ? silentFile : outputFile,
        '--width',
        String(width),
        '--height',
        String(height),
        '--steps',
        String(steps),
        '--seed',
        String(seed)
      )

      if (request.negativePrompt?.trim()) {
        args.push('--prompt-neg', request.negativePrompt.trim())
      }

      if (isVideo) {
        const frames = h3FrameCount(request.frames ?? profile.tela.defaultVideoFrames)
        args.push('--frames', String(frames))
        if (source) {
          const clip = path.join(tempDir, 'reference.mp4')
          const start = request.editStartFrame ?? 0
          const original = await probeClip(source, signal)
          if (splice && start + frames > Math.round(original.duration * 24)) throw new Error('所选片段超出原片时长，请前移起点或缩短片段。')
          if (!request.dryRun) {
            await execFileAsync(assertEngineBinary('tela', 'ffmpeg.exe'), ['-v', 'error', '-nostdin', '-n', '-i', source, '-an',
              '-vf', 'fps=24,trim=start_frame=' + start + ',setpts=PTS-STARTPTS', '-frames:v', String(frames),
              '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-crf', '15', clip], { signal, windowsHide: true })
            if (splice && (await probeClip(clip, signal)).frames !== frames) throw new Error('选段可用画面不足，请缩短片段。')
          }
          args.push('--quant', 'vae-video-dec=fp16',
            '--ref', request.dryRun ? source : clip, '--audio', 'none')
        } else if (request.firstFramePath) {
          args.push('--first-frame', assertDataFile(request.firstFramePath, '首帧图片'))
        }
        if (!editing && request.lastFramePath) {
          args.push('--last-frame', assertDataFile(request.lastFramePath, '尾帧图片'))
        }
        if (request.refPins) args.push('--pins', request.refPins.map((n) => n ?? 'none').join(','))
        if (request.extendPath) {
          const original = mediaSource(request.extendPath, request.sourceVersionId)
          if ((await probeClip(original, signal)).frames < 5) throw new Error('续写原片至少需要 5 帧。')
          args.push('--extend', original + ':5:no-audio')
        }
        if (!editing) args.push('--audio', audioMode === 'sync' ? 'generate' : 'none')
      } else {
        // Hybrid H3 single-frame PNG mode per reference doc
        args.push('--frames', '1', '--image-vae', 'off', '--audio', 'none')
      }

      if (request.refPaths && request.refPaths.length > 0) {
        for (const ref of request.refPaths) {
          args.push('--ref', assertDataFile(ref, '参考素材'))
        }
      }

      if (loras.length > 0) {
        for (const lora of loras) {
          const loraPath = assertModelFile('tela', 'loras', lora.file)
          if (lora.file.includes('dwd_adapter')) {
            args.push('--dwd-adapter', loraPath)
          } else {
            args.push('--lora', `${loraPath}:${lora.strength}`)
          }
        }
      }
    }

    if (request.dryRun) {
      args.push('--dry-run')
    }

    const commandPreview = `tela.exe ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`
    onLog(`[Tela] 执行命令: ${commandPreview}`)

    const res = await runProcess(exe, args, buildIsolatedTelaEnv(path.dirname(exe), tempDir), outputDir, signal, onLog)
    if (res.code !== 0) {
      throw new Error(`Tela 执行失败 (exit ${res.code})：${(res.stderr || res.stdout).slice(-600)}`)
    }

    if (request.dryRun) {
      return {
        outputPath: '',
        mediaType,
        commandPreview,
        dryRunOnly: true,
        stdoutSummary: [res.stdout, res.stderr].filter(Boolean).join('\n').trim()
      }
    }

    if (splice && source) {
      onLog('[Tela] 正在将重做片段放回原片时间轴，另存完整视频...')
      await replaceClip(ctx, source, silentFile, outputFile)
    } else if (audioSource) {
      onLog('[Tela] 正在封装源片音轨...')
      await execFileAsync(assertEngineBinary('tela', 'ffmpeg.exe'), ['-v', 'error', '-i', silentFile, '-i', audioSource,
        '-map', '0:v:0', '-map', '1:a:0?', '-c:v', 'copy', '-c:a', 'aac', '-af', 'apad', '-shortest', outputFile],
      { signal, windowsHide: true })
    }
    if (!fs.existsSync(outputFile)) {
      throw new Error(`Tela 进程退出成功，但未在目标路径找到输出文件：${outputFile}`)
    }

    return {
      outputPath: outputFile,
      mediaType,
      applied,
      models,
      imageSize: post && mediaType === 'image' ? pngSize(outputFile) : undefined,
      commandPreview
    }
  }
}
