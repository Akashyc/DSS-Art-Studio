import React, { useEffect, useRef, useState } from 'react'

interface RefCropModalProps {
  nativeSize?: boolean
  imageUrl: string | null
  onApply: (croppedFile: File) => Promise<void>
  onClose: () => void
}

interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const RefCropModal: React.FC<RefCropModalProps> = ({ imageUrl, onApply, onClose, nativeSize }) => {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const wrapRef = useRef<HTMLDivElement | null>(null)
  const [rect, setRect] = useState<Rect>({ x: 10, y: 8, w: 50, h: 75 }) // percentage 0..100
  const [dragging, setDragging] = useState<{ startX: number; startY: number } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!imageUrl) return
    setRect({ x: 12, y: 6, w: 52, h: 78 })
    setError('')
  }, [imageUrl])

  useEffect(() => {
    if (!imageUrl) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [imageUrl, busy, onClose])

  if (!imageUrl) return null

  const toPct = (clientX: number, clientY: number) => {
    const el = wrapRef.current
    if (!el) return { px: 0, py: 0 }
    const b = el.getBoundingClientRect()
    const px = Math.max(0, Math.min(100, ((clientX - b.left) / Math.max(1, b.width)) * 100))
    const py = Math.max(0, Math.min(100, ((clientY - b.top) / Math.max(1, b.height)) * 100))
    return { px, py }
  }

  const handlePointerDown = (e: React.PointerEvent) => {
    const { px, py } = toPct(e.clientX, e.clientY)
    setDragging({ startX: px, startY: py })
    setRect({ x: px, y: py, w: 0, h: 0 })
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }

  const handlePointerMove = (e: React.PointerEvent) => {
    if (!dragging) return
    const { px, py } = toPct(e.clientX, e.clientY)
    const x = Math.min(dragging.startX, px)
    const y = Math.min(dragging.startY, py)
    const w = Math.abs(px - dragging.startX)
    const h = Math.abs(py - dragging.startY)
    setRect({ x, y, w, h })
  }

  const handlePointerUp = () => {
    if (!dragging) return
    setDragging(null)
    setRect((r) => (r.w < 3 || r.h < 3 ? { x: 10, y: 10, w: 80, h: 80 } : r))
  }

  const handleConfirm = async () => {
    const img = imgRef.current
    if (!img || !img.naturalWidth || !img.naturalHeight) return
    setBusy(true)
    setError('')
    try {
      const sx = Math.round((rect.x / 100) * img.naturalWidth)
      const sy = Math.round((rect.y / 100) * img.naturalHeight)
      const sw = Math.min(img.naturalWidth - sx, Math.max(nativeSize ? 1 : 32, Math.round((rect.w / 100) * img.naturalWidth)))
      const sh = Math.min(img.naturalHeight - sy, Math.max(nativeSize ? 1 : 32, Math.round((rect.h / 100) * img.naturalHeight)))

      const scale = nativeSize ? 1 : Math.min(1, 1536 / Math.max(sw, sh))
      const cw = nativeSize ? sw : Math.max(16, Math.round(sw * scale))
      const ch = nativeSize ? sh : Math.max(16, Math.round(sh * scale))

      const canvas = document.createElement('canvas')
      canvas.width = cw
      canvas.height = ch
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('画布初始化失败')
      ctx.drawImage(img, sx, sy, sw, sh, 0, 0, cw, ch)

      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('导出裁剪图失败'))), 'image/png')
      )
      const file = new File([blob], `cropped-ref-${Date.now()}.png`, { type: 'image/png' })
      await onApply(file)
      onClose()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="modal-backdrop" onClick={() => !busy && onClose()}>
      <div className="picker-modal-card" style={{ maxWidth: 880 }} onClick={(e) => e.stopPropagation()}>
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <h3 className="card-title">裁剪参考图（只保留人物主体）</h3>
            <p className="card-sub">
              在图片上按住鼠标左键拖出选框，裁掉多视图人设卡里的三视图、文字与细节小框，可大幅提升 Krea2/MOSS 还原度。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="btn btn-sm" onClick={() => setRect({ x: 0, y: 0, w: 100, h: 100 })}>
              全图
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setRect({ x: 5, y: 4, w: 48, h: 86 })}>
              左半主立绘
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setRect({ x: 25, y: 8, w: 50, h: 72 })}>
              居中半身
            </button>
          </div>
        </div>

        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', minHeight: 280, maxHeight: '62vh', overflow: 'hidden', background: '#05070d', borderRadius: 12, padding: 10 }}>
          <div
            ref={wrapRef}
            style={{ position: 'relative', display: 'inline-block', maxHeight: '58vh', cursor: 'crosshair', userSelect: 'none', touchAction: 'none' }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
          >
            <img
              ref={imgRef}
              src={imageUrl}
              alt="待裁剪参考图"
              onError={() => setError('无法读取原图，请重新选择。')}
              draggable={false}
              style={{ display: 'block', maxWidth: '100%', maxHeight: '58vh', borderRadius: 6 }}
            />
            <div
              style={{
                position: 'absolute',
                left: `${rect.x}%`,
                top: `${rect.y}%`,
                width: `${rect.w}%`,
                height: `${rect.h}%`,
                border: '2px solid #38bdf8',
                boxShadow: '0 0 0 9999px rgba(5, 7, 13, 0.58)',
                pointerEvents: 'none'
              }}
            />
          </div>
        </div>

        {error && <p role="alert" className="asset-error">{error}</p>}
        <div className="actions-bar" style={{ justifyContent: 'flex-end', marginTop: 14 }}>
          <button type="button" className="btn btn-sm" disabled={busy} onClick={onClose}>
            取消 (ESC)
          </button>
          <button type="button" className="btn btn-sm btn-primary" disabled={busy} onClick={handleConfirm}>
            {busy ? '裁剪上传中...' : nativeSize ? '用作全身立绘' : '✂ 应用裁剪并替换参考图'}
          </button>
        </div>
      </div>
    </div>
  )
}
