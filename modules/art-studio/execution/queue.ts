import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DERIVED_ROOT, OUTPUTS_ROOT, type EngineId } from '../config.js'
import { loadActiveHardwareProfile } from '../rules/hardware.js'
import { validateGenerationRequest, type GenerationRequest } from '../rules/validator.js'
import { krea2Adapter } from './engines/krea2.js'
import { mossAdapter } from './engines/moss.js'
import { telaAdapter } from './engines/tela.js'
import type { EngineAdapter, EngineDoctorResult } from './engines/types.js'
import { sampleSystemResources } from './resources.js'
import { allocateVersionDir, saveArtworkMeta, type ArtworkVersion } from './versions.js'

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface StudioTask {
  id: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: TaskStatus
  request: GenerationRequest
  hardwareProfileId: string
  logs: string[]
  error?: string
  version?: ArtworkVersion
  dryRunOutput?: string
  commandPreview?: string
}

const ADAPTERS: Record<EngineId, EngineAdapter> = {
  tela: telaAdapter,
  krea2: krea2Adapter,
  moss: mossAdapter
}

class SingleGpuQueue extends EventEmitter {
  private tasks: StudioTask[] = []
  private pendingIds: string[] = []
  private activeId: string | null = null
  private lastEngine: EngineId | null = null
  private activeAbort: AbortController | null = null

  list(): StudioTask[] {
    return this.tasks.slice(0, 60)
  }

  get(id: string): StudioTask | undefined {
    return this.tasks.find((t) => t.id === id)
  }

  async doctorAll(): Promise<Record<EngineId, EngineDoctorResult>> {
    const [tela, krea2, moss] = await Promise.all([
      telaAdapter.doctor(),
      krea2Adapter.doctor(),
      mossAdapter.doctor()
    ])
    return { tela, krea2, moss }
  }

  submit(request: GenerationRequest): StudioTask {
    const profile = loadActiveHardwareProfile()
    validateGenerationRequest(request, profile)

    const id = `task-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
    const task: StudioTask = {
      id,
      createdAt: new Date().toISOString(),
      status: 'queued',
      request,
      hardwareProfileId: profile.id,
      logs: [`[队列] 已提交 ${request.engine.toUpperCase()} · ${request.mode}（档位：${profile.name}）`]
    }
    this.tasks.unshift(task)
    this.pendingIds.push(id)
    this.emit('task', task)
    void this.pump()
    return task
  }

  cancel(id: string): boolean {
    const task = this.get(id)
    if (!task) return false
    if (task.status === 'queued') {
      const idx = this.pendingIds.indexOf(id)
      if (idx >= 0) this.pendingIds.splice(idx, 1)
      task.status = 'cancelled'
      task.finishedAt = new Date().toISOString()
      task.logs.push('[队列] 任务已在排队阶段取消。')
      this.emit('task', task)
      return true
    }
    if (task.status === 'running' && this.activeId === id && this.activeAbort) {
      task.logs.push('[队列] 正在终止运行中的引擎进程并释放显存...')
      this.activeAbort.abort()
      return true
    }
    return false
  }

  private async pump() {
    if (this.activeId || this.pendingIds.length === 0) return
    const nextId = this.pendingIds.shift()!
    const task = this.get(nextId)
    if (!task || task.status !== 'queued') {
      void this.pump()
      return
    }

    this.activeId = nextId
    this.activeAbort = new AbortController()
    task.status = 'running'
    task.startedAt = new Date().toISOString()

    const profile = loadActiveHardwareProfile()
    const tempDir = path.join(DERIVED_ROOT, `tmp-${task.id}`)

    try {
      // Engine switch cooldown so previous subprocess releases CUDA context cleanly
      if (this.lastEngine && this.lastEngine !== task.request.engine) {
        task.logs.push(`[调度] 从 ${this.lastEngine.toUpperCase()} 切换至 ${task.request.engine.toUpperCase()}，等待显存完全释放...`)
        this.emit('task', task)
        await new Promise((r) => setTimeout(r, 1200))
      }

      const res = await sampleSystemResources()
      if (!task.request.dryRun) {
        if (res.diskFreeGiB !== null && res.diskFreeGiB < profile.minFreeDiskGiB) {
          throw new Error(`磁盘剩余空间不足（当前 ${res.diskFreeGiB} GiB，要求至少 ${profile.minFreeDiskGiB} GiB）。`)
        }
        if (res.gpuAvailable && res.vramFreeMiB < profile.minFreeVramMiB) {
          task.logs.push(
            `[提醒] 当前可用显存 ${res.vramFreeMiB} MiB 低于建议值 ${profile.minFreeVramMiB} MiB，继续按 ${profile.name} 策略尝试运行（不会关闭其他程序）。`
          )
        }
      }

      const { id: versionId, dir: outputDir } = task.request.dryRun
        ? { id: `dry-${task.id}`, dir: tempDir }
        : allocateVersionDir()

      const adapter = ADAPTERS[task.request.engine]
      const startedMs = Date.now()
      const result = await adapter.run({
        taskId: task.id,
        request: task.request,
        profile,
        outputDir,
        tempDir,
        signal: this.activeAbort.signal,
        onLog: (line) => {
          task.logs.push(line)
          if (task.logs.length > 300) task.logs.shift()
          this.emit('task', task)
        }
      })

      this.lastEngine = task.request.engine
      task.commandPreview = result.commandPreview

      if (result.dryRunOnly) {
        task.dryRunOutput = result.stdoutSummary
        task.logs.push('[预检] 参数与模型检查完成（未实际生成文件）。')
      } else {
        const stat = fs.statSync(result.outputPath)
        const version: ArtworkVersion = {
          id: versionId,
          createdAt: new Date().toISOString(),
          engine: task.request.engine,
          mode: task.request.mode,
          mediaType: result.mediaType,
          filename: path.basename(result.outputPath),
          relativePath: path.relative(OUTPUTS_ROOT, result.outputPath).replace(/\\/g, '/'),
          fullPath: result.outputPath,
          sizeBytes: stat.size,
          durationMs: Date.now() - startedMs,
          prompt: task.request.prompt,
          params: task.request,
          sourceVersionId: task.request.sourceVersionId,
          engineCommand: result.commandPreview
        }
        saveArtworkMeta(version)
        task.version = version
        task.logs.push(`[交付] 已保存作品版本 ${version.id}（${(stat.size / 1024 / 1024).toFixed(2)} MB）。`)
        this.emit('gallery-changed', version)
      }

      task.status = 'completed'
      task.finishedAt = new Date().toISOString()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      task.status = this.activeAbort.signal.aborted ? 'cancelled' : 'failed'
      task.error = message
      task.finishedAt = new Date().toISOString()
      task.logs.push(`[结束] ${message}`)
    } finally {
      try {
        if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true })
      } catch {
        // ignore temp cleanup errors
      }
      this.activeId = null
      this.activeAbort = null
      this.emit('task', task)
      void this.pump()
    }
  }
}

export const taskQueue = new SingleGpuQueue()
