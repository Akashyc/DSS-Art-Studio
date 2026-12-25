import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { DERIVED_ROOT, ENGINE_DIRS, MODEL_DIRS } from '../../config.js'
import { assertDataFile, assertEngineBinary, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import { loadResidentSettings, residentManager } from '../resident.js'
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
    const exe = assertEngineBinary('tela', 'tela.exe')
    const { request, profile, outputDir, tempDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })
    fs.mkdirSync(tempDir, { recursive: true })

    const spillDir = path.join(tempDir, 'spill')
    fs.mkdirSync(spillDir, { recursive: true })
    const args: string[] = [
      'render',
      '--models',
      MODEL_DIRS.tela,
      '--offline',
      '--vram-budget',
      `${profile.vramGb}gb`,
      '--spill-dir',
      spillDir
    ]
    let mediaType: 'image' | 'video' = 'image'
    let outputFile = path.join(outputDir, 'output.png')

    if (request.mode === 'tela-upscale') {
      const inputPath = assertDataFile(request.upscaleInputPath!, '超分输入文件')
      const ext = path.extname(inputPath).toLowerCase()
      mediaType = ['.mp4', '.mov', '.webm', '.mkv'].includes(ext) ? 'video' : 'image'
      outputFile = path.join(outputDir, mediaType === 'video' ? 'output_2x.mp4' : 'output_2x.png')
      // Verify RelayVSR weights exist in isolated models dir
      assertModelFile('tela', 'diffusion_models', 'relayvsr_x2_lightx2v_int8_convrot.safetensors')
      assertModelFile('tela', 'vae', 'relayvsr_flash_vae_x2_fp32.safetensors')
      args.push('-i', inputPath, '--upscaler', 'relayvsr', '-o', outputFile)
    } else {
      // Ensure core H3 weights exist and pass explicitly so default.txt preset doesn't mismatch
      const diffusion = request.diffusionFile || 'minimax_h3_hybrid_fl2va_ref2va_b25-49-int8.safetensors'
      const diffusionPath = assertModelFile('tela', 'diffusion_models', diffusion)
      args.push('--checkpoint', diffusionPath)
      if (request.textEncoderFile) {
        args.push('--text-encoder', assertModelFile('tela', 'text_encoders', request.textEncoderFile))
      }

      const isVideo = request.mode === 'tela-video'
      mediaType = isVideo ? 'video' : 'image'
      outputFile = path.join(outputDir, isVideo ? 'output.mp4' : 'output.png')

      const width = request.width ?? (isVideo ? profile.tela.defaultVideoWidth : profile.tela.defaultImageWidth)
      const height = request.height ?? (isVideo ? profile.tela.defaultVideoHeight : profile.tela.defaultImageHeight)
      const steps = request.steps ?? 4
      const seed = request.seed && request.seed > 0 ? request.seed : Math.floor(Math.random() * 2147483647)

      // Optional resident warm-cache path via `tela serve` (single-frame txt2img without refs/loras)
      const residentCfg = loadResidentSettings()
      const hasRefsOrLoras = Boolean((request.refPaths && request.refPaths.length > 0) || (request.loras && request.loras.length > 0))
      if (!isVideo && !request.dryRun && !hasRefsOrLoras && residentCfg.enabled && residentCfg.keepTela) {
        try {
          const { baseUrl } = await residentManager.ensureTelaServer(diffusionPath, profile.vramGb, onLog, signal)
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
          return { outputPath: outputFile, mediaType: 'image', commandPreview: cmdPreview }
        } catch (err) {
          if (signal.aborted) throw new Error('任务已取消')
          onLog(`[Tela 常驻] 常驻通道异常（${err instanceof Error ? err.message : String(err)}），自动回退到 tela.exe render 执行...`)
          await residentManager.unloadAll('Tela 常驻异常回退')
        }
      }

      args.push(
        '--prompt',
        request.prompt.trim(),
        '-o',
        outputFile,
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
        const frames = request.frames ?? profile.tela.defaultVideoFrames
        args.push('--frames', String(frames))
        if (request.firstFramePath) {
          args.push('--first-frame', assertDataFile(request.firstFramePath, '首帧图片'))
        }
        if (request.lastFramePath) {
          args.push('--last-frame', assertDataFile(request.lastFramePath, '尾帧图片'))
        }
        if (request.audioMode === 'off') {
          args.push('--audio', 'none')
        } else if (request.audioMode === 'sync') {
          args.push('--audio', 'generate')
        }
      } else {
        // Hybrid H3 single-frame PNG mode per reference doc
        args.push('--frames', '1', '--image-vae', 'off')
      }

      if (request.refPaths && request.refPaths.length > 0) {
        for (const ref of request.refPaths) {
          args.push('--ref', assertDataFile(ref, '参考素材'))
        }
      }

      if (request.loras && request.loras.length > 0) {
        for (const lora of request.loras) {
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

    if (!fs.existsSync(outputFile)) {
      throw new Error(`Tela 进程退出成功，但未在目标路径找到输出文件：${outputFile}`)
    }

    return {
      outputPath: outputFile,
      mediaType,
      commandPreview
    }
  }
}
