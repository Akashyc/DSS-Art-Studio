import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { TerminalButton, ModuleField } from '../nexus'
import { confirmAction } from '../utils/confirmAction'
import { readMask, rememberMask, writeMask } from './maskPixels'

import './MaskCanvas.css'

export interface MaskRegion {
  name: string
  maskPath: string
  prompt: string
}

interface MaskCanvasProps {
  imageUrl: string
  savedMaskPath?: string
  savedMaskUrl?: string
  regions: MaskRegion[]
  onSelectRegion: (region: MaskRegion) => void
  onDirtyChange: (blocked: boolean) => void
  onSaveMask: (dataUrl: string) => Promise<string>
}

const status = {
  loading: '载入中…',
  empty: '请涂抹重绘区',
  ready: '蒙版已就绪',
  dirty: '未保存，暂不能提交',
  saving: '保存蒙版中…',
  failed: '载入失败'
}

function pixels(ctx: CanvasRenderingContext2D) {
  return ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height)
}

function drawMask(ctx: CanvasRenderingContext2D, values: Uint8Array, target: 'overlay' | 'png') {
  const frame = ctx.createImageData(ctx.canvas.width, ctx.canvas.height)
  writeMask(frame.data, values, target)
  ctx.putImageData(frame, 0, 0)
}

