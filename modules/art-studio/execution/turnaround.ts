import { createHash, randomInt, randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { CUTOUT_METHODS } from '../rules/media-modes.js'
import { TURN_LABELS, TURN_VIEWS, type TurnaroundRequest, type TurnaroundSet, type TurnView } from '../rules/turnaround.js'
import { assertInsideRoot, ValidationError, type GenerationRequest } from '../rules/validator.js'
import { assertPublicArtwork } from './albums.js'
import { getCharacter, planCharacter } from './characters.js'
import { mediaSource, pngSize, runMediaTool } from './engines/media.js'
import type { EngineRunContext, EngineRunResult } from './engines/types.js'
import type { SingleGpuQueue, StudioTask } from './queue.js'
import { getActiveOutputRoot, getArtworkVersion } from './versions.js'

type Group = TurnaroundSet<StudioTask>
const busy = (t?: StudioTask) => t?.status === 'queued' || t?.status === 'running'

// 从持久化任务恢复当前组。重试会把旧任务挪到队首，不能据此更换最新视角。
export function currentTurnaround(tasks: StudioTask[], characterId: string): Group | null {
  const ordered = tasks.filter(t => t.request.characterId === characterId && t.request.turnaround)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  if (!ordered.length) return null
  const { id, updatedAt } = ordered[0].request.turnaround!
  const group: Group = { id, characterId, characterName: ordered[0].request.characterName!, updatedAt, views: {} }
  for (const task of ordered) {
    const tag = task.request.turnaround!
    if (tag.id !== id || tag.updatedAt !== updatedAt) continue
    if (tag.view === 'sheet') group.sheet ??= task
    else if (TURN_VIEWS.includes(tag.view)) group.views[tag.view] ??= task
  }
  if (group.sheet && TURN_VIEWS.some((view, i) =>
    group.sheet!.request.turnaround!.inputs?.[i] !== group.views[view]?.version?.id)) delete group.sheet
  return group
}

// 预览只交付当前可见的成品，排版时会再次核对磁盘内容。
export function turnaroundPreview(group: Group | null) {
  if (!group) return null
  function preview(task?: StudioTask) {
    if (!task) return
    const { id, step, status, stage, progress, error, version } = task
    const state = { id, step, status, stage, progress, error, version: undefined }
    if (status !== 'completed') return state
    try {
      if (!version || !/^art-\d{14}-[a-f0-9]{6}$/.test(version.id)) throw new Error()
      assertPublicArtwork(version.id)
      const relativePath = version.id + '/output.png'
      if (version.fullPath !== path.join(getActiveOutputRoot(), relativePath)) throw new Error()
      return { ...state, version: { id: version.id, relativePath } }
    } catch {
      return { ...state, status: 'unavailable' as const, error: '作品当前不可访问，请核对相册和输出目录。' }
    }
  }
  const { front, side, back } = group.views
  return { ...group, views: { front: preview(front), side: preview(side), back: preview(back) }, sheet: preview(group.sheet) }
}

function checkedView(request: GenerationRequest, view: TurnView, id: string) {
  assertPublicArtwork(id)
  assertInsideRoot(path.join(getActiveOutputRoot(), id, 'meta.json'), getActiveOutputRoot(), '立绘记录')
  const version = getArtworkVersion(id)
  const tag = version?.params?.turnaround
  const file = path.join(getActiveOutputRoot(), id, 'output.png')
  if (!version?.portrait || version.id !== id || version.mode !== 'krea2-cutout' || !version.sha256 ||
      tag?.view !== view || tag.id !== request.turnaround!.id || tag.updatedAt !== request.turnaround!.updatedAt ||
      version.params.characterId !== request.characterId || version.fullPath !== file) {
    throw new ValidationError(TURN_LABELS[view] + '版本缺失或与当前角色不匹配，请重新选择。')
  }
  mediaSource(file, id)
  if (createHash('sha256').update(fs.readFileSync(file)).digest('hex') !== version.sha256) {
    throw new ValidationError(TURN_LABELS[view] + '图片已改变，请重做该视角再确认。')
  }
  return file
}

function sheetSources(request: GenerationRequest) {
  return TURN_VIEWS.map((view, i) => checkedView(request, view, request.turnaround!.inputs![i]))
}

export function submitTurnaround(queue: SingleGpuQueue, body: TurnaroundRequest): Group {
  if (!body || typeof body.characterId !== 'string') throw new ValidationError('请指定角色档案。')
  const { characterId } = body
  const profile = getCharacter(characterId)
  const current = queue.turnaround(characterId)
  if (body.action === 'start') {
    if (profile.updatedAt !== body.updatedAt) throw new ValidationError('角色档案已更新，请重新选择。')
    if (!CUTOUT_METHODS.includes(body.method)) throw new ValidationError('请选择有效的去背方式。')
    if (current && (busy(current.sheet) || Object.values(current.views).some(busy))) {
      throw new ValidationError('当前三视图还在制作中，请先等这一组完成或取消。')
    }
    const id = randomUUID()
    const seed = randomInt(1, 2147483640)
    const plans = TURN_VIEWS.map(view => ({
      ...planCharacter(characterId, '', view), seed, cutout: body.method,
      turnaround: { id, view, updatedAt: profile.updatedAt }
    }))
    for (const plan of plans) queue.submit(plan)
  } else {
    if (!current || body.groupId !== current.id) throw new ValidationError('三视图已更新，请重新打开本组。')
    if (busy(current.sheet)) throw new ValidationError('当前三视图正在排版，请稍候。')
    if (body.action === 'redo') {
      const task = TURN_VIEWS.includes(body.view) && current.views[body.view]
      if (!task || task.id !== body.taskId) throw new ValidationError('当前视角已更新，请重新选择。')
      if (busy(task)) throw new ValidationError('这个视角正在制作中。')
      // 复用当时的参考、权重与视角指令，只换本张种子。
      queue.submit({ ...task.request, seed: undefined })
    } else if (body.action === 'confirm') {
      const ids = body.versionIds
      if (!Array.isArray(ids) || ids.length !== TURN_VIEWS.length || TURN_VIEWS.some((view, i) => {
        const task = current.views[view]
        return task?.status !== 'completed' || !task.version?.portrait || task.version.id !== ids[i]
      })) throw new ValidationError('请核实当前组已完成的正面、侧面和背面，重做后需重新确认。')
      if (current.sheet?.status === 'completed') return current
      const request: GenerationRequest = {
        engine: 'krea2', mode: 'krea2-sheet', prompt: current.characterName + ' · 角色三视图',
        characterId, characterName: current.characterName,
        turnaround: { id: current.id, updatedAt: current.updatedAt, view: 'sheet', inputs: ids }
      }
      sheetSources(request)
      queue.submit(request)
    } else throw new ValidationError('未知的三视图操作。')
  }
  return queue.turnaround(characterId)!
}

export async function runTurnaroundSheet(ctx: EngineRunContext): Promise<EngineRunResult> {
  const files = sheetSources(ctx.request)
  const outputPath = assertInsideRoot(path.join(ctx.outputDir, 'output.png'), getActiveOutputRoot(), '三视图输出')
  const report = await runMediaTool(ctx, ['--sheet', ...files, '--output', outputPath], 'portrait.py')
  const info = JSON.parse(report)
  const imageSize = pngSize(assertInsideRoot(outputPath, ctx.outputDir))
  if (info?.method !== 'sheet' || imageSize.width !== 2496 || imageSize.height !== 1248 ||
      info.width !== imageSize.width || info.height !== imageSize.height) throw new Error('三视图排版未返回正确尺寸。')
  return { outputPath, mediaType: 'image', imageSize, commandPreview: '角色三视图 · 正面 / 侧面 / 背面' }
}
