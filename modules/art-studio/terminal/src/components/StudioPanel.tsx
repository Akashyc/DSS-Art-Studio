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
  onPreviewImage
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
  const [loraPickerCategory, setLoraPickerCategory] = useState('全部')
  const [loraPickerSearch, setLoraPickerSearch] = useState('')
  const [showBatch, setShowBatch] = useState(false)
  const [batchType, setBatchType] = useState<'lora-strength' | 'steps'>('lora-strength')
  const [batchValues, setBatchValues] = useState('0.4, 0.75, 1.1')
  const [showRecipes, setShowRecipes] = useState(false)
  const [recipeName, setRecipeName] = useState('')

  const [prompt, setPrompt] = useState('一间雨夜书店，橱窗里留着一盏温暖的台灯，窗台上趴着一只橘色小猫，电影级柔和光影')
  const [negativePrompt, setNegativePrompt] = useState('')
  const [width, setWidth] = useState(768)
  const [height, setHeight] = useState(1024)
  const [steps, setSteps] = useState(4)
  const [cfg, setCfg] = useState(1.0)
  const [seed, setSeed] = useState(0)
  const [batchCount, setBatchCount] = useState(1)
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

  // Receive full parameter replay from Gallery
  useEffect(() => {
    if (!replayVersion) return
    const p = replayVersion.params as Record<string, unknown>
    if (replayVersion.engine !== engine) skipNextEngineResetRef.current = true
    setEngine(replayVersion.engine)
    setMode(replayVersion.mode)
    setPrompt(replayVersion.prompt || String(p.prompt || ''))
    if (typeof p.negativePrompt === 'string') setNegativePrompt(p.negativePrompt)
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
    if (typeof p.diffusionFile === 'string') setDiffusionFile(p.diffusionFile)
    if (typeof p.textEncoderFile === 'string') setTextEncoderFile(p.textEncoderFile)
    if (typeof p.vaeFile === 'string') setVaeFile(p.vaeFile)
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
    setPairingMode(p.presetId && p.presetId !== 'custom' ? 'recommended' : 'custom')
    if (typeof p.presetId === 'string' && p.presetId !== 'custom') setSelectedPresetId(p.presetId)
    onConsumeReplay()
  }, [replayVersion])

  const favSet = useMemo(() => new Set(favorites), [favorites])

  const pickerCategories = useMemo(() => {
    const set = new Set<string>(['全部', '★ 已收藏'])
    for (const f of localModels?.loras || []) {
      set.add(f.category || '未分类')
    }
    return Array.from(set)
  }, [localModels?.loras])

  const filteredPickerLoras = useMemo(() => {
    const q = loraPickerSearch.trim().toLowerCase()
    const list = (localModels?.loras || []).filter((f) => {
      const cat = f.category || '未分类'
      if (loraPickerCategory === '★ 已收藏' && !favSet.has(`${engine}:${f.filename}`)) return false
      if (loraPickerCategory !== '全部' && loraPickerCategory !== '★ 已收藏' && cat !== loraPickerCategory) return false
      if (!q) return true
      return (
        (f.displayName || '').toLowerCase().includes(q) ||
        f.filename.toLowerCase().includes(q) ||
        (f.triggerWords || []).some((w) => w.toLowerCase().includes(q))
      )
    })
    return list.sort((a, b) => {
      const fa = favSet.has(`${engine}:${a.filename}`) ? 0 : 1
      const fb = favSet.has(`${engine}:${b.filename}`) ? 0 : 1
      return fa - fb
    })
  }, [localModels?.loras, loraPickerCategory, loraPickerSearch, favSet, engine])

  const openLoraPicker = (targetIdx: number | null) => {
    setLoraPickerTargetIdx(targetIdx)
    setLoraPickerCategory('全部')
    setLoraPickerSearch('')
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

  const handleFileUpload = async (
    file: File,
    onDone: (uploaded: { path: string; url: string }) => void
  ) => {
    try {
      // 1. Prefer raw binary stream upload (supports up to 100 MB PNG without base64 bloat)
      const res = await fetch(
        `/api/inputs/upload-file?filename=${encodeURIComponent(file.name)}&kind=input`,
        { method: 'POST', body: file }
      )
      if (res.ok) {
        const data = (await res.json()) as { filename: string; fullPath: string; url: string }
        onDone({ path: data.fullPath, url: data.url })
        onToast(`已上传素材：${file.name}`)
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
      onToast(`已上传素材：${file.name}`)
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

  return (
    <div className="grid-studio">
      <div>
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
                <span>创作提示词 (Prompt)</span>
              </div>
              <textarea
                className="textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="描述你想要的画面、光影、人物动作或修改要求..."
              />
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
            <div className="field">
              <div className="field-label">
                <span>参考图（可选，MOSS 多图编辑支持 1–4 张）</span>
                <label className="btn btn-sm">
                  + 添加参考图
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden
                    onChange={(e) => {
                      const files = Array.from(e.target.files || []).slice(0, 4)
                      e.target.value = ''
                      for (const f of files) {
                        void handleFileUpload(f, (u) => setRefInputs((prev) => [...prev.slice(0, 3), u]))
                      }
                    }}
                  />
                </label>
              </div>
              {refInputs.length > 0 && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  {refInputs.map((r, i) => (
                    <div key={r.path} style={{ position: 'relative' }}>
                      <img src={r.url} alt={`参考${i + 1}`} style={{ height: 68, borderRadius: 8, border: '1px solid var(--border)' }} />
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
            </div>
          )}

          {/* LoRA 组合与强度 */}
          {mode !== 'tela-upscale' && (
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
          )}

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

      {/* 右侧：单卡串行队列（默认进度条，支持清理与联动删图） */}
      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">单卡串行任务队列</h3>
            <p className="card-sub">8 GB 显存一次运行一个任务，切换引擎前自动释放显存</p>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <span className="badge badge-info">
              {tasks.filter((t) => t.status === 'running' || t.status === 'queued').length} 进行中
            </span>
            <button
              type="button"
              className="btn btn-sm btn-ghost"
              onClick={() => setActiveOnlyQueue((v) => !v)}
            >
              {activeOnlyQueue ? '显示最近记录' : '仅看进行中'}
            </button>
            {tasks.some((t) => t.status !== 'running' && t.status !== 'queued') && (
              <button
                type="button"
                className="btn btn-sm"
                onClick={async () => {
                  await api.clearFinishedTasks()
                  onToast('已清空已结束的任务记录')
                }}
              >
                清空已结束
              </button>
            )}
          </div>
        </div>

        {(() => {
          const visibleTasks = activeOnlyQueue
            ? tasks.filter((t) => t.status === 'running' || t.status === 'queued')
            : tasks.slice(0, 8)
          if (visibleTasks.length === 0) {
            return (
              <p className="card-sub" style={{ padding: '32px 0', textAlign: 'center' }}>
                {activeOnlyQueue
                  ? '当前没有排队或运行中的任务。已完成的作品都保存在「作品版本库」。'
                  : '暂无任务。可以先点「仅参数预检」验证参数，或直接发起创作。'}
              </p>
            )
          }
          return (
            <div className="task-list">
              {visibleTasks.map((t) => {
                const statusLabel =
                  t.status === 'completed'
                    ? '已完成'
                    : t.status === 'running'
                      ? '生成中'
                      : t.status === 'queued'
                        ? '排队中'
                        : t.status === 'cancelled'
                          ? '已取消'
                          : '失败'
                const badgeClass =
                  t.status === 'completed'
                    ? 'badge-ok'
                    : t.status === 'failed'
                      ? 'badge-err'
                      : t.status === 'running'
                        ? 'badge-info'
                        : 'badge-warn'
                const isOpen = expandedTaskId === t.id
                const isFinished = t.status !== 'queued' && t.status !== 'running'
                const pct =
                  t.status === 'completed'
                    ? 100
                    : t.status === 'running'
                      ? Math.max(8, t.progress ?? 15)
                      : 0
                const shortErr = t.error
                  ? (t.error.split(/(?:\r?\n|tela:|error:)/i).pop()?.trim() || t.error).slice(0, 160)
                  : ''

                return (
                  <div key={t.id} className="task-item">
                    <div className="task-head">
                      <div className="task-title-wrap">
                        <div className="task-title">
                          {t.request.engine.toUpperCase()} · {t.request.mode} {t.request.dryRun ? '(预检)' : ''}
                        </div>
                        <div className="task-prompt" title={t.request.prompt}>
                          {t.request.prompt || t.id}
                        </div>
                      </div>
                      <div className="task-actions">
                        <span className={`badge ${badgeClass}`}>{statusLabel}</span>
                        {(t.status === 'queued' || t.status === 'running') && (
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => api.cancelTask(t.id)}>
                            取消
                          </button>
                        )}
                        {isFinished && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            title="移除此条记录（不影响已保存的作品）"
                            style={{ padding: '2px 7px' }}
                            onClick={() => api.removeTask(t.id)}
                          >
                            ×
                          </button>
                        )}
                      </div>
                    </div>

                    {(t.status === 'running' || t.status === 'queued') && (
                      <div>
                        <div className="task-progress-row">
                          <span>{t.stage || (t.status === 'queued' ? '排队等待显卡...' : '正在推理生成...')}</span>
                          <span>{t.status === 'running' ? `${pct}%` : '等待中'}</span>
                        </div>
                        <div className="progress-track" style={{ marginTop: 5 }}>
                          <div
                            className={`progress-fill ${t.status === 'running' ? 'indeterminate' : ''}`}
                            style={{ width: `${Math.max(t.status === 'running' ? 12 : 0, pct)}%` }}
                          />
                        </div>
                      </div>
                    )}

                    {shortErr && (
                      <div style={{ color: 'var(--err)', fontSize: 12, lineHeight: 1.45 }}>
                        {shortErr}
                      </div>
                    )}

                    {t.version && (
                      <div>
                        {t.version.mediaType === 'image' ? (
                          <img
                            className="task-thumb"
                            src={`/files/outputs/${t.version.relativePath}`}
                            alt={t.version.id}
                            title="点击放大查看原图"
                            onClick={() =>
                              onPreviewImage({
                                url: `/files/outputs/${t.version!.relativePath}`,
                                title: `${t.version!.engine.toUpperCase()} · ${t.version!.id}`,
                                prompt: t.version!.prompt,
                                downloadName: t.version!.filename
                              })
                            }
                          />
                        ) : (
                          <video
                            className="task-thumb"
                            src={`/files/outputs/${t.version.relativePath}`}
                            controls
                          />
                        )}
                        {t.extraVersions && t.extraVersions.length > 0 && (
                          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6, marginTop: 6 }}>
                            {t.extraVersions.map((ev, i) => (
                              <img
                                key={ev.id}
                                src={`/files/outputs/${ev.relativePath}`}
                                alt={`连抽第 ${i + 2} 张`}
                                style={{ width: '100%', aspectRatio: '3 / 4', objectFit: 'cover', borderRadius: 6, cursor: 'pointer', border: '1px solid var(--border)' }}
                                onClick={() =>
                                  onPreviewImage({
                                    url: `/files/outputs/${ev.relativePath}`,
                                    title: `${ev.engine.toUpperCase()} · ${ev.id}（第 ${i + 2} 张）`,
                                    prompt: ev.prompt,
                                    downloadName: ev.filename
                                  })
                                }
                              />
                            ))}
                          </div>
                        )}
                      </div>
                    )}

                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                      <span style={{ fontSize: 11.5, color: 'var(--text-muted)', fontVariantNumeric: 'tabular-nums' }}>
                        {t.status === 'running'
                          ? `已耗时 ${formatElapsed(t)}`
                          : t.status === 'queued'
                            ? '排队等待中'
                            : `耗时 ${formatElapsed(t)}${t.version ? ' · 点击图片可放大' : ''}`}
                      </span>
                      <button
                        type="button"
                        className="btn btn-sm btn-ghost"
                        style={{ padding: '2px 7px', fontSize: 11 }}
                        onClick={() => setExpandedTaskId(isOpen ? null : t.id)}
                      >
                        {isOpen ? '收起诊断' : '诊断详情'}
                      </button>
                    </div>

                    {isOpen && <div className="log-box">{t.logs.join('\n') || '暂无诊断记录'}</div>}
                  </div>
                )
              })}
            </div>
          )
        })()}
      </div>

      {loraPickerOpen && (
        <div className="modal-backdrop" onClick={() => setLoraPickerOpen(false)}>
          <div className="picker-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">
                  {loraPickerTargetIdx !== null
                    ? `更换 ${engine.toUpperCase()} LoRA（第 ${loraPickerTargetIdx + 1} 槽位）`
                    : `可视化挑选 ${engine.toUpperCase()} LoRA（点击海报即可添加或取消）`}
                </h3>
                <p className="card-sub">
                  共 {filteredPickerLoras.length} 个可选 · 收藏项自动置顶 · 当前已挂 {loras.filter((l) => l.file).length} 个
                </p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  className="input"
                  style={{ width: 240, padding: '7px 11px' }}
                  placeholder="搜索中文名、文件名或触发词..."
                  value={loraPickerSearch}
                  onChange={(e) => setLoraPickerSearch(e.target.value)}
                />
                <button type="button" className="btn btn-sm btn-primary" onClick={() => setLoraPickerOpen(false)}>
                  完成 ({loras.filter((l) => l.file).length})
                </button>
              </div>
            </div>

            <div className="size-chips">
              {pickerCategories.map((cat) => (
                <button
                  key={cat}
                  type="button"
                  className={`size-chip ${loraPickerCategory === cat ? 'active' : ''}`}
                  onClick={() => setLoraPickerCategory(cat)}
                >
                  {cat}
                </button>
              ))}
            </div>

            <div className="picker-modal-body">
              {filteredPickerLoras.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 48, color: 'var(--text-muted)', fontSize: 13 }}>
                  当前筛选条件下暂无 {engine.toUpperCase()} 本地 LoRA
                </div>
              ) : (
                <div className="civitai-grid picker-grid">
                  {filteredPickerLoras.map((item) => {
                    const titleText = item.displayName || item.filename
                    const isPicked = loras.some((l) => l.file === item.filename)
                    const isFav = favSet.has(`${engine}:${item.filename}`)
                    const triggerText = item.triggerWords?.join(', ') || ''
                    return (
                      <div
                        key={item.filename}
                        className={`poster-card ${isPicked ? 'selected' : ''}`}
                        style={{ cursor: 'pointer' }}
                        onClick={() => handlePickLoraFromModal(item.filename, titleText)}
                      >
                        {item.previewUrl ? (
                          <img className="poster-img" src={item.previewUrl} alt={titleText} />
                        ) : (
                          <div className="poster-placeholder">
                            <span className="poster-chip">{item.category || 'LoRA'}</span>
                            <div className="poster-placeholder-title">{titleText.replace(/^\[[^\]]+\]\s*/, '')}</div>
                          </div>
                        )}

                        <div className="poster-top-left">
                          <span className="poster-chip">{item.category || 'LoRA'}</span>
                          {isPicked && <span className="poster-chip ok">✓ 已选用</span>}
                        </div>

                        {isFav && (
                          <span
                            className="fav-star-btn active"
                            style={{ pointerEvents: 'none' }}
                            title="已收藏"
                          >
                            ★
                          </span>
                        )}

                        <div className="poster-overlay">
                          <div className="poster-title" title={titleText}>{titleText}</div>
                          <div className="poster-meta">
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                              {item.filename.split('/').pop()}
                            </span>
                            <span>{(item.sizeBytes / 1024 / 1024).toFixed(0)} MB</span>
                          </div>
                          <div className="poster-actions">
                            <button
                              type="button"
                              className={`poster-btn ${isPicked ? 'danger' : 'primary'}`}
                              onClick={(e) => {
                                e.stopPropagation()
                                handlePickLoraFromModal(item.filename, titleText)
                              }}
                            >
                              {loraPickerTargetIdx !== null ? '选这个' : isPicked ? '取消选用' : '+ 选用'}
                            </button>
                            {triggerText && (
                              <button
                                type="button"
                                className="poster-btn"
                                title={`追加触发词：${triggerText}`}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  setPrompt((prev) => (prev.includes(triggerText) ? prev : `${prev}${prev.trim() ? ', ' : ''}${triggerText}`))
                                  onToast(`已将触发词追加到提示词框！`)
                                }}
                              >
                                + 触发词
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
