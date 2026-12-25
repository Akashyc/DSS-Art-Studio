import React, { useEffect, useRef, useState } from 'react'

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
  const [offset, setOffset] = useState({ x: 0, y: 0 })
  const [dragging, setDragging] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [copied, setCopied] = useState(false)
  const dragStartRef = useRef<{ x: number; y: number; ox: number; oy: number } | null>(null)
  const didDragRef = useRef(false)

  const resetView = () => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
  }

  useEffect(() => {
    setScale(1)
    setOffset({ x: 0, y: 0 })
    setDragging(false)
    setShowPrompt(false)
    setCopied(false)
    if (!image) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      if (e.key === 'ArrowLeft' && onPrev) onPrev()
      if (e.key === 'ArrowRight' && onNext) onNext()
      if (e.key === '+' || e.key === '=') setScale((s) => Math.min(5, Number((s + 0.25).toFixed(2))))
      if (e.key === '-') {
        setScale((s) => {
          const next = Math.max(0.25, Number((s - 0.25).toFixed(2)))
          if (next <= 1) setOffset({ x: 0, y: 0 })
          return next
        })
      }
      if (e.key === '0') resetView()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [image, onClose, onPrev, onNext])

  if (!image) return null

  const zoomBy = (delta: number) => {
    setScale((s) => {
      const next = Math.min(5, Math.max(0.25, Number((s + delta).toFixed(2))))
      if (next <= 1) setOffset({ x: 0, y: 0 })
      return next
    })
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLImageElement>) => {
    if (e.button !== 0 || scale <= 1) return
    e.preventDefault()
    e.stopPropagation()
    dragStartRef.current = { x: e.clientX, y: e.clientY, ox: offset.x, oy: offset.y }
    didDragRef.current = false
    setDragging(true)
    e.currentTarget.setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLImageElement>) => {
    if (!dragStartRef.current) return
    const dx = e.clientX - dragStartRef.current.x
    const dy = e.clientY - dragStartRef.current.y
    if (Math.abs(dx) > 3 || Math.abs(dy) > 3) didDragRef.current = true
    setOffset({ x: dragStartRef.current.ox + dx, y: dragStartRef.current.oy + dy })
  }

  const handlePointerUp = () => {
    dragStartRef.current = null
    setDragging(false)
  }

  return (
    <div className="lightbox-backdrop" onClick={onClose}>
      <div className="lightbox-toolbar" onClick={(e) => e.stopPropagation()}>
        <div className="lightbox-title">
          {image.title || '图片高清预览'}
          <span style={{ marginLeft: 10, fontSize: 11.5, fontWeight: 400, color: '#94a3b8' }}>
            滚轮缩放 · 放大后按住拖拽 · 双击切换 200%
          </span>
        </div>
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
          <button type="button" className="btn btn-sm" onClick={() => zoomBy(-0.25)}>
            −
          </button>
          <span className="lightbox-zoom">{Math.round(scale * 100)}%</span>
          <button type="button" className="btn btn-sm" onClick={() => zoomBy(0.25)}>
            +
          </button>
          <button type="button" className="btn btn-sm" onClick={resetView}>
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
          onClick={() => {
            if (!didDragRef.current) onClose()
            didDragRef.current = false
          }}
          onWheel={(e) => {
            e.preventDefault()
            zoomBy(e.deltaY < 0 ? 0.2 : -0.2)
          }}
        >
          <img
            src={image.url}
            alt={image.title || 'preview'}
            draggable={false}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onDoubleClick={(e) => {
              e.stopPropagation()
              if (scale > 1) {
                resetView()
              } else {
                setScale(2)
              }
            }}
            onClick={(e) => e.stopPropagation()}
            style={{
              transform: `translate3d(${offset.x}px, ${offset.y}px, 0) scale(${scale})`,
              transition: dragging ? 'none' : 'transform 0.14s ease-out',
              cursor: scale > 1 ? (dragging ? 'grabbing' : 'grab') : 'zoom-in',
              userSelect: 'none',
              touchAction: 'none'
            }}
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
