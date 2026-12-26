import React, { useEffect, useMemo, useState } from 'react'
import { api } from '../api'
import type { ArtworkVersion, EngineId } from '../types'
import { exportComparisonCollage } from '../utils/collage'
import type { LightboxImage } from './ImageLightbox'
import type { ChainedInput } from './StudioPanel'

interface GalleryPanelProps {
  items: ArtworkVersion[]
  onChain: (input: ChainedInput) => void
  onReplay: (version: ArtworkVersion) => void
  onRefresh: () => Promise<void>
  onToast: (msg: string) => void
  onPreviewImage: (img: LightboxImage) => void
}

const FAV_STORAGE_KEY = 'dss-art-studio-fav-artworks'

export const GalleryPanel: React.FC<GalleryPanelProps> = ({
  items,
  onChain,
  onReplay,
  onRefresh,
  onToast,
  onPreviewImage
}) => {
  const [outputDir, setOutputDir] = useState('')
  const [defaultDir, setDefaultDir] = useState('')
  const [savingDir, setSavingDir] = useState(false)
  const [dirModalOpen, setDirModalOpen] = useState(false)
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [exportingCollage, setExportingCollage] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [splitPos, setSplitPos] = useState(50)

  const [engineFilter, setEngineFilter] = useState<'all' | EngineId>('all')
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all')
  const [favOnly, setFavOnly] = useState(false)
  const [search, setSearch] = useState('')
  const [favIds, setFavIds] = useState<string[]>(() => {
    try {
      const raw = window.localStorage.getItem(FAV_STORAGE_KEY)
      return raw ? (JSON.parse(raw) as string[]) : []
    } catch {
      return []
    }
  })

  useEffect(() => {
    void api
      .getOutputDir()
      .then((res) => {
        setOutputDir(res.outputDir)
        setDefaultDir(res.defaultOutputDir)
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    if (!compareOpen && !dirModalOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setCompareOpen(false)
        setDirModalOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [compareOpen, dirModalOpen])

  const toggleFav = (id: string) => {
    setFavIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
      window.localStorage.setItem(FAV_STORAGE_KEY, JSON.stringify(next))
      return next
    })
  }

  const handleSaveDir = async (target: string) => {
    setSavingDir(true)
    try {
      const res = await api.saveOutputDir(target)
      setOutputDir(res.outputDir)
      await onRefresh()
      setDirModalOpen(false)
      onToast(`作品输出目录已更新：${res.outputDir}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingDir(false)
    }
  }

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id)
      if (prev.length >= 4) {
        onToast('对比拼图最多勾选 4 张图片。')
        return prev
      }
      return [...prev, id]
    })
  }

  const handleExportCollage = async () => {
    const picked = items.filter((i) => selectedIds.includes(i.id))
    setExportingCollage(true)
    try {
      await exportComparisonCollage(picked)
      onToast(`已导出 ${picked.length} 图对比拼图 PNG！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setExportingCollage(false)
    }
  }

  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase()
    const favSet = new Set(favIds)
    return items
      .filter((item) => {
        if (engineFilter !== 'all' && item.engine !== engineFilter) return false
        if (mediaFilter !== 'all' && item.mediaType !== mediaFilter) return false
        if (favOnly && !favSet.has(item.id)) return false
        if (!q) return true
        return (
          (item.prompt || '').toLowerCase().includes(q) ||
          item.id.toLowerCase().includes(q) ||
          item.mode.toLowerCase().includes(q)
        )
      })
      .sort((a, b) => {
        const fa = favSet.has(a.id) ? 0 : 1
        const fb = favSet.has(b.id) ? 0 : 1
        if (fa !== fb) return fa - fb
        return 0
      })
  }, [items, engineFilter, mediaFilter, favOnly, search, favIds])

  const selectedImages = useMemo(
    () => items.filter((i) => selectedIds.includes(i.id) && i.mediaType === 'image'),
    [items, selectedIds]
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="card-title">作品库 · 历史版本与对比审阅 ({filteredItems.length} / {items.length})</h2>
            <p className="card-sub">
              勾选 2 张图可开启「A/B 滑动对比」，勾选 2–4 张可导出带参数水印的对比拼图；灯箱内支持 ←/→ 键连续翻图。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {selectedImages.length === 2 && (
              <button
                type="button"
                className="btn btn-sm btn-primary"
                onClick={() => {
                  setSplitPos(50)
                  setCompareOpen(true)
                }}
              >
                ↔ A/B 滑动对比
              </button>
            )}
            {selectedImages.length >= 2 && (
              <button type="button" className="btn btn-sm" disabled={exportingCollage} onClick={handleExportCollage}>
                {exportingCollage ? '拼图合成中...' : `导出 ${selectedImages.length} 图拼图`}
              </button>
            )}
            {selectedIds.length > 0 && (
              <button type="button" className="btn btn-sm" onClick={() => setSelectedIds([])}>
                取消勾选 ({selectedIds.length})
              </button>
            )}
            <button
              type="button"
              className="btn btn-sm"
              onClick={async () => {
                try {
                  await api.openOutputDir()
                } catch (e) {
                  onToast(e instanceof Error ? e.message : String(e))
                }
              }}
            >
              打开文件夹
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setDirModalOpen(true)}>
              ⚙ 输出目录
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div className="seg-control">
            {(['all', 'tela', 'krea2', 'moss'] as const).map((eng) => (
              <button
                key={eng}
                type="button"
                className={`seg-btn ${engineFilter === eng ? 'active' : ''}`}
                onClick={() => setEngineFilter(eng)}
              >
                {eng === 'all' ? '全部引擎' : eng.toUpperCase()}
              </button>
            ))}
          </div>
          <div className="seg-control">
            {([
              ['all', '全部'],
              ['image', '图片'],
              ['video', '视频']
            ] as const).map(([m, label]) => (
              <button
                key={m}
                type="button"
                className={`seg-btn ${mediaFilter === m ? 'active' : ''}`}
                onClick={() => setMediaFilter(m)}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={`size-chip ${favOnly ? 'active' : ''}`}
            onClick={() => setFavOnly((v) => !v)}
          >
            ★ 仅看收藏 ({favIds.length})
          </button>
          <input
            className="input"
            style={{ flex: 1, minWidth: 200, maxWidth: 340, padding: '7px 11px' }}
            placeholder="搜索提示词、模式或版本号..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>
      </div>

      {filteredItems.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 52 }}>
          <h3 className="card-title">{items.length === 0 ? '作品版本库还是空的' : '没有匹配当前筛选的作品'}</h3>
          <p className="card-sub" style={{ marginTop: 8 }}>
            {items.length === 0
              ? '在「创作台」生成任意图片或视频后，每份成品会连同提示词、引擎版本、LoRA 和耗时一起归档在这里。'
              : '可以清空搜索关键词或切换「全部引擎」查看全部作品。'}
          </p>
        </div>
      ) : (
        <div className="gallery-grid">
          {filteredItems.map((item) => {
            const mediaUrl = `/files/outputs/${item.relativePath}`
            const thumbUrl = `/files/thumbs/${item.id}.webp`
            const isSelected = selectedIds.includes(item.id)
            const isFav = favIds.includes(item.id)
            return (
              <div
                key={item.id}
                className="gallery-card"
                style={isSelected ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : undefined}
              >
                <div className="gallery-media">
                  {item.mediaType === 'image' ? (
                    <>
                      <img
                        src={thumbUrl}
                        loading="lazy"
                        decoding="async"
                        alt={item.id}
                        title="点击全屏放大查看原图"
                        onError={(e) => {
                          const img = e.currentTarget
                          if (!img.dataset.fallback) {
                            img.dataset.fallback = '1'
                            img.src = mediaUrl
                          }
                        }}
                        onClick={() =>
                          onPreviewImage({
                            url: mediaUrl,
                            title: `${item.engine.toUpperCase()} · ${item.mode} · ${item.id}`,
                            prompt: item.prompt,
                            downloadName: item.filename
                          })
                        }
                      />
                      <button
                        type="button"
                        className={`fav-star-btn ${isFav ? 'active' : ''}`}
                        style={{ right: 'auto', left: 10 }}
                        title={isFav ? '取消收藏' : '收藏并置顶'}
                        onClick={() => toggleFav(item.id)}
                      >
                        {isFav ? '★' : '☆'}
                      </button>
                      <button
                        type="button"
                        className={`fav-star-btn ${isSelected ? 'active' : ''}`}
                        title={isSelected ? '取消对比勾选' : '勾选加入 A/B 对比或 2–4 图拼图'}
                        onClick={() => toggleSelect(item.id)}
                      >
                        {isSelected ? '✓' : '+'}
                      </button>
                    </>
                  ) : (
                    <video src={mediaUrl} controls playsInline preload="metadata" />
                  )}
                </div>
                <div className="gallery-body">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="badge badge-info">
                      {item.engine.toUpperCase()} · {item.mode}
                    </span>
                    <span style={{ fontSize: 11.5, color: 'var(--text-dim)', whiteSpace: 'nowrap' }}>
                      {(item.durationMs / 1000).toFixed(1)}s · {(item.sizeBytes / 1024 / 1024).toFixed(2)} MB
                    </span>
                  </div>
                  <div className="gallery-prompt" title={item.prompt}>
                    {item.prompt || '（超分辨率放大成品）'}
                  </div>
                  <div className="mono lora-card-path" title={item.id}>
                    {item.id}
                    {item.sourceVersionId ? ` ← ${item.sourceVersionId}` : ''}
                  </div>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 6 }}>
                    <button type="button" className="btn btn-sm btn-primary" onClick={() => onReplay(item)}>
                      复现配方
                    </button>
                    {item.mediaType === 'image' && (
                      <>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            onChain({
                              engine: 'moss',
                              mode: 'moss-inpaint',
                              filePath: item.fullPath,
                              previewUrl: mediaUrl,
                              sourceVersionId: item.id,
                              promptHint: item.prompt
                            })
                          }
                        >
                          MOSS 改图
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            onChain({
                              engine: 'tela',
                              mode: 'tela-video',
                              filePath: item.fullPath,
                              previewUrl: mediaUrl,
                              sourceVersionId: item.id,
                              promptHint: item.prompt
                            })
                          }
                        >
                          转 H3 视频
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() =>
                        onChain({
                          engine: 'tela',
                          mode: 'tela-upscale',
                          filePath: item.fullPath,
                          previewUrl: mediaUrl,
                          sourceVersionId: item.id
                        })
                      }
                    >
                      2x 超分
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={async () => {
                        if (!window.confirm(`确认删除作品 ${item.id}？该操作不可撤销。`)) return
                        try {
                          await api.deleteGalleryItem(item.id)
                          setSelectedIds((prev) => prev.filter((x) => x !== item.id))
                          await onRefresh()
                          onToast(`已删除作品 ${item.id}`)
                        } catch (e) {
                          onToast(e instanceof Error ? e.message : String(e))
                        }
                      }}
                    >
                      删除
                    </button>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}

      {/* 输出目录设置弹窗 */}
      {dirModalOpen && (
        <div className="modal-backdrop" onClick={() => setDirModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">作品输出目录设置</h3>
                <p className="card-sub">自定义生成成品的本机保存路径，切换后会自动扫描该目录已有作品。</p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setDirModalOpen(false)}>
                关闭
              </button>
            </div>
            <div className="field">
              <div className="field-label">输出文件夹绝对路径</div>
              <input
                className="input mono"
                value={outputDir}
                onChange={(e) => setOutputDir(e.target.value)}
                placeholder="例如 D:\ArtOutputs"
              />
            </div>
            <div className="actions-bar">
              <button type="button" className="btn btn-sm btn-primary" disabled={savingDir} onClick={() => handleSaveDir(outputDir)}>
                {savingDir ? '保存中...' : '保存目录'}
              </button>
              {defaultDir && outputDir !== defaultDir && (
                <button type="button" className="btn btn-sm" disabled={savingDir} onClick={() => handleSaveDir('')}>
                  恢复默认目录
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* A/B 左右滑动对比弹窗 */}
      {compareOpen && selectedImages.length === 2 && (
        <div className="modal-backdrop" onClick={() => setCompareOpen(false)}>
          <div className="picker-modal-card" style={{ maxWidth: 960 }} onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">A / B 细节滑动对比</h3>
                <p className="card-sub">
                  左图 A：{selectedImages[0].engine.toUpperCase()} · {selectedImages[0].id} ｜ 右图 B：{selectedImages[1].engine.toUpperCase()} · {selectedImages[1].id}
                </p>
              </div>
              <button type="button" className="btn btn-sm" onClick={() => setCompareOpen(false)}>
                关闭 (ESC)
              </button>
            </div>
            <div
              style={{
                position: 'relative',
                width: '100%',
                maxHeight: '68vh',
                aspectRatio: '4 / 3',
                borderRadius: 12,
                overflow: 'hidden',
                background: '#05070d',
                border: '1px solid var(--border-strong)',
                userSelect: 'none'
              }}
            >
              <img
                src={`/files/outputs/${selectedImages[1].relativePath}`}
                alt="B"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', objectFit: 'contain' }}
              />
              <div
                style={{
                  position: 'absolute',
                  inset: 0,
                  clipPath: `inset(0 ${100 - splitPos}% 0 0)`
                }}
              >
                <img
                  src={`/files/outputs/${selectedImages[0].relativePath}`}
                  alt="A"
                  style={{ width: '100%', height: '100%', objectFit: 'contain' }}
                />
              </div>
              <div
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  left: `${splitPos}%`,
                  width: 2,
                  background: '#38bdf8',
                  boxShadow: '0 0 10px rgba(56,189,248,0.8)',
                  pointerEvents: 'none'
                }}
              />
              <span className="poster-chip" style={{ position: 'absolute', top: 10, left: 10 }}>
                A · {selectedImages[0].engine.toUpperCase()}
              </span>
              <span className="poster-chip" style={{ position: 'absolute', top: 10, right: 10 }}>
                B · {selectedImages[1].engine.toUpperCase()}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginTop: 12 }}>
              <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>拖动滑块对比细节</span>
              <input
                type="range"
                min={0}
                max={100}
                value={splitPos}
                onChange={(e) => setSplitPos(Number(e.target.value))}
                style={{ flex: 1 }}
              />
              <span className="mono" style={{ fontSize: 12, minWidth: 38 }}>{splitPos}%</span>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
