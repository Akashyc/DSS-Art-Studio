import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type {
  ArtworkVersion,
  AssetInventoryResponse,
  EngineId,
  HardwareProfile,
  StudioRecipe,
  StudioTask,
  TaskMode
} from '../types'
import { MaskCanvas } from './MaskCanvas'
import type { LightboxImage } from './ImageLightbox'
import type { UseLoraPayload } from './LoraCenterPanel'
import { LoraPickerModal } from './LoraPickerModal'
import { RefCropModal } from './RefCropModal'
import { TaskQueueSidebar } from './TaskQueueSidebar'

export interface ChainedInput {
  engine: EngineId
  mode: TaskMode
  filePath: string
  previewUrl: string
  sourceVersionId: string
  promptHint?: string
}

interface StudioPanelProps {
  inventory: AssetInventoryResponse | null
  hardware: HardwareProfile | null
  tasks: StudioTask[]
  favorites: string[]
  recipes: StudioRecipe[]
  onRefreshRecipes: () => Promise<void>
  chainedInput: ChainedInput | null
  onConsumeChained: () => void
  pendingLora: UseLoraPayload | null
  onConsumeLora: () => void
  replayVersion: ArtworkVersion | null
  onConsumeReplay: () => void
  onToast: (msg: string) => void
  onGoAssets: () => void
  onPreviewImage: (img: LightboxImage) => void
  isActiveTab?: boolean
}

const ENGINE_META: Record<EngineId, { title: string; subtitle: string; modes: Array<{ id: TaskMode; label: string }> }> = {
  tela: {
    title: 'Tela · MiniMax-H3',
    subtitle: '单帧生图 · 视频生成 · RelayVSR 2x 超分',
    modes: [
      { id: 'tela-image', label: 'H3 单帧生图' },
      { id: 'tela-video', label: 'H3 视频生成' },
      { id: 'tela-upscale', label: 'RelayVSR 2x 超分' }
    ]
  },
  krea2: {
    title: 'Krea2 · sd.cpp',
    subtitle: '文生图 · 原画立绘 · 画风/人物参考',
    modes: [
      { id: 'krea2-txt2img', label: '文生图' },
      { id: 'krea2-ref', label: '画风 / 人物参考' }
    ]
  },
  moss: {
    title: 'MOSS · MossInfer',
    subtitle: '图生图 · 蒙版局部重绘 · 1–4 图参考编辑',
    modes: [
      { id: 'moss-txt2img', label: '文生图' },
      { id: 'moss-img2img', label: '图生图' },
      { id: 'moss-inpaint', label: '蒙版局部重绘' },
      { id: 'moss-ref-edit', label: '多图参考编辑' }
    ]
  }
}

