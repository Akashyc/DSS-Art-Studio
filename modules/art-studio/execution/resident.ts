import { spawn, type ChildProcess } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { DERIVED_ROOT, ENGINE_DIRS, MODEL_DIRS, SERVER_PORT, SETTINGS_ROOT, type EngineId } from '../config.js'
import { detectedRamGb, type HardwareProfile } from '../rules/hardware.js'
import { assertEngineBinary, findEngineBinary } from '../rules/validator.js'
import { startMossServer, type MossSession } from './engines/moss-server.js'

export interface ResidentSettings {
  /** 是否启用引擎常驻热缓存（由用户自行决定；关闭则每次出完图立即释放全部显存） */
  enabled: boolean
  /** 闲置多少分钟后自动卸载常驻进程释放显存；0 表示不自动卸载 */
  idleUnloadMinutes: number
  /** Krea2 使用 sd-server.exe 常驻热缓存（纯文生图免重复加载 13 GB 底模） */
  keepKrea2: boolean
  keepMoss: boolean
  /** Tela 使用 tela.exe serve 常驻热缓存（单帧生图免重复加载 H3 底模） */
  keepTela: boolean
}

export interface ResidentStatus {
  settings: ResidentSettings
  activeEngine: EngineId | null
  pid: number | null
  port: number | null
  loadedModelLabel: string | null
  startedAt: string | null
  lastUsedAt: string | null
  sdServerAvailable: boolean
  mossServerAvailable: boolean
  telaServerAvailable: boolean
}

const DEFAULT_SETTINGS: ResidentSettings = {
  enabled: false,
  idleUnloadMinutes: 5,
  keepKrea2: true,
  keepMoss: false,
  keepTela: true
}

const SETTINGS_FILE = path.join(SETTINGS_ROOT, 'resident-settings.json')
const SD_SERVER_PORT = Number(process.env.DSS_ART_STUDIO_SD_PORT || (SERVER_PORT === 8737 ? 19631 : 8737))
const TELA_SERVER_PORT = Number(process.env.DSS_ART_STUDIO_TELA_PORT || (SERVER_PORT === 8737 || SERVER_PORT === 8738 ? 19632 : 8738))

export function hasMossServer(): boolean {
  try {
    const stat = fs.statSync(assertEngineBinary('moss', 'moss-server.exe'))
    return stat.isFile() && stat.size > 0
  } catch {
    return false
  }
}

export function loadResidentSettings(): ResidentSettings {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf-8')) as Partial<ResidentSettings>
      return {
        enabled: Boolean(parsed.enabled),
        idleUnloadMinutes:
          typeof parsed.idleUnloadMinutes === 'number' && parsed.idleUnloadMinutes >= 0
            ? Math.min(120, Math.round(parsed.idleUnloadMinutes))
            : DEFAULT_SETTINGS.idleUnloadMinutes,
        keepKrea2: parsed.keepKrea2 !== false,
        keepMoss: parsed.keepMoss === true,
        keepTela: parsed.keepTela !== false
      }
    }
  } catch {
    // ignore corrupted file
  }
  return { ...DEFAULT_SETTINGS }
}

export function saveResidentSettings(next: Partial<ResidentSettings>): ResidentSettings {
  const cur = loadResidentSettings()
  const merged: ResidentSettings = {
    enabled: next.enabled !== undefined ? Boolean(next.enabled) : cur.enabled,
    idleUnloadMinutes:
      typeof next.idleUnloadMinutes === 'number' && next.idleUnloadMinutes >= 0
        ? Math.min(120, Math.round(next.idleUnloadMinutes))
        : cur.idleUnloadMinutes,
    keepKrea2: next.keepKrea2 !== undefined ? Boolean(next.keepKrea2) : cur.keepKrea2,
    keepMoss: next.keepMoss === undefined ? cur.keepMoss : next.keepMoss === true,
    keepTela: next.keepTela !== undefined ? Boolean(next.keepTela) : cur.keepTela
  }
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(merged, null, 2), 'utf-8')
  const st = residentManager.getStatus()
  if (
    !merged.enabled ||
    (st.activeEngine === 'krea2' && !merged.keepKrea2) ||
    (st.activeEngine === 'moss' && !merged.keepMoss) ||
    (st.activeEngine === 'tela' && !merged.keepTela)
  ) {
    void residentManager.unloadAll('用户关闭了对应引擎的常驻热缓存')
  } else {
    residentManager.rescheduleIdleTimer()
  }
  return merged
}

// 仅在手选低于本机容量时给系统留 8 GiB。各引擎只限制自身托管的内存。
export function hostRamBudgetGb({ ramTierGb, ramGb }: HardwareProfile) {
  return ramTierGb != null && ramGb < detectedRamGb ? ramGb - 8 : undefined
}

