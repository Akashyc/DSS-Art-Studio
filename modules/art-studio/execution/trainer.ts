import { spawn, type ChildProcess } from 'node:child_process'
import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DATASETS_ROOT, MODEL_DIRS, TRAINERS_ROOT, TRAINING_RUNS_ROOT } from '../config.js'
import { assertInsideRoot } from '../rules/validator.js'
import { loadProxySettings } from './downloader.js'
import { residentManager } from './resident.js'
import { getDataset } from './training-datasets.js'

export type TrainEngineId = 'moss' | 'krea2'
export type TrainPresetKind = 'character' | 'style'

export interface TrainRequest {
  name: string
  engine: TrainEngineId
  datasetId: string
  presetKind: TrainPresetKind
  triggerWord: string
  steps: number
  rank: number
  learningRate: number
  resolution: number
  saveEvery: number
  sampleEvery: number
  samplePrompt?: string
  blocksToSwap?: number
  exportOnly?: boolean
}

export interface TrainCheckpoint {
  filename: string
  sizeBytes: number
  step?: number
  imported?: boolean
}

export interface TrainSampleImage {
  filename: string
  url: string
}

export interface TrainingRun {
  id: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: 'running' | 'completed' | 'failed' | 'cancelled' | 'exported'
  request: TrainRequest
  currentStep: number
  totalSteps: number
  loss?: number
  stage: string
  logs: string[]
  error?: string
  runDir: string
  checkpoints: TrainCheckpoint[]
  samples: TrainSampleImage[]
}

export interface TrainerEnvStatus {
  trainersRoot: string
  venvReady: boolean
  pythonPath: string | null
  aiToolkitReady: boolean
  musubiReady: boolean
  installing: boolean
  installLogs: string[]
  installError?: string
}

const VENV_DIR = path.join(TRAINERS_ROOT, 'venv-train')
const VENV_PYTHON = path.join(VENV_DIR, 'Scripts', 'python.exe')
const AI_TOOLKIT_DIR = path.join(TRAINERS_ROOT, 'ai-toolkit')
const MUSUBI_DIR = path.join(TRAINERS_ROOT, 'musubi-tuner')

function safeRunDir(runId: string): string {
  if (!runId || !/^[a-zA-Z0-9_-]+$/.test(runId)) {
    throw new Error(`非法训练任务 ID：${runId}`)
  }
  return assertInsideRoot(path.join(TRAINING_RUNS_ROOT, runId), TRAINING_RUNS_ROOT, '训练目录')
}

function scanRunArtifacts(run: TrainingRun) {
  const outDir = path.join(run.runDir, 'output')
  const checkpoints: TrainCheckpoint[] = []
  const samples: TrainSampleImage[] = []

  const walk = (dir: string, depth = 0) => {
    if (depth > 3 || !fs.existsSync(dir)) return
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full, depth + 1)
      } else if (entry.name.toLowerCase().endsWith('.safetensors')) {
        const stat = fs.statSync(full)
        const stepMatch = /(\d{3,6})/.exec(entry.name)
        const rel = path.relative(run.runDir, full).replace(/\\/g, '/')
        checkpoints.push({
          filename: rel,
          sizeBytes: stat.size,
          step: stepMatch ? Number(stepMatch[1]) : undefined
        })
      } else if (/\.(png|jpg|jpeg|webp)$/i.test(entry.name)) {
        const rel = path.relative(run.runDir, full).replace(/\\/g, '/')
        samples.push({
          filename: rel,
          url: `/files/training-runs/${run.id}/${rel.split('/').map(encodeURIComponent).join('/')}`
        })
      }
    }
  }
  walk(outDir)
  run.checkpoints = checkpoints.sort((a, b) => (a.step ?? 0) - (b.step ?? 0))
  run.samples = samples.sort((a, b) => a.filename.localeCompare(b.filename))
}

