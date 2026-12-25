import React, { useEffect, useState } from 'react'

export interface LightboxImage {
  url: string
  title?: string
  prompt?: string
  downloadName?: string
}

export const ImageLightbox: React.FC<{
  image: LightboxImage | null
  onClose: () => void
  onPrev?: () => void
  onNext?: () => void
}> = ({ image, onClose, onPrev, onNext }) => {
  const [scale, setScale] = useState(1)
  const [showPrompt, setShowPrompt] = useState(false)
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    setScale(1)
    setShowPrompt(false)
    setCopied(false)
    if (!image) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && onPrev) onPrev()
      if (e.key === 'ArrowRight' && onNext) onNext()
      if (e.key === '+' || e.key === '=') setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))
      if (e.key === '-') setScale((s) => Math.max(0.25, Number((s - 0.25).toFixed(2))))
      if (e.key === '0') setScale(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [image, onClose, onPrev, onNext])

  if (!image) return null

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-title">{image.title || '图片高清预览'}</div>
        <div className="lightbox-controls">
          {onPrev && (
            <button type="button" className="btn btn-sm" onClick={onPrev} title="上一张 (←)">
              ← 上一张
            </button>
          )}
          {onNext && (
            <button type="button" className="btn btn-sm" onClick={onNext} title="下一张 (→)">
              下一张 →
            </button>
          )}
          <button type="button" className="btn btn-sm" onClick={() => setScale((s) => Math.max(0.25, Number((s - 0.25).toFixed(2))))}>
            −
          </button>
          <span className="lightbox-zoom">{Math.round(scale * 100)}%</span>
          <button type="button" className="btn btn-sm" onClick={() => setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))}>
            +
          </button>
          <button type="button" className="btn btn-sm" onClick={() => setScale(1)}>
            适应
          </button>
          {image.prompt && (
            <button
              type="button"
              className={`btn btn-sm ${showPrompt ? 'btn-primary' : ''}`}
              onClick={() => setShowPrompt((v) => !v)}
            >
              {showPrompt ? '隐藏提示词' : '查看提示词'}
            </button>
          )}
          <a className="btn btn-sm btn-primary" href={image.url} download={image.downloadName || 'artwork.png'}>
            下载原图
          </a>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭 (ESC)
          </button>
        </div>
      </div>

      <div className="lightbox-body" onClick={(e) => e.stopPropagation()}>
        <div
          className="lightbox-stage"
          onClick={onClose}
          onWheel={(e) => {
            e.preventDefault()
            const delta = e.deltaY < 0 ? 0.15 : -0.15
            setScale((s) => Math.min(4, Math.max(0.25, Number((s + delta).toFixed(2)))))
          }}
        >
          <img
            src={image.url}
            alt={image.title || 'preview'}
            onClick={(e) => e.stopPropagation()}
            style={{ transform: `scale(${scale})`, transition: 'transform 0.14s ease-out' }}
          />
        </div>

        {showPrompt && image.prompt && (
          <aside className="lightbox-sidebar">
            <div className="lightbox-sidebar-head">
              <span>创作提示词</span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  await navigator.clipboard.writeText(image.prompt || '')
                  setCopied(true)
                  window.setTimeout(() => setCopied(false), 1800)
                }}
              >
                {copied ? '已复制 ✓' : '复制'}
              </button>
            </div>
            <div className="lightbox-sidebar-text">{image.prompt}</div>
          </aside>
        )}
      </div>
    </div>
  )
}
