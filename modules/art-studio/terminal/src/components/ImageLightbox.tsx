import React, { useEffect, useState } from 'react'

export interface LightboxImage {
  url: string
  title?: string
  prompt?: string
  downloadName?: string
}

export const ImageLightbox: React.FC<{ image: LightboxImage | null; onClose: () => void }> = ({ image, onClose }) => {
  const [scale, setScale] = useState(1)

  useEffect(() => {
    setScale(1)
    if (!image) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === '+' || e.key === '=') setScale((s) => Math.min(4, Number((s + 0.25).toFixed(2))))
      if (e.key === '-') setScale((s) => Math.max(0.25, Number((s - 0.25).toFixed(2))))
      if (e.key === '0') setScale(1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [image, onClose])

  if (!image) return null

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-title">{image.title || '图片高清预览'}</div>
        <div className="lightbox-controls">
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
          <a className="btn btn-sm btn-primary" href={image.url} download={image.downloadName || 'artwork.png'}>
            下载原图
          </a>
          <button type="button" className="btn btn-sm" onClick={onClose}>
            关闭 (ESC)
          </button>
        </div>
      </div>

      <div
        className="lightbox-stage"
        onClick={(e) => e.stopPropagation()}
        onWheel={(e) => {
          e.preventDefault()
          const delta = e.deltaY < 0 ? 0.15 : -0.15
          setScale((s) => Math.min(4, Math.max(0.25, Number((s + delta).toFixed(2)))))
        }}
      >
        <img
          src={image.url}
          alt={image.title || 'preview'}
          style={{ transform: `scale(${scale})`, transition: 'transform 0.14s ease-out' }}
        />
      </div>

      {image.prompt && (
        <div className="lightbox-caption" onClick={(e) => e.stopPropagation()}>
          {image.prompt}
        </div>
      )}
    </div>
  )
}
