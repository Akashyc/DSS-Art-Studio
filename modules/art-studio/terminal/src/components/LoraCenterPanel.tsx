import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { AssetInventoryResponse, DiscoveredModelFile, EngineId, LoraDownloadJob, OnlineLoraItem } from '../types'
import type { LightboxImage } from './ImageLightbox'

export interface UseLoraPayload {
  engine: EngineId
  file: string
  strength: number
  triggerWords?: string[]
}

interface LoraCenterPanelProps {
  inventory: AssetInventoryResponse | null
  loraDownloads: LoraDownloadJob[]
  onRefresh: () => Promise<void>
  onUseInStudio: (payload: UseLoraPayload) => void
  onPreviewImage: (img: LightboxImage) => void
  onToast: (msg: string) => void
}

function formatMB(bytes: number): string {
  if (!bytes) return '0 MB'
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export const LoraCenterPanel: React.FC<LoraCenterPanelProps> = ({
  inventory,
  loraDownloads,
  onRefresh,
  onUseInStudio,
  onPreviewImage,
  onToast
}) => {
  const [subTab, setSubTab] = useState<'local' | 'online'>('local')
  const [engine, setEngine] = useState<EngineId>('krea2')
  const [categoryFilter, setCategoryFilter] = useState<string>('全部')
  const [search, setSearch] = useState('')

  // Online browse & HF live search
  const [curated, setCurated] = useState<OnlineLoraItem[]>([])
  const [hfQuery, setHfQuery] = useState('')
  const [hfResults, setHfResults] = useState<OnlineLoraItem[]>([])
  const [searchingHf, setSearchingHf] = useState(false)

  useEffect(() => {
    void api
      .getCuratedLoras(engine)
      .then((res) => setCurated(res.items || []))
      .catch(() => {})
    setCategoryFilter('全部')
    setHfResults([])
  }, [engine, inventory])

  const localList: DiscoveredModelFile[] = inventory?.localModels[engine]?.loras || []

  const categories = useMemo(() => {
    const set = new Set<string>(['全部'])
    for (const item of localList) {
      set.add(item.category || '未分类')
    }
    return Array.from(set)
  }, [localList])

  const filteredLocal = useMemo(() => {
    const q = search.trim().toLowerCase()
    return localList.filter((item) => {
      const cat = item.category || '未分类'
      if (categoryFilter !== '全部' && cat !== categoryFilter) return false
      if (!q) return true
      return (
        (item.displayName || '').toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q) ||
        (item.triggerWords || []).some((w) => w.toLowerCase().includes(q))
      )
    })
  }, [localList, categoryFilter, search])

  const downloadMap = new Map(loraDownloads.map((d) => [d.id, d]))

  const handleHfSearch = async () => {
    setSearchingHf(true)
    try {
      const res = await api.searchOnlineLoras(engine, hfQuery)
      setHfResults(res.items || [])
      if ((res.items || []).length === 0) {
        onToast('未在 Hugging Face 找到匹配的 .safetensors LoRA，可换个英文关键词试试。')
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : '线上搜索失败，请检查代理或 HF 镜像设置。')
    } finally {
      setSearchingHf(false)
    }
  }

  const startOnlineDownload = async (item: OnlineLoraItem) => {
    try {
      await api.downloadOnlineLora({
        id: item.id,
        engine: item.engine,
        url: item.url,
        filename: item.filename,
        targetSubdir: item.targetSubdir,
        triggerWords: item.triggerWords
      })
      onToast(`开始下载 LoRA：${item.name}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 顶部控制卡片 */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <h2 className="card-title">LoRA 中心 · 本地分组管理 & 线上探索下载</h2>
            <p className="card-sub">
              本地已识别：Krea2 ({inventory?.localModels.krea2.loras.length || 0}) · MOSS ({inventory?.localModels.moss.loras.length || 0}) · Tela ({inventory?.localModels.tela.loras.length || 0})。自动读取同名触发词与预览图。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="seg-control">
              <button type="button" className={`seg-btn ${subTab === 'local' ? 'active' : ''}`} onClick={() => setSubTab('local')}>
                本地 LoRA 库 ({localList.length})
              </button>
              <button type="button" className={`seg-btn ${subTab === 'online' ? 'active' : ''}`} onClick={() => setSubTab('online')}>
                线上精选 & 搜索下载
              </button>
            </div>
            <button type="button" className="btn btn-sm" onClick={onRefresh}>
              重新扫描
            </button>
          </div>
        </div>

        {/* 引擎切换 + 搜索 */}
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="seg-control">
            {(['krea2', 'moss', 'tela'] as EngineId[]).map((id) => (
              <button key={id} type="button" className={`seg-btn ${engine === id ? 'active' : ''}`} onClick={() => setEngine(id)}>
                {subTab === 'local' ? `${id.toUpperCase()} (${inventory?.localModels[id].loras.length || 0})` : id.toUpperCase()}
              </button>
            ))}
          </div>

          {subTab === 'local' ? (
            <input
              className="input"
              style={{ maxWidth: 320 }}
              placeholder="搜索中文名、文件名或触发词..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          ) : (
            <div style={{ display: 'flex', gap: 8, flex: 1, minWidth: 260 }}>
              <input
                className="input"
                placeholder={`在 Hugging Face 实时搜索 ${engine.toUpperCase()} LoRA（如 anime / style / lighting）...`}
                value={hfQuery}
                onChange={(e) => setHfQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleHfSearch()}
              />
              <button type="button" className="btn btn-primary" disabled={searchingHf} onClick={handleHfSearch}>
                {searchingHf ? '搜索中...' : '实时搜索 HF 线上 LoRA'}
              </button>
            </div>
          )}
        </div>

        {/* 本地分类胶囊 */}
        {subTab === 'local' && (
          <div className="size-chips" style={{ marginTop: 12 }}>
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                className={`size-chip ${categoryFilter === cat ? 'active' : ''}`}
                onClick={() => setCategoryFilter(cat)}
              >
                {cat}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 本地 LoRA 网格（统一 16:9 封面高度 + 触发词 2 行截断，严丝合缝对齐） */}
      {subTab === 'local' && (
        <div className="gallery-grid">
          {filteredLocal.map((item) => {
            const titleText = item.displayName || item.filename
            const triggerText = item.triggerWords?.join(', ') || ''
            return (
              <div key={item.filename} className="gallery-card">
                <div className="gallery-media" style={{ aspectRatio: '16 / 9' }}>
                  {item.previewUrl ? (
                    <img
                      src={item.previewUrl}
                      alt={titleText}
                      onClick={() =>
                        onPreviewImage({
                          url: item.previewUrl!,
                          title: titleText,
                          prompt: triggerText ? `触发词：${triggerText}` : item.description
                        })
                      }
                    />
                  ) : (
                    <div className="lora-cover-placeholder">
                      <span className="lora-cover-badge">{item.category || 'LoRA'}</span>
                      <div className="lora-cover-title">{titleText.replace(/^\[[^\]]+\]\s*/, '')}</div>
                    </div>
                  )}
                </div>
                <div className="gallery-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="badge badge-info">{item.category || '未分类'}</span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                      {formatMB(item.sizeBytes)}
                    </span>
                  </div>
                  <div className="lora-card-title" title={titleText}>{titleText}</div>
                  {item.description && (
                    <div className="lora-card-desc" title={item.description}>{item.description}</div>
                  )}
                  {triggerText && (
                    <div className="lora-trigger-pill" title={triggerText}>
                      触发词：{triggerText}
                    </div>
                  )}
                  <div className="mono lora-card-path" title={item.filename}>
                    {item.filename}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() =>
                        onUseInStudio({
                          engine,
                          file: item.filename,
                          strength: 0.8,
                          triggerWords: item.triggerWords
                        })
                      }
                    >
                      在创作台使用
                    </button>
                    {triggerText && (
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={async () => {
                          await navigator.clipboard.writeText(triggerText)
                          onToast('已复制完整触发词！')
                        }}
                      >
                        复制触发词
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 线上推荐 & HF 实时搜索结果 */}
      {subTab === 'online' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {hfResults.length > 0 && (
            <div className="card">
              <div className="card-header">
                <div>
                  <h3 className="card-title">Hugging Face 线上搜索结果 ({hfResults.length})</h3>
                  <p className="card-sub">点击「一键下载」将直接保存到工坊独立目录（{engine}/loras/线上下载/）并立即可用</p>
                </div>
              </div>
              <div className="asset-grid">
                {hfResults.map((item) => {
                  const job = downloadMap.get(item.id)
                  const pct = job && job.totalBytes > 0 ? Math.min(100, (job.downloadedBytes / job.totalBytes) * 100) : 0
                  return (
                    <div key={item.id} className="task-item">
                      <div className="task-head">
                        <div className="task-title-wrap">
                          <div className="task-title">{item.name}</div>
                          <div className="task-prompt">{item.description}</div>
                        </div>
                        <span className={`badge ${item.installed ? 'badge-ok' : 'badge-warn'}`}>
                          {item.installed ? '已下载' : '线上'}
                        </span>
                      </div>
                      {job && job.status === 'downloading' && (
                        <div>
                          <div className="task-progress-row">
                            <span>下载中... {formatMB(job.downloadedBytes)} / {formatMB(job.totalBytes)}</span>
                            <span>{formatMB(job.speedBytesPerSec)}/s</span>
                          </div>
                          <div className="progress-track" style={{ marginTop: 4 }}>
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      )}
                      {job?.error && <div style={{ fontSize: 12, color: 'var(--err)' }}>{job.error}</div>}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {!item.installed && job?.status !== 'downloading' && (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => startOnlineDownload(item)}>
                            一键下载
                          </button>
                        )}
                        {job?.status === 'downloading' && (
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => api.cancelOnlineLora(item.id)}>
                            取消
                          </button>
                        )}
                        {item.installed && item.installedRelPath && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() =>
                              onUseInStudio({
                                engine: item.engine,
                                file: item.installedRelPath!,
                                strength: item.recommendedStrength
                              })
                            }
                          >
                            去创作台使用
                          </button>
                        )}
                        <a className="btn btn-sm" href={item.guideUrl} target="_blank" rel="noreferrer">
                          查看仓库 ↗
                        </a>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          <div className="card">
            <div className="card-header">
              <div>
                <h3 className="card-title">{engine.toUpperCase()} · 精选画风与功能 LoRA 推荐清单</h3>
                <p className="card-sub">已核实官方 Hugging Face 直链，支持一键下载（自动保存触发词）或手动下载</p>
              </div>
            </div>
            {curated.length === 0 ? (
              <p className="card-sub">当前引擎暂无内置推荐项，可直接使用上方搜索框实时检索 Hugging Face 线上 LoRA。</p>
            ) : (
              <div className="asset-grid">
                {curated.map((item) => {
                  const job = downloadMap.get(item.id)
                  const pct = job && job.totalBytes > 0 ? Math.min(100, (job.downloadedBytes / job.totalBytes) * 100) : 0
                  return (
                    <div key={item.id} className="task-item">
                      <div className="task-head">
                        <div className="task-title-wrap">
                          <div className="task-title">{item.name}</div>
                          <div className="task-prompt">{item.repo}</div>
                        </div>
                        <span className={`badge ${item.installed ? 'badge-ok' : 'badge-info'}`}>
                          {item.installed ? '已安装' : item.category}
                        </span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.45 }}>{item.description}</div>
                      {item.triggerWords && item.triggerWords.length > 0 && (
                        <div style={{ fontSize: 11.5, color: 'var(--accent)' }}>
                          推荐触发词：{item.triggerWords.join(', ')}
                        </div>
                      )}
                      {job && job.status === 'downloading' && (
                        <div>
                          <div className="task-progress-row">
                            <span>下载中... {formatMB(job.downloadedBytes)} / {formatMB(job.totalBytes)}</span>
                            <span>{formatMB(job.speedBytesPerSec)}/s</span>
                          </div>
                          <div className="progress-track" style={{ marginTop: 4 }}>
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                        </div>
                      )}
                      {job?.error && <div style={{ fontSize: 12, color: 'var(--err)' }}>{job.error}</div>}
                      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                        {!item.installed && job?.status !== 'downloading' && (
                          <button type="button" className="btn btn-sm btn-primary" onClick={() => startOnlineDownload(item)}>
                            一键下载
                          </button>
                        )}
                        {job?.status === 'downloading' && (
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => api.cancelOnlineLora(item.id)}>
                            取消
                          </button>
                        )}
                        {item.installed && item.installedRelPath && (
                          <button
                            type="button"
                            className="btn btn-sm btn-primary"
                            onClick={() =>
                              onUseInStudio({
                                engine: item.engine,
                                file: item.installedRelPath!,
                                strength: item.recommendedStrength,
                                triggerWords: item.triggerWords
                              })
                            }
                          >
                            去创作台使用
                          </button>
                        )}
                        <a className="btn btn-sm" href={item.guideUrl} target="_blank" rel="noreferrer">
                          官方页 ↗
                        </a>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
