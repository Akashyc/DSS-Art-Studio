import React, { useEffect, useRef, useState } from 'react'

import { TURN_LABELS, TURN_VIEWS } from '../../../rules/turnaround'
import { api } from '../api'
import { TerminalButton } from '../nexus'
import type { CharacterProfile, CutoutMethod, StudioTask, TurnaroundRequest, TurnaroundSet, TurnaroundTask } from '../types'

import './turnaround.css'

interface Props {
  profile: CharacterProfile
  method: CutoutMethod
  ready: boolean
  toolsReady: boolean
  tasks: StudioTask[]
  onToast: (message: string) => void
}

const active = (task?: TurnaroundTask) => task?.status === 'running' || task?.status === 'queued'
const message = (error: unknown) => (error instanceof Error ? error.message : String(error))

export function TurnaroundPanel({ profile, method, ready, toolsReady, tasks, onToast }: Props) {
  const { id: characterId, updatedAt } = profile
  const [group, setGroup] = useState<TurnaroundSet | null>()
  const [pending, setPending] = useState(false)
  const [reading, setReading] = useState(true)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [images, setImages] = useState<Record<string, boolean>>({})
  const locked = useRef(false)

  // 日志通过现有队列实时显示，只在任务增减、状态变化或操作结束时重读整组。
  const live = tasks.filter((t) => t.request.characterId === characterId && t.request.turnaround)
  const changes = live
    .map((t) => t.id + t.status)
    .sort()
    .join()
  useEffect(() => {
    if (pending) return
    let current = true
    setReading(true)
    api.getTurnaround(characterId).then(
      (data) => {
        if (current) {
          setGroup(data)
          setReading(false)
        }
      },
      (err) => {
        if (current) {
          setGroup(undefined)
          setError(message(err))
        }
      }
    )
    return () => {
      current = false
    }
  }, [characterId, changes, pending, reload])

  const views = TURN_VIEWS.map((view) => {
    const task = group?.views[view]
    const version = task?.status === 'completed' ? task.version : undefined
    return { view, task, version, label: TURN_LABELS[view] }
  })
  const versions = views.flatMap(({ version }) => (version && images[version.id] ? [version.id] : []))
  const sheet = group?.sheet
  const layout = sheet?.status === 'completed' ? sheet.version : undefined
  const changed = group && group.updatedAt !== updatedAt
  const saving = pending || reading || active(sheet)
  const busy = saving || views.some(({ task }) => active(task))
  const canStart = !busy && ready && toolsReady && !!profile.portraitPath

  async function submit(action: TurnaroundRequest | { action: 'retry'; id: string }) {
    if (saving || locked.current) return
    locked.current = true
    setPending(true)
    setError('')
    try {
      if (action.action === 'retry') await api.retryTask(action.id)
      else setGroup(await api.submitTurnaround(action))
      onToast(
        action.action === 'start'
          ? '正面、侧面、背面已依次加入队列。'
          : action.action === 'confirm'
            ? '三张已确认，正在排版。'
            : action.action === 'redo'
              ? `已提交${TURN_LABELS[action.view]}重做，保留其余视角。`
              : '已提交重试。'
      )
    } catch (e) {
      setError(message(e))
    } finally {
      setPending(false)
      locked.current = false
    }
  }

  function progress(task: TurnaroundTask) {
    const now = live.find((t) => t.id === task.id) || task
    return (
      <div className="turn-progress">
        <progress aria-label="任务进度" value={now.progress} max={100} />
        <span>{now.stage || '等待处理'}</span>
      </div>
    )
  }

  function preview(version: NonNullable<TurnaroundTask['version']>, label: string) {
    const url = `/files/outputs/${version.relativePath}`
    if (images[version.id] === false) return <span role="alert">预览无法读取，请核实作品文件。</span>
    return (
      <a href={url} target="_blank" rel="noopener noreferrer" aria-label={`查看${label}原图`}>
        <img
          key={version.id}
          src={url}
          alt={label}
          onLoad={() => setImages((prev) => ({ ...prev, [version.id]: true }))}
          onError={() => setImages((prev) => ({ ...prev, [version.id]: false }))}
        />
      </a>
    )
  }

  if (group === undefined)
    return (
      <div className="turn-actions">
        {error ? (
          <>
            <span role="alert">{error}</span>
            <TerminalButton
              small
              onClick={() => {
                setError('')
                setReload((n) => n + 1)
              }}
            >
              重新读取
            </TerminalButton>
          </>
        ) : (
          <span role="status">正在读取三视图…</span>
        )}
      </div>
    )

  return (
    <section className="turnaround" aria-label="角色三视图">
      <header className="turn-actions">
        <div>
          <strong>{group ? `${group.characterName} · ${versions.length} / 3` : '角色三视图'}</strong>
          <p className="card-sub">
            {!group
              ? '逐张重绘并去背。请在档案的「外观特征」里写明部位和目标颜色。'
              : layout
                ? '重做单张后需重新确认，已排版的成图保留在作品库。'
                : '点图核对服装和配饰。确认后按人物轮廓等高排版，确认前请保留本组任务记录。'}
          </p>
        </div>
        {(!group || changed || layout || sheet?.status === 'unavailable' || views.some((v) => !v.task)) && (
          <TerminalButton small primary={!group} disabled={!canStart} onClick={() => submit({ action: 'start', characterId, updatedAt, method })}>
            {group ? '新建一组' : '生成三视图'}
          </TerminalButton>
        )}
      </header>
      {changed && <p className="turn-warning">档案已更新，这组沿用原档案。新建一组可使用最新设置。</p>}
      <div className="turn-views">
        {views.map(({ view, task, version, label }, i) => (
          <article key={view} aria-label={label}>
            <div className="turn-actions">
              <strong>{label}</strong>
              {group && task && (
                <TerminalButton
                  small
                  disabled={saving || active(task) || !toolsReady}
                  aria-label={`重做${label}`}
                  onClick={() => submit({ action: 'redo', characterId, groupId: group.id, view, taskId: task.id })}
                >
                  重做
                </TerminalButton>
              )}
            </div>
            <div className="turn-figure" data-ready={!!version}>
              {version ? (
                preview(version, label)
              ) : task && active(task) ? (
                progress(task)
              ) : task?.status === 'failed' ? (
                <TerminalButton
                  small
                  disabled={saving || !toolsReady}
                  aria-label={task.step === 'cutout' ? `重试${label}去背` : `重试${label}`}
                  onClick={() => submit({ action: 'retry', id: task.id })}
                >
                  {task.step === 'cutout' ? '重试去背' : `重试${label}`}
                </TerminalButton>
              ) : !group ? (
                <span className="turn-count" aria-hidden="true">
                  0{i + 1}
                </span>
              ) : (
                <span>{task?.status === 'cancelled' ? '已取消' : task ? '作品不可用' : '任务缺失'}</span>
              )}
            </div>
            {task?.error && <p role="alert">{task.error}</p>}
          </article>
        ))}
      </div>
      {group && (
        <footer>
          {layout ? (
            <>
              <div className="turn-actions">
                <strong>三视图已入库 · 2496 × 1248</strong>
                <a className="btn btn-primary btn-sm" href={`/files/outputs/${layout.relativePath}`} download={`${layout.id}.png`}>
                  下载三视图 PNG
                </a>
              </div>
              <div className="turn-figure" data-ready="true">
                {preview(layout, '三视图')}
              </div>
            </>
          ) : sheet && active(sheet) ? (
            progress(sheet)
          ) : sheet?.status === 'failed' ? (
            <TerminalButton small disabled={busy || !toolsReady} onClick={() => submit({ action: 'retry', id: sheet.id })}>
              重试排版
            </TerminalButton>
          ) : sheet?.status === 'unavailable' ? null : (
            <TerminalButton
              small
              primary
              disabled={busy || !toolsReady || versions.length !== 3}
              onClick={() => submit({ action: 'confirm', characterId, groupId: group.id, versionIds: versions })}
            >
              确认三张并排版
            </TerminalButton>
          )}
          {sheet?.error && <p role="alert">{sheet.error}</p>}
        </footer>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  )
}
