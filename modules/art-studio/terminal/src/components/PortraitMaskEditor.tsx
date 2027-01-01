import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { TerminalButton } from '../nexus'

import './portrait-mask.css'

interface PortraitMaskEditorProps {
  imageUrl: string
  maskUrl: string
  onClose: () => void
  onApply: (mask: File) => Promise<void>
}

type Point = { x: number; y: number }
type View = Point & { width: number; height: number; scale: number }
type Stroke = { points: Point[]; size: number; erase: boolean }
type Sources = { image: HTMLImageElement; mask: HTMLImageElement }
type Drag = { id: number; last: Point; stroke?: Stroke }
type Preview = { ctx: CanvasRenderingContext2D; photo: ImageData; gray: ImageData; view: View; present?: () => void }

function position(view: View, image: HTMLImageElement, scale: number, anchor: Point): View {
  const { width, height } = view
  const fit = Math.min(width / image.naturalWidth, height / image.naturalHeight)
  const next = Math.max(fit, Math.min(8, scale))
  const offset = (at: number, start: number, span: number, pixels: number) => {
    const gap = span - pixels * next
    return gap >= 0 ? gap / 2 : Math.max(gap, Math.min(0, at - ((at - start) * next) / view.scale))
  }
  return {
    width,
    height,
    scale: next,
    x: offset(anchor.x, view.x, width, image.naturalWidth),
    y: offset(anchor.y, view.y, height, image.naturalHeight)
  }
}

function pointer(canvas: HTMLCanvasElement, event: Pick<MouseEvent, 'clientX' | 'clientY'>) {
  const rect = canvas.getBoundingClientRect()
  return {
    x: ((event.clientX - rect.left) * canvas.width) / rect.width,
    y: ((event.clientY - rect.top) * canvas.height) / rect.height
  }
}

function pixel(point: Point, view: View): Point {
  return { x: (point.x - view.x) / view.scale, y: (point.y - view.y) / view.scale }
}

// 只记录原图坐标下的笔画。预览和导出使用同一画法，软边保留中间灰度。
function paint(ctx: CanvasRenderingContext2D, strokes: Stroke[]) {
  ctx.lineCap = ctx.lineJoin = 'round'
  for (const { points, size, erase } of strokes) {
    ctx.fillStyle = ctx.strokeStyle = erase ? '#000' : '#fff'
    ctx.lineWidth = size
    ctx.beginPath()
    const first = points[0]
    if (points.length === 1) {
      ctx.arc(first.x, first.y, size / 2, 0, Math.PI * 2)
      ctx.fill()
    } else {
      ctx.moveTo(first.x, first.y)
      for (let i = 1; i < points.length; i++) ctx.lineTo(points[i].x, points[i].y)
      ctx.stroke()
    }
  }
}

// 放大时只截取当前视口覆盖的原图像素，笔画先以 1:1 合成，再整块放大。
// 这样单像素的发丝在预览里也保留导出时的抗锯齿灰度。
function visiblePixels(view: View): View {
  if (view.scale <= 1) return view
  const x = Math.ceil(view.x / view.scale)
  const y = Math.ceil(view.y / view.scale)
  return {
    x,
    y,
    scale: 1,
    width: x + Math.ceil((view.width - view.x) / view.scale),
    height: y + Math.ceil((view.height - view.y) / view.scale)
  }
}

function draw({ ctx, photo, gray, view, present }: Preview, strokes: Stroke[]) {
  ctx.putImageData(gray, 0, 0)
  ctx.save()
  ctx.translate(view.x, view.y)
  ctx.scale(view.scale, view.scale)
  paint(ctx, strokes)
  ctx.restore()
  const edited = ctx.getImageData(0, 0, view.width, view.height).data
  // 原图在可视区内的 RGB 不变，蒙版灰度就是最终透明度。
  for (let i = 0; i < edited.length; i += 4) photo.data[i + 3] = gray.data[i + 3] ? edited[i] : 0
  ctx.putImageData(photo, 0, 0)
  present?.()
}

async function exportMask(mask: HTMLImageElement, strokes: Stroke[]) {
  const canvas = document.createElement('canvas')
  canvas.width = mask.naturalWidth
  canvas.height = mask.naturalHeight
  try {
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) throw new Error('无法创建原尺寸画布，请释放内存后重试。')
    ctx.drawImage(mask, 0, 0)
    paint(ctx, strokes)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'))
    if (!blob) throw new Error('无法导出蒙版，请重试。')
    return new File([blob], 'portrait-mask.png', { type: 'image/png' })
  } finally {
    canvas.width = 0
  }
}

