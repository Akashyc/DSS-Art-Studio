import React, { useMemo, useState } from 'react'
import type { DiscoveredModelFile, EngineId } from '../types'

interface LoraPickerModalProps {
  open: boolean
  engine: EngineId
  targetIdx: number | null
  availableLoras: DiscoveredModelFile[]
  selectedFiles: string[]
  favSet: Set<string>
  onPick: (filename: string, displayName?: string) => void
  onAppendTrigger: (triggerText: string) => void
  onClose: () => void
}

export const LoraPickerModal: React.FC<LoraPickerModalProps> = ({
  open,
  engine,
  targetIdx,
  availableLoras,
  selectedFiles,
  favSet,
  onPick,
  onAppendTrigger,
  onClose
}) => {
  const [category, setCategory] = useState('全部')
  const [search, setSearch] = useState('')

  const categories = useMemo(() => {
    const set = new Set<string>(['全部', '★ 已收藏'])
    for (const f of availableLoras) {
      set.add(f.category || '未分类')
    }
    return Array.from(set)
  }, [availableLoras])

  const filteredLoras = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = availableLoras.filter((f) => {
      const cat = f.category || '未分类'
      if (category === '★ 已收藏' && !favSet.has(`${engine}:${f.filename}`)) return false
      if (category !== '全部' && category !== '★ 已收藏' && cat !== category) return false
      if (!q) return true
      return (
        (f.displayName || '').toLowerCase().includes(q) ||
        f.filename.toLowerCase().includes(q) ||
        (f.triggerWords || []).some((w) => w.toLowerCase().includes(q))
      )
    })
    return list.sort((a, b) => {
      const fa = favSet.has(`${engine}:${a.filename}`) ? 0 : 1
      const fb = favSet.has(`${engine}:${b.filename}`) ? 0 : 1
      return fa - fb
    })
  }, [availableLoras, category, search, favSet, engine])

  if (!open) return null

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="picker-modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="card-title">
              {targetIdx !== null
                ? `更换 ${engine.toUpperCase()} LoRA（第 ${targetIdx + 1} 槽位）`
                : `可视化挑选 ${engine.toUpperCase()} LoRA（点击海报即可添加或取消）`}
            </h3>
            <p className="card-sub">
              共 {filteredLoras.length} 个可选 · 收藏项自动置顶 · 当前已挂 {selectedFiles.length} 个
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <input
              className="input"
              style={{ width: 240, padding: '7px 11px' }}
              placeholder="搜索中文名、文件名或触发词..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={onClose}>
              完成 ({selectedFiles.length})
            </button>
          </div>
        </div>

        <div className="size-chips">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              className={`size-chip ${category === cat ? 'active' : ''}`}
              onClick={() => setCategory(cat)}
            >
              {cat}
            </button>
          ))}
        </div>

        <div className="picker-modal-body">
          {filteredLoras.length === 0 ? (
            <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)', fontSize: 13 }}>
              当前筛选条件下暂无 {engine.toUpperCase()} 本地 LoRA
            </div>
          ) : (
            <div className="civitai-grid picker-grid">
              {filteredLoras.map((item) => {
                const titleText = item.displayName || item.filename
                const isPicked = selectedFiles.includes(item.filename)
                const isFav = favSet.has(`${engine}:${item.filename}`)
                const triggerText = item.triggerWords?.join(', ') || ''
                return (
                  <div
                    key={item.filename}
                    className={`poster-card ${isPicked ? 'selected' : ''}`}
                    style={{ cursor: 'pointer' }}
                    onClick={() => onPick(item.filename, titleText)}
                  >
                    {item.previewUrl ? (
                      <img className="poster-img" loading="lazy" decoding="async" src={item.previewUrl} alt={titleText} />
                    ) : (
                      <div className="poster-placeholder">
                        <span className="poster-chip">{item.category || 'LoRA'}</span>
                        <div className="poster-placeholder-title">{titleText.replace(/^\[[^\]]+\]\s*/, '')}</div>
                      </div>
                    )}

                    <div className="poster-top-left">
                      <span className="poster-chip">{item.category || 'LoRA'}</span>
                      {isPicked && <span className="poster-chip ok">✓ 已选用</span>}
                    </div>

                    {isFav && (
                      <span className="fav-star-btn active" style={{ pointerEvents: 'none' }} title="已收藏">
                        ★
                      </span>
                    )}

                    <div className="poster-overlay">
                      <div className="poster-title" title={titleText}>{titleText}</div>
                      <div className="poster-meta">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {item.filename.split('/').pop()}
                        </span>
                        <span>{(item.sizeBytes / 1024 / 1024).toFixed(0)} MB</span>
                      </div>
                      <div className="poster-actions">
                        <button
                          type="button"
                          className={`poster-btn ${isPicked ? 'danger' : 'primary'}`}
                          onClick={(e) => {
                            e.stopPropagation()
                            onPick(item.filename, titleText)
                          }}
                        >
                          {targetIdx !== null ? '选这个' : isPicked ? '取消选用' : '+ 选用'}
                        </button>
                        {triggerText && (
                          <button
                            type="button"
                            className="poster-btn"
                            title={`追加触发词：${triggerText}`}
                            onClick={(e) => {
                              e.stopPropagation()
                              onAppendTrigger(triggerText)
                            }}
                          >
                            + 触发词
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  )
}