export const StudioPanel: React.FC<StudioPanelProps> = ({
  inventory,
  hardware,
  tasks,
  favorites,
  recipes,
  onRefreshRecipes,
  chainedInput,
  onConsumeChained,
  pendingLora,
  onConsumeLora,
  replayVersion,
  onConsumeReplay,
  onToast,
  onGoAssets,
  onPreviewImage,
  isActiveTab = true
}) => {
  const [engine, setEngine] = useState<EngineId>('tela')
  const [mode, setMode] = useState<TaskMode>('tela-image')
  const [pairingMode, setPairingMode] = useState<'recommended' | 'custom'>('recommended')
  const [selectedPresetId, setSelectedPresetId] = useState<string>('')

  const [diffusionFile, setDiffusionFile] = useState('')
  const [textEncoderFile, setTextEncoderFile] = useState('')
  const [vaeFile, setVaeFile] = useState('')
  const [loras, setLoras] = useState<Array<{ file: string; strength: number; enabled?: boolean }>>([])
  const [loraPickerOpen, setLoraPickerOpen] = useState(false)
  const [loraPickerTargetIdx, setLoraPickerTargetIdx] = useState<number | null>(null)
  const [showBatch, setShowBatch] = useState(false)
  const [batchType, setBatchType] = useState<'lora-strength' | 'steps'>('lora-strength')
  const [batchValues, setBatchValues] = useState('0.4, 0.75, 1.1')
  const [showRecipes, setShowRecipes] = useState(false)
  const [recipeName, setRecipeName] = useState('')

  const [prompt, setPrompt] = useState('一间雨夜书店，橱窗里留着一盏温暖的台灯，窗台上趴着一只橘色小猫，电影级柔和光影')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [showNegPrompt, setShowNegPrompt] = useState(false)
  const [refDragOver, setRefDragOver] = useState(false)
  const [width, setWidth] = useState(768)
  const [height, setHeight] = useState(1024)
  const [steps, setSteps] = useState(4)
  const [cfg, setCfg] = useState(1.0)
  const [seed, setSeed] = useState(0)
  const [batchCount, setBatchCount] = useState(1)
  const [referenceMaxEdge, setReferenceMaxEdge] = useState<number>(1024)
  const [cropRefIdx, setCropRefIdx] = useState<number | null>(null)
  const [frames, setFrames] = useState(73)
  const [denoise, setDenoise] = useState(0.75)
  const [audioMode, setAudioMode] = useState<'off' | 'sync' | 'keep'>('off')

  const [canvasInput, setCanvasInput] = useState<{ path: string; url: string } | null>(null)
  const [maskPath, setMaskPath] = useState<string>('')
  const [firstFrame, setFirstFrame] = useState<{ path: string; url: string } | null>(null)
  const [lastFrame, setLastFrame] = useState<{ path: string; url: string } | null>(null)
  const [upscaleInput, setUpscaleInput] = useState<{ path: string; url: string } | null>(null)
  const [refInputs, setRefInputs] = useState<Array<{ path: string; url: string }>>([])
  const [sourceVersionId, setSourceVersionId] = useState<string | undefined>(undefined)

  const [submitting, setSubmitting] = useState(false)
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null)
  const [activeOnlyQueue, setActiveOnlyQueue] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const skipNextEngineResetRef = useRef(false)

  const hasRunningTask = tasks.some((t) => t.status === 'running')
  useEffect(() => {
    if (!hasRunningTask) return
    const timer = window.setInterval(() => setNowMs(Date.now()), 500)
    return () => window.clearInterval(timer)
  }, [hasRunningTask])

  const formatAspectRatio = (w: number, h: number): string => {
    if (!w || !h || w <= 0 || h <= 0) return ''
    const ratio = w / h
    const standards: Array<[string, number]> = [
      ['1:1', 1],
      ['4:3', 4 / 3],
      ['3:4', 3 / 4],
      ['16:9', 16 / 9],
      ['9:16', 9 / 16],
      ['3:2', 3 / 2],
      ['2:3', 2 / 3],
      ['21:9', 21 / 9]
    ]
    for (const [label, val] of standards) {
      if (Math.abs(ratio - val) < 0.002) return label
      if (Math.abs(ratio - val) / val < 0.045) return `≈${label}`
    }
    const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b))
    const g = gcd(Math.round(w), Math.round(h))
    const rw = Math.round(w) / g
    const rh = Math.round(h) / g
    return rw <= 32 && rh <= 32 ? `${rw}:${rh}` : `${ratio.toFixed(2)}:1`
  }

  const formatElapsed = (t: StudioTask): string => {
    if (t.status === 'queued') return '等待中'
    let ms = t.version?.durationMs ?? 0
    if (!ms && t.startedAt) {
      const start = new Date(t.startedAt).getTime()
      const end = t.finishedAt ? new Date(t.finishedAt).getTime() : nowMs
      ms = Math.max(0, end - start)
    }
    const sec = ms / 1000
    if (sec < 60) return `${sec.toFixed(1)}s`
    const m = Math.floor(sec / 60)
    const s = (sec % 60).toFixed(1)
    return `${m}分 ${s}s`
  }

  const enginePresets = useMemo(
    () => (inventory?.presets || []).filter((p) => p.engine === engine),
    [inventory, engine]
  )
  const localModels = inventory?.localModels[engine]

  // Sync defaults when user manually switches engine
  useEffect(() => {
    if (skipNextEngineResetRef.current) {
      skipNextEngineResetRef.current = false
      return
    }
    const firstMode = ENGINE_META[engine].modes[0].id
    if (!ENGINE_META[engine].modes.some((m) => m.id === mode)) {
      setMode(firstMode)
    }
    const preset = enginePresets.find((p) => p.ready) || enginePresets[0]
    if (preset) {
      setSelectedPresetId(preset.id)
      setDiffusionFile(preset.diffusionFile)
      setTextEncoderFile(preset.textEncoderFile || '')
      setVaeFile(preset.vaeFile || '')
      setSteps(preset.defaultSteps)
      setCfg(preset.defaultCfg)
      setLoras(preset.defaultLoras || [])
    }
    if (hardware) {
      if (engine === 'tela') {
        setWidth(hardware.tela.defaultImageWidth)
        setHeight(hardware.tela.defaultImageHeight)
        setFrames(hardware.tela.defaultVideoFrames)
      } else if (engine === 'krea2') {
        setWidth(hardware.krea2.defaultWidth)
        setHeight(hardware.krea2.defaultHeight)
      } else {
        setWidth(hardware.moss.defaultWidth)
        setHeight(hardware.moss.defaultHeight)
      }
    }
  }, [engine, enginePresets.length])

  // Update recommended video size when switching to tela-video
  useEffect(() => {
    if (mode === 'tela-video' && hardware) {
      setWidth(hardware.tela.defaultVideoWidth)
      setHeight(hardware.tela.defaultVideoHeight)
    } else if (mode === 'tela-image' && hardware) {
      setWidth(hardware.tela.defaultImageWidth)
      setHeight(hardware.tela.defaultImageHeight)
    }
  }, [mode, hardware])

  // Receive chained version from Gallery
  useEffect(() => {
    if (!chainedInput) return
    if (chainedInput.engine !== engine) skipNextEngineResetRef.current = true
    setEngine(chainedInput.engine)
    setMode(chainedInput.mode)
    setSourceVersionId(chainedInput.sourceVersionId)
    if (chainedInput.promptHint) setPrompt(chainedInput.promptHint)
    if (chainedInput.mode === 'moss-inpaint' || chainedInput.mode === 'moss-img2img') {
      setCanvasInput({ path: chainedInput.filePath, url: chainedInput.previewUrl })
      setMaskPath('')
    } else if (chainedInput.mode === 'tela-video') {
      setFirstFrame({ path: chainedInput.filePath, url: chainedInput.previewUrl })
    } else if (chainedInput.mode === 'tela-upscale') {
      setUpscaleInput({ path: chainedInput.filePath, url: chainedInput.previewUrl })
    }
    onConsumeChained()
  }, [chainedInput])

  // Receive LoRA picked from LoRA Center
  useEffect(() => {
    if (!pendingLora) return
    if (pendingLora.engine !== engine) skipNextEngineResetRef.current = true
    setEngine(pendingLora.engine)
    setLoras((prev) => {
      if (prev.some((x) => x.file === pendingLora.file)) return prev
      return [...prev, { file: pendingLora.file, strength: pendingLora.strength, enabled: true }]
    })
    if (pendingLora.triggerWords && pendingLora.triggerWords.length > 0) {
      const tw = pendingLora.triggerWords[0]
      setPrompt((p) => (p.includes(tw) ? p : `${tw}, ${p}`))
    }
    onConsumeLora()
  }, [pendingLora])

  const pathToPreviewUrl = (fullPath: string): string => {
    const norm = fullPath.replace(/\\/g, '/')
    const inputsIdx = norm.toLowerCase().lastIndexOf('/data/inputs/')
    if (inputsIdx >= 0) {
      return `/files/inputs/${norm.slice(inputsIdx + '/data/inputs/'.length)}`
    }
    const outputsIdx = norm.toLowerCase().lastIndexOf('/data/outputs/')
    if (outputsIdx >= 0) {
      return `/files/outputs/${norm.slice(outputsIdx + '/data/outputs/'.length)}`
    }
    const dataIdx = norm.toLowerCase().lastIndexOf('/data/')
    if (dataIdx >= 0) {
      return `/files/data/${norm.slice(dataIdx + '/data/'.length)}`
    }
    return `/files/inputs/${norm.split('/').pop() || ''}`
  }

  // Receive full recipe replay from Gallery
  useEffect(() => {
    if (!replayVersion) return
    const p = replayVersion.params as Record<string, unknown>
    if (replayVersion.engine !== engine) skipNextEngineResetRef.current = true
    setEngine(replayVersion.engine)
    setMode(replayVersion.mode)
    setPrompt(replayVersion.prompt || String(p.prompt || ''))
    if (typeof p.negativePrompt === 'string') {
      setNegativePrompt(p.negativePrompt)
      if (p.negativePrompt.trim()) setShowNegPrompt(true)
    } else {
      setNegativePrompt('')
    }
    if (typeof p.width === 'number') setWidth(p.width)
    if (typeof p.height === 'number') setHeight(p.height)
    if (typeof p.steps === 'number') setSteps(p.steps)
    if (typeof p.cfg === 'number') setCfg(p.cfg)
    // Recover actual used seed from engineCommand when original request seed was 0 (random)
    let resolvedSeed = typeof p.seed === 'number' ? p.seed : 0
    if (!resolvedSeed && replayVersion.engineCommand) {
      const m = /(?:--seed|-s)\s+(\d+)/.exec(replayVersion.engineCommand)
      if (m) resolvedSeed = Number(m[1]) || 0
    }
    setSeed(resolvedSeed)
    if (typeof p.frames === 'number') setFrames(p.frames)
    if (typeof p.denoise === 'number') setDenoise(p.denoise)
    if (typeof p.referenceMaxEdge === 'number') setReferenceMaxEdge(p.referenceMaxEdge)
    const targetEnginePresets = (inventory?.presets || []).filter((pr) => pr.engine === replayVersion.engine)
    const matchedPreset =
      (typeof p.presetId === 'string' && p.presetId !== 'custom'
        ? targetEnginePresets.find((pr) => pr.id === p.presetId)
        : undefined) ||
      targetEnginePresets.find((pr) => pr.ready) ||
      targetEnginePresets[0]
    setDiffusionFile(typeof p.diffusionFile === 'string' && p.diffusionFile ? p.diffusionFile : matchedPreset?.diffusionFile || '')
    setTextEncoderFile(typeof p.textEncoderFile === 'string' && p.textEncoderFile ? p.textEncoderFile : matchedPreset?.textEncoderFile || '')
    setVaeFile(typeof p.vaeFile === 'string' && p.vaeFile ? p.vaeFile : matchedPreset?.vaeFile || '')
    if (Array.isArray(p.refPaths) && p.refPaths.length > 0) {
      setRefInputs(
        (p.refPaths as unknown[])
          .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
          .map((rp) => ({ path: rp, url: pathToPreviewUrl(rp) }))
      )
    } else {
      setRefInputs([])
    }
    if (typeof p.canvasPath === 'string' && p.canvasPath) {
      setCanvasInput({ path: p.canvasPath, url: pathToPreviewUrl(p.canvasPath) })
    } else {
      setCanvasInput(null)
    }
    setMaskPath(typeof p.maskPath === 'string' ? p.maskPath : '')
    if (typeof p.firstFramePath === 'string' && p.firstFramePath) {
      setFirstFrame({ path: p.firstFramePath, url: pathToPreviewUrl(p.firstFramePath) })
    } else {
      setFirstFrame(null)
    }
    if (typeof p.lastFramePath === 'string' && p.lastFramePath) {
      setLastFrame({ path: p.lastFramePath, url: pathToPreviewUrl(p.lastFramePath) })
    } else {
      setLastFrame(null)
    }
    if (typeof p.upscaleInputPath === 'string' && p.upscaleInputPath) {
      setUpscaleInput({ path: p.upscaleInputPath, url: pathToPreviewUrl(p.upscaleInputPath) })
    } else {
      setUpscaleInput(null)
    }
    if (Array.isArray(p.loras)) {
      setLoras(
        (p.loras as Array<{ file: string; strength: number }>).map((l) => ({
          file: l.file,
          strength: l.strength,
          enabled: true
        }))
      )
    } else {
      setLoras([])
    }
    const isRecommended = Boolean((p.presetId && p.presetId !== 'custom') || (!p.diffusionFile && matchedPreset))
    setPairingMode(isRecommended ? 'recommended' : 'custom')
    if (matchedPreset) setSelectedPresetId(matchedPreset.id)
    onConsumeReplay()
  }, [replayVersion])

  const favSet = useMemo(() => new Set(favorites), [favorites])

  const openLoraPicker = (targetIdx: number | null) => {
    setLoraPickerTargetIdx(targetIdx)
    setLoraPickerOpen(true)
  }

  const handlePickLoraFromModal = (filename: string, displayName?: string) => {
    if (loraPickerTargetIdx !== null) {
      setLoras((prev) => prev.map((item, i) => (i === loraPickerTargetIdx ? { ...item, file: filename } : item)))
      setLoraPickerOpen(false)
      setLoraPickerTargetIdx(null)
      return
    }
    setLoras((prev) => {
      const exists = prev.some((x) => x.file === filename)
      if (exists) {
        onToast(`已移除 LoRA：${displayName || filename}`)
        return prev.filter((x) => x.file !== filename)
      }
      onToast(`已添加 LoRA：${displayName || filename}`)
      return [...prev, { file: filename, strength: 0.8, enabled: true }]
    })
  }

  const applyRecipe = (r: StudioRecipe) => {
    if (r.engine !== engine) skipNextEngineResetRef.current = true
    setEngine(r.engine)
    setMode(r.mode)
    setWidth(r.width)
    setHeight(r.height)
    setSteps(r.steps)
    setCfg(r.cfg)
    if (r.frames) setFrames(r.frames)
    if (r.denoise) setDenoise(r.denoise)
    if (r.audioMode) setAudioMode(r.audioMode)
    if (r.diffusionFile) setDiffusionFile(r.diffusionFile)
    if (r.textEncoderFile) setTextEncoderFile(r.textEncoderFile)
    if (r.vaeFile) setVaeFile(r.vaeFile)
    setLoras((r.loras || []).map((l) => ({ file: l.file, strength: l.strength, enabled: l.enabled !== false })))
    if (r.promptTemplate) setPrompt(r.promptTemplate)
    setPairingMode(r.presetId && r.presetId !== 'custom' ? 'recommended' : 'custom')
    onToast(`已载入配方：${r.name}`)
  }

  const handleSaveRecipe = async () => {
    const name = recipeName.trim() || `${engine.toUpperCase()} 配方 ${new Date().toLocaleTimeString()}`
    try {
      await api.saveRecipe({
        name,
        engine,
        mode,
        presetId: pairingMode === 'recommended' ? selectedPresetId : 'custom',
        diffusionFile: diffusionFile || undefined,
        textEncoderFile: textEncoderFile || undefined,
        vaeFile: vaeFile || undefined,
        width,
        height,
        steps,
        cfg,
        frames,
        denoise,
        audioMode,
        loras,
        promptTemplate: prompt
      })
      setRecipeName('')
      await onRefreshRecipes()
      onToast(`已保存配方「${name}」！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleExportRecipes = () => {
    const blob = new Blob([JSON.stringify(recipes, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `dss-art-recipes-${Date.now()}.recipe.json`
    a.click()
    URL.revokeObjectURL(url)
  }

  const handleBatchSubmit = async () => {
    const vals = batchValues
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n))
      .slice(0, 5)
    if (vals.length < 2) {
      onToast('请输入至少 2 个对照数值（用逗号分隔，例如 0.4, 0.75, 1.1）')
      return
    }
    const fixedSeed = seed > 0 ? seed : Math.floor(Math.random() * 2147483647)
    setSeed(fixedSeed)
    setSubmitting(true)
    try {
      const activeLoras = loras.filter((l) => l.file && l.enabled !== false)
      if (batchType === 'lora-strength' && activeLoras.length === 0) {
        onToast('请先添加并启用至少 1 个 LoRA 再做强度对照批测。')
        return
      }
      for (const v of vals) {
        const nextLoras =
          batchType === 'lora-strength'
            ? activeLoras.map((l, idx) => (idx === 0 ? { file: l.file, strength: v } : { file: l.file, strength: l.strength }))
            : activeLoras.map((l) => ({ file: l.file, strength: l.strength }))
        await api.submitTask({
          engine,
          mode,
          prompt,
          negativePrompt,
          width,
          height,
          steps: batchType === 'steps' ? Math.max(1, Math.round(v)) : steps,
          cfg,
          seed: fixedSeed,
          frames,
          denoise,
          audioMode,
          presetId: pairingMode === 'recommended' ? selectedPresetId : 'custom',
          diffusionFile: diffusionFile || undefined,
          textEncoderFile: textEncoderFile || undefined,
          vaeFile: vaeFile || undefined,
          loras: nextLoras,
          canvasPath: canvasInput?.path,
          maskPath: maskPath || undefined,
          firstFramePath: firstFrame?.path,
          lastFramePath: lastFrame?.path,
          refPaths: refInputs.map((r) => r.path)
        })
      }
      onToast(`已锁定种子 ${fixedSeed}，提交 ${vals.length} 个对照任务到单卡队列！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  const activePreset = enginePresets.find((p) => p.id === selectedPresetId)

  const applyPreset = (id: string) => {
    setSelectedPresetId(id)
    const p = enginePresets.find((x) => x.id === id)
    if (!p) return
    setDiffusionFile(p.diffusionFile)
    setTextEncoderFile(p.textEncoderFile || '')
    setVaeFile(p.vaeFile || '')
    setSteps(p.defaultSteps)
    setCfg(p.defaultCfg)
    setLoras(p.defaultLoras || [])
  }

  const fileToCompressedDataUrl = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const objUrl = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(objUrl)
        const maxSide = 2560
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height))
        const canvas = document.createElement('canvas')
        canvas.width = Math.max(1, Math.round(img.width * scale))
        canvas.height = Math.max(1, Math.round(img.height * scale))
        const ctx = canvas.getContext('2d')
        if (!ctx) return reject(new Error('无法初始化画布压缩图片'))
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
        resolve(canvas.toDataURL('image/webp', 0.94))
      }
      img.onerror = () => {
        URL.revokeObjectURL(objUrl)
        reject(new Error('图片解码失败，请确认文件未损坏'))
      }
      img.src = objUrl
    })

  const downscaleImageIfNeeded = (file: File, maxEdge = 1280): Promise<{ file: File; resizedInfo?: string }> =>
    new Promise((resolve) => {
      const objUrl = URL.createObjectURL(file)
      const img = new Image()
      img.onload = () => {
        URL.revokeObjectURL(objUrl)
        const w = img.naturalWidth
        const h = img.naturalHeight
        if (Math.max(w, h) <= maxEdge) {
          resolve({ file })
          return
        }
        const scale = maxEdge / Math.max(w, h)
        const cw = Math.max(16, Math.round((w * scale) / 2) * 2)
        const ch = Math.max(16, Math.round((h * scale) / 2) * 2)
        const canvas = document.createElement('canvas')
        canvas.width = cw
        canvas.height = ch
        const ctx = canvas.getContext('2d')
        if (!ctx) return resolve({ file })
        ctx.drawImage(img, 0, 0, cw, ch)
        canvas.toBlob((blob) => {
          if (!blob) return resolve({ file })
          const base = file.name.replace(/\.[^.]+$/, '')
          resolve({
            file: new File([blob], `${base}_${cw}x${ch}.png`, { type: 'image/png' }),
            resizedInfo: `原图 ${w}×${h} 过大，已自动等比缩至 ${cw}×${ch} 以防拖慢生图`
          })
        }, 'image/png')
      }
      img.onerror = () => {
        URL.revokeObjectURL(objUrl)
        resolve({ file })
      }
      img.src = objUrl
    })

  const handleFileUpload = async (
    rawFile: File,
    onDone: (uploaded: { path: string; url: string }) => void
  ) => {
    try {
      if (rawFile.size > 50 * 1024 * 1024) {
        onToast('单张图片超过 50 MB 上限，请先压缩或裁剪后再上传。')
        return
      }
      const { file, resizedInfo } = await downscaleImageIfNeeded(rawFile, 1280)
      // 1. Prefer raw binary stream upload (supports up to 100 MB PNG without base64 bloat)
      const res = await fetch(
        `/api/inputs/upload-file?filename=${encodeURIComponent(file.name)}&kind=input`,
        { method: 'POST', body: file }
      )
      if (res.ok) {
        const data = (await res.json()) as { filename: string; fullPath: string; url: string }
        onDone({ path: data.fullPath, url: data.url })
        onToast(resizedInfo ? `已上传素材：${resizedInfo}` : `已上传素材：${rawFile.name}`)
        return
      }
      if (res.status !== 404) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData?.error || `上传失败 (HTTP ${res.status})`)
      }
      // 2. Fallback when older backend hasn't restarted yet: base64 upload (auto-compress if >16 MB)
      const dataUrl =
        file.size > 16 * 1024 * 1024
          ? await fileToCompressedDataUrl(file)
          : await new Promise<string>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(String(reader.result))
              reader.onerror = () => reject(new Error('读取本地图片失败'))
              reader.readAsDataURL(file)
            })
      const uploaded = await api.uploadInput(dataUrl, 'input')
      onDone({ path: uploaded.fullPath, url: uploaded.url })
      onToast(resizedInfo ? `已上传素材：${resizedInfo}` : `已上传素材：${rawFile.name}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleSubmit = async (dryRun: boolean) => {
    setSubmitting(true)
    try {
      const payload: Record<string, unknown> = {
        engine,
        mode,
        prompt,
        negativePrompt,
        width,
        height,
        steps,
        cfg,
        seed,
        batchCount: mode !== 'tela-upscale' && mode !== 'tela-video' ? batchCount : 1,
        referenceMaxEdge: mode === 'moss-ref-edit' ? referenceMaxEdge : undefined,
        frames,
        denoise,
        audioMode,
        presetId: pairingMode === 'recommended' ? selectedPresetId : 'custom',
        diffusionFile: diffusionFile || undefined,
        textEncoderFile: textEncoderFile || undefined,
        vaeFile: vaeFile || undefined,
        loras: loras.filter((l) => l.file && l.enabled !== false).map(({ file, strength }) => ({ file, strength })),
        canvasPath: canvasInput?.path,
        maskPath: maskPath || undefined,
        firstFramePath: firstFrame?.path,
        lastFramePath: lastFrame?.path,
        upscaleInputPath: upscaleInput?.path,
        refPaths: refInputs.map((r) => r.path),
        sourceVersionId,
        dryRun
      }
      const task = await api.submitTask(payload)
      setExpandedTaskId(task.id)
      onToast(dryRun ? `已提交参数预检任务 ${task.id}` : `已加入单卡串行队列：${task.id}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSubmitting(false)
    }
  }

  const engineReady = (id: EngineId) => {
    if (!inventory) return false
    const engEntry = inventory.catalog.find((c) => c.entry.engine === id && c.entry.kind === 'engine')
    return Boolean(engEntry?.installed)
  }

  const anyEngineReady = engineReady('tela') || engineReady('krea2') || engineReady('moss')

  // Keyboard shortcuts (Ctrl+Enter to submit, Esc to close modals, Ctrl+V to paste reference image)
  useEffect(() => {
    if (!isActiveTab) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (loraPickerOpen) setLoraPickerOpen(false)
        if (showBatch) setShowBatch(false)
        if (showRecipes) setShowRecipes(false)
      }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !submitting) {
        e.preventDefault()
        void handleSubmit(false)
      }
    }
    const onPaste = (e: ClipboardEvent) => {
      const supportsRef = mode === 'krea2-ref' || mode === 'moss-ref-edit' || mode === 'tela-image'
      if (!supportsRef || !e.clipboardData) return
      const files: File[] = []
      for (const item of Array.from(e.clipboardData.items)) {
        if (item.kind === 'file' && item.type.startsWith('image/')) {
          const f = item.getAsFile()
          if (f) files.push(f)
        }
      }
      if (files.length > 0) {
        e.preventDefault()
        for (const f of files.slice(0, 4)) {
          void handleFileUpload(f, (u) => setRefInputs((prev) => [...prev.slice(0, 3), u]))
        }
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('paste', onPaste)
    }
  }, [isActiveTab, loraPickerOpen, showBatch, showRecipes, submitting, mode, handleSubmit])

  return (
    <div className="grid-studio">
      <div>
        {inventory && !anyEngineReady && (
          <div className="card" style={{ marginBottom: 16, borderColor: 'var(--accent)', background: 'linear-gradient(135deg, var(--accent-soft), var(--bg-card))' }}>
            <div className="card-header" style={{ marginBottom: 8 }}>
              <div>
                <h2 className="card-title">欢迎使用 DSS 艺术工坊 · 3 步快速上手</h2>
                <p className="card-sub">当前尚未检测到已安装的本地推理引擎，按下面 3 步即可开始本机出图：</p>
              </div>
              <button type="button" className="btn btn-sm btn-primary" onClick={onGoAssets}>
                立即前往「引擎与模型」→
              </button>
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.75 }}>
              1. 在「引擎与模型」配置本机代理（如需）并一键下载任意引擎包（推荐先装 Krea2 或 Tela）；<br />
              2. 一键下载对应推荐底模，或将已有模型放入提示的 <code>data/models/</code> 目录并点「重新扫描」；<br />
              3. 回到创作台输入提示词，按 <code>Ctrl+Enter</code> 即可生成！
            </div>
          </div>
        )}

        <div className="engine-strip">
          {(['tela', 'krea2', 'moss'] as EngineId[]).map((id) => {
            const ready = engineReady(id)
            return (
              <button
                key={id}
                type="button"
                className={`engine-btn ${engine === id ? 'active' : ''}`}
                onClick={() => setEngine(id)}
              >
                <div className="engine-btn-top">
                  <span className="engine-name">{ENGINE_META[id].title}</span>
                  <span className={`badge ${ready ? 'badge-ok' : 'badge-warn'}`}>
                    {ready ? '引擎就绪' : '缺引擎包'}
                  </span>
                </div>
                <div className="engine-desc">{ENGINE_META[id].subtitle}</div>
              </button>
            )
          })}
        </div>

        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">{ENGINE_META[engine].title} · 创作参数</h2>
              <p className="card-sub">
                当前硬件档位：{hardware?.name || '8 GB 显存 · 轻量串行档'}
                {sourceVersionId ? ` · 承接作品版本 ${sourceVersionId}` : ''}
              </p>
            </div>
            <div className="seg-control">
              {ENGINE_META[engine].modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`seg-btn ${mode === m.id ? 'active' : ''}`}
                  onClick={() => setMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* 搭配模式：推荐搭配 vs 用户自由搭配 */}
          <div className="field">
            <div className="field-label">
              <span>模型搭配方式</span>
              <div className="seg-control">
                <button
                  type="button"
                  className={`seg-btn ${pairingMode === 'recommended' ? 'active' : ''}`}
                  onClick={() => setPairingMode('recommended')}
                >
                  推荐搭配
                </button>
                <button
                  type="button"
                  className={`seg-btn ${pairingMode === 'custom' ? 'active' : ''}`}
                  onClick={() => setPairingMode('custom')}
                >
                  用户自由搭配
                </button>
              </div>
            </div>

            {pairingMode === 'recommended' ? (
              <div>
                <select
                  className="select"
                  value={selectedPresetId}
                  onChange={(e) => applyPreset(e.target.value)}
                >
                  {enginePresets.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.ready ? '✓ ' : '⚠ '} {p.name}
                    </option>
                  ))}
                </select>
                {activePreset && (
                  <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{activePreset.description}</span>
                    {!activePreset.ready && (
                      <button type="button" className="btn btn-sm" onClick={onGoAssets}>
                        去补齐缺失组件 ({activePreset.missingAssetIds.length})
                      </button>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="row-3">
                <div>
                  <div className="field-label">底模 (diffusion_models)</div>
                  <select className="select" value={diffusionFile} onChange={(e) => setDiffusionFile(e.target.value)}>
                    <option value="">-- 选择底模 --</option>
                    {(localModels?.diffusion_models || []).map((f) => (
                      <option key={f.filename} value={f.filename}>
                        {f.filename} {!f.inCatalog ? '(手动放入)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="field-label">文本编码器 (text_encoders)</div>
                  <select className="select" value={textEncoderFile} onChange={(e) => setTextEncoderFile(e.target.value)}>
                    <option value="">-- 自动/默认 --</option>
                    {(localModels?.text_encoders || []).map((f) => (
                      <option key={f.filename} value={f.filename}>
                        {f.filename} {!f.inCatalog ? '(手动放入)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <div className="field-label">VAE (vae)</div>
                  <select className="select" value={vaeFile} onChange={(e) => setVaeFile(e.target.value)}>
                    <option value="">-- 自动/默认 --</option>
                    {(localModels?.vae || []).map((f) => (
                      <option key={f.filename} value={f.filename}>
                        {f.filename} {!f.inCatalog ? '(手动放入)' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            )}
          </div>

          {/* 提示词 */}
          {mode !== 'tela-upscale' && (
            <div className="field">
              <div className="field-label">
                <span>创作提示词 (Prompt · 支持 Ctrl+Enter 快速提交)</span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{ padding: '2px 8px', fontSize: 11.5 }}
                    onClick={() => setShowNegPrompt((v) => !v)}
                  >
                    {showNegPrompt ? '收起负面词' : '+ 负面提示词'}
                  </button>
                  {prompt && (
                    <button
                      type="button"
                      className="btn btn-sm btn-ghost"
                      style={{ padding: '2px 8px', fontSize: 11.5 }}
                      onClick={() => setPrompt('')}
                    >
                      清空
                    </button>
                  )}
                </div>
              </div>
              <textarea
                className="textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="描述你想要的画面、光影、人物动作或修改要求..."
              />
              {showNegPrompt && (
                <div style={{ marginTop: 8 }}>
                  <div className="field-label">负面提示词 (Negative Prompt · 可选)</div>
                  <input
                    className="input"
                    value={negativePrompt}
                    onChange={(e) => setNegativePrompt(e.target.value)}
                    placeholder="例如 blurry, low quality, extra fingers, watermark..."
                  />
                </div>
              )}
            </div>
          )}

          {/* 尺寸与采样参数 */}
          {mode !== 'tela-upscale' && (
            <div className="field">
              <div className="field-label">
                <span>
                  画幅尺寸（{engine === 'tela' ? 'Tela 要求宽高为 32 的倍数' : '要求宽高为 16 的倍数'}
                  {formatAspectRatio(width, height) ? ` · 当前比例 ${formatAspectRatio(width, height)}` : ''}）
                </span>
                <div className="size-chips">
                  {[
                    { label: '768×1024 · 3:4', w: 768, h: 1024 },
                    { label: '1024×768 · 4:3', w: 1024, h: 768 },
                    { label: '1024×1024 · 1:1', w: 1024, h: 1024 },
                    { label: '864×480 · 16:9', w: 864, h: 480 },
                    { label: '1280×736 · 16:9', w: 1280, h: 736 },
                    { label: '736×1280 · 9:16', w: 736, h: 1280 },
                    { label: '1920×1088 · 16:9', w: 1920, h: 1088 }
                  ].map((sz) => (
                    <button
                      key={sz.label}
                      type="button"
                      className={`size-chip ${width === sz.w && height === sz.h ? 'active' : ''}`}
                      onClick={() => {
                        setWidth(sz.w)
                        setHeight(sz.h)
                      }}
                    >
                      {sz.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="row-4">
                <div>
                  <div className="field-label">宽 (px)</div>
                  <input className="input" type="number" step={engine === 'tela' ? 32 : 16} value={width} onChange={(e) => setWidth(Number(e.target.value))} />
                </div>
                <div>
                  <div className="field-label">高 (px)</div>
                  <input className="input" type="number" step={engine === 'tela' ? 32 : 16} value={height} onChange={(e) => setHeight(Number(e.target.value))} />
                </div>
                <div>
                  <div className="field-label">步数 (Steps)</div>
                  <input className="input" type="number" min={1} max={100} value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
                </div>
                <div>
                  <div className="field-label">随机种子 (0=随机)</div>
                  <input className="input" type="number" min={0} value={seed} onChange={(e) => setSeed(Number(e.target.value))} />
                </div>
              </div>
              {mode !== 'tela-video' && (
                <div style={{ marginTop: 10, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-dim)' }}>连续出图张数（1–8）：</span>
                    <div className="size-chips">
                      {[1, 2, 4, 8].map((n) => (
                        <button
                          key={n}
                          type="button"
                          className={`size-chip ${batchCount === n ? 'active' : ''}`}
                          onClick={() => setBatchCount(n)}
                        >
                          {n} 张
                        </button>
                      ))}
                    </div>
                    <input
                      className="input"
                      style={{ width: 68, padding: '5px 8px' }}
                      type="number"
                      min={1}
                      max={8}
                      value={batchCount}
                      onChange={(e) => setBatchCount(Math.max(1, Math.min(8, Number(e.target.value) || 1)))}
                    />
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {engine === 'krea2'
                      ? 'Krea2 单次加载底模连续出多张，均摊耗时更低'
                      : '自动递增种子连续排队出图并全部入库'}
                  </span>
                </div>
              )}
            </div>
          )}

          {/* Tela 视频专属参数 */}
          {mode === 'tela-video' && (
            <div className="field">
              <div className="row-3">
                <div>
                  <div className="field-label">帧数 (73帧≈3秒)</div>
                  <input className="input" type="number" min={9} max={hardware?.tela.maxVideoFrames || 121} value={frames} onChange={(e) => setFrames(Number(e.target.value))} />
                </div>
                <div>
                  <div className="field-label">音频模式</div>
                  <select className="select" value={audioMode} onChange={(e) => setAudioMode(e.target.value as 'off' | 'sync' | 'keep')}>
                    <option value="off">静音 (off)</option>
                    <option value="sync">同步生成声音 (sync)</option>
                    <option value="keep">保留原声 (keep)</option>
                  </select>
                </div>
                <div>
                  <div className="field-label">首帧 / 尾帧（可选）</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <label className="btn btn-sm" style={{ flex: 1 }}>
                      {firstFrame ? '已选首帧 ✓' : '选首帧图'}
                      <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], setFirstFrame)} />
                    </label>
                    <label className="btn btn-sm" style={{ flex: 1 }}>
                      {lastFrame ? '已选尾帧 ✓' : '选尾帧图'}
                      <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], setLastFrame)} />
                    </label>
                  </div>
                </div>
              </div>
              {firstFrame && (
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                  <img src={firstFrame.url} alt="首帧" style={{ height: 56, borderRadius: 6 }} />
                  <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>已绑定首帧构图（将在本次生成中作为起始画面）</span>
                  <button type="button" className="btn btn-sm" onClick={() => setFirstFrame(null)}>移除</button>
                </div>
              )}
            </div>
          )}

          {/* Tela 超分专属 */}
          {mode === 'tela-upscale' && (
            <div className="field">
              <div className="field-label">选择要进行 RelayVSR 2x 放大的原图或原片</div>
              <div className="actions-bar" style={{ marginTop: 0 }}>
                <label className="btn btn-sm">
                  上传图片进行 2x 放大
                  <input type="file" accept="image/*" hidden onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], setUpscaleInput)} />
                </label>
                {upscaleInput && <span className="badge badge-ok">已选择：{upscaleInput.path.split(/[\\/]/).pop()}</span>}
              </div>
              <p className="card-sub" style={{ marginTop: 6 }}>也可以在「作品版本库」中点击任意图片或短片卡片的「送去 2x 超分」一键带入。</p>
            </div>
          )}

          {/* MOSS 图生图 / 蒙版重绘 */}
          {(mode === 'moss-img2img' || mode === 'moss-inpaint') && (
            <div className="field">
              <div className="field-label">
                <span>原图底图与重绘强度（Denoise: {denoise}）</span>
                <input type="range" min={0.1} max={1.0} step={0.05} value={denoise} onChange={(e) => setDenoise(Number(e.target.value))} />
              </div>
              <label className="btn btn-sm">
                {canvasInput ? '更换底图' : '上传底图（或从作品库一键送入）'}
                <input
                  type="file"
                  accept="image/*"
                  hidden
                  onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], (u) => { setCanvasInput(u); setMaskPath('') })}
                />
              </label>
              {canvasInput && mode === 'moss-inpaint' && (
                <MaskCanvas
                  imageUrl={canvasInput.url}
                  savedMaskPath={maskPath}
                  onSaveMask={async (dataUrl) => {
                    const res = await api.uploadInput(dataUrl, 'mask')
                    setMaskPath(res.fullPath)
                    onToast('重绘蒙版已保存！')
                  }}
                />
              )}
              {canvasInput && mode === 'moss-img2img' && (
                <div style={{ marginTop: 8 }}>
                  <img src={canvasInput.url} alt="底图" style={{ maxHeight: 180, borderRadius: 8 }} />
                </div>
              )}
            </div>
          )}

          {/* 参考图（Krea2 参考 / MOSS 多图参考 / Tela 参考） */}
          {(mode === 'krea2-ref' || mode === 'moss-ref-edit' || mode === 'tela-image') && (
            <div
              className="field"
              style={
                refDragOver
                  ? { outline: '2px dashed var(--accent)', outlineOffset: 4, borderRadius: 10, padding: 6 }
                  : undefined
              }
              onDragOver={(e) => {
                e.preventDefault()
                setRefDragOver(true)
              }}
              onDragLeave={() => setRefDragOver(false)}
              onDrop={(e) => {
                e.preventDefault()
                setRefDragOver(false)
                const files = Array.from(e.dataTransfer.files || [])
                  .filter((f) => f.type.startsWith('image/'))
                  .slice(0, 4)
                for (const f of files) {
                  void handleFileUpload(f, (u) => setRefInputs((prev) => [...prev.slice(0, 3), u]))
                }
              }}
            >
              <div className="field-label">
                <span>
                  参考图（最多 {mode === 'krea2-ref' ? '2' : '4'} 张 · 超 1280px 自动等比缩放 · 单张上限 50 MB · 支持拖入或 Ctrl+V）
                </span>
                <label className="btn btn-sm">
                  + 添加参考图 ({refInputs.length}/{mode === 'krea2-ref' ? 2 : 4})
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      const maxRefs = mode === 'krea2-ref' ? 2 : 4
                      const remain = maxRefs - refInputs.length
                      if (remain <= 0) {
                        e.target.value = ''
                        onToast(`当前模式最多支持 ${maxRefs} 张参考图，请先移除已有参考图。`)
                        return
                      }
                      const files = Array.from(e.target.files || []).slice(0, remain)
                      e.target.value = ''
                      for (const f of files) {
                        void handleFileUpload(f, (u) => setRefInputs((prev) => [...prev.slice(0, maxRefs - 1), u]))
                      }
                    }}
                  />
                </label>
              </div>
              {refInputs.length > 0 && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: mode === 'moss-ref-edit' ? 10 : 0 }}>
                  {refInputs.map((r, i) => (
                    <div key={r.path} style={{ position: 'relative' }}>
                      <img
                        src={r.url}
                        alt={`参考${i + 1}`}
                        style={{ height: 84, borderRadius: 8, border: '1px solid var(--border)', display: 'block' }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="框选裁剪出人物主体（推荐用于多视图人设卡）"
                        style={{ position: 'absolute', bottom: 3, left: 3, padding: '1px 6px', fontSize: 11, background: 'rgba(15,23,42,0.82)', color: '#fff', border: '1px solid rgba(255,255,255,0.22)' }}
                        onClick={() => setCropRefIdx(i)}
                      >
                        ✂ 裁剪
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        style={{ position: 'absolute', top: 2, right: 2, padding: '1px 5px' }}
                        onClick={() => setRefInputs((prev) => prev.filter((_, idx) => idx !== i))}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {mode === 'moss-ref-edit' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600 }}>参考图解析精度：</span>
                  <div className="size-chips">
                    {[
                      { val: 512, label: '512px · 省显存' },
                      { val: 768, label: '768px · 均衡' },
                      { val: 1024, label: '1024px · 高保真(推荐)' }
                    ].map((opt) => (
                      <button
                        key={opt.val}
                        type="button"
                        className={`size-chip ${referenceMaxEdge === opt.val ? 'active' : ''}`}
                        onClick={() => setReferenceMaxEdge(opt.val)}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* LoRA 组合与强度 */}
          {mode !== 'tela-upscale' && (() => {
            const isControlLora = (file: string, cat?: string) =>
              cat === '控制' || /dwpose|openpose|depth|canny|controlnet|control_lora/i.test(file)
            const isKreaRefLora = (file: string, cat?: string) =>
              cat === '参考' || /style_reference|identity_edit|general_edit/i.test(file)
            const isMossEditLora = (file: string) => /moss_image_edit_lora/i.test(file)
            const enabledLoras = loras.filter((l) => l.file && l.enabled !== false)
            const activeControlLoras =
              engine === 'krea2'
                ? enabledLoras.filter((l) => {
                    const m = (localModels?.loras || []).find((f) => f.filename === l.file)
                    return isControlLora(l.file, m?.category)
                  })
                : []
            const hasKreaRefLora =
              engine === 'krea2' &&
              enabledLoras.some((l) => {
                const m = (localModels?.loras || []).find((f) => f.filename === l.file)
                return isKreaRefLora(l.file, m?.category)
              })
            const preferredKreaRefFile =
              (localModels?.loras || []).find((f) => /identity_edit/i.test(f.filename))?.filename ||
              (localModels?.loras || []).find((f) => /style_reference/i.test(f.filename))?.filename
            const isKreaTurboHighSteps =
              engine === 'krea2' &&
              steps > 12 &&
              /turbo/i.test(diffusionFile || selectedPresetId || 'turbo')
            const mossEditEntry = enabledLoras.find((l) => isMossEditLora(l.file))
            const mossNonEditLoras =
              engine === 'moss' && mode === 'moss-ref-edit'
                ? enabledLoras.filter((l) => !isMossEditLora(l.file))
                : []
            const mossNonEditSum = mossNonEditLoras.reduce((acc, l) => acc + Math.abs(l.strength || 0), 0)
            const mossEditFileInLocal = (localModels?.loras || []).find((f) => isMossEditLora(f.filename))?.filename

            return (
            <div className="field">
              <div className="field-label">
                <span>LoRA 附加权重（跟随当前底模，已识别 {localModels?.loras.length || 0} 个本地文件）</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={() => openLoraPicker(null)}
                >
                  + 海报挑选 LoRA
                </button>
              </div>

              {engine === 'krea2' && mode === 'krea2-ref' && refInputs.length > 0 && !hasKreaRefLora && (
                <div
                  style={{
                    marginBottom: 10,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--warn-bg)',
                    border: '1px solid rgba(251, 191, 36, 0.42)',
                    fontSize: 12,
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    ⚠ Krea2 Turbo 参考图模式必须挂载 <strong>参考适配器（Identity Edit 或 Style Reference）</strong>，否则易出现 16×16 黑块；双人换装建议改用 MOSS 多图参考编辑。
                  </span>
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                    {preferredKreaRefFile && (
                      <button
                        type="button"
                        className="btn btn-sm btn-primary"
                        onClick={() => {
                          setLoras((prev) => {
                            const idx = prev.findIndex((x) => x.file === preferredKreaRefFile)
                            if (idx >= 0) {
                              return prev.map((x, i) => (i === idx ? { ...x, enabled: true, strength: 0.9 } : x))
                            }
                            return [{ file: preferredKreaRefFile, strength: 0.9, enabled: true }, ...prev]
                          })
                          onToast(`已启用参考适配器：${preferredKreaRefFile}`)
                        }}
                      >
                        一键启用参考适配器
                      </button>
                    )}
                    <button type="button" className="btn btn-sm" onClick={onGoAssets}>
                      去下载 Identity Edit
                    </button>
                  </div>
                </div>
              )}

              {isKreaTurboHighSteps && (
                <div
                  style={{
                    marginBottom: 10,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--warn-bg)',
                    border: '1px solid rgba(251, 191, 36, 0.42)',
                    fontSize: 12,
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    ⚠ 当前底模为 Krea2 Turbo（8 步蒸馏版），步数设为 <strong>{steps} 步</strong> 会大幅拖慢生成且易放大画面噪点。
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={() => {
                      setSteps(8)
                      onToast('已将 Krea2 Turbo 采样步数恢复为推荐值 8 步。')
                    }}
                  >
                    一键恢复 8 步
                  </button>
                </div>
              )}

              {activeControlLoras.length > 0 && (
                <div
                  style={{
                    marginBottom: 10,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--warn-bg)',
                    border: '1px solid rgba(251, 191, 36, 0.42)',
                    fontSize: 12,
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    ⚠ 检测到已启用 <strong>控制类 LoRA</strong>（如 DWPose / OpenPose）。若参考图是普通彩图而非黑底骨架图，极易产生 16×16 马赛克色块！
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setLoras((prev) =>
                        prev.map((item) => {
                          const m = (localModels?.loras || []).find((f) => f.filename === item.file)
                          return isControlLora(item.file, m?.category) ? { ...item, enabled: false } : item
                        })
                      )
                      onToast('已停用控制类 LoRA，避免普通参考图出马赛克色块。')
                    }}
                  >
                    一键停用控制类 LoRA
                  </button>
                </div>
              )}

              {engine === 'moss' && mode === 'moss-ref-edit' && (!mossEditEntry || mossEditEntry.strength < 0.9) && (
                <div
                  style={{
                    marginBottom: 10,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--warn-bg)',
                    border: '1px solid rgba(251, 191, 36, 0.42)',
                    fontSize: 12,
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    ⚠ MOSS 参考编辑模式需要 <strong>moss_image_edit_lora（强度 1.0）</strong> 才能锁定参考图人物特征。
                  </span>
                  {mossEditFileInLocal && (
                    <button
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => {
                        setLoras((prev) => {
                          const idx = prev.findIndex((x) => isMossEditLora(x.file))
                          if (idx >= 0) {
                            return prev.map((x, i) => (i === idx ? { ...x, enabled: true, strength: 1.0 } : x))
                          }
                          return [{ file: mossEditFileInLocal, strength: 1.0, enabled: true }, ...prev]
                        })
                        onToast('已启用 MOSS 参考编辑适配器（强度 1.0）！')
                      }}
                    >
                      一键启用编辑适配器 (1.0)
                    </button>
                  )}
                </div>
              )}

              {engine === 'moss' && mode === 'moss-ref-edit' && (mossNonEditLoras.length > 2 || mossNonEditSum > 1.5) && (
                <div
                  style={{
                    marginBottom: 10,
                    padding: '9px 12px',
                    borderRadius: 10,
                    background: 'var(--warn-bg)',
                    border: '1px solid rgba(251, 191, 36, 0.42)',
                    fontSize: 12,
                    color: 'var(--text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    gap: 10,
                    flexWrap: 'wrap'
                  }}
                >
                  <span>
                    ⚠ 当前额外叠加了 {mossNonEditLoras.length} 个画风 LoRA（总强度 {mossNonEditSum.toFixed(1)}），过高会冲淡参考图人物一致性，建议保留 1–2 个且总强度 ≤ 1.2。
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setLoras((prev) =>
                        prev.map((item) =>
                          isMossEditLora(item.file) ? item : { ...item, strength: Math.min(item.strength, 0.5) }
                        )
                      )
                      onToast('已将画风 LoRA 强度下调至 ≤ 0.5，优先保住参考图人物特征。')
                    }}
                  >
                    一键降权至 ≤ 0.5
                  </button>
                </div>
              )}
              {loras.length === 0 && (
                <div
                  style={{
                    fontSize: 12,
                    color: 'var(--text-muted)',
                    padding: '10px 12px',
                    borderRadius: 10,
                    border: '1px dashed var(--border)',
                    cursor: 'pointer'
                  }}
                  onClick={() => openLoraPicker(null)}
                >
                  暂未挂载 LoRA，点击「+ 海报挑选 LoRA」像 LoRA 中心一样看图点选。
                </div>
              )}
              {loras.map((lora, idx) => {
                const matched = (localModels?.loras || []).find((f) => f.filename === lora.file)
                const isEnabled = lora.enabled !== false
                const titleText = matched?.displayName || lora.file || '点击挑选 LoRA...'
                return (
                  <div key={idx} style={{ marginBottom: 10, opacity: isEnabled ? 1 : 0.52 }}>
                    <div className="lora-row-ext" style={{ marginBottom: 4 }}>
                      <input
                        type="checkbox"
                        checked={isEnabled}
                        title={isEnabled ? '临时停用此 LoRA' : '启用此 LoRA'}
                        onChange={(e) =>
                          setLoras((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, enabled: e.target.checked } : item))
                          )
                        }
                      />
                      <button
                        type="button"
                        className="studio-lora-pick-btn"
                        onClick={() => openLoraPicker(idx)}
                        title="点击打开 3:4 海报画廊更换此 LoRA"
                      >
                        {matched?.previewUrl ? (
                          <img className="studio-lora-thumb" src={matched.previewUrl} alt={titleText} />
                        ) : (
                          <div className="studio-lora-thumb-empty">{matched?.category?.slice(0, 2) || 'LoRA'}</div>
                        )}
                        <div className="studio-lora-info">
                          <span className="studio-lora-name">{titleText}</span>
                          <span className="studio-lora-sub">
                            {matched ? `${matched.category || '未分类'} · ${matched.filename.split('/').pop()}` : '未选择文件'}
                          </span>
                        </div>
                        <span className="studio-lora-swap">更换</span>
                      </button>
                      <input
                        className="input"
                        type="number"
                        step={0.1}
                        min={-2}
                        max={3}
                        title="LoRA 强度"
                        value={lora.strength}
                        onChange={(e) =>
                          setLoras((prev) =>
                            prev.map((item, i) => (i === idx ? { ...item, strength: Number(e.target.value) } : item))
                          )
                        }
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '4px 6px' }}
                        disabled={idx === 0}
                        title="上移顺序"
                        onClick={() =>
                          setLoras((prev) => {
                            if (idx === 0) return prev
                            const next = [...prev]
                            ;[next[idx - 1], next[idx]] = [next[idx], next[idx - 1]]
                            return next
                          })
                        }
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        style={{ padding: '4px 6px' }}
                        disabled={idx === loras.length - 1}
                        title="下移顺序"
                        onClick={() =>
                          setLoras((prev) => {
                            if (idx >= prev.length - 1) return prev
                            const next = [...prev]
                            ;[next[idx + 1], next[idx]] = [next[idx], next[idx + 1]]
                            return next
                          })
                        }
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        style={{ padding: '4px 8px' }}
                        onClick={() => setLoras((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        ×
                      </button>
                    </div>
                    {matched?.description && (
                      <div style={{ fontSize: 11.5, color: 'var(--text-muted)', paddingLeft: 24 }}>
                        {matched.description}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
            )
          })()}

          <div className="actions-bar">
            <button type="button" className="btn btn-primary" disabled={submitting} onClick={() => handleSubmit(false)}>
              {submitting ? '提交中...' : '加入单卡队列生成'}
            </button>
            <button type="button" className="btn" disabled={submitting} onClick={() => handleSubmit(true)}>
              仅参数预检 (Dry-Run)
            </button>
            <button type="button" className="btn" onClick={() => setShowBatch((v) => !v)}>
              {showBatch ? '收起固定种子批测' : '固定种子对照批测'}
            </button>
            <button type="button" className="btn" onClick={() => setShowRecipes((v) => !v)}>
              我的配方 ({recipes.length})
            </button>
          </div>

          {showBatch && (
            <div className="section-block" style={{ marginTop: 14, marginBottom: 0 }}>
              <div className="field-label">
                <span>固定种子单变量对照批测（一次串行出多张对比）</span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="select" style={{ maxWidth: 190 }} value={batchType} onChange={(e) => setBatchType(e.target.value as 'lora-strength' | 'steps')}>
                  <option value="lora-strength">首条 LoRA 强度对照</option>
                  <option value="steps">采样步数 (Steps) 对照</option>
                </select>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180 }}
                  value={batchValues}
                  onChange={(e) => setBatchValues(e.target.value)}
                  placeholder="逗号分隔 2–5 个值，如 0.4, 0.75, 1.1"
                />
                <button type="button" className="btn btn-sm btn-primary" disabled={submitting} onClick={handleBatchSubmit}>
                  锁定种子批量入队
                </button>
              </div>
            </div>
          )}

          {showRecipes && (
            <div className="section-block" style={{ marginTop: 14, marginBottom: 0 }}>
              <div className="field-label">
                <span>我的创作配方（保存/一键套用/导入导出 .recipe.json）</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  {recipes.length > 0 && (
                    <button type="button" className="btn btn-sm" onClick={handleExportRecipes}>
                      导出全部
                    </button>
                  )}
                  <label className="btn btn-sm">
                    导入配方
                    <input
                      type="file"
                      accept=".json"
                      hidden
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        try {
                          const parsed = JSON.parse(await file.text())
                          const arr = Array.isArray(parsed) ? parsed : [parsed]
                          await api.importRecipes(arr)
                          await onRefreshRecipes()
                          onToast(`已导入 ${arr.length} 套配方！`)
                        } catch {
                          onToast('配方 JSON 格式无效。')
                        }
                      }}
                    />
                  </label>
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  className="input"
                  placeholder="输入配方名称（保存当前引擎、模型、LoRA、尺寸与提示词）..."
                  value={recipeName}
                  onChange={(e) => setRecipeName(e.target.value)}
                />
                <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveRecipe}>
                  存为配方
                </button>
              </div>
              {recipes.length === 0 ? (
                <div className="card-sub">还没有保存的配方。调好参数后点上方「存为配方」即可随时复用。</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {recipes.map((r) => (
                    <div
                      key={r.id}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        padding: '8px 10px',
                        borderRadius: 9,
                        background: 'var(--bg-input)',
                        border: '1px solid var(--border)'
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 12.5 }}>{r.name}</strong>
                        <div style={{ fontSize: 11, color: 'var(--text-dim)' }}>
                          {r.engine.toUpperCase()} · {r.width}×{r.height} · {r.steps}步 · LoRA {r.loras.length}个
                        </div>
                      </div>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="btn btn-sm btn-primary" onClick={() => applyRecipe(r)}>
                          套用
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={async () => {
                            await api.deleteRecipe(r.id)
                            await onRefreshRecipes()
                            onToast(`已删除配方：${r.name}`)
                          }}
                        >
                          删
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 右侧：单卡串行队列（抽离组件） */}
      <TaskQueueSidebar
        tasks={tasks}
        activeOnlyQueue={activeOnlyQueue}
        expandedTaskId={expandedTaskId}
        onToggleActiveOnly={() => setActiveOnlyQueue((v) => !v)}
        onToggleExpand={(id) => setExpandedTaskId(expandedTaskId === id ? null : id)}
        formatElapsed={formatElapsed}
        onPreviewImage={onPreviewImage}
        onToast={onToast}
      />

      {/* 可视化 3:4 LoRA 海报选择弹窗（抽离组件） */}
      <LoraPickerModal
        open={loraPickerOpen}
        engine={engine}
        targetIdx={loraPickerTargetIdx}
        availableLoras={localModels?.loras || []}
        selectedFiles={loras.map((l) => l.file).filter(Boolean)}
        favSet={favSet}
        onPick={handlePickLoraFromModal}
        onAppendTrigger={(triggerText) => {
          setPrompt((prev) => (prev.includes(triggerText) ? prev : `${prev}${prev.trim() ? ', ' : ''}${triggerText}`))
          onToast('已将触发词追加到提示词框！')
        }}
        onClose={() => setLoraPickerOpen(false)}
      />

      {/* 参考图框选裁剪弹窗 */}
      <RefCropModal
        imageUrl={cropRefIdx !== null && refInputs[cropRefIdx] ? refInputs[cropRefIdx].url : null}
        onClose={() => setCropRefIdx(null)}
        onApply={async (croppedFile) => {
          const targetIdx = cropRefIdx
          if (targetIdx === null) return
          await handleFileUpload(croppedFile, (uploaded) => {
            setRefInputs((prev) => prev.map((item, idx) => (idx === targetIdx ? uploaded : item)))
          })
          onToast('已应用裁剪后的参考图！')
        }}
      />
    </div>
  )
}