export const MaskCanvas: React.FC<MaskCanvasProps> = ({ imageUrl, savedMaskPath, savedMaskUrl, regions, onSelectRegion, onDirtyChange, onSaveMask }) => {
  const imgRef = useRef<HTMLImageElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const stroke = useRef<{ id: number; x: number; y: number } | null>(null)
  const history = useRef<Uint8Array[]>([])
  const revision = useRef(0)
  const selected = regions.find((item) => item.maskPath === savedMaskPath)
  const [phase, setPhase] = useState<keyof typeof status>('loading')
  const [error, setError] = useState('')
  const [name, setName] = useState('')
  const [prompt, setPrompt] = useState('')
  const [reload, setReload] = useState(0)
  const [eraser, setEraser] = useState(false)
  const [brushSize, setBrushSize] = useState(32)
  const [feather, setFeather] = useState(6)
  const [canUndo, setCanUndo] = useState(false)
  const busy = phase === 'loading' || phase === 'saving'
  const disabled = busy || phase === 'failed'
  const modified = phase === 'dirty' || phase === 'saving'

  useLayoutEffect(() => {
    onDirtyChange(phase !== 'ready')
  }, [phase, onDirtyChange])

  useEffect(() => {
    if (!modified) return
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = true
    }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [modified])

  useLayoutEffect(() => {
    const current = ++revision.current
    const img = imgRef.current!
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d', { willReadFrequently: true })!
    setPhase('loading')
    setError('')
    setName(selected?.name || (savedMaskPath ? '选区 1' : ''))
    setPrompt(selected?.prompt || '')
    history.current = []
    setCanUndo(false)
    stroke.current = null
    canvas.width = 0

    async function load() {
      await img.decode().catch(() => {
        throw new Error('底图读取失败，请更换底图。')
      })
      if (current !== revision.current) return
      canvas.width = img.naturalWidth
      canvas.height = img.naturalHeight
      if (!savedMaskPath) return setPhase('empty')
      if (!savedMaskUrl) throw new Error('找不到已保存的蒙版。')
      const mask = new Image()
      mask.src = savedMaskUrl
      await mask.decode().catch(() => {
        throw new Error('蒙版读取失败，请重载或新建选区。')
      })
      if (current !== revision.current) return
      if (mask.naturalWidth !== canvas.width || mask.naturalHeight !== canvas.height) {
        throw new Error('蒙版与底图尺寸不同，请在当前底图上新建选区。')
      }
      ctx.drawImage(mask, 0, 0)
      const values = readMask(pixels(ctx).data, 'png')
      if (!values.some(Boolean)) throw new Error('已保存的蒙版为空，请新建选区。')
      drawMask(ctx, values, 'overlay')
      setPhase('ready')
    }

    void load().catch((e) => {
      if (current !== revision.current) return
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      setPhase('failed')
      setError(e.message)
    })
    return () => {
      revision.current = current + 1
    }
  }, [imageUrl, savedMaskPath, savedMaskUrl, selected?.name, selected?.prompt, reload])

  const edit = () => {
    setError('')
    setPhase('dirty')
  }

  const context = () => canvasRef.current!.getContext('2d')!
  const beginEdit = () => {
    const ctx = context()
    rememberMask(history.current, readMask(pixels(ctx).data, 'overlay'))
    setCanUndo(true)
    edit()
    return ctx
  }

  const undo = () => {
    const values = history.current.pop()
    if (!values) return
    drawMask(context(), values, 'overlay')
    setCanUndo(history.current.length > 0)
    edit()
  }

  const apply = (action: 'clear' | 'invert' | 'feather') => {
    const ctx = beginEdit()
    const { canvas } = ctx
    ctx.save()
    if (action === 'clear') {
      ctx.clearRect(0, 0, canvas.width, canvas.height)
    } else if (action === 'invert') {
      ctx.globalCompositeOperation = 'xor'
      ctx.fillStyle = '#00c8ff'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    } else {
      ctx.filter = `blur(${feather}px)`
      ctx.globalCompositeOperation = 'copy'
      ctx.drawImage(canvas, 0, 0)
    }
    ctx.restore()
  }

  const draw = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const start = event.type === 'pointerdown'
    const previous = stroke.current
    if (disabled || (start ? previous || event.button !== 0 : previous?.id !== event.pointerId)) return
    const rect = event.currentTarget.getBoundingClientRect()
    const x = ((event.clientX - rect.left) * event.currentTarget.width) / rect.width
    const y = ((event.clientY - rect.top) * event.currentTarget.height) / rect.height
    const ctx = start ? beginEdit() : context()
    ctx.save()
    ctx.globalCompositeOperation = eraser ? 'destination-out' : 'source-over'
    ctx.fillStyle = ctx.strokeStyle = '#00c8ff'
    ctx.beginPath()
    if (previous) {
      ctx.lineCap = 'round'
      ctx.lineWidth = brushSize * 2
      ctx.moveTo(previous.x, previous.y)
      ctx.lineTo(x, y)
      ctx.stroke()
    } else {
      event.currentTarget.setPointerCapture(event.pointerId)
      ctx.arc(x, y, brushSize, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
    stroke.current = { id: event.pointerId, x, y }
  }

  const stopDrawing = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (stroke.current?.id === event.pointerId) stroke.current = null
  }

  const select = async (region?: MaskRegion) => {
    if (modified && !(await confirmAction('当前选区的改动尚未保存，确定放弃这些改动吗？'))) return
    if (region || !canvasRef.current?.width) {
      if (region) onSelectRegion(region)
      setReload((n) => n + 1)
      return
    }
    const ctx = context()
    ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height)
    history.current = []
    setCanUndo(false)
    setName('')
    setPrompt('')
    setError('')
    setPhase('empty')
  }

  const save = async () => {
    const current = revision.current
    setPhase('saving')
    try {
      const ctx = context()
      const values = readMask(pixels(ctx).data, 'overlay')
      if (!values.some(Boolean)) throw new Error('蒙版为空，请先涂抹重绘区域。')
      const out = document.createElement('canvas')
      out.width = ctx.canvas.width
      out.height = ctx.canvas.height
      drawMask(out.getContext('2d')!, values, 'png')
      let index = regions.length + 1
      while (regions.some((item) => item.name === `选区 ${index}`)) index++
      const label = name.trim() || `选区 ${index}`
      if (regions.some((item) => item.name === label && item.maskPath !== savedMaskPath)) {
        throw new Error('选区名称已被使用，请换一个名称。')
      }
      const maskPath = await onSaveMask(out.toDataURL('image/png'))
      if (revision.current !== current) return
      onSelectRegion({ maskPath, name: label, prompt: prompt.trim() })
      setReload((n) => n + 1)
    } catch (e) {
      if (revision.current !== current) return
      setPhase('dirty')
      setError(e instanceof Error ? e.message : String(e))
    }
  }

  return (
    <div className="mask-editor">
      <div className="actions-bar">
        {regions.map((region) => (
          <TerminalButton
            small
            key={region.maskPath}
            className="mask-region"
            disabled={busy}
            aria-pressed={phase === 'ready' && region.maskPath === savedMaskPath}
            title={region.prompt || region.name}
            onClick={() => select(region)}
          >
            {region.name}
          </TerminalButton>
        ))}
        <TerminalButton small disabled={busy || !canvasRef.current?.width} onClick={() => select()}>
          ＋ 新选区
        </TerminalButton>
        {savedMaskPath && (
          <TerminalButton small disabled={busy} onClick={() => select(selected || { maskPath: savedMaskPath, name: '选区 1', prompt: '' })}>
            重载已保存蒙版
          </TerminalButton>
        )}
      </div>
      <div className="actions-bar">
        <TerminalButton small primary={!eraser} disabled={disabled} aria-pressed={!eraser} onClick={() => setEraser(false)}>
          涂抹重绘区
        </TerminalButton>
        <TerminalButton small primary={eraser} disabled={disabled} aria-pressed={eraser} onClick={() => setEraser(true)}>
          橡皮擦
        </TerminalButton>
        <label>
          笔刷半径 {brushSize}px
          <input type="range" min={1} max={120} value={brushSize} disabled={disabled} onChange={(e) => setBrushSize(Number(e.target.value))} />
        </label>
        <TerminalButton small disabled={disabled || !canUndo} onClick={undo}>
          撤销
        </TerminalButton>
        <TerminalButton small disabled={disabled} onClick={() => apply('invert')}>
          反选
        </TerminalButton>
        <TerminalButton small disabled={disabled} onClick={() => apply('clear')}>
          清空
        </TerminalButton>
        <label>
          羽化 {feather}px
          <input type="range" min={1} max={64} value={feather} disabled={disabled} onChange={(e) => setFeather(Number(e.target.value))} />
        </label>
        <TerminalButton small disabled={disabled} onClick={() => apply('feather')}>
          应用羽化
        </TerminalButton>
      </div>
      <div className="mask-canvas-wrap">
        <img ref={imgRef} src={imageUrl} alt="底图" />
        <canvas
          ref={canvasRef}
          aria-label="重绘区域，蓝色表示选中"
          aria-disabled={disabled}
          onPointerDown={draw}
          onPointerMove={draw}
          onPointerUp={stopDrawing}
          onPointerCancel={stopDrawing}
          onLostPointerCapture={stopDrawing}
        />
      </div>
      <p className="card-sub">蓝色区域将被重绘。每次使用一个选区，选区提示词会与主提示词一起生效。</p>
      <div className="mask-fields">
        <label>
          选区名称
          <ModuleField
            value={name}
            disabled={disabled}
            placeholder="如：外套"
            onChange={(e) => {
              setName(e.target.value)
              edit()
            }}
          />
        </label>
        <label>
          选区提示词
          <ModuleField
            value={prompt}
            disabled={disabled}
            placeholder="如：改成白色亚麻面料"
            onChange={(e) => {
              setPrompt(e.target.value)
              edit()
            }}
          />
        </label>
      </div>
      <div className="actions-bar">
        <TerminalButton small primary disabled={phase !== 'dirty'} onClick={save}>
          保存为本次重绘蒙版
        </TerminalButton>
        <span role="status" className="badge" data-tone={phase === 'ready' ? 'success' : 'warning'}>
          {status[phase]}
        </span>
        {error && <span role="alert">{error}</span>}
      </div>
    </div>
  )
}
