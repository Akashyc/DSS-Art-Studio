import React, { useEffect, useState } from 'react'
import { api } from '../api'
import type { ArtworkVersion } from '../types'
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
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [exportingCollage, setExportingCollage] = useState(false)

  useEffect(() => {
    void api
      .getOutputDir()
      .then((res) => {
        setOutputDir(res.outputDir)
        setDefaultDir(res.defaultOutputDir)
      })
      .catch(() => {})
  }, [])

  const handleSaveDir = async (target: string) => {
    setSavingDir(true)
    try {
      const res = await api.saveOutputDir(target)
      setOutputDir(res.outputDir)
      await onRefresh()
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

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card">
        <div className="card-header" style={{ marginBottom: 12 }}>
          <div>
            <h2 className="card-title">作品输出目录与对比拼图</h2>
            <p className="card-sub">
              勾选 2–4 张图片可一键合成带参数水印的对比大图；点击任意作品「复现参数」可将整套参数带回创作台。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {selectedIds.length >= 2 && (
              <button type="button" className="btn btn-sm btn-primary" disabled={exportingCollage} onClick={handleExportCollage}>
                {exportingCollage ? '拼图合成中...' : `导出 ${selectedIds.length} 图对比拼图 PNG`}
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
              在资源管理器中打开
            </button>
            {defaultDir && outputDir !== defaultDir && (
              <button type="button" className="btn btn-sm" onClick={() => handleSaveDir('')}>
                恢复默认目录
              </button>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <input
            className="input mono"
            value={outputDir}
            onChange={(e) => setOutputDir(e.target.value)}
            placeholder="例如 C:\Workspace\DSS-Soul-System\DSS-Art-Studio\data\outputs"
          />
          <button
            type="button"
            className="btn btn-primary"
            disabled={savingDir}
            onClick={() => handleSaveDir(outputDir)}
          >
            {savingDir ? '保存中...' : '保存输出目录'}
          </button>
        </div>
      </div>

      {items.length === 0 ? (
        <div className="card" style={{ textAlign: 'center', padding: 52 }}>
          <h3 className="card-title">作品版本库还是空的</h3>
          <p className="card-sub" style={{ marginTop: 8 }}>
            在「创作台」生成任意图片或视频后，每份成品会连同提示词、引擎版本、LoRA 和耗时一起归档在这里；点击图片可全屏放大查看。
          </p>
        </div>
      ) : (
        <div className="gallery-grid">
          {items.map((item) => {
            const mediaUrl = `/files/outputs/${item.relativePath}`
            const isSelected = selectedIds.includes(item.id)
            return (
              <div key={item.id} className="gallery-card" style={isSelected ? { borderColor: 'var(--accent)', boxShadow: '0 0 0 1px var(--accent)' } : undefined}>
                <div className="gallery-media">
                  {item.mediaType === 'image' ? (
                    <>
                      <img
                        src={mediaUrl}
                        alt={item.id}
                        title="点击全屏放大查看"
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
                        className={`fav-star-btn ${isSelected ? 'active' : ''}`}
                        title={isSelected ? '取消对比勾选' : '勾选加入 2–4 图对比拼图'}
                        onClick={() => toggleSelect(item.id)}
                      >
                        {isSelected ? '✓' : '+'}
                      </button>
                    </>
                  ) : (
                    <video src={mediaUrl} controls playsInline />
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
                      复现参数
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
                          Tela 首帧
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
                    <a className="btn btn-sm" href={mediaUrl} download={item.filename}>
                      下载
                    </a>
                    <button
                      type="button"
                      className="btn btn-sm btn-danger"
                      onClick={async () => {
                        if (!window.confirm(`确认删除作品版本 ${item.id}？`)) return
                        await api.deleteGalleryItem(item.id)
                        setSelectedIds((prev) => prev.filter((x) => x !== item.id))
                        await onRefresh()
                        onToast(`已删除版本 ${item.id}`)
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
    </div>
  )
}