function buildMossAiToolkitYaml(runId: string, req: TrainRequest, datasetDir: string, outDir: string): string {
  const safeName = req.name.replace(/[^a-zA-Z0-9_-]/g, '_') || runId
  const samplePrompt = (
    req.samplePrompt?.trim() ||
    (req.presetKind === 'character'
      ? `${req.triggerWord}, solo anime portrait, clean lighting, upper body, looking at viewer`
      : `${req.triggerWord}, serene cozy cafe window at twilight, detailed anime illustration`)
  ).replace(/"/g, '\\"')

  return `# DSS-Art-Studio 自动生成的 MOSS-Image 8GB 低显存 LoRA 训练配置 (ai-toolkit)
job: extension
config:
  name: "${safeName}"
  process:
    - type: sd_trainer
      training_folder: "${outDir.replace(/\\/g, '/')}"
      device: cuda:0
      trigger_word: "${req.triggerWord.replace(/"/g, '\\"')}"
      network:
        type: lora
        linear: ${req.rank}
        linear_alpha: ${req.rank}
      save:
        dtype: float16
        save_every: ${req.saveEvery}
        max_step_saves_to_keep: 6
      datasets:
        - folder_path: "${datasetDir.replace(/\\/g, '/')}"
          caption_ext: "txt"
          caption_dropout_rate: 0.05
          resolution: [${req.resolution}]
      train:
        batch_size: 1
        steps: ${req.steps}
        gradient_accumulation_steps: 4
        train_unet: true
        train_text_encoder: false
        gradient_checkpointing: true
        noise_scheduler: flowmatch
        optimizer: adamw8bit
        lr: ${req.learningRate}
        dtype: bf16
        cache_text_embeddings: true
      model:
        name_or_path: "OpenMOSS-Team/MOSS-Image-SFT"
        arch: "moss_image"
        quantize: true
        qtype: "qfloat8"
        low_vram: true
      sample:
        sampler: flowmatch
        sample_every: ${req.sampleEvery}
        width: ${req.resolution}
        height: ${req.resolution}
        prompts:
          - "${samplePrompt}"
        guidance_scale: 4.0
        sample_steps: 20
`
}

function buildKrea2MusubiConfig(runId: string, req: TrainRequest, datasetDir: string, outDir: string): { toml: string; cmdArgs: string[] } {
  const safeName = req.name.replace(/[^a-zA-Z0-9_-]/g, '_') || runId
  const toml = `# DSS-Art-Studio 自动生成的 Krea2 Raw (8GB 显存 + 大内存交换) 数据集配置 (musubi-tuner)
[general]
resolution = [${req.resolution}, ${req.resolution}]
caption_extension = ".txt"
batch_size = 1
enable_bucket = true
bucket_no_upscale = false

[[datasets]]
image_directory = "${datasetDir.replace(/\\/g, '/')}"
num_repeats = 1
`
  const swaps = req.blocksToSwap ?? 24
  const cmdArgs = [
    '-m',
    'musubi_tuner.krea2_train_network',
    '--dataset_config',
    path.join(path.dirname(outDir), 'dataset.toml'),
    '--output_dir',
    outDir,
    '--output_name',
    safeName,
    '--network_module',
    'networks.lora_krea2',
    '--network_dim',
    String(req.rank),
    '--network_alpha',
    String(req.rank),
    '--learning_rate',
    String(req.learningRate),
    '--optimizer_type',
    'adamw8bit',
    '--mixed_precision',
    'bf16',
    '--fp8_base',
    '--blocks_to_swap',
    String(swaps),
    '--gradient_checkpointing',
    '--max_train_steps',
    String(req.steps),
    '--save_every_n_steps',
    String(req.saveEvery),
    '--sample_every_n_steps',
    String(req.sampleEvery)
  ]
  return { toml, cmdArgs }
}

class TrainingManager extends EventEmitter {
  private runs: TrainingRun[] = []
  private activeProc: ChildProcess | null = null
  private activeRunId: string | null = null
  private installing = false
  private installLogs: string[] = []
  private installError: string | undefined = undefined

  constructor() {
    super()
    this.loadSavedRuns()
    process.once('exit', () => {
      if (this.activeProc && !this.activeProc.killed) {
        try {
          this.activeProc.kill('SIGTERM')
        } catch {
          // ignore
        }
      }
    })
  }

  private loadSavedRuns() {
    fs.mkdirSync(TRAINING_RUNS_ROOT, { recursive: true })
    const loaded: TrainingRun[] = []
    for (const entry of fs.readdirSync(TRAINING_RUNS_ROOT, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const metaPath = path.join(TRAINING_RUNS_ROOT, entry.name, 'run.json')
      if (!fs.existsSync(metaPath)) continue
      try {
        const run = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as TrainingRun
        if (run.status === 'running') {
          run.status = 'cancelled'
          run.stage = '上次服务退出已中断'
        }
        scanRunArtifacts(run)
        loaded.push(run)
      } catch {
        // skip
      }
    }
    this.runs = loaded.sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 30)
  }

  private persistRun(run: TrainingRun) {
    fs.mkdirSync(run.runDir, { recursive: true })
    fs.writeFileSync(path.join(run.runDir, 'run.json'), JSON.stringify(run, null, 2), 'utf-8')
  }

  isRunning(): boolean {
    return Boolean(this.activeRunId && this.activeProc && !this.activeProc.killed)
  }

  getEnvStatus(): TrainerEnvStatus {
    return {
      trainersRoot: TRAINERS_ROOT,
      venvReady: fs.existsSync(VENV_PYTHON),
      pythonPath: fs.existsSync(VENV_PYTHON) ? VENV_PYTHON : null,
      aiToolkitReady: fs.existsSync(path.join(AI_TOOLKIT_DIR, 'run.py')),
      musubiReady: fs.existsSync(path.join(MUSUBI_DIR, 'pyproject.toml')),
      installing: this.installing,
      installLogs: this.installLogs.slice(-80),
      installError: this.installError
    }
  }

  listRuns(): TrainingRun[] {
    for (const r of this.runs) {
      if (fs.existsSync(r.runDir)) scanRunArtifacts(r)
    }
    return this.runs
  }

  async installEnv(target: 'all' | 'moss' | 'krea2' = 'all'): Promise<TrainerEnvStatus> {
    if (this.installing) return this.getEnvStatus()
    this.installing = true
    this.installError = undefined
    this.installLogs = [`[安装] 开始在隔离目录 ${TRAINERS_ROOT} 初始化训练环境（不改动系统全局 Python）...`]
    this.emit('env', this.getEnvStatus())

    const { proxy } = loadProxySettings()
    const env: NodeJS.ProcessEnv = { ...process.env }
    if (proxy) {
      env.HTTP_PROXY = proxy
      env.HTTPS_PROXY = proxy
    }

    const pushLog = (line: string) => {
      const t = line.trim()
      if (!t) return
      this.installLogs.push(t)
      if (this.installLogs.length > 200) this.installLogs.shift()
      this.emit('env', this.getEnvStatus())
    }

    const runStep = (cmd: string, args: string[], cwd: string) =>
      new Promise<void>((resolve, reject) => {
        pushLog(`> ${cmd} ${args.join(' ')}`)
        const child = spawn(cmd, args, { cwd, env, windowsHide: true, shell: true })
        child.stdout.on('data', (d: Buffer) => d.toString('utf-8').split(/\r?\n/).forEach(pushLog))
        child.stderr.on('data', (d: Buffer) => d.toString('utf-8').split(/\r?\n/).forEach(pushLog))
        child.on('error', reject)
        child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} 退出码 ${code}`))))
      })

    void (async () => {
      try {
        fs.mkdirSync(TRAINERS_ROOT, { recursive: true })
        if (!fs.existsSync(VENV_PYTHON)) {
          pushLog('[1/4] 创建独立 Python 隔离虚拟环境 (.runtime/trainers/venv-train)...')
          try {
            await runStep('uv', ['venv', '--python', '3.12', VENV_DIR], TRAINERS_ROOT)
          } catch {
            try {
              await runStep('py', ['-3.12', '-m', 'venv', VENV_DIR], TRAINERS_ROOT)
            } catch {
              try {
                await runStep('py', ['-3.11', '-m', 'venv', VENV_DIR], TRAINERS_ROOT)
              } catch {
                await runStep('python', ['-m', 'venv', VENV_DIR], TRAINERS_ROOT)
              }
            }
          }
        }
        pushLog('[2/4] 安装 PyTorch CUDA 与通用训练依赖（transformers / accelerate / bitsandbytes / safetensors）...')
        await runStep(
          `"${VENV_PYTHON}"`,
          ['-m', 'pip', 'install', '--upgrade', 'pip', 'wheel'],
          TRAINERS_ROOT
        )
        await runStep(
          `"${VENV_PYTHON}"`,
          ['-m', 'pip', 'install', 'torch', 'torchvision', '--index-url', 'https://download.pytorch.org/whl/cu128'],
          TRAINERS_ROOT
        )
        await runStep(
          `"${VENV_PYTHON}"`,
          ['-m', 'pip', 'install', 'accelerate', 'safetensors', 'bitsandbytes', 'transformers', 'pillow', 'pyyaml', 'toml', 'tqdm'],
          TRAINERS_ROOT
        )

        if ((target === 'all' || target === 'moss') && !fs.existsSync(path.join(AI_TOOLKIT_DIR, 'run.py'))) {
          pushLog('[3/4] 克隆 MOSS 训练器 ostris/ai-toolkit...')
          await runStep('git', ['clone', '--depth', '1', 'https://github.com/ostris/ai-toolkit.git', AI_TOOLKIT_DIR], TRAINERS_ROOT)
          if (fs.existsSync(path.join(AI_TOOLKIT_DIR, 'requirements.txt'))) {
            await runStep(`"${VENV_PYTHON}"`, ['-m', 'pip', 'install', '-r', 'requirements.txt'], AI_TOOLKIT_DIR)
          }
        }

        if ((target === 'all' || target === 'krea2') && !fs.existsSync(path.join(MUSUBI_DIR, 'pyproject.toml'))) {
          pushLog('[4/4] 克隆 Krea2 低显存训练器 kohya-ss/musubi-tuner...')
          await runStep('git', ['clone', '--depth', '1', 'https://github.com/kohya-ss/musubi-tuner.git', MUSUBI_DIR], TRAINERS_ROOT)
          await runStep(`"${VENV_PYTHON}"`, ['-m', 'pip', 'install', '-e', '.'], MUSUBI_DIR)
        }

        pushLog('[完成] 隔离训练环境安装就绪！')
      } catch (e) {
        this.installError = e instanceof Error ? e.message : String(e)
        pushLog(`[失败] ${this.installError}`)
      } finally {
        this.installing = false
        this.emit('env', this.getEnvStatus())
      }
    })()

    return this.getEnvStatus()
  }

  async startRun(req: TrainRequest): Promise<TrainingRun> {
    if (this.isRunning() && !req.exportOnly) {
      throw new Error('当前已有训练任务在占用显卡，请等待完成或先停止当前训练。')
    }
    const ds = getDataset(req.datasetId)
    if (ds.imageCount < 3) {
      throw new Error(`训练集「${ds.name}」图片过少（当前 ${ds.imageCount} 张，建议至少准备 10–25 张，最低 3 张）。`)
    }

    const id = `train-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
    const runDir = safeRunDir(id)
    const outDir = path.join(runDir, 'output')
    fs.mkdirSync(outDir, { recursive: true })
    const datasetDir = path.join(DATASETS_ROOT, ds.id)

    const run: TrainingRun = {
      id,
      createdAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      status: req.exportOnly ? 'exported' : 'running',
      request: req,
      currentStep: 0,
      totalSteps: Math.max(50, Math.min(10000, Math.round(req.steps || 1000))),
      stage: req.exportOnly ? '已生成离线/云端训练配置包' : '正在释放常驻显存并启动训练器...',
      logs: [`[训练] 创建任务 ${id}（${req.engine.toUpperCase()} · ${req.presetKind === 'character' ? '人物 LoRA' : '画风 LoRA'} · ${ds.imageCount} 张图）`],
      runDir,
      checkpoints: [],
      samples: []
    }

    let spawnCmd = ''
    let spawnArgs: string[] = []
    let spawnCwd = runDir

    if (req.engine === 'moss') {
      const yamlPath = path.join(runDir, 'config.yaml')
      fs.writeFileSync(yamlPath, buildMossAiToolkitYaml(id, req, datasetDir, outDir), 'utf-8')
      spawnCmd = VENV_PYTHON
      spawnArgs = [path.join(AI_TOOLKIT_DIR, 'run.py'), yamlPath]
      spawnCwd = AI_TOOLKIT_DIR
      fs.writeFileSync(
        path.join(runDir, 'run_train.cmd'),
        `@echo off\r\n"${VENV_PYTHON}" "${path.join(AI_TOOLKIT_DIR, 'run.py')}" "${yamlPath}"\r\npause\r\n`,
        'utf-8'
      )
    } else {
      const { toml, cmdArgs } = buildKrea2MusubiConfig(id, req, datasetDir, outDir)
      fs.writeFileSync(path.join(runDir, 'dataset.toml'), toml, 'utf-8')
      spawnCmd = VENV_PYTHON
      spawnArgs = cmdArgs
      spawnCwd = MUSUBI_DIR
      fs.writeFileSync(
        path.join(runDir, 'run_train.cmd'),
        `@echo off\r\n"${VENV_PYTHON}" ${cmdArgs.map((a) => (a.includes(' ') ? `"${a}"` : a)).join(' ')}\r\npause\r\n`,
        'utf-8'
      )
    }

    if (req.exportOnly) {
      run.finishedAt = new Date().toISOString()
      run.logs.push(`[导出] 训练配置与脚本已写入：${runDir}`)
      this.runs.unshift(run)
      this.persistRun(run)
      this.emit('run', run)
      return run
    }

    const envStatus = this.getEnvStatus()
    if (!envStatus.venvReady || (req.engine === 'moss' && !envStatus.aiToolkitReady) || (req.engine === 'krea2' && !envStatus.musubiReady)) {
      throw new Error(
        `尚未安装 ${req.engine.toUpperCase()} 隔离训练器，请先点击上方「一键安装隔离训练环境」，或先使用「仅导出训练配置包」。`
      )
    }

    await residentManager.unloadAll('启动 LoRA 训练释放 8 GB 显存')

    this.runs.unshift(run)
    this.activeRunId = id
    this.persistRun(run)
    this.emit('run', run)

    const { proxy } = loadProxySettings()
    const env: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1' }
    if (proxy) {
      env.HTTP_PROXY = proxy
      env.HTTPS_PROXY = proxy
    }

    const child = spawn(spawnCmd, spawnArgs, { cwd: spawnCwd, env, windowsHide: true })
    this.activeProc = child

    const onLine = (line: string) => {
      const trimmed = line.trim()
      if (!trimmed) return
      run.logs.push(trimmed)
      if (run.logs.length > 300) run.logs.shift()
      const stepMatch = /(?:step|steps)\s*[:=]?\s*(\d+)\s*[/／]\s*(\d+)/i.exec(trimmed)
      if (stepMatch) {
        run.currentStep = Number(stepMatch[1])
        run.totalSteps = Math.max(1, Number(stepMatch[2]))
        run.stage = `训练中 (${run.currentStep}/${run.totalSteps})`
      }
      const lossMatch = /loss\s*[:=]\s*([0-9.]+)/i.exec(trimmed)
      if (lossMatch) {
        run.loss = Number(lossMatch[1])
      }
      if (/saving|saved|sample/i.test(trimmed)) {
        scanRunArtifacts(run)
      }
      this.emit('run', run)
    }

    child.stdout.on('data', (d: Buffer) => d.toString('utf-8').split(/\r?\n/).forEach(onLine))
    child.stderr.on('data', (d: Buffer) => d.toString('utf-8').split(/\r?\n/).forEach(onLine))

    child.on('close', (code) => {
      scanRunArtifacts(run)
      if (run.status === 'running') {
        run.status = code === 0 ? 'completed' : 'failed'
        run.stage = code === 0 ? '训练完成，可择优入库 LoRA 中心' : `训练异常退出 (code ${code})`
        if (code !== 0) run.error = run.logs.slice(-3).join(' | ')
      }
      run.finishedAt = new Date().toISOString()
      this.persistRun(run)
      this.activeProc = null
      this.activeRunId = null
      this.emit('run', run)
    })

    return run
  }

  cancelActive(): boolean {
    if (!this.activeProc || !this.activeRunId) return false
    const run = this.runs.find((r) => r.id === this.activeRunId)
    if (run) {
      run.status = 'cancelled'
      run.stage = '已手动停止训练并释放显存'
      run.logs.push('[训练] 用户手动停止了训练任务。')
    }
    try {
      this.activeProc.kill('SIGTERM')
    } catch {
      // ignore
    }
    return true
  }

  importCheckpointToLoraCenter(
    runId: string,
    checkpointRel: string,
    customName?: string,
    sampleRel?: string
  ): { destFile: string; relPath: string } {
    const runDir = safeRunDir(runId)
    const run = this.runs.find((r) => r.id === runId)
    if (!run) throw new Error(`找不到训练记录：${runId}`)

    const srcCkpt = assertInsideRoot(path.join(runDir, checkpointRel), runDir, '训练检查点')
    if (!fs.existsSync(srcCkpt)) throw new Error(`检查点文件不存在：${checkpointRel}`)

    const destSubdir = '自训练'
    const destDir = path.join(MODEL_DIRS[run.request.engine], 'loras', destSubdir)
    fs.mkdirSync(destDir, { recursive: true })

    const baseName = (customName?.trim() || path.basename(srcCkpt, '.safetensors')).replace(/[\\/:*?"<>|]/g, '_')
    const destFile = path.join(destDir, `${baseName}.safetensors`)
    fs.copyFileSync(srcCkpt, destFile)

    if (run.request.triggerWord) {
      fs.writeFileSync(path.join(destDir, `${baseName}.txt`), run.request.triggerWord, 'utf-8')
    }
    const chosenSample = sampleRel || run.samples[run.samples.length - 1]?.filename
    if (chosenSample) {
      const srcSample = assertInsideRoot(path.join(runDir, chosenSample), runDir, '样张封面')
      if (fs.existsSync(srcSample)) {
        const ext = path.extname(srcSample) || '.png'
        fs.copyFileSync(srcSample, path.join(destDir, `${baseName}${ext}`))
      }
    }

    this.emit('inventory-changed')
    return {
      destFile,
      relPath: `${destSubdir}/${baseName}.safetensors`
    }
  }
}

export const trainingManager = new TrainingManager()
