import crypto from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, DERIVED_ROOT, type EngineId } from '../config.js'
import { getHardwareProfile, loadActiveHardwareProfile, type HardwareProfile } from '../rules/hardware.js'
import { profileRequest } from '../rules/model-profiles.js'
import { assertInsideRoot, renderPrompt, validateGenerationRequest, type GenerationRequest } from '../rules/validator.js'
import { isMediaTool, kreaIdentityEdit } from '../rules/media-modes.js'
import { krea2Adapter, kreaResidentConfig } from './engines/krea2.js'
import { checkVideo, mediaSource } from './engines/media.js'
import { canReuseMoss, canStartMossResident, mossAdapter } from './engines/moss.js'
import { telaAdapter } from './engines/tela.js'
import type { EngineAdapter, EngineDoctorResult, EngineRunContext } from './engines/types.js'
import { residentManager } from './resident.js'
import { preparePortraitReference, requirePortraitModels } from './portrait.js'
import { currentTurnaround, runTurnaroundSheet } from './turnaround.js'
import { runCutout } from './portrait-request.js'
import { prepareInputs } from './reference-inputs.js'
import { assessImage, compareCharacter, requireReview } from './review.js'
import { planMemory, sampleSystemResources, withMemoryTier, type MemoryDecision } from './resources.js'
import { trainingManager } from './trainer.js'
import { allocateVersionDir, artworkParams, getActiveOutputRoot, getArtworkVersion, saveArtworkMeta, type ArtworkVersion } from './versions.js'

export type TaskStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unavailable'

export interface StudioTask {
  id: string
  createdAt: string
  startedAt?: string
  finishedAt?: string
  status: TaskStatus
  step: 'generate' | 'cutout' | 'review' | 'refine' | 'verify' | 'save'
  memoryDecision?: MemoryDecision
  interrupted?: boolean
  attempts: number
  progress: number
  stage: string
  request: GenerationRequest
  hardwareProfileId: string
  ramTierGb?: number | null
  ramGb?: number
  logs: string[]
  error?: string
  version?: ArtworkVersion
  extraVersions?: ArtworkVersion[]
  dryRunOutput?: string
  commandPreview?: string
}

function hasPortraitMask(version: ArtworkVersion) {
  if (!version.portrait) return true
  const mask = path.join(path.dirname(version.fullPath), 'mask.png')
  const file = fs.lstatSync(assertInsideRoot(mask, getActiveOutputRoot(), '透明蒙版'), { throwIfNoEntry: false })
  return file?.isFile() && file.size > 0
}

function hardwareSnapshot(profile: HardwareProfile) {
  return { hardwareProfileId: profile.id, ramTierGb: profile.ramTierGb, ramGb: profile.ramGb }
}

function taskHardware(task: StudioTask) {
  const profile = getHardwareProfile(task.hardwareProfileId, task.ramTierGb)
  // 自动档保留提交时识别的内存。旧任务没有快照，按本机自动档恢复。
  return task.ramTierGb == null && task.ramGb && Number.isSafeInteger(task.ramGb) && task.ramGb > 0
    ? { ...profile, ramGb: task.ramGb } : profile
}

function inferProgressFromLine(line: string, mode: GenerationRequest['mode']): { progress?: number; stage?: string } {
  if (mode === 'krea2-upscale') {
    const tile = /\|\s*(\d+)\/(\d+)\s*-/.exec(line)
    if (tile && Number(tile[2]) > 0) {
      const fraction = Number(tile[1]) / Number(tile[2])
      return {
        progress: Math.min(95, Math.round(fraction * 95)),
        stage: fraction === 1 ? '正在保存 4× 图片...' : `正在分块放大 (${tile[1]}/${tile[2]})`
      }
    }
  }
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
    return { progress: pct }
  }
  if (lower.includes('text') && (lower.includes('encod') || lower.includes('load'))) {
    return { progress: 18, stage: '正在编码提示词...' }
  }
  if (lower.includes('vae') && (lower.includes('decod') || lower.includes('load'))) {
    return { progress: 92, stage: '正在 VAE 解码输出...' }
  }
  if (lower.includes('checkpoint') || lower.includes('dit') || lower.includes('loading')) {
    return { progress: 12, stage: '正在加载模型权重...' }
  }
  if (lower.includes('ffmpeg') || lower.includes('mux') || lower.includes('saving') || lower.includes('wrote')) {
    return { progress: 96, stage: '正在封装成品文件...' }
  }
  return {}
}

