import React from 'react'
import { api } from '../api'
import { mediaTitle } from '../../../rules/media-modes'
import type { StudioTask } from '../types'
import type { LightboxImage } from './ImageLightbox'

interface TaskQueueSidebarProps {
  tasks: StudioTask[]
  activeOnlyQueue: boolean
  expandedTaskId: string | null
  onToggleActiveOnly: () => void
  onToggleExpand: (id: string) => void
  formatElapsed: (task: StudioTask) => string
  onPreviewImage: (img: LightboxImage) => void
  onToast: (msg: string) => void
}

export const TaskQueueSidebar: React.FC<TaskQueueSidebarProps> = ({
  tasks,
  activeOnlyQueue,
  expandedTaskId,
  onToggleActiveOnly,
  onToggleExpand,
  formatElapsed,
  onPreviewImage,
  onToast
}) => {
  const [query, setQuery] = React.useState('')
  const [found, setFound] = React.useState<StudioTask | null>(null)
  const visibleTasks = found ? [tasks.find((t) => t.id === found.id) ?? found] : activeOnlyQueue
    ? tasks.filter((t) => t.status === 'running' || t.status === 'queued')
    : tasks.slice(0, 8)

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h3 className="card-title">单卡串行任务队列</h3>
          <p className="card-sub">8 GB 显存一次运行一个任务，切换引擎前自动释放显存</p>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <span className="badge badge-info">
            {tasks.filter((t) => t.status === 'running' || t.status === 'queued').length} 进行中
          </span>
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => { setFound(null); onToggleActiveOnly() }}>
            {activeOnlyQueue ? '显示最近记录' : '仅看进行中'}
          </button>
          {tasks.some((t) => t.status !== 'running' && t.status !== 'queued') && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                await api.clearFinishedTasks()
                setFound(null)
                onToast('已清空已结束的任务记录')
              }}
            >
              清空已结束
            </button>
          )}
        </div>
      </div>

      <form className="actions-bar" onSubmit={async (event) => {
        event.preventDefault()
        try {
          setFound(await api.getTask(query.trim()))
        } catch (error) {
          setFound(null)
          onToast(String(error))
        }
      }}>
        <input className="input" style={{ flex: 1 }} value={query} aria-label="任务编号" placeholder="输入任务编号查找"
          onChange={(event) => { setQuery(event.target.value); setFound(null) }} />
        <button className="btn btn-sm" disabled={!query.trim()}>查找</button>
        {found && <button type="button" className="btn btn-sm" onClick={() => { setQuery(''); setFound(null) }}>返回</button>}
      </form>
      {visibleTasks.length === 0 ? (
        <p className="card-sub" style={{ padding: '32px 0', textAlign: 'center' }}>
          {activeOnlyQueue
            ? '当前没有排队或运行中的任务。已完成的作品都保存在「作品库」。'
            : '暂无任务。可以先点「仅参数预检」验证参数，或按 Ctrl+Enter 直接发起创作。'}
        </p>
      ) : (
        <div className="task-list">
          {visibleTasks.map((t) => {
            const statusLabel =
              t.status === 'completed'
                ? '已完成'
                : t.status === 'running'
                  ? '生成中'
                  : t.status === 'queued'
                    ? '排队中'
                    : t.status === 'cancelled'
                      ? '已取消'
                      : t.status === 'unavailable' ? '作品待核实' : t.interrupted ? '已中断' : '失败'
            const badgeClass =
              t.status === 'completed'
                ? 'badge-ok'
                : t.status === 'failed'
                  ? 'badge-err'
                  : t.status === 'running'
                    ? 'badge-info'
                    : 'badge-warn'
            const isOpen = expandedTaskId === t.id
            const isFinished = t.status !== 'queued' && t.status !== 'running'
            const pct =
              t.status === 'completed'
                ? 100
                : t.status === 'running'
                  ? Math.max(8, t.progress ?? 15)
                  : 0
            const shortErr = t.error
              ? (t.error.split(/(?:\r?\n|tela:|error:)/i).pop()?.trim() || t.error).slice(0, 160)
              : ''

            return (
              <div key={t.id} className="task-item">
                <div className="task-head">
                  <div className="task-title-wrap">
                    <div className="task-title">
                      {mediaTitle(t.request.mode, t.request.controlType) || (t.request.refinePrompt ? 'Krea2 → MOSS 精修' : `${t.request.engine.toUpperCase()} · ${t.request.mode}`)} {t.request.dryRun ? '(预检)' : ''}
                      {t.request.accelerate8Gb === true && ' · 8 GB 加速'}
                    </div>
                    <div className="task-prompt" title={t.request.prompt}>
                      {t.request.prompt || t.id}
                    </div>
                    <small>{t.id}</small>
                  </div>
                  <div className="task-actions">
                    <span className={`badge ${badgeClass}`}>{statusLabel}</span>
                    {t.status === 'failed' && (
                      <button type="button" className="btn btn-sm" onClick={async () => {
                        try {
                          const retry = await api.retryTask(t.id)
                          if (found) setFound(retry)
                          onToast('已沿用原任务编号重试。')
                        } catch (error) {
                          onToast(String(error))
                        }
                      }}>
                        重试{{ generate: '生成', refine: '精修', verify: '核验', save: '入库' }[t.step]}
                      </button>
                    )}
                    {(t.status === 'queued' || t.status === 'running') && (
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => api.cancelTask(t.id)}>
                        取消
                      </button>
                    )}
                    {isFinished && (
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        title="移除此条记录（不影响已保存的作品）"
                        style={{ padding: '2px 7px' }}
                        onClick={async () => { await api.removeTask(t.id); setFound(null) }}
                      >
                        ×
                      </button>
                    )}
                  </div>
                </div>

                {(t.status === 'running' || t.status === 'queued') && (
                  <div>
                    <div className="task-progress-row">
                      <span>{t.stage || (t.status === 'queued' ? '排队等待显卡...' : '正在推理生成...')}</span>
                      <span>{t.status === 'running' ? `${pct}%` : '等待中'}</span>
                    </div>
                    <div className="progress-track" style={{ marginTop: 5 }}>
                      <div
                        className={`progress-fill ${t.status === 'running' ? 'indeterminate' : ''}`}
                        style={{ width: `${Math.max(t.status === 'running' ? 12 : 0, pct)}%` }}
                      />
                    </div>
                  </div>
                )}

                {shortErr && (
                  <div style={{ color: 'var(--err)', fontSize: 12, lineHeight: 1.45 }}>
                    {shortErr}
                  </div>
                )}

                {t.version && (
                  <div>
                    {t.version.mediaType === 'image' ? (
                      <img
                        className="task-thumb"
                        loading="lazy"
                        decoding="async"
                        src={`/files/outputs/${t.version.relativePath}`}
                        alt={t.version.id}
                        title="点击放大查看原图"
                        onClick={() =>
                          onPreviewImage({
                            url: `/files/outputs/${t.version!.relativePath}`,
                            title: `${t.version!.engine.toUpperCase()} · ${t.version!.id}`,
                            prompt: t.version!.prompt,
                            downloadName: t.version!.filename
                          })
                        }
                      />
                    ) : (
                      <video
                        className="task-thumb"
                        src={`/files/outputs/${t.version.relativePath}`}
                        controls
                      />
                    )}
                    {t.extraVersions && t.extraVersions.length > 0 && (
                      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, marginTop: 6 }}>
                        {t.extraVersions.map((ev, i) => (
                          <img
                            key={ev.id}
                            loading="lazy"
                            decoding="async"
                            src={`/files/outputs/${ev.relativePath}`}
                            alt={`连抽第 ${i + 2} 张`}
                            style={{ width: '100%', aspectRatio: '3 / 4', objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border)' }}
                            onClick={() =>
                              onPreviewImage({
                                url: `/files/outputs/${ev.relativePath}`,
                                title: `${ev.engine.toUpperCase()} · ${ev.id}（第 ${i + 2} 张）`,
                                prompt: ev.prompt,
                                downloadName: ev.filename
                              })
                            }
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                    {t.status === 'running'
                      ? `已耗时 ${formatElapsed(t)}`
                      : t.status === 'queued'
                        ? '排队等待中'
                        : `耗时 ${formatElapsed(t)}${t.version ? ' · 点击图片可放大' : ''}`}
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 7px', fontSize: 11 }}
                    onClick={() => onToggleExpand(t.id)}
                  >
                    {isOpen ? '收起诊断' : '诊断详情'}
                  </button>
                </div>

                {isOpen && <div className="log-box">{t.logs.join('\n') || '暂无诊断记录'}</div>}
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
