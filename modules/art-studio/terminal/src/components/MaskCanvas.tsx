import React, { useEffect, useRef, useState } from 'react'

interface MaskCanvasProps {
  imageUrl: string
  onSaveMask: (dataUrl: string) => Promise<void>
  savedMaskPath?: string
}

export const MaskCanvas: React.FC<MaskCanvasProps> = ({ imageUrl, onSaveMask, savedMaskPath }) => {
  const imgRef = useRef<HTMLImageElement | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [drawing, setDrawing] = useState(false)
  const [brushSize, setBrushSize] = useState(32)
  const [eraser, setEraser] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    const img = imgRef.current
    const canvas = canvasRef.current
    if (!img || !canvas) return
    const syncSize = () => {
      canvas.width = img.naturalWidth || 512
      canvas.height = img.naturalHeight || 512
    }
    if (img.complete) syncSize()
    else img.onload = syncSize
  }, [imageUrl])

  const getCoords = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current!
    const rect = canvas.getBoundingClientRect()
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height
    }
  }

  const drawAt = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const { x, y } = getCoords(e)
    ctx.save()
    ctx.globalCompositeOperation = eraser ? 'destination-out' : 'source-over'
    ctx.fillStyle = 'rgba(255, 255, 255, 0.72)'
    ctx.beginPath()
    ctx.arc(x, y, brushSize, 0, Math.PI * 2)
    ctx.fill()
    ctx.restore()
  }

  const handleClear = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    ctx?.clearRect(0, 0, canvas.width, canvas.height)
  }

  const handleExport = async () => {
    const canvas = canvasRef.current
    if (!canvas) return
    setSaving(true)
    try {
      // Export binary mask: black background (keep), white strokes (inpaint)
      const out = document.createElement('canvas')
      out.width = canvas.width
      out.height = canvas.height
      const octx = out.getContext('2d')!
      octx.fillStyle = '#000000'
      octx.fillRect(0, 0, out.width, out.height)
      const src = canvas.getContext('2d')!.getImageData(0, 0, canvas.width, canvas.height)
      const dst = octx.getImageData(0, 0, out.width, out.height)
      for (let i = 0; i < src.data.length; i += 4) {
        if (src.data[i + 3] > 20) {
          dst.data[i] = 255
          dst.data[i + 1] = 255
          dst.data[i + 2] = 255
          dst.data[i + 3] = 255
        }
      }
      octx.putImageData(dst, 0, 0)
      await onSaveMask(out.toDataURL('image/png'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div style={{ marginTop: 10 }}>
      <div className="actions-bar" style={{ marginTop: 0, marginBottom: 8 }}>
        <button type="button" className={`btn btn-sm ${!eraser ? 'btn-primary' : ''}`} onClick={() => setEraser(false)}>
          涂抹重绘区（白）
        </button>
        <button type="button" className={`btn btn-sm ${eraser ? 'btn-primary' : ''}`} onClick={() => setEraser(true)}>
          橡皮擦
        </button>
        <label style={{ fontSize: 12, color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 6 }}>
          笔刷 {brushSize}px
          <input type="range" min={8} max={120} value={brushSize} onChange={(e) => setBrushSize(Number(e.target.value))} />
        </label>
        <button type="button" className="btn btn-sm" onClick={handleClear}>
          清空
        </button>
        <button type="button" className="btn btn-sm btn-primary" disabled={saving} onClick={handleExport}>
          {saving ? '保存蒙版中...' : '保存为本次重绘蒙版'}
        </button>
        {savedMaskPath && <span className="badge badge-ok">蒙版已就绪</span>}
      </div>
      <div className="mask-canvas-wrap">
        <img
          ref={imgRef}
          src={imageUrl}
          alt="底图"
          style={{ display: 'block', maxWidth: '100%', maxHeight: 340, userSelect: 'none', pointerEvents: 'none' }}
        />
        <canvas
          ref={canvasRef}
          style={{
            position: 'absolute',
            inset: 0,
            width: '100%',
            height: '100%',
            cursor: 'crosshair',
            touchAction: 'none'
          }}
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId)
            setDrawing(true)
            drawAt(e)
          }}
          onPointerMove={(e) => {
            if (drawing) drawAt(e)
          }}
          onPointerUp={() => setDrawing(false)}
          onPointerCancel={() => setDrawing(false)}
        />
      </div>
    </div>
  )
}