export interface Krea2ServerConfig {
  diffusionPath: string
  llmPath: string
  vaePath: string
  loraDir: string
  mmprojPath?: string | null
  memoryArgs: string[]
}

function kreaSignature(cfg: Krea2ServerConfig) {
  return JSON.stringify([cfg.diffusionPath, cfg.llmPath, cfg.vaePath, cfg.mmprojPath || '', cfg.memoryArgs])
}

class ResidentEngineManager {
  private child: ChildProcess | null = null
  private activeEngine: EngineId | null = null
  private signature = ''
  private loadedModelLabel: string | null = null
  private startedAt: string | null = null
  private lastUsedAt: string | null = null
  private idleTimer: NodeJS.Timeout | null = null
  private moss: MossSession | null = null
  private mossBusy = false
  private releaseAfterMoss = false

  constructor() {
    const cleanup = () => {
      this.killSync()
    }
    process.once('exit', cleanup)
    process.once('SIGINT', () => {
      cleanup()
      process.exit(0)
    })
    process.once('SIGTERM', () => {
      cleanup()
      process.exit(0)
    })
  }

  private killSync() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (this.child && !this.child.killed) {
      try {
        this.child.kill('SIGTERM')
      } catch {
        // ignore
      }
    }
    this.child = null
    this.moss = null
    this.activeEngine = null
    this.signature = ''
    this.loadedModelLabel = null
    this.startedAt = null
    this.lastUsedAt = null
  }

  getStatus(): ResidentStatus {
    const settings = loadResidentSettings()
    const alive = Boolean(this.child && !this.child.killed && this.child.exitCode === null)
    if (!alive && this.child) {
      this.killSync()
    }
    return {
      settings,
      activeEngine: alive ? this.activeEngine : null,
      pid: alive ? this.child?.pid ?? null : null,
      port: alive ? (this.activeEngine === 'krea2' ? SD_SERVER_PORT : this.activeEngine === 'tela' ? TELA_SERVER_PORT : null) : null,
      loadedModelLabel: alive ? this.loadedModelLabel : null,
      startedAt: alive ? this.startedAt : null,
      lastUsedAt: alive ? this.lastUsedAt : null,
      sdServerAvailable: Boolean(findEngineBinary('krea2', 'sd-server.exe')),
      mossServerAvailable: hasMossServer(),
      telaServerAvailable: Boolean(findEngineBinary('tela', 'tela.exe'))
    }
  }

  rescheduleIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer)
      this.idleTimer = null
    }
    if (!this.child || this.child.killed || this.mossBusy) return
    const { idleUnloadMinutes } = loadResidentSettings()
    if (idleUnloadMinutes <= 0) return
    this.idleTimer = setTimeout(() => {
      void this.unloadAll(`闲置超过 ${idleUnloadMinutes} 分钟，自动释放常驻显存`)
    }, idleUnloadMinutes * 60 * 1000)
  }

  async unloadAll(reason = '手动释放显存'): Promise<boolean> {
    if (!this.child) return false
    if (this.mossBusy) {
      this.releaseAfterMoss = true
      return false
    }
    const proc = this.child
    this.killSync()
    console.log(`[DSS-Art-Studio] 已卸载常驻引擎进程 (${reason})`)
    await new Promise<void>((resolve) => {
      let done = false
      const finish = () => {
        if (done) return
        done = true
        resolve()
      }
      proc.once('close', finish)
      setTimeout(finish, 1500)
    })
    return true
  }

  canReuseMoss(signature: string): boolean {
    return Boolean(this.moss && !this.mossBusy && !this.moss.failure && !this.moss.child.killed &&
      this.moss.child.exitCode === null && this.signature === signature)
  }

  async withMossServer<T>(
    exe: string, signature: string, modelLabel: string, onLog: (line: string) => void,
    run: (session: MossSession) => Promise<T>
  ): Promise<T> {
    if (this.mossBusy) throw new Error('MOSS 常驻服务正在生成，请等待当前任务完成。')
    if (!this.canReuseMoss(signature)) {
      if (this.child) await this.unloadAll('切换至新的 MOSS 模型配置')
      this.moss = startMossServer(exe)
      const proc = this.moss.child
      this.child = proc
      this.activeEngine = 'moss'
      this.signature = signature
      this.loadedModelLabel = modelLabel
      this.startedAt = new Date().toISOString()
      this.lastUsedAt = this.startedAt
      proc.once('close', () => {
        if (this.child === proc) this.killSync()
      })
    }
    const session = this.moss!
    this.mossBusy = true
    this.releaseAfterMoss = false
    this.rescheduleIdleTimer()
    try {
      onLog(`[MOSS 常驻] ${session.sequence ? '复用' : '首次加载'} moss-server.exe · PID ${session.child.pid}`)
      return await run(session)
    } catch (error) {
      this.releaseAfterMoss = true
      throw error
    } finally {
      this.mossBusy = false
      if (this.moss === session) {
        if (this.releaseAfterMoss) await this.unloadAll('MOSS 请求释放或任务异常')
        else this.touchUsed()
      }
    }
  }

  canReuseKrea2(cfg: Krea2ServerConfig) {
    return this.activeEngine === 'krea2' && this.child?.exitCode === null &&
      !this.child.killed && this.signature === kreaSignature(cfg)
  }

  async ensureKrea2Server(
    cfg: Krea2ServerConfig,
    onLog: (line: string) => void,
    signal: AbortSignal
  ): Promise<{ baseUrl: string; reused: boolean }> {
    const exe = findEngineBinary('krea2', 'sd-server.exe')
    if (!exe) {
      throw new Error('未找到 sd-server.exe，无法启用 Krea2 常驻热缓存。')
    }

    const sig = kreaSignature(cfg)
    if (this.canReuseKrea2(cfg)) {
      try {
        const probe = await fetch(`http://127.0.0.1:${SD_SERVER_PORT}/v1/capabilities`, {
          signal: AbortSignal.timeout(2000)
        })
        if (probe.ok) {
          this.lastUsedAt = new Date().toISOString()
          this.rescheduleIdleTimer()
          onLog(`[Krea2 常驻] 命中热缓存（模型已在内存/显存中，跳过 13 GB 模型加载！）`)
          return { baseUrl: `http://127.0.0.1:${SD_SERVER_PORT}`, reused: true }
        }
      } catch {
        // fall through to restart
      }
    }

    if (this.child) {
      onLog('[Krea2 常驻] 检测到模型配置变化，正在重建常驻服务...')
      await this.unloadAll('切换模型配置')
    }

    const args: string[] = [
      '--listen-ip', '127.0.0.1',
      '--listen-port', String(SD_SERVER_PORT),
      '--diffusion-model', cfg.diffusionPath,
      '--llm', cfg.llmPath,
      '--vae', cfg.vaePath,
      '--lora-model-dir', cfg.loraDir
    ]
    if (cfg.mmprojPath) args.push('--llm_vision', cfg.mmprojPath)
    args.push(...cfg.memoryArgs)

    onLog(`[Krea2 常驻] 首次冷启动 sd-server.exe（监听 127.0.0.1:${SD_SERVER_PORT}），后续同底模出图将直接复用热缓存...`)
    const proc = spawn(exe, args, {
      cwd: path.dirname(exe),
      env: { ...process.env, PATH: `${path.dirname(exe)};${ENGINE_DIRS.krea2};${process.env.PATH || ''}` },
      windowsHide: true
    })

    let earlyExit: number | null = null
    const stderrTail: string[] = []
    const capture = (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        stderrTail.push(trimmed)
        if (stderrTail.length > 20) stderrTail.shift()
      }
    }
    proc.stdout.on('data', capture)
    proc.stderr.on('data', capture)
    proc.once('close', (code) => {
      earlyExit = code ?? -1
      if (this.child === proc) {
        this.killSync()
      }
    })

    this.child = proc
    this.activeEngine = 'krea2'
    this.signature = sig
    this.loadedModelLabel = path.basename(cfg.diffusionPath)
    this.startedAt = new Date().toISOString()
    this.lastUsedAt = this.startedAt

    // Wait up to 90s for sd-server HTTP ready
    const deadline = Date.now() + 90_000
    while (Date.now() < deadline) {
      if (signal.aborted) {
        await this.unloadAll('任务取消')
        throw new Error('任务已取消')
      }
      if (earlyExit !== null) {
        throw new Error(`sd-server.exe 启动失败（退出码 ${earlyExit}）：${stderrTail.slice(-3).join(' | ')}`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${SD_SERVER_PORT}/v1/capabilities`, {
          signal: AbortSignal.timeout(1500)
        })
        if (res.ok) {
          this.lastUsedAt = new Date().toISOString()
          this.rescheduleIdleTimer()
          onLog(`[Krea2 常驻] sd-server.exe 就绪！`)
          return { baseUrl: `http://127.0.0.1:${SD_SERVER_PORT}`, reused: false }
        }
      } catch {
        // still booting
      }
      await new Promise((r) => setTimeout(r, 500))
    }

    await this.unloadAll('启动超时')
    throw new Error('sd-server.exe 启动超时（90s），已自动回退到单次 CLI 模式。')
  }

  async ensureTelaServer(
    checkpointPath: string,
    vramGb: number,
    ramGb: number | undefined,
    onLog: (line: string) => void,
    signal: AbortSignal
  ): Promise<{ baseUrl: string; reused: boolean }> {
    const exe = findEngineBinary('tela', 'tela.exe')
    if (!exe) {
      throw new Error('未找到 tela.exe，无法启用 Tela 常驻热缓存。')
    }

    const sig = JSON.stringify(['tela', checkpointPath, vramGb, ramGb])
    const alive = Boolean(this.child && !this.child.killed && this.child.exitCode === null)
    if (alive && this.activeEngine === 'tela' && this.signature === sig) {
      try {
        const probe = await fetch(`http://127.0.0.1:${TELA_SERVER_PORT}/v1/models`, {
          signal: AbortSignal.timeout(2000)
        })
        if (probe.ok || probe.status === 404) {
          this.lastUsedAt = new Date().toISOString()
          this.rescheduleIdleTimer()
          onLog(`[Tela 常驻] 命中热缓存（模型已在内存中，跳过冷加载！）`)
          return { baseUrl: `http://127.0.0.1:${TELA_SERVER_PORT}`, reused: true }
        }
      } catch {
        // fall through to restart
      }
    }

    if (this.child) {
      onLog('[Tela 常驻] 正在释放旧常驻进程并启动 Tela 常驻服务...')
      await this.unloadAll('切换常驻至 Tela')
    }

    const { idleUnloadMinutes } = loadResidentSettings()
    const cacheDir = path.join(DERIVED_ROOT, 'tela-cache')
    fs.mkdirSync(cacheDir, { recursive: true })
    const args: string[] = [
      'serve',
      '--models', MODEL_DIRS.tela,
      '--checkpoint', checkpointPath,
      '--listen', `127.0.0.1:${TELA_SERVER_PORT}`
    ]
    if (idleUnloadMinutes > 0) {
      args.push('--idle-unload-seconds', String(idleUnloadMinutes * 60))
    }

    onLog(`[Tela 常驻] 首次冷启动 tela.exe serve（127.0.0.1:${TELA_SERVER_PORT}）...`)
    const exeDir = path.dirname(exe)
    const proc = spawn(exe, args, {
      cwd: exeDir,
      env: {
        ...process.env,
        PATH: `${exeDir};${ENGINE_DIRS.tela};${process.env.PATH || ''}`,
        COMFYUI_MODELS: 'off',
        HF_HUB_CACHE: 'off',
        TELA_MODELS: MODEL_DIRS.tela,
        TELA_CACHE: cacheDir,
        TELA_VRAM_BUDGET: `${vramGb}gb`,
        ...(ramGb && { TELA_RAM_BUDGET: `${ramGb}gb` }),
        TELA_OFFLINE: '1'
      },
      windowsHide: true
    })

    let earlyExit: number | null = null
    const stderrTail: string[] = []
    const capture = (chunk: Buffer) => {
      for (const line of chunk.toString('utf-8').split(/\r?\n/)) {
        const trimmed = line.trim()
        if (!trimmed) continue
        stderrTail.push(trimmed)
        if (stderrTail.length > 20) stderrTail.shift()
      }
    }
    proc.stdout.on('data', capture)
    proc.stderr.on('data', capture)
    proc.once('close', (code) => {
      earlyExit = code ?? -1
      if (this.child === proc) this.killSync()
    })

    this.child = proc
    this.activeEngine = 'tela'
    this.signature = sig
    this.loadedModelLabel = path.basename(checkpointPath)
    this.startedAt = new Date().toISOString()
    this.lastUsedAt = this.startedAt

    const deadline = Date.now() + 60_000
    while (Date.now() < deadline) {
      if (signal.aborted) {
        await this.unloadAll('任务取消')
        throw new Error('任务已取消')
      }
      if (earlyExit !== null) {
        throw new Error(`tela serve 启动失败（退出码 ${earlyExit}）：${stderrTail.slice(-3).join(' | ')}`)
      }
      try {
        const res = await fetch(`http://127.0.0.1:${TELA_SERVER_PORT}/v1/models`, {
          signal: AbortSignal.timeout(1500)
        })
        if (res.ok || res.status === 404) {
          this.lastUsedAt = new Date().toISOString()
          this.rescheduleIdleTimer()
          onLog(`[Tela 常驻] tela serve 就绪！`)
          return { baseUrl: `http://127.0.0.1:${TELA_SERVER_PORT}`, reused: false }
        }
      } catch {
        // booting
      }
      await new Promise((r) => setTimeout(r, 500))
    }

    await this.unloadAll('启动超时')
    throw new Error('tela serve 启动超时（60s），已自动回退到单次 CLI 模式。')
  }

  touchUsed() {
    if (this.child && !this.child.killed) {
      this.lastUsedAt = new Date().toISOString()
      this.rescheduleIdleTimer()
    }
  }
}

export const residentManager = new ResidentEngineManager()
