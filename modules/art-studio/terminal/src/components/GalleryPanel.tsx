import React from 'react'
import { api } from '../api'
import type { ArtworkVersion } from '../types'
import type { ChainedInput } from './StudioPanel'

interface GalleryPanelProps {
  items: ArtworkVersion[]
  onChain: (input: ChainedInput) => void
  onRefresh: () => Promise<void>
  onToast: (msg: string) => void
}

export const GalleryPanel: React.FC<GalleryPanelProps> = ({ items, onChain, onRefresh, onToast }) => {
  if (items.length === 0) {
    return (
      <div className="card" style={{ textAlign: 'center', padding: 48 }}>
        <h3 className="card-title">作品版本库还是空的</h3>
        <p className="card-sub" style={{ marginTop: 8 }}>
          在「创作台」生成任意图片或视频后，每份成品会连同提示词、引擎版本、LoRA 和耗时一起永久归档在这里，并支持一键流转到下一步。
        </p>
      </div>
    )
  }

  return (
    <div className="gallery-grid">
      {items.map((item) => {
        const mediaUrl = `/files/outputs/${item.relativePath}`
        return (
          <div key={item.id} className="gallery-card">
            <div className="gallery-media">
              {item.mediaType === 'image' ? (
                <img src={mediaUrl} alt={item.id} />
              ) : (
                <video src={mediaUrl} controls playsInline />
              )}
            </div>
            <div className="gallery-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="badge badge-info">
                  {item.engine.toUpperCase()} · {item.mode}
                </span>
                <span style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>
                  {(item.durationMs / 1000).toFixed(1)}s · {(item.sizeBytes / 1024 / 1024).toFixed(2)} MB
                </span>
              </div>
              <div className="gallery-prompt" title={item.prompt}>
                {item.prompt || '（超分辨率放大成品）'}
              </div>
              <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>
                {item.id}
                {item.sourceVersionId ? ` ← ${item.sourceVersionId}` : ''}
              </div>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 'auto', paddingTop: 6 }}>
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
                      去 MOSS 蒙版改图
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
                      设为 Tela 首帧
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
                  RelayVSR 2x 超分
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
  )
}
