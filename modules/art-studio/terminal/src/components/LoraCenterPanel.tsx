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
  favorites: string[]
  onToggleFavorite: (key: string) => Promise<void>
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
  favorites,
  onToggleFavorite,
  onRefresh,
  onUseInStudio,
  onPreviewImage,
  onToast
}) => {
  const [subTab, setSubTab] = useState<'local' | 'online'>('local')
  const [engine, setEngine] = useState<EngineId>('krea2')
  const [categoryFilter, setCategoryFilter] = useState<string>('全部')
  const [search, setSearch] = useState('')

  const [onlineSort, setOnlineSort] = useState<'Most Downloaded' | 'Highest Rated' | 'Newest'>('Most Downloaded')
  const [onlinePeriod, setOnlinePeriod] = useState<'AllTime' | 'Month' | 'Week' | 'Day'>('Month')
  const [onlineBaseModel, setOnlineBaseModel] = useState<string>('Krea 2 Turbo')
  const [onlineQuery, setOnlineQuery] = useState('')
  const [onlineResults, setOnlineResults] = useState<OnlineLoraItem[]>([])
  const [onlineCursor, setOnlineCursor] = useState<string | undefined>(undefined)
  const [hasMoreOnline, setHasMoreOnline] = useState(false)
  const [searchingOnline, setSearchingOnline] = useState(false)
  const [triggerModal, setTriggerModal] = useState<{ title: string; text: string } | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [importEngine, setImportEngine] = useState<'auto' | EngineId>('auto')
  const [importCategory, setImportCategory] = useState('画风')
  const [dragOver, setDragOver] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [importResults, setImportResults] = useState<Array<{ name: string; status: string; detail: string }>>([])
  const [batchMode, setBatchMode] = useState(false)
  const [selectedFiles, setSelectedFiles] = useState<string[]>([])
  const [moveTargetCat, setMoveTargetCat] = useState('画风')
  const [batchBusy, setBatchBusy] = useState(false)
  const [civitaiAuth, setCivitaiAuth] = useState<{ configured: boolean; source: string; targetName: string } | null>(null)
  const [authHelpOpen, setAuthHelpOpen] = useState(false)

  useEffect(() => {
    void api.getCivitaiAuth().then(setCivitaiAuth).catch(() => {})
  }, [])

  const handleImportFiles = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList)
    if (files.length === 0) return
    setUploading(true)
    const results: Array<{ name: string; status: string; detail: string }> = []
    // Process .safetensors first so sidecars can inherit detected engine when using auto
    const sorted = [...files].sort((a, b) => (a.name.endsWith('.safetensors') ? -1 : b.name.endsWith('.safetensors') ? 1 : 0))
    const stemEngineMap = new Map<string, EngineId>()

    for (const file of sorted) {
      const stem = file.name.replace(/\.(metadata\.json|safetensors|txt|webp|png|jpg|jpeg)$/i, '')
      const effectiveEngine =
        importEngine === 'auto' && !file.name.toLowerCase().endsWith('.safetensors') && stemEngineMap.has(stem)
          ? stemEngineMap.get(stem)!
          : importEngine
      try {
        const res = await fetch(
          `/api/loras/upload?filename=${encodeURIComponent(file.name)}&engine=${effectiveEngine}&fallbackEngine=${engine}&category=${encodeURIComponent(importCategory)}`,
          { method: 'POST', body: file }
        )
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`)
        if (file.name.toLowerCase().endsWith('.safetensors')) {
          stemEngineMap.set(stem, data.engine as EngineId)
        }
        results.push({
          name: file.name,
          status: 'ok',
          detail: `已归入 ${String(data.engine).toUpperCase()} / ${data.filename}${data.detectedBy === 'safetensors-header' ? '（自动识别权重头）' : data.detectedBy === 'filename' ? '（自动识别文件名）' : ''}`
        })
      } catch (e) {
        results.push({
          name: file.name,
          status: 'err',
          detail: e instanceof Error ? e.message : String(e)
        })
      }
      setImportResults([...results])
    }
    setUploading(false)
    await onRefresh()
    const okCount = results.filter((r) => r.status === 'ok').length
    if (okCount > 0) onToast(`成功导入 ${okCount} 个 LoRA / 配套文件！`)
  }

  useEffect(() => {
    setCategoryFilter('全部')
    setOnlineResults([])
    setSelectedFiles([])
    setOnlineBaseModel(engine === 'krea2' ? 'Krea 2 Turbo' : engine === 'moss' ? 'MOSS Image' : 'MiniMax H3')
  }, [engine])

  const favSet = useMemo(() => new Set(favorites), [favorites])
  const favKey = (eng: EngineId, filename: string) => `${eng}:${filename}`

  const localList: DiscoveredModelFile[] = inventory?.localModels[engine]?.loras || []

  const categories = useMemo(() => {
    const set = new Set<string>(['全部', '★ 已收藏'])
    for (const item of localList) {
      set.add(item.category || '未分类')
    }
    return Array.from(set)
  }, [localList])

  const filteredLocal = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = localList.filter((item) => {
      const cat = item.category || '未分类'
      if (categoryFilter === '★ 已收藏' && !favSet.has(favKey(engine, item.filename))) return false
      if (categoryFilter !== '全部' && categoryFilter !== '★ 已收藏' && cat !== categoryFilter) return false
      if (!q) return true
      return (
        (item.displayName || '').toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q) ||
        (item.triggerWords || []).some((w) => w.toLowerCase().includes(q))
      )
    })
    return list.sort((a, b) => {
      const fa = favSet.has(favKey(engine, a.filename)) ? 0 : 1
      const fb = favSet.has(favKey(engine, b.filename)) ? 0 : 1
      if (fa !== fb) return fa - fb
      return 0
    })
  }, [localList, categoryFilter, search, favSet, engine])

  const downloadMap = new Map(loraDownloads.map((d) => [d.id, d]))

  const handleOnlineSearch = async (append = false) => {
    setSearchingOnline(true)
    try {
      const cursor = append ? onlineCursor : undefined
      const res = await api.searchOnlineLoras(engine, onlineQuery, 'civitai', onlineSort, cursor, onlinePeriod, onlineBaseModel)
      const list = res.items || []
      setOnlineResults((prev) => {
        if (!append) return list
        const seen = new Set(prev.map((x) => x.id))
        return [...prev, ...list.filter((x) => !seen.has(x.id))]
      })
      setOnlineCursor(res.nextCursor)
      setHasMoreOnline(Boolean(res.hasMore && res.nextCursor))
      if (!append && list.length === 0) {
        onToast('未找到匹配的 Civitai .safetensors LoRA，可清空关键词浏览全量热门或切换时间范围试试。')
      }
    } catch (e) {
      onToast(e instanceof Error ? e.message : 'Civitai 搜索失败，请检查代理或网络设置。')
    } finally {
      setSearchingOnline(false)
    }
  }

  // Auto-load hot Civitai LoRAs by exact baseModel when entering Online tab or switching filters
  useEffect(() => {
    if (subTab === 'online') {
      void handleOnlineSearch(false)
    }
  }, [subTab, engine, onlineSort, onlinePeriod, onlineBaseModel])

  const startOnlineDownload = async (item: OnlineLoraItem) => {
    try {
      await api.downloadOnlineLora({
        id: item.id,
        engine: item.engine,
        url: item.url,
        filename: item.filename,
        targetSubdir: item.targetSubdir,
        triggerWords: item.triggerWords,
        previewUrl: item.previewUrl,
        guideUrl: item.guideUrl
      })
      onToast(`开始下载 LoRA：${item.name}（将自动保存封面与触发词）`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card">
        <div className="card-header" style={{ marginBottom: 14 }}>
          <div>
            <h2 className="card-title">LoRA 中心 · 本地分组管理 & Civitai 线上探索</h2>
            <p className="card-sub">
              沉浸式 3:4 海报画廊，支持本地批量整理、拖拽自动识别导入与 Civitai 精准底模一键下载。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <div className="seg-control">
              <button type="button" className={`seg-btn ${subTab === 'local' ? 'active' : ''}`} onClick={() => setSubTab('local')}>
                本地 LoRA 库 ({localList.length})
              </button>
              <button type="button" className={`seg-btn ${subTab === 'online' ? 'active' : ''}`} onClick={() => setSubTab('online')}>
                线上探索与下载
              </button>
            </div>
            {subTab === 'local' && (
              <button
                type="button"
                className={`btn btn-sm ${batchMode ? 'btn-primary' : ''}`}
                onClick={() => {
                  setBatchMode((v) => !v)
                  setSelectedFiles([])
                }}
              >
                {batchMode ? '退出批量管理' : '批量管理'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm btn-primary"
              onClick={() => {
                setImportResults([])
                setImportOpen(true)
              }}
            >
              + 拖入导入 LoRA
            </button>
            <button type="button" className="btn btn-sm" onClick={onRefresh}>
              重新扫描
            </button>
          </div>
        </div>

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
            <div style={{ display: 'flex', gap: 8, flex: 1, minWidth: 280, flexWrap: 'wrap' }}>
              <select
                className="select"
                style={{ width: 142 }}
                value={onlineBaseModel}
                onChange={(e) => setOnlineBaseModel(e.target.value)}
                title="Civitai 细分底模筛选"
              >
                {engine === 'krea2' && (
                  <>
                    <option value="Krea 2 Turbo">Krea 2 Turbo</option>
                    <option value="Krea 2">Krea 2 (Raw)</option>
                    <option value="all">全部 Krea 2</option>
                  </>
                )}
                {engine === 'moss' && <option value="MOSS Image">MOSS Image</option>}
                {engine === 'tela' && (
                  <>
                    <option value="MiniMax H3">MiniMax H3</option>
                    <option value="MiniMax H3 Image">MiniMax H3 Image</option>
                    <option value="all">全部 H3</option>
                  </>
                )}
              </select>
              <select
                className="select"
                style={{ width: 112 }}
                value={onlinePeriod}
                onChange={(e) => setOnlinePeriod(e.target.value as 'AllTime' | 'Month' | 'Week' | 'Day')}
                title="榜单时间范围（Civitai 网页默认本月）"
              >
                <option value="Month">本月热门</option>
                <option value="Week">本周热门</option>
                <option value="Day">今日热门</option>
                <option value="AllTime">全部时间</option>
              </select>
              <select
                className="select"
                style={{ width: 116 }}
                value={onlineSort}
                onChange={(e) => setOnlineSort(e.target.value as 'Most Downloaded' | 'Highest Rated' | 'Newest')}
              >
                <option value="Most Downloaded">最多下载</option>
                <option value="Highest Rated">最高好评</option>
                <option value="Newest">最新发布</option>
              </select>
              <input
                className="input"
                style={{ flex: 1, minWidth: 180 }}
                placeholder={`留空浏览全部 ${engine.toUpperCase()} 热门，或输入关键词筛选...`}
                value={onlineQuery}
                onChange={(e) => setOnlineQuery(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && void handleOnlineSearch(false)}
              />
              <button type="button" className="btn btn-primary" disabled={searchingOnline} onClick={() => void handleOnlineSearch(false)}>
                {searchingOnline ? '加载中...' : '搜索 / 刷新'}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                title="查看或刷新本机 Civitai API Key 鉴权状态"
                onClick={() => setAuthHelpOpen(true)}
              >
                {civitaiAuth?.configured ? '🔑 Civitai 已鉴权' : '🔑 配置 Civitai Key'}
              </button>
            </div>
          )}
        </div>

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

        {subTab === 'local' && batchMode && (
          <div
            className="section-block"
            style={{ marginTop: 12, marginBottom: 0, display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}
          >
            <span className="badge badge-info">已选 {selectedFiles.length} / {filteredLocal.length}</span>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => setSelectedFiles(filteredLocal.map((x) => x.filename))}
            >
              全选当前列表
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setSelectedFiles([])}>
              清空勾选
            </button>
            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
              <input
                className="input"
                style={{ width: 160, padding: '6px 10px' }}
                value={moveTargetCat}
                onChange={(e) => setMoveTargetCat(e.target.value)}
                placeholder="目标分类，如 画风"
              />
              <button
                type="button"
                className="btn btn-sm btn-primary"
                disabled={batchBusy || selectedFiles.length === 0}
                onClick={async () => {
                  setBatchBusy(true)
                  try {
                    const res = await api.batchMoveLoras(engine, selectedFiles, moveTargetCat)
                    setSelectedFiles([])
                    await onRefresh()
                    onToast(`已将 ${res.movedCount} 个 LoRA 移动到「${moveTargetCat || '根目录'}」！`)
                  } catch (e) {
                    onToast(e instanceof Error ? e.message : String(e))
                  } finally {
                    setBatchBusy(false)
                  }
                }}
              >
                批量移动分类
              </button>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              disabled={batchBusy || selectedFiles.length === 0}
              onClick={async () => {
                setBatchBusy(true)
                try {
                  for (const fn of selectedFiles) {
                    const k = favKey(engine, fn)
                    if (!favSet.has(k)) await onToggleFavorite(k)
                  }
                  onToast(`已批量收藏 ${selectedFiles.length} 个 LoRA！`)
                } finally {
                  setBatchBusy(false)
                }
              }}
            >
              批量收藏
            </button>
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={batchBusy || selectedFiles.length === 0}
              onClick={async () => {
                if (!window.confirm(`确认永久删除已选的 ${selectedFiles.length} 个本地 LoRA 及其配套触发词/预览图？`)) return
                setBatchBusy(true)
                try {
                  const res = await api.batchDeleteLoras(engine, selectedFiles)
                  setSelectedFiles([])
                  await onRefresh()
                  onToast(`已批量删除 ${res.deletedCount} 个 LoRA！`)
                } catch (e) {
                  onToast(e instanceof Error ? e.message : String(e))
                } finally {
                  setBatchBusy(false)
                }
              }}
            >
              批量删除 ({selectedFiles.length})
            </button>
          </div>
        )}
      </div>

      {subTab === 'local' && (
        <div className="civitai-grid">
          {filteredLocal.map((item) => {
            const titleText = item.displayName || item.filename
            const triggerText = item.triggerWords?.join(', ') || ''
            const key = favKey(engine, item.filename)
            const isFav = favSet.has(key)
            const isPicked = selectedFiles.includes(item.filename)
            const togglePick = () =>
              setSelectedFiles((prev) =>
                prev.includes(item.filename) ? prev.filter((x) => x !== item.filename) : [...prev, item.filename]
              )
            return (
              <div
                key={item.filename}
                className={`poster-card ${batchMode && isPicked ? 'selected' : ''}`}
                onClick={batchMode ? togglePick : undefined}
              >
                {item.previewUrl ? (
                  <img
                    className="poster-img"
                    loading="lazy"
                    decoding="async"
                    src={item.previewUrl}
                    alt={titleText}
                    onClick={(e) => {
                      if (batchMode) return
                      e.stopPropagation()
                      onPreviewImage({
                        url: item.previewUrl!,
                        title: titleText,
                        prompt: triggerText ? `触发词：${triggerText}` : item.description
                      })
                    }}
                  />
                ) : (
                  <div className="poster-placeholder">
                    <span className="poster-chip">{item.category || 'LoRA'}</span>
                    <div className="poster-placeholder-title">{titleText.replace(/^\[[^\]]+\]\s*/, '')}</div>
                  </div>
                )}

                <div className="poster-top-left">
                  {batchMode && (
                    <button
                      type="button"
                      className={`poster-btn ${isPicked ? 'primary' : ''}`}
                      style={{ padding: '2px 7px' }}
                      onClick={(e) => {
                        e.stopPropagation()
                        togglePick()
                      }}
                    >
                      {isPicked ? '✓' : '☐'}
                    </button>
                  )}
                  <span className="poster-chip">{item.category || 'LoRA'}</span>
                </div>

                <button
                  type="button"
                  className={`fav-star-btn ${isFav ? 'active' : ''}`}
                  title={isFav ? '取消收藏' : '收藏并置顶'}
                  onClick={(e) => {
                    e.stopPropagation()
                    void onToggleFavorite(key)
                  }}
                >
                  {isFav ? '★' : '☆'}
                </button>

                <div className="poster-overlay" onClick={(e) => batchMode && e.stopPropagation()}>
                  <div className="poster-title" title={titleText}>{titleText}</div>
                  <div className="poster-meta">
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{item.filename.split('/').pop()}</span>
                    <span>{formatMB(item.sizeBytes)}</span>
                  </div>
                  <div className="poster-actions">
                    <button
                      type="button"
                      className="poster-btn primary"
                      onClick={() =>
                        onUseInStudio({
                          engine,
                          file: item.filename,
                          strength: 0.8,
                          triggerWords: item.triggerWords
                        })
                      }
                    >
                      使用
                    </button>
                    {triggerText && (
                      <button
                        type="button"
                        className="poster-btn"
                        onClick={() => setTriggerModal({ title: titleText, text: triggerText })}
                      >
                        触发词
                      </button>
                    )}
                    {(() => {
                      const cleanStem = (item.filename.split('/').pop() || '')
                        .replace(/\.safetensors$/i, '')
                        .replace(/\s*\(\d+\)$/, '')
                        .replace(/[_-]+/g, ' ')
                        .trim()
                      const href =
                        item.sourceUrl ||
                        (item.category === '线上下载' && cleanStem
                          ? `https://civitai.com/models?query=${encodeURIComponent(cleanStem)}`
                          : undefined)
                      if (!href) return null
                      return (
                        <a
                          className="poster-btn"
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          title={item.sourceUrl ? '打开模型原页' : '在 Civitai 检索原页'}
                          onClick={(e) => e.stopPropagation()}
                        >
                          {item.sourceUrl ? '原页 ↗' : '搜原页 ↗'}
                        </a>
                      )
                    })()}
                    <button
                      type="button"
                      className="poster-btn danger"
                      onClick={async () => {
                        if (!window.confirm(`确认永久删除本地 LoRA「${titleText}」及其配套触发词/预览图？`)) return
                        try {
                          await api.deleteLocalLora(engine, item.filename)
                          await onRefresh()
                          onToast(`已删除 LoRA：${titleText}`)
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : String(e))
                        }
                      }}
                    >
                      删
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {subTab === 'online' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          {onlineResults.length > 0 && (
            <div className="card">
              <div className="card-header">
                <div>
                  <h3 className="card-title">
                    Civitai 热门榜（已加载 {onlineResults.length} 个{hasMoreOnline ? ' · 滑到底部可继续加载更多' : ''}）
                  </h3>
                  <p className="card-sub">点击「下载」将直接保存到 {engine}/loras/线上下载/，并自动保存封面图与触发词</p>
                </div>
              </div>
              <div className="civitai-grid">
                {onlineResults.map((item) => {
                  const job = downloadMap.get(item.id)
                  const pct = job && job.totalBytes > 0 ? Math.min(100, (job.downloadedBytes / job.totalBytes) * 100) : 0
                  const triggerText = item.triggerWords?.join(', ') || ''
                  const matchedLocal = localList.find((l) => l.filename.toLowerCase().endsWith(item.filename.toLowerCase()))
                  const isInstalled = item.installed || job?.status === 'completed' || Boolean(matchedLocal)
                  const installedRelPath =
                    item.installedRelPath ||
                    matchedLocal?.filename ||
                    `${item.targetSubdir ? `${item.targetSubdir}/` : ''}${item.filename}`
                  const cachedThumbSrc = item.previewUrl
                    ? `/api/loras/preview?url=${encodeURIComponent(item.previewUrl)}`
                    : undefined
                  const isPaidErr = Boolean(job?.error && (job.error.includes('403') || job.error.includes('付费')))
                  return (
                    <div key={item.id} className="poster-card">
                      {cachedThumbSrc ? (
                        <img
                          className="poster-img"
                          loading="lazy"
                          decoding="async"
                          src={cachedThumbSrc}
                          alt={item.name}
                          onError={(e) => {
                            const img = e.currentTarget
                            if (!img.dataset.fallback && item.previewUrl) {
                              img.dataset.fallback = '1'
                              img.src = item.previewUrl
                            }
                          }}
                          onClick={() => onPreviewImage({ url: item.previewUrl!, title: item.name, prompt: triggerText || item.description })}
                        />
                      ) : (
                        <div className="poster-placeholder">
                          <span className="poster-chip">{item.category || 'Civitai'}</span>
                          <div className="poster-placeholder-title">{item.name}</div>
                        </div>
                      )}

                      <div className="poster-top-left">
                        <span className="poster-chip">LoRA · {item.category}</span>
                        {item.earlyAccess && (
                          <span className="poster-chip" style={{ background: 'rgba(245, 158, 11, 0.85)', color: '#111827', border: 'none' }}>
                            💎 付费抢先
                          </span>
                        )}
                        {isInstalled && <span className="poster-chip ok">已下载</span>}
                      </div>

                      <div className="poster-overlay">
                        <div className="poster-title" title={item.name}>{item.name}</div>
                        <div className="poster-meta">
                          <span>⬇ {item.downloadsCount ?? 0}</span>
                          <span>👍 {item.likes ?? 0}</span>
                        </div>
                        {job && job.status === 'downloading' && (
                          <div>
                            <div className="task-progress-row" style={{ color: '#e2e8f0' }}>
                              <span>{formatMB(job.downloadedBytes)} / {formatMB(job.totalBytes)}</span>
                              <span>{formatMB(job.speedBytesPerSec)}/s</span>
                            </div>
                            <div className="progress-track" style={{ marginTop: 3 }}>
                              <div className="progress-fill" style={{ width: `${pct}%` }} />
                            </div>
                          </div>
                        )}
                        {job?.error && (
                          <div style={{ fontSize: 11, color: isPaidErr ? '#fde68a' : '#fda4af', lineHeight: 1.4, display: 'flex', alignItems: 'center', gap: 5, flexWrap: 'wrap' }}>
                            <span>{isPaidErr ? '💎 需付费/抢先解锁：请先去原站付费后再回来下载' : job.error.slice(0, 56)}</span>
                            {job.error.includes('401') && (
                              <button type="button" className="poster-btn" onClick={() => setAuthHelpOpen(true)}>
                                配置Key
                              </button>
                            )}
                            {isPaidErr && (
                              <a className="poster-btn primary" href={item.guideUrl} target="_blank" rel="noreferrer">
                                去原页付费 ↗
                              </a>
                            )}
                          </div>
                        )}
                        <div className="poster-actions">
                          {!isInstalled && job?.status !== 'downloading' && (
                            <button type="button" className="poster-btn primary" onClick={() => startOnlineDownload(item)}>
                              一键下载
                            </button>
                          )}
                          {job?.status === 'downloading' && (
                            <button type="button" className="poster-btn danger" onClick={() => api.cancelOnlineLora(item.id)}>
                              取消
                            </button>
                          )}
                          {isInstalled && installedRelPath && (
                            <button
                              type="button"
                              className="poster-btn primary"
                              onClick={() =>
                                onUseInStudio({
                                  engine: item.engine,
                                  file: installedRelPath,
                                  strength: item.recommendedStrength,
                                  triggerWords: item.triggerWords
                                })
                              }
                            >
                              去使用
                            </button>
                          )}
                          <a className="poster-btn" href={item.guideUrl} target="_blank" rel="noreferrer">
                            原页 ↗
                          </a>
                          {triggerText && (
                            <button
                              type="button"
                              className="poster-btn"
                              onClick={() => setTriggerModal({ title: item.name, text: triggerText })}
                            >
                              触发词
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
              {hasMoreOnline && (
                <div style={{ textAlign: 'center', marginTop: 18 }}>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={searchingOnline}
                    onClick={() => void handleOnlineSearch(true)}
                  >
                    {searchingOnline ? '加载下一页中...' : `加载更多（当前已加载 ${onlineResults.length} 个）`}
                  </button>
                </div>
              )}
            </div>
          )}

          {onlineResults.length === 0 && !searchingOnline && (
            <div className="card" style={{ textAlign: 'center', padding: 42 }}>
              <div className="card-title">暂未加载到线上 LoRA</div>
              <p className="card-sub" style={{ marginTop: 8 }}>
                点击上方「搜索 / 刷新」加载当前底模热门榜单，或检查「引擎与模型」里的下载代理设置。
              </p>
            </div>
          )}
        </div>
      )}
      {importOpen && (
        <div className="modal-backdrop" onClick={() => !uploading && setImportOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 14 }}>
              <div>
                <h3 className="card-title">拖入导入本地 LoRA（自动归位对应目录）</h3>
                <p className="card-sub">支持一次拖入多个 .safetensors 及同名触发词 .txt / 预览图，自动识别底模并放进对应文件夹。</p>
              </div>
              <button type="button" className="btn btn-sm" disabled={uploading} onClick={() => setImportOpen(false)}>
                关闭
              </button>
            </div>

            <div className="row-2 field">
              <div>
                <div className="field-label">归属引擎</div>
                <select
                  className="select"
                  value={importEngine}
                  onChange={(e) => setImportEngine(e.target.value as 'auto' | EngineId)}
                >
                  <option value="auto">自动识别底模（推荐 · 读取权重头/文件名）</option>
                  <option value="krea2">强制放入 Krea2</option>
                  <option value="moss">强制放入 MOSS</option>
                  <option value="tela">强制放入 Tela (H3)</option>
                </select>
              </div>
              <div>
                <div className="field-label">保存分类子目录</div>
                <input
                  className="input"
                  value={importCategory}
                  onChange={(e) => setImportCategory(e.target.value)}
                  placeholder="例如 画风 / 角色/自定义 / 加速"
                />
              </div>
            </div>

            <div
              className={`dropzone ${dragOver ? 'active' : ''}`}
              onDragOver={(e) => {
                e.preventDefault()
                setDragOver(true)
              }}
              onDragLeave={() => setDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setDragOver(false)
                if (!uploading && e.dataTransfer.files?.length) {
                  void handleImportFiles(e.dataTransfer.files)
                }
              }}
            >
              <div style={{ fontSize: 15, fontWeight: 700, marginBottom: 6 }}>
                {uploading ? '正在流式写入并自动识别底模...' : '把下载好的 LoRA 文件拖到这里'}
              </div>
              <div style={{ fontSize: 12, color: 'var(--text-dim)', marginBottom: 12 }}>
                支持 .safetensors、.txt 触发词、.metadata.json 及 .webp / .png / .jpg 预览图
              </div>
              <label className="btn btn-sm btn-primary">
                或点击选择本地文件
                <input
                  type="file"
                  multiple
                  accept=".safetensors,.txt,.json,.webp,.png,.jpg,.jpeg"
                  hidden
                  disabled={uploading}
                  onChange={(e) => e.target.files?.length && void handleImportFiles(e.target.files)}
                />
              </label>
            </div>

            {importResults.length > 0 && (
              <div className="log-box" style={{ marginTop: 12, maxHeight: 180 }}>
                {importResults.map((r, i) => (
                  <div key={i} style={{ color: r.status === 'ok' ? 'var(--ok)' : 'var(--err)', marginBottom: 4 }}>
                    {r.status === 'ok' ? '✓' : '×'} {r.name} — {r.detail}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {authHelpOpen && (
        <div className="modal-backdrop" onClick={() => setAuthHelpOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">Civitai 本机鉴权状态（防 401）</h3>
                <p className="card-sub">密钥仅在系统级存储并由本机后端直读，网页与配置文件绝不保存明文。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setAuthHelpOpen(false)}>
                关闭
              </button>
            </div>

            <div style={{ marginBottom: 12 }}>
              当前状态：{' '}
              <span className={`badge ${civitaiAuth?.configured ? 'badge-ok' : 'badge-warn'}`}>
                {civitaiAuth?.configured
                  ? `已启用（来源：${civitaiAuth.source === 'env' ? '环境变量 CIVITAI_API_KEY' : 'Windows 凭据管理器'}）`
                  : '未配置（当前为匿名模式，部分模型下载会返回 HTTP 401）'}
              </span>
            </div>

            <div className="guide-box" style={{ marginTop: 0 }}>
              <div style={{ fontWeight: 700, marginBottom: 8 }}>3 步完成配置（只需一次，无需重启服务）：</div>
              <div style={{ lineHeight: 1.85 }}>
                <strong>第 1 步：</strong>打开{' '}
                <a href="https://civitai.com/user/account" target="_blank" rel="noreferrer">
                  Civitai 账号设置 ↗
                </a>
                ，滑到底部 <strong>API Keys</strong> 点 <code>+ Add API key</code> 复制生成的 Key。<br />
                <strong>第 2 步：</strong>点下方「打开 Windows 凭据管理器」→ 切到 <strong>Windows 凭据</strong> → 点 <strong>添加普通凭据</strong>：<br />
                &nbsp;&nbsp;&nbsp;· Internet 或网络地址：
                <span className="mono">{civitaiAuth?.targetName || 'DSS-Art-Studio-Civitai'}</span>{' '}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ padding: '1px 6px' }}
                  onClick={async () => {
                    const name = civitaiAuth?.targetName || 'DSS-Art-Studio-Civitai'
                    await navigator.clipboard.writeText(name)
                    onToast(`已复制凭据名：${name}`)
                  }}
                >
                  复制
                </button>
                <br />
                &nbsp;&nbsp;&nbsp;· 用户名：<span className="mono">Civitai</span><br />
                &nbsp;&nbsp;&nbsp;· 密码：粘贴刚复制的 Civitai API Key → 点确定保存。<br />
                <strong>第 3 步：</strong>回到这里点下方 <strong>「重新检测本机凭据」</strong> 即刻生效！（也可改用系统环境变量 <span className="mono">CIVITAI_API_KEY</span>）
              </div>
            </div>

            <div className="actions-bar">
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  try {
                    await api.openCredentialManager()
                  } catch (e) {
                    onToast(e instanceof Error ? e.message : String(e))
                  }
                }}
              >
                打开 Windows 凭据管理器
              </button>
              <a className="btn btn-sm" href="https://civitai.com/user/account" target="_blank" rel="noreferrer">
                获取 Civitai API Key ↗
              </a>
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={async () => {
                  const st = await api.refreshCivitaiAuth()
                  setCivitaiAuth(st)
                  onToast(st.configured ? '已检测到 Civitai API Key，立即生效！' : '尚未检测到凭据，请核对名称 DSS-Art-Studio-Civitai。')
                  if (st.configured) void handleOnlineSearch(false)
                }}
              >
                重新检测本机凭据
              </button>
            </div>
          </div>
        </div>
      )}

      {triggerModal && (
        <div className="modal-backdrop" onClick={() => setTriggerModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">{triggerModal.title}</h3>
                <p className="card-sub">LoRA 完整触发词</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={async () => {
                    await navigator.clipboard.writeText(triggerModal.text)
                    onToast('已复制完整触发词！')
                  }}
                >
                  一键复制
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setTriggerModal(null)}>
                  关闭
                </button>
              </div>
            </div>
            <div className="log-box" style={{ maxHeight: 360, fontSize: 12.5, color: 'var(--text)' }}>
              {triggerModal.text}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
