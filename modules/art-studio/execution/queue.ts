import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DERIVED_ROOT, type EngineId } from '../config.js'
import { loadActiveHardwareProfile } from '../rules/hardware.js'
import { validateGenerationRequest, type GenerationRequest } from '../rules/validator.js'
import { krea2Adapter } from './engines/krea2.js'
import { mossAdapter } from './engines/moss.js'
import { telaAdapter } from './engines/tela.js'
import type { EngineAdapter, EngineDoctorResult } from './engines/types.js'
import { residentManager } from './resident.js'
import { sampleSystemResources } from './resources.js'
import { trainingManager } from './trainer.js'
import { allocateVersionDir, saveArtworkMeta, type ArtworkVersion } from './versions.js'

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'

export interface StudioTask {
  id: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: TaskStatus
  progress: number
  stage: string
  request: GenerationRequest
  hardwareProfileId: string
  logs: string[]
  error?: string
  version?: ArtworkVersion
  extraVersions?: ArtworkVersion[]
  dryRunOutput?: string
  commandPreview?: string
}

function inferProgressFromLine(line: string, current: number): { progress?: number; stage?: string } {
  const lower = line.toLowerCase()
  const stepMatch = /(?:step|denois(?:e|ing)|sampling)\s*[:=]?\s*(\d+)\s*[/／]\s*(\d+)/i.exec(line)
  if (stepMatch) {
    const cur = Number(stepMatch[1])
    const tot = Math.max(1, Number(stepMatch[2]))
    return {
      progress: Math.min(92, Math.max(25, Math.round(25 + (cur / tot) * 65))),
      stage: `正在采样去噪 (${cur}/${tot})`
    }
  }
  const pctMatch = /(\d{1,3})\s*%/.exec(line)
  if (pctMatch) {
    const pct = Math.min(96, Math.max(10, Number(pctMatch[1])))
    return { progress: Math.max(current, pct) }
  }
  if (lower.includes('text') && (lower.includes('encod') || lower.includes('load'))) {
    return { progress: Math.max(current, 18), stage: '正在编码提示词...' }
  }
  if (lower.includes('vae') && (lower.includes('decod') || lower.includes('load'))) {
    return { progress: Math.max(current, 92), stage: '正在 VAE 解码输出...' }
  }
  if (lower.includes('checkpoint') || lower.includes('dit') || lower.includes('loading')) {
    return { progress: Math.max(current, 12), stage: '正在加载模型权重...' }
  }
  if (lower.includes('ffmpeg') || lower.includes('mux') || lower.includes('saving') || lower.includes('wrote')) {
    return { progress: Math.max(current, 96), stage: '正在封装成品文件...' }
  }
  return {}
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
    // Drop completed tasks whose artwork file was deleted from disk
    this.tasks = this.tasks.filter((t) => {
      if (t.status === 'completed' && t.version && !fs.existsSync(t.version.fullPath)) {
        return false
      }
      return true
    })
    return this.tasks.slice(0, 30)
  }

  remove(id: string): boolean {
    const idx = this.tasks.findIndex((t) => t.id === id)
    if (idx < 0) return false
    const task = this.tasks[idx]
    if (task.status === 'queued' || task.status === 'running') {
      return false
    }
    this.tasks.splice(idx, 1)
    this.emit('tasks-sync', this.list())
    return true
  }

  clearFinished(): number {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => t.status === 'queued' || t.status === 'running')
    const removed = before - this.tasks.length
    if (removed > 0) {
      this.emit('tasks-sync', this.list())
    }
    return removed
  }

  removeByVersionId(versionId: string): void {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => t.version?.id !== versionId)
    if (this.tasks.length !== before) {
      this.emit('tasks-sync', this.list())
    }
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
    if (!request.dryRun && trainingManager.isRunning()) {
      throw new Error('当前正在运行 LoRA 训练任务（独占 8 GB 显存），请等待训练完成或停止训练后再发起生图。')
    }
    const profile = loadActiveHardwareProfile()
    validateGenerationRequest(request, profile)

    const batchCount = Math.max(1, Math.min(8, Math.round(request.batchCount || 1)))
    const canMultiEnqueue =
      batchCount > 1 &&
      request.engine !== 'krea2' &&
      !request.dryRun &&
      request.mode !== 'tela-upscale' &&
      request.mode !== 'tela-video'

    if (canMultiEnqueue) {
      const baseSeed = request.seed && request.seed > 0 ? request.seed : Math.floor(Math.random() * 2147483000)
      let firstTask!: StudioTask
      for (let i = 0; i < batchCount; i++) {
        const subReq: GenerationRequest = { ...request, seed: baseSeed + i, batchCount: 1 }
        const id = `task-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
        const task: StudioTask = {
          id,
          createdAt: new Date().toISOString(),
          status: 'queued',
          progress: 0,
          stage: `排队等待显卡（第 ${i + 1}/${batchCount} 张）...`,
          request: subReq,
          hardwareProfileId: profile.id,
          logs: [`[队列] 已提交 ${request.engine.toUpperCase()} · ${request.mode}（连抽第 ${i + 1}/${batchCount} 张 · seed=${baseSeed + i}）`]
        }
        if (i === 0) firstTask = task
        this.tasks.unshift(task)
        this.pendingIds.push(id)
        this.emit('task', task)
      }
      void this.pump()
      return firstTask
    }

    const id = `task-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
    const task: StudioTask = {
      id,
      createdAt: new Date().toISOString(),
      status: 'queued',
      progress: 0,
      stage: '排队等待显卡...',
      request: { ...request, batchCount },
      hardwareProfileId: profile.id,
      logs: [
        `[队列] 已提交 ${request.engine.toUpperCase()} · ${request.mode}${batchCount > 1 ? ` · 单次连续 ${batchCount} 张` : ''}（档位：${profile.name}）`
      ]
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
    task.progress = 5
    task.stage = task.request.dryRun ? '正在执行参数预检...' : '正在准备环境与显存...'
    task.startedAt = new Date().toISOString()

    const profile = loadActiveHardwareProfile()
    const tempDir = path.join(DERIVED_ROOT, `tmp-${task.id}`)

    try {
      // Unload resident daemon when switching to a different engine so 8 GB VRAM is completely freed
      const residentState = residentManager.getStatus()
      if (residentState.activeEngine && residentState.activeEngine !== task.request.engine) {
        task.logs.push(`[调度] 检测到 ${residentState.activeEngine.toUpperCase()} 常驻进程，正在自动卸载以释放显存给 ${task.request.engine.toUpperCase()}...`)
        this.emit('task', task)
        await residentManager.unloadAll(`切换至 ${task.request.engine}`)
        await new Promise((r) => setTimeout(r, 800))
      } else if (this.lastEngine && this.lastEngine !== task.request.engine) {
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

      const { id: versionId, dir: outputDir, root: outputRoot } = task.request.dryRun
        ? { id: `dry-${task.id}`, dir: tempDir, root: tempDir }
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
          const inferred = inferProgressFromLine(line, task.progress)
          if (inferred.progress !== undefined) task.progress = inferred.progress
          if (inferred.stage) task.stage = inferred.stage
          this.emit('task', task)
        }
      })

      this.lastEngine = task.request.engine
      task.commandPreview = result.commandPreview

      if (result.dryRunOnly) {
        task.dryRunOutput = result.stdoutSummary
        task.progress = 100
        task.stage = '预检通过'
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
          relativePath: path.relative(outputRoot, result.outputPath).replace(/\\/g, '/'),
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
        const extraVersions: ArtworkVersion[] = []
        if (result.extraOutputPaths && result.extraOutputPaths.length > 0) {
          for (let i = 0; i < result.extraOutputPaths.length; i++) {
            const extraPath = result.extraOutputPaths[i]
            if (!fs.existsSync(extraPath)) continue
            const extraStat = fs.statSync(extraPath)
            const extraAlloc = allocateVersionDir()
            const destPath = path.join(extraAlloc.dir, path.basename(extraPath))
            fs.renameSync(extraPath, destPath)
            const extraVer: ArtworkVersion = {
              id: extraAlloc.id,
              createdAt: new Date().toISOString(),
              engine: task.request.engine,
              mode: task.request.mode,
              mediaType: result.mediaType,
              filename: path.basename(destPath),
              relativePath: path.relative(extraAlloc.root, destPath).replace(/\\/g, '/'),
              fullPath: destPath,
              sizeBytes: extraStat.size,
              durationMs: Date.now() - startedMs,
              prompt: task.request.prompt,
              params: { ...task.request, batchCount: 1 },
              sourceVersionId: task.request.sourceVersionId,
              engineCommand: result.commandPreview
            }
            saveArtworkMeta(extraVer)
            extraVersions.push(extraVer)
            this.emit('gallery-changed', extraVer)
          }
          task.extraVersions = extraVersions
        }
        task.progress = 100
        task.stage = '生成完成'
        const totalSaved = 1 + extraVersions.length
        task.logs.push(
          totalSaved > 1
            ? `[交付] 连续生成 ${totalSaved} 张作品已全部入库（主版本 ${version.id}）。`
            : `[交付] 已保存作品版本 ${version.id}（${(stat.size / 1024 / 1024).toFixed(2)} MB）。`
        )
        this.emit('gallery-changed', version)
      }

      task.status = 'completed'
      task.finishedAt = new Date().toISOString()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      task.status = this.activeAbort.signal.aborted ? 'cancelled' : 'failed'
      task.stage = task.status === 'cancelled' ? '已取消' : '生成失败'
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