const ADAPTERS: Record<EngineId, EngineAdapter> = {
  tela: telaAdapter,
  krea2: krea2Adapter,
  moss: mossAdapter
}

// The two stages share a queue slot, never model filenames, LoRAs or a GPU process.
function refineRequest(request: GenerationRequest, source?: ArtworkVersion): GenerationRequest {
  const auto = request.aiReview === 'repair'
  const ghost = auto && source?.review?.defect === '重影'
  const prompt = ghost ? request.prompt + '\n画面干净，人物轮廓完整，主体与背景分离，色彩和光照自然。'
    : auto ? [request.prompt, '保留构图、画风和人物身份，仅修正以下问题。', source?.review?.repair].join('\n') : request.refinePrompt!
  return {
    engine: 'moss', mode: source ? 'moss-img2img' : 'moss-txt2img', prompt,
    width: source?.params.width ?? request.width, height: source?.params.height ?? request.height,
    negativePrompt: ghost ? [request.negativePrompt, '重影，双重曝光，半透明，多余人物，多张脸，重复的五官，ghosting, double exposure, duplicated characters, collage'].filter(Boolean).join(', ') : undefined,
    steps: 20, cfg: 4, denoise: ghost ? 0.86 : auto ? 0.52 : 0.32, seed: source?.params.seed ?? request.seed,
    canvasPath: source?.fullPath, sourceVersionId: source?.id, dryRun: request.dryRun
  }
}

function candidates(task: StudioTask) {
  return task.version ? [task.version, ...(task.extraVersions ?? [])] : []
}

const historyDir = path.join(DATA_ROOT, 'tasks')
const taskFile = (id: string) => path.join(historyDir, id + '.json')

export class SingleGpuQueue extends EventEmitter {
  private tasks: StudioTask[] = []
  // 引擎成功后才能有待核验的文件。核验及入库完成前不把它们交给调用方。
  private pending = new Map<string, ArtworkVersion[]>()
  private pendingIds: string[] = []
  private activeId: string | null = null
  private lastEngine: EngineId | null = null
  private lastProfile?: EngineRunContext['profile']
  private activeAbort: AbortController | null = null

  constructor(private readonly sample = sampleSystemResources, private readonly assess = assessImage) {
    super()
    if (!fs.existsSync(historyDir)) return
    assertInsideRoot(historyDir, DATA_ROOT)
    for (const file of fs.readdirSync(historyDir)) {
      if (!/^task-[a-z0-9]+-[a-f0-9]+\.json$/.test(file)) continue
      try {
        const record = assertInsideRoot(path.join(historyDir, file), DATA_ROOT)
        const { task, pending } = JSON.parse(fs.readFileSync(record, 'utf8')) as { task: StudioTask; pending?: ArtworkVersion[] }
        if (!task || task.id + '.json' !== file || !Array.isArray(task.logs) || typeof task.createdAt !== 'string' ||
            !task.request || !Number.isSafeInteger(task.attempts) ||
            !['queued', 'running', 'completed', 'failed', 'cancelled'].includes(task.status) ||
            !['generate', 'cutout', 'review', 'refine', 'verify', 'save'].includes(task.step)) throw new Error()
        if (pending?.length) this.pending.set(task.id, pending)
        if (task.status === 'queued' || task.status === 'running') {
          task.status = 'failed'
          task.interrupted = true
          task.stage = '已中断'
          task.error = '服务重启，任务已中断。请核实原任务后手动重试。'
          task.finishedAt = new Date().toISOString()
          if (task.step === 'save' && !pending && task.request.aiReview && task.version?.review?.selected) {
            task.status = 'completed'
            task.progress = 100
            task.stage = 'AI 审图完成'
            delete task.error
            delete task.interrupted
          } else if (pending?.length && pending.every((v) => this.saved(v, task.id))) {
            this.attachVersions(task, pending)
            if (task.step === 'save') {
              task.status = 'completed'
              task.progress = 100
              task.stage = '已核实入库'
              delete task.error
              delete task.interrupted
            }
          }
        }
        if (task.status === 'completed' && !task.request.dryRun && !this.resultsIntact(task)) {
          task.status = 'unavailable'
          task.stage = '作品待核实'
          task.error = '任务曾完成，但未在当前作品库核实成品。请确认输出目录与原文件。'
          delete task.version
          delete task.extraVersions
        }
        this.tasks.push(task)
      } catch {
        console.warn(`[艺术工坊] 任务记录无法读取，已保留原文件 ${file}`)
      }
    }
    this.tasks.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }

