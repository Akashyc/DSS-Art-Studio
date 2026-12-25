import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ENGINE_DIRS, MODEL_DIRS } from '../../config.js'
import { assertDataFile, assertEngineBinary, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext, EngineRunResult } from './types.js'

const execFileAsync = promisify(execFile)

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
    const exe = assertEngineBinary('krea2', 'sd-cli.exe')
    const { request, profile, outputDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })

    const diffusionFile = request.diffusionFile || 'krea2_turbo_int8_convrot.safetensors'
    let textEncoderFile = request.textEncoderFile || 'Qwen3VL-4B-Instruct-Q4_K_M.gguf'
    const vaeFile = request.vaeFile || 'wan_2.1_vae.safetensors'

    const diffusionPath = assertModelFile('krea2', 'diffusion_models', diffusionFile)
    const vaePath = assertModelFile('krea2', 'vae', vaeFile)

    const hasRefs = Boolean(request.refPaths && request.refPaths.length > 0)
    let resolvedMmprojPath: string | null = null
    if (request.mmprojFile) {
      resolvedMmprojPath = assertModelFile('krea2', 'mmproj', request.mmprojFile)
    } else if (hasRefs && textEncoderFile.toLowerCase().endsWith('.gguf')) {
      const mmprojDir = path.join(MODEL_DIRS.krea2, 'mmproj')
      if (fs.existsSync(mmprojDir)) {
        const found = fs.readdirSync(mmprojDir).find((f) => f.toLowerCase().endsWith('.gguf'))
        if (found) resolvedMmprojPath = path.join(mmprojDir, found)
      }
      if (!resolvedMmprojPath) {
        const fp8Candidate = path.join(MODEL_DIRS.krea2, 'text_encoders', 'qwen3vl_4b_fp8_scaled.safetensors')
        if (fs.existsSync(fp8Candidate)) {
          textEncoderFile = 'qwen3vl_4b_fp8_scaled.safetensors'
          onLog('[Krea2] 检测到参考图且当前 GGUF 编码器未配 mmproj 视觉投影，已自动切换为内置视觉权重的 qwen3vl_4b_fp8_scaled.safetensors。')
        } else {
          throw new Error(
            'Krea2 参考图模式需要视觉编码权重：请在「引擎与模型」下载 Qwen3-VL 4B mmproj 视觉投影，或下载/切换为 qwen3vl_4b_fp8_scaled.safetensors。'
          )
        }
      }
    }

    const llmPath = assertModelFile('krea2', 'text_encoders', textEncoderFile)

    const outputFile = path.join(outputDir, 'output.png')
    const width = request.width ?? profile.krea2.defaultWidth
    const height = request.height ?? profile.krea2.defaultHeight
    const steps = request.steps ?? 8
    const cfg = request.cfg ?? 1.0
    const seed = request.seed && request.seed > 0 ? request.seed : Math.floor(Math.random() * 2147483647)

    let promptText = request.prompt.trim()
    if (request.loras && request.loras.length > 0) {
      for (const lora of request.loras) {
        assertModelFile('krea2', 'loras', lora.file)
        const relNormalized = lora.file.replace(/\\/g, '/')
        const ext = path.extname(relNormalized)
        const relStem = ext ? relNormalized.slice(0, -ext.length) : relNormalized
        promptText += ` <lora:${relStem}:${lora.strength}>`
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

    if (request.negativePrompt?.trim()) {
      args.push('-n', request.negativePrompt.trim())
    }
    if (resolvedMmprojPath) {
      args.push('--llm_vision', resolvedMmprojPath)
    }
    if (request.refPaths && request.refPaths.length > 0) {
      for (const ref of request.refPaths) {
        args.push('-r', assertDataFile(ref, '参考图片'))
      }
    }
    if (profile.krea2.offloadToCpu) args.push('--offload-to-cpu')
    if (profile.krea2.clipOnCpu) args.push('--clip-on-cpu')
    if (profile.krea2.vaeTiling) args.push('--vae-tiling')

    const commandPreview = `sd-cli.exe ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`
    onLog(`[Krea2] 执行命令: ${commandPreview}`)

    if (request.dryRun) {
      return {
        outputPath: '',
        mediaType: 'image',
        commandPreview,
        dryRunOnly: true,
        stdoutSummary: 'Krea2 参数与模型文件校验通过（dry-run）。'
      }
    }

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
      throw new Error(`Krea2 (sd-cli) 执行失败，退出码 ${code}`)
    }
    if (!fs.existsSync(outputFile)) {
      throw new Error(`Krea2 未生成输出文件：${outputFile}`)
    }
    return { outputPath: outputFile, mediaType: 'image', commandPreview }
  }
}