export const PortraitMaskEditor: React.FC<PortraitMaskEditorProps> = ({ imageUrl, maskUrl, onClose, onApply }) => {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const tile = useRef<HTMLCanvasElement | null>(null)
  const cursor = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const strokes = useRef<Stroke[]>([])
  const preview = useRef<Preview | null>(null)
  const frame = useRef(0)
  const [sources, setSources] = useState<Sources | null>(null)
  const [view, setView] = useState<View | null>(null)
  const [tool, setTool] = useState<'保留' | '擦除' | '移动'>('擦除')
  const [background, setBackground] = useState<'棋盘' | '深色' | '浅色'>('棋盘')
  const [size, setSize] = useState(32)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)

  useLayoutEffect(() => {
    const modal = dialog.current!
    modal.showModal()
    return () => modal.close()
  }, [])

  useEffect(() => {
    let active = true
    const image = new Image()
    const mask = new Image()
    image.src = imageUrl
    mask.src = maskUrl
    setSources(null)
    setView(null)
    setError('')
    setDirty(false)
    strokes.current = []
    drag.current = null
    Promise.all([image.decode(), mask.decode()])
      .then(() => {
        if (!active) return
        if (image.naturalWidth !== mask.naturalWidth || image.naturalHeight !== mask.naturalHeight) {
          setError('原图和蒙版尺寸不一致，无法对齐。')
        } else setSources({ image, mask })
      })
      .catch(() => {
        if (active) setError('原图或蒙版加载失败，请重试。')
      })
    return () => {
      active = false
    }
  }, [imageUrl, maskUrl, retry])

  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || !sources) return
    const observer = new ResizeObserver(() => {
      const width = el.clientWidth
      const height = el.clientHeight
      if (width && height) setView(position({ width, height, x: 0, y: 0, scale: 1 }, sources.image, 0, { x: 0, y: 0 }))
    })
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      if (drag.current || !event.deltaY) return
      const at = pointer(el, event)
      setView((v) => v && position(v, sources.image, v.scale * (event.deltaY < 0 ? 1.25 : 0.8), at))
    }
    observer.observe(el)
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      el.removeEventListener('wheel', wheel)
    }
  }, [sources])

  useLayoutEffect(() => {
    const el = canvas.current
    if (!el || !view || !sources) return
    try {
      const pixels = visiblePixels(view)
      const { width, height, x, y, scale } = pixels
      const surface = view.scale > 1 ? (tile.current ??= document.createElement('canvas')) : el
      if (surface.width !== width) surface.width = width
      if (surface.height !== height) surface.height = height
      const ctx = surface.getContext('2d', { willReadFrequently: true })
      if (!ctx) throw new Error()
      let present
      if (surface !== el) {
        const display = el.getContext('2d', { willReadFrequently: true })
        if (!display) throw new Error()
        present = () => {
          display.clearRect(0, 0, view.width, view.height)
          display.imageSmoothingEnabled = false
          display.drawImage(surface, view.x - x * view.scale, view.y - y * view.scale, width * view.scale, height * view.scale)
        }
      }
      ctx.imageSmoothingEnabled = true
      const sample = (img: HTMLImageElement) => {
        ctx.clearRect(0, 0, width, height)
        ctx.drawImage(img, x, y, img.naturalWidth * scale, img.naturalHeight * scale)
        return ctx.getImageData(0, 0, width, height)
      }
      preview.current = { ctx, photo: sample(sources.image), gray: sample(sources.mask), view: pixels, present }
      draw(preview.current, strokes.current)
    } catch {
      setError('无法读取蒙版像素，请检查原图和蒙版后重试。')
      setSources(null)
    }
    return () => {
      cancelAnimationFrame(frame.current)
      preview.current = null
    }
  }, [sources, view])

  function redraw() {
    cancelAnimationFrame(frame.current)
    frame.current = requestAnimationFrame(() => {
      if (preview.current) draw(preview.current, strokes.current)
    })
    setDirty(strokes.current.length > 0)
  }

  function down(event: React.PointerEvent<HTMLCanvasElement>) {
    if (busy || drag.current || !sources || !view || event.button > 1) return
    const at = pointer(event.currentTarget, event)
    const pt = pixel(at, view)
    const pan = event.button === 1 || tool === '移动'
    if (!pan && (pt.x < 0 || pt.y < 0 || pt.x >= sources.image.naturalWidth || pt.y >= sources.image.naturalHeight)) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { id: event.pointerId, last: at }
    if (!pan) {
      drag.current.stroke = { points: [pt], size, erase: tool === '擦除' }
      strokes.current.push(drag.current.stroke)
      redraw()
    }
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (busy || !view || !sources) return
    const at = pointer(event.currentTarget, event)
    const ring = cursor.current!
    ring.style.left = `${at.x}px`
    ring.style.top = `${at.y}px`
    const current = drag.current
    if (!current || current.id !== event.pointerId) return
    if (current.last.x === at.x && current.last.y === at.y) return
    if (current.stroke) {
      current.stroke.points.push(pixel(at, view))
      redraw()
    } else {
      const dx = at.x - current.last.x
      const dy = at.y - current.last.y
      setView((v) => v && position({ ...v, x: v.x + dx, y: v.y + dy }, sources.image, v.scale, at))
    }
    current.last = at
  }

  function finish(event: React.PointerEvent<HTMLCanvasElement>) {
    if (drag.current?.id === event.pointerId) drag.current = null
  }

  function undo() {
    if (busy || drag.current || !strokes.current.length) return
    strokes.current.pop()
    redraw()
  }

  function zoom(factor: number) {
    if (!view || !sources || drag.current) return
    setView(position(view, sources.image, view.scale * factor, { x: view.width / 2, y: view.height / 2 }))
  }

  async function save() {
    if (!sources || !dirty || busy || drag.current) return
    setBusy(true)
    setError('')
    try {
      const file = await exportMask(sources.mask, strokes.current)
      await onApply(file)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  const diameter = size * (view?.scale ?? 1)
  return (
    <dialog
      ref={dialog}
      className="portrait-mask"
      aria-label="修正立绘蒙版"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
          e.preventDefault()
          undo()
        }
      }}
      onPaste={(e) => e.stopPropagation()}
    >
      <header>
        <h3 className="card-title">修正立绘蒙版</h3>
        {sources && (
          <span className="card-sub">
            {sources.image.naturalWidth} × {sources.image.naturalHeight} px
          </span>
        )}
        <TerminalButton small onClick={onClose} disabled={busy}>
          关闭
        </TerminalButton>
      </header>
      <div className="portrait-mask-tools">
        <div className="seg-control" role="group" aria-label="修正工具">
          {(['保留', '擦除', '移动'] as const).map((item) => (
            <button type="button" key={item} className="seg-btn" aria-pressed={tool === item} disabled={busy} onClick={() => setTool(item)}>
              {item}
            </button>
          ))}
        </div>
        <label>
          画笔 <input type="range" min={1} max={256} value={size} disabled={busy || tool === '移动'} onChange={(e) => setSize(Number(e.currentTarget.value))} />{' '}
          <output>{size} px</output>
        </label>
        <TerminalButton small onClick={undo} disabled={!dirty || busy} title="Ctrl + Z">
          撤销
        </TerminalButton>
        <div className="seg-control" role="group" aria-label="预览底色">
          {(['棋盘', '深色', '浅色'] as const).map((item) => (
            <button type="button" key={item} className="seg-btn" aria-pressed={background === item} onClick={() => setBackground(item)}>
              {item}
            </button>
          ))}
        </div>
      </div>
      <div className="portrait-mask-stage" data-bg={background}>
        {sources ? (
          <>
            <canvas
              ref={canvas}
              width={view?.width}
              height={view?.height}
              data-pan={tool === '移动'}
              aria-label="立绘透明预览与蒙版画布"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={finish}
              onPointerCancel={finish}
              onLostPointerCapture={finish}
            />
            <div ref={cursor} className="portrait-mask-ring" style={{ width: diameter, height: diameter }} />
          </>
        ) : (
          <div className="portrait-mask-notice" role="status">
            {error || '正在加载原图和蒙版…'}
            {error && (
              <TerminalButton small onClick={() => setRetry(retry + 1)}>
                重试
              </TerminalButton>
            )}
          </div>
        )}
      </div>
      <footer>
        <button type="button" className="icon-action" onClick={() => zoom(0.8)} aria-label="缩小">
          −
        </button>
        <output>{view ? `${Math.round(view.scale * 100)}%` : '—'}</output>
        <button type="button" className="icon-action" onClick={() => zoom(1.25)} aria-label="放大">
          ＋
        </button>
        <TerminalButton small onClick={() => zoom(0)}>
          适应
        </TerminalButton>
        {sources && error ? <span role="alert">{error}</span> : <span className="card-sub">保留可恢复原图，擦除变透明。滚轮缩放，中键拖动。</span>}
        <TerminalButton small primary onClick={save} disabled={!dirty || busy || !sources}>
          {busy ? '正在保存…' : '保存为新版本'}
        </TerminalButton>
      </footer>
    </dialog>
  )
}
