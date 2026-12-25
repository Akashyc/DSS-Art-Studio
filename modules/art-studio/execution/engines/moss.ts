import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { ENGINE_DIRS, MODEL_DIRS } from '../../config.js'
import { assertDataFile, assertEngineBinary, assertModelFile, findEngineBinary } from '../../rules/validator.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext, EngineRunResult } from './types.js'

const execFileAsync = promisify(execFile)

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
      const { stdout, stderr } = await execFileAsync(exe, ['--help'], { timeout: 10000, windowsHide: true })
      const preview = [stdout, stderr].filter(Boolean).join('\n').split(/\r?\n/).slice(0, 8).join('\n')
      return {
        engine: 'moss',
        ok: true,
        binaryPath: exe,
        summary: 'MossInfer (moss-infer.exe) 就绪',
        details: preview
      }
    } catch (err) {
      const e = err as { message?: string }
      return {
        engine: 'moss',
        ok: false,
        binaryPath: exe,
        summary: 'moss-infer.exe 启动异常',
        details: e.message || '无法执行 moss-infer.exe'
      }
    }
  },

  async run(ctx: EngineRunContext): Promise<EngineRunResult> {
    const exe = assertEngineBinary('moss', 'moss-infer.exe')
    const { request, profile, outputDir, signal, onLog } = ctx
    fs.mkdirSync(outputDir, { recursive: true })

    const diffusionFile = request.diffusionFile || 'moss_image_sft_int8_convrot.safetensors'
    const textEncoderFile = request.textEncoderFile || 'qwen3.5_9b_w4a8_gptq.safetensors'
    const vaeFile = request.vaeFile || 'flux2-vae.safetensors'

    const diffusionPath = assertModelFile('moss', 'diffusion_models', diffusionFile)
    const textEncoderPath = assertModelFile('moss', 'text_encoders', textEncoderFile)
    const vaePath = assertModelFile('moss', 'vae', vaeFile)
    const tokenizerDir = path.join(MODEL_DIRS.moss, 'config')
    assertModelFile('moss', 'config', 'tokenizer.json')

    const outputFile = path.join(outputDir, 'output.png')
    const width = request.width ?? profile.moss.defaultWidth
    const height = request.height ?? profile.moss.defaultHeight
    const steps = request.steps ?? 20
    const cfg = request.cfg ?? 4.0
    const seed = request.seed && request.seed > 0 ? request.seed : Math.floor(Math.random() * 2147483647)

    const args: string[] = [
      '--model', diffusionPath,
      '--text-encoder', textEncoderPath,
      '--vae', vaePath,
      '--tokenizer-dir', tokenizerDir,
      '--prompt', request.prompt.trim(),
      '--width', String(width),
      '--height', String(height),
      '--steps', String(steps),
      '--cfg', String(cfg),
      '--seed', String(seed),
      '--output', outputFile
    ]

    if (request.negativePrompt?.trim()) {
      args.push('--negative-prompt', request.negativePrompt.trim())
    }
    if (request.mode === 'moss-img2img' || request.mode === 'moss-inpaint') {
      const canvas = assertDataFile(request.canvasPath!, '原图底图')
      args.push('--init-image', canvas, '--strength', String(request.denoise ?? 0.75))
      if (request.mode === 'moss-inpaint') {
        const mask = assertDataFile(request.maskPath!, '重绘蒙版')
        args.push('--mask', mask)
      }
    }
    if (request.mode === 'moss-ref-edit' && request.refPaths) {
      for (const ref of request.refPaths) {
        args.push('--ref', assertDataFile(ref, '参考图片'))
      }
    }
    if (request.loras && request.loras.length > 0) {
      for (const lora of request.loras) {
        const loraPath = assertModelFile('moss', 'loras', lora.file)
        args.push('--lora', `${loraPath}:${lora.strength}`)
      }
    }

    const commandPreview = `moss-infer.exe ${args.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}`
    onLog(`[MOSS] 执行命令: ${commandPreview}`)

    if (request.dryRun) {
      return {
        outputPath: '',
        mediaType: 'image',
        commandPreview,
        dryRunOnly: true,
        stdoutSummary: 'MOSS-Image 参数与模型文件校验通过（dry-run）。'
      }
    }

    const code = await new Promise<number>((resolve, reject) => {
      const child = spawn(exe, args, {
        cwd: ENGINE_DIRS.moss,
        env: { ...process.env, PATH: `${ENGINE_DIRS.moss};${process.env.PATH || ''}` },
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
      throw new Error(`MOSS (moss-infer) 执行失败，退出码 ${code}`)
    }
    if (!fs.existsSync(outputFile)) {
      throw new Error(`MOSS 未生成输出文件：${outputFile}`)
    }
    return { outputPath: outputFile, mediaType: 'image', commandPreview }
  }
}