  private persist(task: StudioTask) {
    fs.mkdirSync(historyDir, { recursive: true })
    assertInsideRoot(historyDir, DATA_ROOT)
    const file = taskFile(task.id)
    const temp = assertInsideRoot(file + '.tmp', DATA_ROOT)
    const record = { task: { ...task, logs: task.logs.slice(-20) }, pending: this.pending.get(task.id) }
    fs.writeFileSync(temp, JSON.stringify(record), { flush: true })
    fs.renameSync(temp, file)
  }

  private saved(version: ArtworkVersion, taskId: string) {
    const found = getArtworkVersion(version.id)
    return found?.taskId === taskId && found.fullPath === version.fullPath &&
      fs.statSync(found.fullPath, { throwIfNoEntry: false })?.size === version.sizeBytes && hasPortraitMask(version)
  }

  private resultsIntact(task: StudioTask) {
    if (!task.version) return false
    if (!task.request.aiReview) return this.saved(task.version, task.id)
    const all = candidates(task)
    if (all.length < (task.request.batchCount ?? 1) || !task.version.review?.selected) return false
    try {
      return all.every(v => v.review && v.sha256 && this.checkedSource(task, v))
    } catch {
      return false
    }
  }

  private attachVersions(task: StudioTask, versions: ArtworkVersion[]) {
    if (task.request.aiReview) {
      const all = [...candidates(task), ...versions]
      task.version = all[0]
      task.extraVersions = all.slice(1)
      task.step = all.length < (task.request.batchCount ?? 1) ? 'generate' : 'review'
      this.pending.delete(task.id)
      return
    }
    const prior = task.version
    task.version = versions[0]
    task.extraVersions = prior ? [prior] : versions.slice(1)
    task.step = !prior && task.request.cutout && !task.version.portrait ? 'cutout'
      : task.request.refinePrompt && !prior ? 'refine' : 'save'
    this.pending.delete(task.id)
  }

  private forget(id: string) {
    const file = assertInsideRoot(taskFile(id), DATA_ROOT)
    if (fs.existsSync(file)) fs.unlinkSync(file)
    this.pending.delete(id)
  }

  turnaround(characterId: string) {
    return currentTurnaround(this.tasks, characterId)
  }

  list(): StudioTask[] {
    return this.tasks.filter((t, index) => index < 30 || t.status === 'running' || t.status === 'queued')
  }

  remove(id: string): boolean {
    const idx = this.tasks.findIndex((t) => t.id === id)
    if (idx < 0) return false
    const task = this.tasks[idx]
    if (task.status === 'queued' || task.status === 'running') {
      return false
    }
    this.forget(task.id)
    this.tasks.splice(idx, 1)
    this.emit('tasks-sync', this.list())
    return true
  }

  clearFinished(): number {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => {
      if (t.status === 'queued' || t.status === 'running') return true
      this.forget(t.id)
      return false
    })
    const removed = before - this.tasks.length
    if (removed > 0) {
      this.emit('tasks-sync', this.list())
    }
    return removed
  }

  removeByVersionId(versionId: string): void {
    const before = this.tasks.length
    this.tasks = this.tasks.filter((t) => {
      if (t.version?.id !== versionId || t.status === 'running' || t.status === 'queued') return true
      this.forget(t.id)
      return false
    })
    if (this.tasks.length !== before) {
      this.emit('tasks-sync', this.list())
    }
  }

  get(id: string): StudioTask | undefined {
    return this.tasks.find((t) => t.id === id)
  }

  retry(id: string): StudioTask {
    const task = this.get(id)
    if (!task) throw new Error('未找到原任务。')
    if (task.status === 'running' || task.status === 'queued') return task
    if (task.status !== 'failed') throw new Error('只能重试失败或中断的任务。')
    const tag = task.request.turnaround
    if (tag) {
      const group = this.turnaround(task.request.characterId!)
      const selected = tag.view === 'sheet' ? group?.sheet : group?.views[tag.view]
      if (selected?.id !== task.id) throw new Error('三视图已重做，请在当前组中重试。')
    }
    if (trainingManager.isRunning() && !task.request.dryRun) throw new Error('请等待训练完成后重试。')
    const profile = taskHardware(task)
    const request = task.step === 'refine' ? profileRequest(refineRequest(task.request, task.version), profile) : task.request
    if ((task.step === 'refine' || task.step === 'cutout') && !task.request.dryRun) this.checkOriginal(task)
    if ((task.step === 'verify' || task.step === 'save') && !this.pending.has(id)) {
      throw new Error('未找到待核实的结果，请先检查作品库。')
    }
    validateGenerationRequest(request, profile)
    const retry: StudioTask = { ...task, ...hardwareSnapshot(profile), request: task.step === 'generate' ? prepareInputs(request) : task.request,
      attempts: task.attempts + 1, status: 'queued', interrupted: false,
      stage: '等待重试', error: undefined, progress: 0, startedAt: undefined, finishedAt: undefined,
      logs: [...task.logs.slice(-20), '[重试] 沿用原任务，保留已完成的作品。'] }
    this.persist(retry)
    this.tasks.splice(this.tasks.indexOf(task), 1)
    this.tasks.unshift(retry)
    this.pendingIds.push(id)
    this.emit('task', retry)
    void this.pump()
    return retry
  }

  private checkOriginal(task: StudioTask) {
    if (!task.version) throw new Error('原稿缺失，请核实作品版本。')
    return this.checkedSource(task, task.version)
  }

  private checkedSource(task: StudioTask, version: ArtworkVersion) {
    if (!this.saved(version, task.id)) throw new Error('原稿缺失或已更改，请核实作品版本。')
    const file = mediaSource(version.fullPath, version.id)
    if (version.sha256 && crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== version.sha256) {
      throw new Error('原稿内容已更改，请核实作品版本。')
    }
    return file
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
    request = profileRequest(request, profile)
    validateGenerationRequest(request, profile)
    if (request.aiReview) requireReview(request.aiReview === 'repair' ? profile : undefined)
    request = prepareInputs(request)

    const single = isMediaTool(request.mode) || request.mode === 'tela-video-edit' || request.mode === 'tela-video'
    const seeded = !isMediaTool(request.mode) || request.mode === 'tela-seedvr2'
    request = { ...request, seed: seeded ? (request.seed && request.seed > 0 ? request.seed : crypto.randomInt(1, 2147483640)) : undefined }
    const batchCount = single ? 1 : Math.max(1, Math.min(8, Math.round(request.batchCount || 1)))
    const canMultiEnqueue = batchCount > 1 && !request.dryRun && !request.aiReview &&
      (request.engine !== 'krea2' || Boolean(request.controlType) || kreaIdentityEdit(request))

    if (canMultiEnqueue) {
      const baseSeed = request.seed!
      let firstTask!: StudioTask
      for (let i = 0; i < batchCount; i++) {
        const subReq: GenerationRequest = { ...request, seed: baseSeed + i, batchCount: 1 }
        const id = `task-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`
        const task: StudioTask = {
          id,
          createdAt: new Date().toISOString(),
          status: 'queued',
          attempts: 1, step: 'generate',
          progress: 0,
          stage: `排队等待显卡（第 ${i + 1}/${batchCount} 张）...`,
          request: subReq,
          ...hardwareSnapshot(profile),
          logs: [`[队列] 已提交 ${request.engine.toUpperCase()} · ${request.mode}（连抽第 ${i + 1}/${batchCount} 张 · seed=${baseSeed + i}）`]
        }
        if (i === 0) firstTask = task
        this.persist(task)
        this.tasks.unshift(task)
        this.pendingIds.push(id)
        this.emit('task', task)
      }
      void this.pump()
      return firstTask
    }

    const id = `task-${Date.now().toString(36)}-${crypto.randomBytes(6).toString('hex')}`
    const task: StudioTask = {
      id,
      createdAt: new Date().toISOString(),
      status: 'queued',
      attempts: 1, step: 'generate',
      progress: 0,
      stage: request.mode === 'krea2-sheet' ? '等待三视图排版' : request.mode === 'krea2-cutout' ? '等待立绘处理' : '排队等待显卡...',
      request: { ...request, prompt: request.prompt ?? '', batchCount },
      ...hardwareSnapshot(profile),
      logs: [
        `[队列] 已提交 ${request.engine.toUpperCase()} · ${request.mode}${batchCount > 1 ? ` · 单次连续 ${batchCount} 张` : ''}（${profile.name} · ${profile.ramGb} GB 内存）`
      ]
    }
    this.persist(task)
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
      this.persist(task)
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

  private async saveResults(task: StudioTask, ctx: EngineRunContext, versions: ArtworkVersion[]) {
    const root = getActiveOutputRoot()
    for (const version of versions) {
      const file = assertInsideRoot(version.fullPath, root, '待入库作品')
      if (version.taskId !== task.id || !/^art-\d{14}-[0-9a-f]{6}$/.test(version.id) ||
          path.dirname(file) !== path.join(root, version.id) || path.basename(file) !== version.filename) {
        throw new Error('待入库作品与任务不匹配，请核实原输出目录。')
      }
      if (!hasPortraitMask(version)) throw new Error('透明蒙版缺失，请核实作品目录。')
      if (this.saved(version, task.id)) continue
      if (getArtworkVersion(version.id)) throw new Error('同名作品已存在，请核实原版本。')
      if (version !== versions[0] && !fs.existsSync(file)) {
        const batchFile = path.join(path.dirname(versions[0].fullPath), version.filename)
        fs.renameSync(assertInsideRoot(batchFile, root), file)
      }
      const stat = fs.statSync(file)
      if (!stat.isFile() || !stat.size || stat.size !== version.sizeBytes) throw new Error('待入库文件缺失或已更改。')
      if (version.mediaType === 'video') {
        version.output = await checkVideo(ctx, file)
        if (version.params.editStartFrame === undefined && !version.params.shots) {
          if (!version.params.frames) version.params.frames = version.output.frames
          Object.assign(version.params, { fps: version.output.fps, width: version.output.width, height: version.output.height })
        }
        task.step = 'save'
      }
      ctx.signal.throwIfAborted()
      saveArtworkMeta(version)
    }
    this.attachVersions(task, versions)
    if (task.request.aiReview) {
      task.logs.push('[审图] 已保留作品 ' + versions.map(v => v.id).join('、'))
      this.persist(task)
      return
    }
    if (task.step === 'cutout') {
      task.stage = '已保留原稿，正在提取透明立绘'
      task.progress = 92
      task.logs.push('[立绘] 已保留原稿 ' + task.version!.id)
      this.persist(task)
      this.emit('task', task)
    }
    if (task.step === 'refine') {
      task.stage = 'Krea2 原稿已保存，等待 MOSS 精修'
      task.progress = 50
      task.logs.push('[精修] 已保留 Krea2 原稿 ' + task.version!.id)
      this.persist(task)
    }
    for (const version of versions) this.emit('gallery-changed', version)
  }

  private async reviewCandidates(task: StudioTask, signal: AbortSignal) {
    const all = candidates(task)
    const count = task.request.batchCount ?? 1
    const repaired = all.length > count
    if (all.length < count || all.length > count + 1) throw new Error('审图候选数量不符，请核实原稿。')
    requireReview()
    for (const [i, version] of all.entries()) {
      signal.throwIfAborted()
      const file = this.checkedSource(task, version)
      if (version.review) continue
      task.stage = i === count ? 'AI 正在复审修复版' : `AI 正在审图（${i + 1}/${count}）`
      task.progress = i === count ? 95 : 60 + Math.round(i / count * 20)
      this.emit('task', task)
      let result = await this.assess(file, task.request.prompt, signal)
      if (i === count && !result.repair && task.version?.review?.defect === '重影') {
        signal.throwIfAborted()
        task.stage = 'AI 正在放大检查修复版的残影'
        this.emit('task', task)
        const close = await this.assess(file, task.request.prompt, signal, true)
        if (close.repair || close.score < result.score) result = close
      }
      result = await compareCharacter(file, task.request, result, signal)
      signal.throwIfAborted()
      this.checkedSource(task, version)
      version.review = { ...result, index: i + 1, count, selected: false,
        repairedFrom: i === count ? version.sourceVersionId : undefined }
      saveArtworkMeta(version)
      task.logs.push('[审图] ' + version.id + ' · ' + result.score + ' 分 · ' + result.reason)
      this.persist(task)
    }
    // 同分时优先无需修复的版本，其次保留原来的顺序。修复版也必须参加评分。
    const [best, ...others] = all.sort((a, b) => b.review!.score - a.review!.score ||
      Number(!!a.review!.repair) - Number(!!b.review!.repair))
    for (const version of all) {
      this.checkedSource(task, version)
      version.review!.selected = version === best
      saveArtworkMeta(version)
    }
    task.version = best
    task.extraVersions = others
    const repair = !repaired && task.request.aiReview === 'repair' && best.review!.repair
    task.step = repair ? 'refine' : 'save'
    task.stage = repair ? 'AI 已选定原稿，等待 MOSS 修复' : 'AI 审图完成'
    task.logs.push('[审图] 推荐 ' + best.id + (repair ? '，修复建议 ' + repair : ''))
    if (repair) this.persist(task)
  }

  private async runStep(task: StudioTask, signal: AbortSignal, tempDir: string) {
    const selected = taskHardware(task)
    if (task.step === 'review') return this.reviewCandidates(task, signal)
    const refine = task.step === 'refine'
    if (refine && !task.request.dryRun) this.checkOriginal(task)
    let request = refine ? profileRequest(refineRequest(task.request, task.version), selected) : task.request
    if (task.step === 'cutout') {
      request = {
        engine: 'krea2', mode: 'krea2-cutout', canvasPath: this.checkOriginal(task), sourceVersionId: task.version!.id,
        prompt: request.prompt, characterId: request.characterId, characterName: request.characterName,
        cutout: request.cutout, turnaround: request.turnaround
      }
    }
    const cutout = request.mode === 'krea2-cutout'
    const sheet = request.mode === 'krea2-sheet'
    const portraitTool = cutout || sheet
    const profile = request.memoryTierGb ? withMemoryTier(selected, getHardwareProfile('vram-' + request.memoryTierGb + 'g', selected.ramTierGb)) : selected
    const reviewing = !!task.request.aiReview && !task.request.dryRun
    const count = task.request.batchCount ?? 1
    const generated = reviewing ? candidates(task).length : 0
    if (reviewing && !refine && task.step === 'generate') {
      // 每张入库后再画下一张。取消或中断后可从缺的那张继续，显存也逐张重新判断。
      request = { ...request, batchCount: 1, seed: request.seed! + generated }
      task.stage = `正在生成候选图（${generated + 1}/${count}）`
      this.emit('task', task)
    }
    const ctx: EngineRunContext = {
      taskId: task.id, request, profile, outputDir: tempDir, tempDir, signal,
      onLog: (line) => {
        task.logs.push(line)
        if (task.logs.length > 300) task.logs.shift()
        if (request.cutout && !request.dryRun && (request.mode === 'krea2-ref' || request.mode === 'moss-ref-edit')) {
          // MOSS 的启动配置也有 “VAE: untiled decode”，DGL 加载权重时也有百分比。只认实际采样行。
          const krea = request.mode === 'krea2-ref'
          const step = krea ? /\|\s*(\d+)\/(\d+)\s*-\s*[\d.]+\s*(?:s\/it|it\/s)/.exec(line)
            : /^\s*step\s+(\d+)\/(\d+)\b/i.exec(line)
          if (!step || Number(step[2]) !== request.steps || Number(step[1]) > request.steps) return
          const n = Number(step[1])
          task.progress = Math.max(task.progress, 20 + Math.round(68 * n / request.steps))
          task.stage = (krea ? 'Krea2' : 'MOSS') + (n === request.steps ? ' 正在解码原稿' : ' 正在重绘立绘（' + n + '/' + request.steps + '）')
          this.emit('task', task)
          return
        }
        const inferred = inferProgressFromLine(line, request.mode)
        if (inferred.progress !== undefined) {
          const progress = reviewing
            ? Math.round(refine ? 80 + inferred.progress * 0.14 : (generated * 100 + inferred.progress) * 0.6 / count)
            : task.request.refinePrompt ? Math.round(inferred.progress / 2) + (refine ? 50 : 0) : inferred.progress
          task.progress = Math.max(task.progress, progress)
        }
        if (inferred.stage) task.stage = !reviewing ? inferred.stage :
          (refine ? 'MOSS 修复 · ' : `候选 ${generated + 1}/${count} · `) + inferred.stage
        this.emit('task', task)
      }
    }
    const pending = this.pending.get(task.id)
    if (pending) {
      await this.saveResults(task, ctx, pending)
      return
    }
    validateGenerationRequest(request, selected)
    if (request.cutout && !cutout) await requirePortraitModels(request.cutout, signal)
    const resident = residentManager.getStatus().activeEngine
    const last = this.lastProfile
    const sameHardware = last && last.id === profile.id && last.ramGb === profile.ramGb && last.ramTierGb === profile.ramTierGb &&
      (request.autoMemory || last.vramGb === profile.vramGb)
    const previous = request.autoMemory && resident === request.engine && sameHardware ? last : profile
    const krea = kreaResidentConfig(request, previous)
    const reusable = !!sameHardware && (resident === 'moss' ? canReuseMoss(request, previous) :
      resident === 'krea2' ? !!krea && residentManager.canReuseKrea2(krea) : resident === request.engine && !request.textEncoderFile)
    if (!portraitTool && !request.dryRun && resident && (resident !== request.engine || request.accelerate8Gb || isMediaTool(request.mode) ||
        request.mode === 'tela-video-edit' || request.mode === 'tela-video' || request.refPaths?.length || !reusable)) {
      ctx.onLog(`[调度] 正在释放 ${resident} 常驻模型的显存…`)
      await residentManager.unloadAll('切换至 ' + request.engine)
      await new Promise((r) => setTimeout(r, 800))
    } else if (!portraitTool && this.lastEngine && this.lastEngine !== request.engine) {
      ctx.onLog(`[调度] 切换至 ${request.engine}，等待显存释放…`)
      await new Promise((r) => setTimeout(r, 1200))
    }
    signal.throwIfAborted()
    const resources = await this.sample()
    const warm = reusable && residentManager.getStatus().activeEngine === request.engine
    const { request: actual, profile: appliedProfile, warning, decision } =
      planMemory(resources, warm ? previous : profile, request, warm, !!krea || canStartMossResident(request, profile))
    request = ctx.request = actual
    ctx.profile = appliedProfile
    if (decision) {
      task.memoryDecision = decision
      ctx.onLog('[动态显存] ' + decision.reason)
    }
    if (warning) ctx.onLog('[预检] ' + warning)
    signal.throwIfAborted()
    const engineInput = { ...request, prompt: renderPrompt(request) }
    if (request.characterId && !portraitTool) {
      const reference = path.join(tempDir, 'portrait-reference.png')
      await preparePortraitReference(request.refPaths![0], reference, signal)
      engineInput.refPaths = [reference]
      if (!request.dryRun) {
        task.progress = 15
        task.stage = (request.engine === 'krea2' ? 'Krea2' : 'MOSS') + ' 正在加载权重与编码参考图'
        this.emit('task', task)
      }
      ctx.onLog('[立绘] 已按角色原图等比制作单人全身参考，四周留白。')
    }
    if (portraitTool) {
      task.stage = sheet ? '正在对齐三张立绘并排版' : request.dryRun ? '正在检查立绘素材' : '正在提取透明立绘与蒙版'
      this.emit('task', task)
    }
    const output = request.dryRun ? undefined : allocateVersionDir()
    if (output) ctx.outputDir = output.dir
    const started = Date.now()
    const result = sheet ? await runTurnaroundSheet(ctx) : cutout ? await runCutout(ctx)
      : await ADAPTERS[request.engine].run({ ...ctx, request: engineInput })
    if (!portraitTool && !request.dryRun) {
      this.lastEngine = request.engine
      this.lastProfile = appliedProfile
    }
    task.commandPreview = [(refine || task.step === 'cutout') && task.commandPreview, result.commandPreview].filter(Boolean).join('\n')
    if (request.dryRun) {
      if (!result.dryRunOnly) throw new Error('预检返回了异常结果。')
      task.dryRunOutput = [refine && task.dryRunOutput, result.stdoutSummary].filter(Boolean).join('\n')
      if (!refine && request.refinePrompt) {
        task.step = 'refine'
        this.persist(task)
      } else {
        task.step = 'save'
      }
      return
    }
    if (!output || result.dryRunOnly) throw new Error('引擎未返回作品。')
    const versions = [result.outputPath, ...(result.extraOutputPaths || [])].map((file, i): ArtworkVersion => {
      const dest = i ? allocateVersionDir() : output
      const filename = path.basename(file)
      const fullPath = path.join(dest.dir, filename)
      return {
        id: dest.id, taskId: task.id, createdAt: new Date().toISOString(), engine: request.engine, mode: request.mode,
        mediaType: result.mediaType, filename, relativePath: path.relative(dest.root, fullPath).replace(/\\/g, '/'),
        fullPath, sizeBytes: fs.statSync(assertInsideRoot(file, output.dir)).size, durationMs: Date.now() - started,
        sha256: request.refinePrompt || reviewing || request.turnaround || (request.cutout && !cutout) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : undefined,
        prompt: request.prompt, ...artworkParams(request, result, i), sourceVersionId: request.sourceVersionId,
        ...hardwareSnapshot(selected), memoryDecision: decision, engineCommand: result.commandPreview
      }
    })
    this.pending.set(task.id, versions)
    task.step = result.mediaType === 'video' ? 'verify' : 'save'
    this.persist(task)
    await this.saveResults(task, ctx, versions)
  }

  private async pump() {
    if (this.activeId || this.pendingIds.length === 0) return
    const task = this.get(this.pendingIds.shift()!)
    if (!task || task.status !== 'queued') {
      void this.pump()
      return
    }
    this.activeId = task.id
    this.activeAbort = new AbortController()
    task.status = 'running'
    task.progress = 5
    task.stage = task.request.dryRun ? '正在执行参数预检…' : '正在核实任务与资源…'
    task.startedAt = new Date().toISOString()
    const tempDir = path.join(DERIVED_ROOT, `tmp-${task.id}-${task.attempts}`)
    try {
      this.persist(task)
      this.emit('task', task)
      do {
        this.activeAbort.signal.throwIfAborted()
        await this.runStep(task, this.activeAbort.signal, tempDir)
      } while (task.step === 'cutout' || task.step === 'refine' || task.step === 'review' || task.step === 'generate')
      task.progress = 100
      task.status = 'completed'
      task.stage = task.request.dryRun ? '预检通过' : task.request.aiReview ? 'AI 审图完成' : '生成完成'
      task.logs.push(task.version ? `[交付] 已保存作品版本 ${task.version.id}。` : '[预检] 参数与模型检查完成（未实际生成文件）。')
    } catch (err) {
      task.status = this.activeAbort.signal.aborted ? 'cancelled' : 'failed'
      task.stage = task.status === 'cancelled' ? '已取消' : '任务失败'
      task.error = err instanceof Error ? err.message : String(err)
      task.logs.push('[结束] ' + task.error)
    } finally {
      task.finishedAt = new Date().toISOString()
      try {
        this.persist(task)
      } catch (err) {
        task.logs.push('[记录] 无法写入任务状态，请检查磁盘。')
        console.error('[艺术工坊] 任务记录未写入', task.id, err)
      }
      try {
        if (fs.existsSync(tempDir)) fs.rmSync(assertInsideRoot(tempDir, DERIVED_ROOT), { recursive: true })
      } catch (err) {
        task.logs.push('[暂存] ' + String(err))
      }
      this.activeId = null
      this.activeAbort = null
      if (task.request.aiReview) {
        for (const version of candidates(task).reverse()) this.emit('gallery-changed', version)
      }
      this.emit('task', task)
      void this.pump()
    }
  }
}

export const taskQueue = new SingleGpuQueue()
