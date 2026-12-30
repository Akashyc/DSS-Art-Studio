import React, { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import {
  CONTROL_LABELS, REF_ROLES, MEDIA_TOOLS, MOSS_FOUR_STEP, KREA_NVFP4, accelerationIssue, h3FrameCount, nvfp4Issue,
  isKreaReferenceLora, isMediaTool, isMossEditLora, isMossFourStep, isReviewMode, kreaIdentityEdit, kreaReferencePlan,
  mossEditFile, mossPortraitPair, withMossEdit, type ControlType, type ReferenceRole
} from '../../../rules/media-modes'
import type {
  ArtworkVersion,
  AssetInventoryResponse,
  EngineId,
  HardwareProfile,
  StudioRecipe,
  StudioTask,
  TaskMode
} from '../types'
import { MaskCanvas, type MaskRegion } from './MaskCanvas'
import type { LightboxImage } from './ImageLightbox'
import type { UseLoraPayload } from './LoraCenterPanel'
import { LoraPickerModal } from './LoraPickerModal'
import { RefCropModal } from './RefCropModal'
import { TaskQueueSidebar } from './TaskQueueSidebar'
import { AssetItem } from './AssetLibrary'
import { PortraitPanel, type PortraitSource } from './PortraitPanel'
import { QuickDraw } from './QuickDraw'
import { DrawingOptions, drawingOptionError, type ReviewMode } from './DrawingOptions'

export interface ChainedInput {
  engine: EngineId
  mode: TaskMode
  filePath: string
  previewUrl: string
  sourceVersionId: string
  promptHint?: string
  extend?: boolean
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
  onGoAssets: (assetId: string) => void
  onPreviewImage: (img: LightboxImage) => void
  isActiveTab?: boolean
}

const ENGINE_META: Record<EngineId, { title: string; subtitle: string; modes: Array<{ id: TaskMode; label: string }> }> = {
  tela: {
    title: 'Tela · MiniMax-H3',
    subtitle: '单帧生图 · 视频生成与编辑 · 超分 · 插帧',
    modes: [
      { id: 'tela-image', label: 'H3 单帧生图' },
      { id: 'tela-video', label: 'H3 视频生成' },
      { id: 'tela-video-edit', label: '视频编辑' },
      { id: 'tela-dub', label: '配音字幕' },
      { id: 'tela-upscale', label: 'RelayVSR 2×' },
      { id: 'tela-seedvr2', label: 'SeedVR2 2×' },
      { id: 'tela-interpolate', label: 'RIFE 插帧' }
    ]
  },
  krea2: {
    title: 'Krea2 · sd.cpp',
    subtitle: '文生图 · 参考图 · 控制图 · 动漫超分',
    modes: [
      { id: 'krea2-txt2img', label: '文生图' },
      { id: 'krea2-ref', label: '画风 / 人物参考' },
      { id: 'krea2-control', label: '提取控制图' },
      { id: 'krea2-upscale', label: '动漫 4× 超分' }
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

// 编辑适配器由模式临时挂载，不写回可调权重或带到其他模式。
const manualLoras = (mode: TaskMode, items: StudioRecipe['loras']) =>
  mode === 'moss-ref-edit' ? items.filter((item) => !isMossEditLora(item.file)) : items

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
  const [entry, setEntry] = useState<'quick' | 'manual' | 'portrait'>('manual')
  const [portrait, setPortrait] = useState<PortraitSource>()
  const [engine, setEngine] = useState<EngineId>('tela')
  const [mode, setMode] = useState<TaskMode>('tela-image')
  const media = isMediaTool(mode) ? MEDIA_TOOLS[mode] : null
  const videoEdit = mode === 'tela-video-edit'
  const videoOnly = videoEdit || mode === 'tela-interpolate' || mode === 'tela-dub'
  const [dub, setDub] = useState<{ dubPath?: string; subtitlePath?: string }>({})
  const videoMode = videoEdit || mode === 'tela-video'
  const supportsRef = mode === 'krea2-ref' || mode === 'moss-ref-edit' || mode === 'tela-image' || videoMode
  const [control, setControl] = useState<ControlType>('lineart')
  const [autoControl, setAutoControl] = useState<ControlType | ''>('')
  const [refinePrompt, setRefinePrompt] = useState('')
  const [refining, setRefining] = useState(false)
  const [localRefine, setLocalRefine] = useState(false)
  const chainRefine = engine === 'krea2' && !media && refining
  const [refInputs, setRefInputs] = useState<Array<{ path: string; url: string; role?: ReferenceRole; pin?: number | null }>>([])
  const refControl = autoControl || (refInputs[0]?.role === '姿势' ? 'pose' : '')
  const controlChoice = mode === 'krea2-control' ? control : mode === 'krea2-ref' ? refControl : ''
  const extractor = controlChoice ? 'control-' + (controlChoice === 'coarse' ? 'lineart' : controlChoice) : media?.asset
  const assetId = mode === 'krea2-ref' && controlChoice && inventory?.catalog.some((c) => c.entry.id === extractor && c.installed)
    ? 'guide-' + controlChoice : extractor
  const toolModel = inventory?.catalog.find((c) => c.entry.id === assetId)
  const oldService = inventory && ((assetId && !toolModel) ||
    ((videoEdit || chainRefine || (mode === 'moss-inpaint' && localRefine)) && !inventory.catalog.some((c) => c.entry.id === 'tela-seedvr2')))
  const basicRecipe = !media && !videoEdit && !chainRefine && !controlChoice && !(mode === 'moss-inpaint' && localRefine)
  const [pairingMode, setPairingMode] = useState<'recommended' | 'custom'>('recommended')
  const [selectedPresetId, setSelectedPresetId] = useState<string>('')

  const [diffusionFile, setDiffusionFile] = useState('')
  const [textEncoderFile, setTextEncoderFile] = useState('')
  const [vaeFile, setVaeFile] = useState('')
  const [loras, setLoras] = useState<StudioRecipe['loras']>([])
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
  const [accelerate8Gb, setAccelerate8Gb] = useState(false)
  const [autoMemory, setAutoMemory] = useState(false)
  const [memoryTierGb, setMemoryTier] = useState<number>()
  const [aiReview, setReview] = useState<ReviewMode>('')
  const [referenceMaxEdge, setReferenceMaxEdge] = useState<number>(1024)
  const [cropRefIdx, setCropRefIdx] = useState<number | null>(null)
  const [frames, setFrames] = useState(73)
  const [denoise, setDenoise] = useState(0.75)
  const [audioMode, setAudioMode] = useState<'off' | 'sync' | 'keep'>('off')
  const [keepAudio, setKeepAudio] = useState(true)

  const [canvasInput, setCanvasInput] = useState<{ path: string; url: string } | null>(null)
  const [maskPath, setMaskPath] = useState('')
  const [regions, setRegions] = useState<MaskRegion[]>([])
  const [maskDirty, setMaskDirty] = useState(true)
  const [canvasRevision, setCanvasRevision] = useState(0)
  const maskBlocked = mode === 'moss-inpaint' && (maskDirty || !canvasInput || !maskPath)
  const loadCanvas = (image: typeof canvasInput, mask = '', saved: MaskRegion[] = []) => {
    setCanvasInput(image)
    setMaskDirty(true)
    setCanvasRevision((value) => value + 1)
    setMaskPath(mask)
    setRegions(saved.length ? saved : mask ? [{ name: '选区 1', maskPath: mask, prompt: '' }] : [])
  }
  const [editStart, setEditStart] = useState<number | undefined>()
  const [extension, setExtension] = useState<{ path: string; url: string } | null>(null)
  const [shots, setShots] = useState<Array<{ prompt: string; frames: number; chain?: boolean }>>([])
  const sourceVideo = useRef<HTMLVideoElement>(null)
  const [loopEdit, setLoopEdit] = useState(false)
  const [firstFrame, setFirstFrame] = useState<{ path: string; url: string } | null>(null)
  const [lastFrame, setLastFrame] = useState<{ path: string; url: string } | null>(null)
  const [selectedInput, setToolInput] = useState<{ path: string; url: string; sourceVersionId?: string; seed?: number } | null>(null)
  const [upscaleSize, setUpscaleSize] = useState('')
  const [uploadingOriginal, setUploadingOriginal] = useState(false)
  const uploadActive = useRef(false)
  const editRevision = useRef(0)
  useEffect(() => { editRevision.current++ }, [mode, replayVersion, chainedInput])
  const originalPicker = useRef<HTMLInputElement>(null)
  const updateRef = (index: number, patch: Partial<typeof refInputs[number]>) =>
    setRefInputs((prev) => prev.map((item, i) => i === index ? { ...item, ...patch } : item))
  const [uploadingRefs, setUploadingRefs] = useState(false)
  const maxRefs = mode === 'krea2-ref' ? 2 : 4
  const [sourceVersionId, setSourceVersionId] = useState<string | undefined>(undefined)

  const [submitting, setSubmitting] = useState(false)
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null)
  const [activeOnlyQueue, setActiveOnlyQueue] = useState(false)
  const [nowMs, setNowMs] = useState(() => Date.now())
  const skipNextEngineResetRef = useRef(false)
  const keepReplaySize = useRef(false)
  const replayProjection = useRef<{ encoder: string; file: string } | null>(null)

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

  const h3Reference = refInputs.length > 0 || (videoMode && !!(firstFrame || lastFrame || extension))
  const h3Sound = mode === 'tela-video' && audioMode === 'sync'
  const enginePresets = useMemo(() => {
    const presets = (inventory?.presets || []).filter((p) => p.engine === engine &&
      (p.id.startsWith('tela-h3-edit-8step')) === (engine === 'tela' && videoEdit))
    if (engine !== 'tela' || videoEdit || (!h3Reference && !h3Sound)) return presets
    const extra = [h3Reference && 'tela-h3-video-vae', h3Sound && 'tela-h3-audio-vae']
      .filter((id): id is string => !!id && !inventory?.catalog.some(c => c.entry.id === id && c.installed))
    return presets.map(p => ({ ...p, ready: p.ready && !extra.length, missingAssetIds: [...p.missingAssetIds, ...extra] }))
  }, [inventory, engine, videoEdit, h3Reference, h3Sound])
  const localModels = inventory?.localModels[engine]
  const eligible = enginePresets.filter(p => p.diffusionFile !== KREA_NVFP4 || mode !== 'krea2-ref')
  const mossRefEdit = engine === 'moss' && mode === 'moss-ref-edit'
  const refPaths = supportsRef ? refInputs.map((r) => r.path) : []
  const refRoles = supportsRef ? refInputs.map((r) => r.role || '通用') : undefined
  const { editFile, selectableLoras } = useMemo(() => {
    const files = localModels?.loras || []
    return mossRefEdit
      ? { editFile: mossEditFile(files), selectableLoras: files.filter((f) => !isMossEditLora(f.filename)) }
      : { editFile: undefined, selectableLoras: files }
  }, [mossRefEdit, localModels])
  const editBlocked = mossRefEdit && !editFile
  const editHint = !inventory ? '正在检查本地编辑适配器…'
    : selectableLoras.length < (localModels?.loras.length || 0)
      ? 'MOSS 编辑适配器重名或文件为空。请在「引擎与模型 → MOSS」核对官方版本并重新扫描。'
      : '缺少编辑适配器，请在「引擎与模型 → MOSS」安装 MOSS-Image 编辑适配器 LoRA。'
  const manual = loras.filter(l => l.file && l.enabled !== false).map(({ file, strength }) => ({ file, strength }))
  const reference = { mode, refPaths, refRoles, controlType: controlChoice || undefined }
  const identity = kreaIdentityEdit(reference)
  const kreaPlan = mode === 'krea2-ref' && refPaths.length
    ? kreaReferencePlan({ ...reference, loras: manual }, selectableLoras) : undefined
  const enabledLoras = kreaPlan?.loras ?? manual
  const autoLora = kreaPlan?.auto
  const nvfp4 = diffusionFile.toLowerCase() === KREA_NVFP4
  const showAcceleration = accelerate8Gb || (!nvfp4 && hardware?.vramGb === 8 && (mode === 'krea2-txt2img' || mode === 'moss-txt2img'))
  const optionError = drawingOptionError(inventory, autoMemory, aiReview)
  const accelerationError = !inventory?.drawingFeatures?.accelerate8Gb
    ? '当前服务尚未加载 8 GB 加速，请重启工坊服务并刷新页面。'
    : accelerationIssue({
      mode, prompt, diffusionFile, textEncoderFile, vaeFile, steps, cfg, width, height,
      batchCount: chainRefine ? 1 : batchCount, loras: enabledLoras
    }, hardware?.vramGb ?? 0)
  const accelerationBlocked = accelerate8Gb && !!accelerationError
  const mossStandard = mode === 'moss-txt2img' ? enginePresets.find(p => p.id === 'moss-sft-8g') : undefined
  const fourStepFiles = mossStandard ? selectableLoras.filter(f => f.sizeBytes !== 0 && isMossFourStep(f.filename)) : []
  const fourStep = fourStepFiles.find(f => manual.some(l => l.file === f.filename))?.filename
    ?? fourStepFiles.find(f => f.filename === MOSS_FOUR_STEP)?.filename
    ?? (fourStepFiles.length === 1 ? fourStepFiles[0].filename : undefined)
  const restoreMossSteps = () => {
    setAccelerate8Gb(false)
    if (!mossStandard) return
    setSteps(mossStandard.defaultSteps)
    setCfg(mossStandard.defaultCfg)
    setLoras(prev => prev.map(l => isMossFourStep(l.file) ? { ...l, enabled: false } : l))
  }
  const leaveDrawingMode = () => {
    setShowBatch(false)
    setMemoryTier(undefined)
    setAutoMemory(false)
    setReview('')
    if (accelerate8Gb && mossStandard) restoreMossSteps()
    else setAccelerate8Gb(false)
  }
  const unusedReference = mode.endsWith('-txt2img') && manual.some(l => isMossEditLora(l.file) || isKreaReferenceLora(l.file))
    ? '文生图不读取参考图，请停用参考适配器，或切回参考模式。' : ''
  const precisionError = !media && nvfp4Issue({ mode, prompt, diffusionFile, textEncoderFile, vaeFile, width, height, loras: enabledLoras })
  const conflict = precisionError || unusedReference || kreaPlan?.error || (identity && !inventory?.drawingFeatures?.kreaIdentity
    ? '当前服务尚未加载 Krea2 身份编辑，请重启工坊服务并刷新页面。' : '') || (accelerate8Gb ? accelerationError : '')
  const submitDisabled = !inventory || !hardware || submitting || uploadingOriginal || uploadingRefs || maskBlocked || editBlocked || !!conflict || !!optionError

  const profileId = inventory?.profileId ? inventory.profileId + '/' + (inventory.ramTierGb ?? 'auto') : hardware?.id
  const previousProfile = useRef(profileId)
  useEffect(() => {
    const changedTier = previousProfile.current && profileId !== previousProfile.current
    previousProfile.current = profileId
    if (changedTier) {
      setAccelerate8Gb(false)
      setMemoryTier(undefined)
      if (pairingMode === 'custom') {
        if (engine === 'tela') keepReplaySize.current = true
        return
      }
    }
    if (skipNextEngineResetRef.current) {
      skipNextEngineResetRef.current = false
      return
    }
    const firstMode = ENGINE_META[engine].modes[0].id
    if (!ENGINE_META[engine].modes.some((m) => m.id === mode)) {
      setMode(firstMode)
    }
    const preset = eligible.find((p) => p.ready) || eligible[0]
    if (preset) {
      setSelectedPresetId(preset.id)
      setDiffusionFile(preset.diffusionFile)
      setTextEncoderFile(preset.textEncoderFile || '')
      setVaeFile(preset.vaeFile || '')
      setSteps(preset.defaultSteps)
      setCfg(preset.defaultCfg)
      if (!changedTier || engine === 'tela' || accelerate8Gb) setLoras(manualLoras(mode, preset.defaultLoras || []))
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
  }, [engine, enginePresets.length, videoEdit, profileId])

  // NVFP4 has no reference or LoRA inputs. Keep the draft when switching back to the full stack.
  useEffect(() => {
    if (pairingMode !== 'recommended' || !nvfp4 || (mode !== 'krea2-ref' && !manual.length)) return
    const full = enginePresets.find(p => p.engine === 'krea2' && p.diffusionFile !== KREA_NVFP4)
    if (full) {
      setSelectedPresetId(full.id)
      setDiffusionFile(full.diffusionFile)
      setTextEncoderFile(full.textEncoderFile || '')
      setVaeFile(full.vaeFile || '')
    }
  }, [mode, pairingMode, nvfp4, manual.length, enginePresets])

  // Update recommended video size when switching to tela-video
  useEffect(() => {
    if (keepReplaySize.current) {
      keepReplaySize.current = false
      return
    }
    if (videoMode && hardware) {
      setWidth(hardware.tela.defaultVideoWidth)
      setHeight(hardware.tela.defaultVideoHeight)
    } else if (mode === 'tela-image' && hardware) {
      setWidth(hardware.tela.defaultImageWidth)
      setHeight(hardware.tela.defaultImageHeight)
    }
  }, [mode, hardware?.id])

  // Receive chained version from Gallery
  useEffect(() => {
    if (!chainedInput) return
    if (chainedInput.mode === 'krea2-cutout') {
      setPortrait({ path: chainedInput.filePath, sourceVersionId: chainedInput.sourceVersionId })
      setEntry('portrait')
      onConsumeChained()
      return
    }
    setEntry('manual')
    leaveDrawingMode()
    const tool = isMediaTool(chainedInput.mode) || chainedInput.mode === 'tela-video-edit'
    setEngine(chainedInput.engine)
    setMode(chainedInput.mode)
    if (chainedInput.mode === 'moss-ref-edit') setLoras((prev) => manualLoras(chainedInput.mode, prev))
    setSourceVersionId(tool ? undefined : chainedInput.sourceVersionId)
    setEditStart(undefined)
    setDub({})
    setLoopEdit(false)
    if (chainedInput.mode === 'tela-video-edit') { setRefInputs([]); setPrompt(''); setKeepAudio(true) }
    if (chainedInput.promptHint) setPrompt(chainedInput.promptHint)
    if (chainedInput.mode === 'moss-inpaint' || chainedInput.mode === 'moss-img2img') {
      loadCanvas({ path: chainedInput.filePath, url: chainedInput.previewUrl })
    } else if (chainedInput.mode === 'tela-video') {
      setShots([])
      const input = { path: chainedInput.filePath, url: chainedInput.previewUrl }
      setExtension(chainedInput.extend ? input : null)
      setLastFrame(null)
      setRefInputs([])
      setFirstFrame(chainedInput.extend ? null : input)
    } else if (tool) {
      setToolInput({ path: chainedInput.filePath, url: chainedInput.previewUrl, sourceVersionId: chainedInput.sourceVersionId })
    }
    onConsumeChained()
  }, [chainedInput])

  // Receive LoRA picked from LoRA Center
  useEffect(() => {
    if (!pendingLora) return
    setEntry('manual')
    if (mossRefEdit && pendingLora.engine === 'moss' && isMossEditLora(pendingLora.file)) {
      onConsumeLora()
      return
    }
    if (pendingLora.engine !== engine) {
      skipNextEngineResetRef.current = true
      leaveDrawingMode()
    }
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
    if (replayVersion.portrait) {
      setPortrait({ path: String(replayVersion.params.canvasPath), sourceVersionId: replayVersion.sourceVersionId, result: replayVersion })
      setEntry('portrait')
      onConsumeReplay()
      return
    }
    setEntry('manual')
    const p = replayVersion.params as Record<string, unknown>
    setAutoMemory(false)
    setMemoryTier(typeof p.memoryTierGb === 'number' ? p.memoryTierGb : undefined)
    setReview('')
    setAccelerate8Gb(p.accelerate8Gb === true)
    replayProjection.current = typeof p.mmprojFile === 'string' && typeof p.textEncoderFile === 'string'
      ? { encoder: p.textEncoderFile, file: p.mmprojFile } : null
    setRefining(Boolean(p.refinePrompt))
    setRefinePrompt(String(p.refinePrompt || ''))
    setLocalRefine(Boolean(p.localRefine))
    setAutoControl(replayVersion.mode === 'krea2-ref' ? (p.controlType as ControlType) || '' : '')
    const tool = isMediaTool(replayVersion.mode) || replayVersion.mode === 'tela-video-edit'
    setSourceVersionId(tool ? undefined : replayVersion.sourceVersionId)
    if (tool) {
      setEngine(replayVersion.engine)
      setMode(replayVersion.mode)
      const path = String(p.upscaleInputPath || p.videoInputPath || p.canvasPath || '')
      if (p.controlType) setControl(p.controlType as ControlType)
      const source = replayVersion.sourceVersionId
      const url = source ? `/files/outputs/${source}/${path.split(/[\\/]/).pop()}` : pathToPreviewUrl(path)
      setToolInput(path ? { path, url, sourceVersionId: source, seed: typeof p.seed === 'number' ? p.seed : undefined } : null)
      setDub({ dubPath: typeof p.dubPath === 'string' ? p.dubPath : undefined,
        subtitlePath: typeof p.subtitlePath === 'string' ? p.subtitlePath : undefined })
      if (replayVersion.mode !== 'tela-video-edit') {
        onConsumeReplay()
        return
      }
      setKeepAudio(p.audioMode !== 'off')
    }
    if (replayVersion.engine !== engine || videoEdit !== (replayVersion.mode === 'tela-video-edit')) skipNextEngineResetRef.current = true
    keepReplaySize.current = replayVersion.mode !== mode && typeof p.width === 'number' && typeof p.height === 'number'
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
    // 旧版只有命令预览，无法保证识别原生批次的每张种子。
    let resolvedSeed = typeof p.seed === 'number' ? p.seed : 0
    if (!replayVersion.replay && !resolvedSeed && replayVersion.engineCommand) {
      const m = /(?:--seed\s+|-s\s+|\bseed=)(\d+)/.exec(replayVersion.engineCommand)
      if (m) resolvedSeed = Number(m[1]) || 0
    }
    setSeed(resolvedSeed)
    setBatchCount(1)
    setAudioMode(p.audioMode === 'sync' ? 'sync' : 'off')
    setEditStart(typeof p.editStartFrame === 'number' ? p.editStartFrame : undefined)
    setLoopEdit(false)
    setExtension(typeof p.extendPath === 'string' ? { path: p.extendPath, url: pathToPreviewUrl(p.extendPath) } : null)
    setShots(Array.isArray(p.shots) ? p.shots : [])
    if (typeof p.frames === 'number') setFrames(p.frames)
    if (typeof p.denoise === 'number') setDenoise(p.denoise)
    if (typeof p.referenceMaxEdge === 'number') setReferenceMaxEdge(p.referenceMaxEdge)
    const targetEnginePresets = (inventory?.presets || []).filter((pr) =>
      pr.engine === replayVersion.engine && (pr.id.startsWith('tela-h3-edit-8step')) === (replayVersion.mode === 'tela-video-edit'))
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
          .map((rp, i) => ({ path: rp, url: pathToPreviewUrl(rp),
            role: Array.isArray(p.refRoles) ? p.refRoles[i] : undefined,
            pin: Array.isArray(p.refPins) ? p.refPins[i] : undefined }))
      )
    } else {
      setRefInputs([])
    }
    loadCanvas(typeof p.canvasPath === 'string' && p.canvasPath ? { path: p.canvasPath, url: pathToPreviewUrl(p.canvasPath) } : null,
      typeof p.maskPath === 'string' ? p.maskPath : '', Array.isArray(p.maskRegions) ? p.maskRegions : [])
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
    setLoras(manualLoras(replayVersion.mode, Array.isArray(p.loras) ? p.loras : matchedPreset?.defaultLoras || [])
      .map(({ file, strength, enabled }) => ({ file, strength, enabled: enabled !== false })))
    const isRecommended = matchedPreset && (!p.diffusionFile || (p.presetId === matchedPreset.id &&
      p.diffusionFile === matchedPreset.diffusionFile && (!p.textEncoderFile || p.textEncoderFile === matchedPreset.textEncoderFile) &&
      (!p.vaeFile || p.vaeFile === matchedPreset.vaeFile)))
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
    setAutoMemory(r.autoMemory === true && !r.accelerate8Gb && r.mode.endsWith('-txt2img'))
    setMemoryTier(r.memoryTierGb)
    setReview('')
    setAccelerate8Gb(r.accelerate8Gb === true)
    if (r.accelerate8Gb === true) {
      setBatchCount(1)
      setRefining(false)
    }
    setEngine(r.engine)
    setMode(r.mode)
    setWidth(r.width)
    setHeight(r.height)
    setSteps(r.steps)
    setCfg(r.cfg)
    if (r.frames) setFrames(r.frames)
    if (r.denoise) setDenoise(r.denoise)
    setAudioMode(r.audioMode === 'sync' ? 'sync' : 'off')
    if (r.diffusionFile) setDiffusionFile(r.diffusionFile)
    if (r.textEncoderFile) setTextEncoderFile(r.textEncoderFile)
    if (r.vaeFile) setVaeFile(r.vaeFile)
    setLoras(manualLoras(r.mode, r.loras || []).map((l) => ({ file: l.file, strength: l.strength, enabled: l.enabled !== false })))
    if (r.promptTemplate) setPrompt(r.promptTemplate)
    const matches = inventory?.presets.some(p => p.id === r.presetId && p.diffusionFile === r.diffusionFile &&
      (!r.textEncoderFile || p.textEncoderFile === r.textEncoderFile) && (!r.vaeFile || p.vaeFile === r.vaeFile))
    setPairingMode(matches ? 'recommended' : 'custom')
    if (r.presetId && r.presetId !== 'custom') setSelectedPresetId(r.presetId)
    onToast(`已载入配方：${r.name}`)
  }

  const handleSaveRecipe = async () => {
    const name = recipeName.trim() || `${engine.toUpperCase()} 配方 ${new Date().toLocaleTimeString()}`
    try {
      await api.saveRecipe({
        name,
        engine,
        mode,
        accelerate8Gb: accelerate8Gb || undefined,
        autoMemory: autoMemory || undefined,
        memoryTierGb,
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

  const taskFields = (dryRun: boolean, weights = enabledLoras): Record<string, unknown> => media ? {
    engine, mode, prompt: '', sourceVersionId: parentId, dryRun,
    seed: mode === 'tela-seedvr2' ? toolInput?.seed : undefined,
    ...(mode === 'tela-dub' ? dub : {}),
    ...(mode === 'krea2-control' ? { canvasPath: toolInput?.path, controlType: control } :
      videoOnly ? { videoInputPath: toolInput?.path } : { upscaleInputPath: toolInput?.path })
  } : {
    engine,
    mode,
    prompt,
    negativePrompt,
    width,
    height,
    steps,
    cfg,
    seed,
    batchCount: videoMode || chainRefine ? 1 : batchCount,
    accelerate8Gb: accelerate8Gb || undefined,
    autoMemory: autoMemory || undefined,
    memoryTierGb,
    aiReview: aiReview || undefined,
    controlType: controlChoice || undefined,
    refinePrompt: chainRefine ? refinePrompt.trim() : undefined,
    localRefine: mode === 'moss-inpaint' && localRefine,
    editStartFrame: videoEdit ? editStart : undefined,
    extendPath: mode === 'tela-video' ? extension?.path : undefined,
    shots: mode === 'tela-video' && shots.length ? shots : undefined,
    videoInputPath: videoEdit ? toolInput?.path : undefined,
    referenceMaxEdge: mode === 'moss-ref-edit' ? referenceMaxEdge : undefined,
    mmprojFile: mode === 'krea2-ref' && replayProjection.current?.encoder === textEncoderFile ? replayProjection.current.file : undefined,
    frames,
    denoise,
    audioMode: videoEdit ? (keepAudio ? 'keep' : 'off') : audioMode,
    presetId: pairingMode === 'recommended' ? selectedPresetId : 'custom',
    diffusionFile: diffusionFile || undefined,
    textEncoderFile: textEncoderFile || undefined,
    vaeFile: vaeFile || undefined,
    loras: editFile ? withMossEdit(weights, editFile) : weights,
    canvasPath: mode === 'moss-inpaint' || mode === 'moss-img2img' ? canvasInput?.path : undefined,
    maskRegions: mode === 'moss-inpaint' ? regions : undefined,
    maskPath: mode === 'moss-inpaint' ? maskPath || undefined : undefined,
    firstFramePath: mode === 'tela-video' ? firstFrame?.path : undefined,
    lastFramePath: mode === 'tela-video' ? lastFrame?.path : undefined,
    refPaths,
    refRoles,
    refPins: mode === 'tela-video' && refInputs.some((r) => r.pin != null) ? refInputs.map((r) => r.pin ?? null) : undefined,
    sourceVersionId: parentId,
    dryRun
  }

  const handleBatchSubmit = async () => {
    if (!inventory || !hardware) return onToast('正在检查本机模型，请稍候。')
    if (optionError) return onToast(optionError)
    if (conflict) return onToast(conflict)
    if (editBlocked) return onToast(editHint)
    if (maskBlocked) return onToast('请先保存当前选区，确认蒙版加载成功。')
    if (uploadActive.current || uploadingRefs || uploadingOriginal || submitting) return
    const vals = batchValues
      .split(/[,，\s]+/)
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isFinite(n))
      .slice(0, 5)
    if (vals.length < 2) {
      onToast('请输入至少 2 个对照数值（用逗号分隔，例如 0.4, 0.75, 1.1）')
      return
    }
    if (batchType === 'lora-strength' && enabledLoras.length === 0) {
      return onToast(mossRefEdit ? '编辑适配器固定为 1.0，请添加其他 LoRA 再做强度对照。' : '请先添加并启用至少 1 个 LoRA 再做强度对照批测。')
    }
    const fixedSeed = seed > 0 ? seed : 1 + Math.floor(Math.random() * 2147483646)
    setSeed(fixedSeed)
    setSubmitting(true)
    try {
      for (const v of vals) {
        const nextLoras = batchType === 'lora-strength'
          ? enabledLoras.map((l, idx) => idx === 0 ? { ...l, strength: v } : l) : enabledLoras
        await api.submitTask({
          ...taskFields(false, nextLoras), batchCount: 1, seed: fixedSeed,
          steps: batchType === 'steps' ? Math.max(1, Math.round(v)) : steps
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
  const goToAssets = () => onGoAssets(activePreset?.missingAssetIds[0] ?? '')

  const applyPreset = (id: string) => {
    setMemoryTier(undefined)
    setSelectedPresetId(id)
    const p = enginePresets.find((x) => x.id === id)
    if (!p) return
    if (p.diffusionFile === KREA_NVFP4) setAccelerate8Gb(false)
    setDiffusionFile(p.diffusionFile)
    setTextEncoderFile(p.textEncoderFile || '')
    setVaeFile(p.vaeFile || '')
    setSteps(p.defaultSteps)
    setCfg(p.defaultCfg)
    setLoras(manualLoras(mode, p.defaultLoras || []))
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
    onDone: (uploaded: { path: string; url: string }) => void,
    onFailure = onToast
  ) => {
    if (uploadActive.current) return onFailure('请等待当前素材上传完成。')
    const revision = editRevision.current
    uploadActive.current = true
    setUploadingOriginal(true)
    try {
      const isVideo = /\.(mp4|webm|mov|mkv)$/i.test(rawFile.name)
      const sidecar = /\.(wav|srt)$/i.test(rawFile.name)
      if ((sidecar || isVideo) && (videoMode || videoOnly || (media && engine === 'tela')) && rawFile.size > 100 * 1024 * 1024) return onFailure('单个素材不超过 100 MB。')
      if (!isVideo && !sidecar && rawFile.size > 50 * 1024 * 1024) {
        onFailure('单张图片超过 50 MB 上限，请先压缩或裁剪后再上传。')
        return
      }
      const { file, resizedInfo } = media || isVideo || mode === 'moss-inpaint'
        ? { file: rawFile, resizedInfo: undefined }
        : await downscaleImageIfNeeded(rawFile, 1280)
      // 1. Prefer raw binary stream upload (supports up to 100 MB PNG without base64 bloat)
      const res = await fetch(
        `/api/inputs/upload-file?filename=${encodeURIComponent(file.name)}&kind=input`,
        { method: 'POST', body: file }
      )
      if (res.ok) {
        const data = (await res.json()) as { filename: string; fullPath: string; url: string }
        if (revision !== editRevision.current) return
        onDone({ path: data.fullPath, url: data.url })
        onToast(resizedInfo ? `已上传素材：${resizedInfo}` : `已上传素材：${rawFile.name}`)
        return
      }
      if (res.status !== 404 || isVideo || sidecar) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData?.error || `上传失败 (HTTP ${res.status})`)
      }
      // 2. Fallback when older backend hasn't restarted yet: base64 upload (auto-compress if >16 MB)
      const dataUrl =
        !media && !isVideo && mode !== 'moss-inpaint' && file.size > 16 * 1024 * 1024
          ? await fileToCompressedDataUrl(file)
          : await new Promise<string>((resolve, reject) => {
              const reader = new FileReader()
              reader.onload = () => resolve(String(reader.result))
              reader.onerror = () => reject(new Error('读取本地图片失败'))
              reader.readAsDataURL(file)
            })
      const uploaded = await api.uploadInput(dataUrl, 'input')
      if (revision !== editRevision.current) return
      onDone({ path: uploaded.fullPath, url: uploaded.url })
      onToast(resizedInfo ? `已上传素材：${resizedInfo}` : `已上传素材：${rawFile.name}`)
    } catch (e) {
      onFailure(e instanceof Error ? e.message : String(e))
    } finally {
      uploadActive.current = false
      setUploadingOriginal(false)
    }
  }

  // Keep the selected order. The first image is the guide, even if a smaller file uploads faster.
  const addReferences = async (files: File[]) => {
    if (!files.length) return
    if (uploadActive.current || uploadingRefs) return onToast('参考图正在上传，请稍候。')
    const remaining = Math.max(0, maxRefs - refInputs.length)
    if (files.length > remaining) {
      return onToast(`当前模式最多支持 ${maxRefs} 张参考图，还能添加 ${remaining} 张。本次选择的 ${files.length} 张均未添加，请重新选择。`)
    }
    setUploadingRefs(true)
    try {
      for (const [index, file] of files.entries()) {
        let accepted = false
        let failure = '编辑内容已切换。'
        await handleFileUpload(file, (image) => {
          accepted = true
          setRefInputs((prev) => [...prev, image])
        }, (reason) => { failure = reason })
        if (!accepted) {
          const skipped = files.length - index - 1
          const tail = skipped ? `，后续 ${skipped} 张未上传` : ''
          return onToast(`第 ${index + 1}/${files.length} 张参考图「${file.name}」未添加${tail}。${failure}`)
        }
      }
    } finally {
      setUploadingRefs(false)
    }
  }

  const inputIsVideo = /\.(mp4|webm|mov|mkv)$/i.test(selectedInput?.path || '')
  const acceptsVideo = engine === 'tela' && (videoEdit || Boolean(media))
  const acceptsImage = !videoOnly
  const toolInput = (inputIsVideo ? acceptsVideo : acceptsImage) ? selectedInput : null
  const parentId = media || videoEdit ? toolInput?.sourceVersionId : sourceVersionId
  const handleSubmit = async (dryRun: boolean) => {
    if (optionError) return onToast(optionError)
    if (conflict) return onToast(conflict)
    if (editBlocked) return onToast(editHint)
    if (maskBlocked) return onToast('请先保存当前选区，确认蒙版加载成功。')
    if (uploadActive.current || uploadingRefs || uploadingOriginal) return onToast('请等待素材上传完成。')
    if ((media || videoEdit) && (uploadingOriginal || !toolInput)) {
      return onToast(videoOnly ? '请先选择视频并等待上传完成。' : '请先选择可用的原图或原片。')
    }
    if (oldService) return onToast('当前服务尚未加载此功能，请重启工坊服务后刷新页面。')
    if (assetId && !toolModel?.installed) return onToast('请先安装下方的' + (toolModel?.entry.name || '对应模型') + '。')
    if (chainRefine && !refinePrompt.trim()) return onToast('请填写 MOSS 精修指令。')
    return submitTask(taskFields(dryRun))
  }

  const submitTask = async (params: Record<string, unknown>) => {
    setSubmitting(true)
    try {
      const task = await api.submitTask(params)
      setExpandedTaskId(task.id)
      onToast(params.dryRun ? `已提交参数预检任务 ${task.id}` : `已加入单卡串行队列：${task.id}`)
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
    if (!isActiveTab || entry !== 'manual') return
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
        void addReferences(files)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('paste', onPaste)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('paste', onPaste)
    }
  }, [isActiveTab, entry, loraPickerOpen, showBatch, showRecipes, submitting, mode, handleSubmit])

  return (
    <div className="grid-studio">
      <div>
        <div className="seg-control studio-entry" role="group" aria-label="创作方式">
          {([['quick', '一键出图'], ['manual', '手动创作'], ['portrait', '角色立绘']] as const).map(([key, title]) => (
            <button key={key} type="button" aria-pressed={entry === key} className={'seg-btn' + (entry === key ? ' active' : '')}
              onClick={() => setEntry(key)}>{title}</button>
          ))}
        </div>
        {entry === 'portrait' && <PortraitPanel inventory={inventory} tasks={tasks} incoming={portrait} onToast={onToast} />}
        <div hidden={entry !== 'quick'}>
          <QuickDraw inventory={inventory} hardware={hardware} submitting={submitting} onSubmit={submitTask} onGoAssets={onGoAssets} />
        </div>
        <div hidden={entry !== 'manual'}>
        {inventory && !anyEngineReady && (
          <div className="card" style={{ marginBottom: 16, borderColor: 'var(--accent)', background: 'linear-gradient(135deg, var(--accent-soft), var(--bg-card))' }}>
            <div className="card-header" style={{ marginBottom: 8 }}>
              <div>
                <h2 className="card-title">欢迎使用 DSS 艺术工坊 · 3 步快速上手</h2>
                <p className="card-sub">当前尚未检测到已安装的本地推理引擎，按下面 3 步即可开始本机出图：</p>
              </div>
              <button type="button" className="btn btn-sm btn-primary" onClick={goToAssets}>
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
                onClick={() => {
                  if (id !== engine && videoEdit) setRefInputs([])
                  if (id !== engine) leaveDrawingMode()
                  setEngine(id)
                }}
              >
                <div className="engine-btn-top">
                  <span className="engine-name">{ENGINE_META[id].title}</span>
                  <span className={`badge ${ready ? 'badge-ok' : 'badge-warn'}`}>
                    {!inventory ? '正在校验…' : ready ? '引擎就绪' : '缺引擎包'}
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
                {hardware?.name || '正在读取…'}{hardware?.ramGb && ` · 系统内存 ${hardware.ramGb} GB`}
                {parentId ? ` · 承接作品版本 ${parentId}` : ''}
              </p>
            </div>
            <div className="seg-control studio-mode-tabs">
              {ENGINE_META[engine].modes.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  className={`seg-btn ${mode === m.id ? 'active' : ''}`}
                  onClick={() => {
                    if (videoEdit !== (m.id === 'tela-video-edit')) setRefInputs([])
                    if (m.id !== mode) leaveDrawingMode()
                    if (m.id === 'moss-ref-edit') setLoras((prev) => manualLoras(m.id, prev))
                    setMode(m.id)
                  }}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          {/* 搭配模式：推荐搭配 vs 用户自由搭配 */}
          {!media && <div className="field">
            <div className="field-label">
              <span>模型搭配方式</span>
              <div className="seg-control">
                <button
                  type="button"
                  className={`seg-btn ${pairingMode === 'recommended' ? 'active' : ''}`}
                  onClick={() => {
                    if (pairingMode === 'custom') {
                      const next = eligible.find(p => p.id === selectedPresetId) ?? eligible.find(p => p.ready) ?? eligible[0]
                      if (next) applyPreset(next.id)
                    }
                    setPairingMode('recommended')
                  }}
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
                  {eligible.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.ready ? '✓ ' : '⚠ '} {p.name}
                    </option>
                  ))}
                </select>
                {activePreset && (
                  <div style={{ marginTop: 8, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>{activePreset.description}</span>
                    {!activePreset.ready && (
                      <button type="button" className="btn btn-sm" onClick={goToAssets}>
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
          </div>}

          {/* 提示词 */}
          {!media && (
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
          {!media && (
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
              {!videoMode && !chainRefine && (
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
                      onChange={(e) => setBatchCount(Math.max(1, Math.min(8, Math.round(Number(e.target.value) || 1))))}
                    />
                  </div>
                  <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                    {engine === 'krea2' && !identity && !controlChoice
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
                  <div className="field-label">帧数（输出 {h3FrameCount(frames)} 帧 · {(h3FrameCount(frames) / 24).toFixed(1)} 秒）</div>
                  <input className="input" type="number" min={9} max={hardware?.tela.maxVideoFrames || 121} value={frames} onChange={(e) => setFrames(Number(e.target.value))} />
                </div>
                <div>
                  <div className="field-label">音频模式</div>
                  <select className="select" value={audioMode} onChange={(e) => setAudioMode(e.target.value === 'sync' ? 'sync' : 'off')}>
                    <option value="off">静音</option>
                    <option value="sync">同步生成声音</option>
                  </select>
                </div>
                <div>
                  <div className="field-label">首帧 / 尾帧（可选）</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <label className="btn btn-sm" style={{ flex: 1 }}>
                      {firstFrame ? '已选首帧 ✓' : '选首帧图'}
                      <input type="file" accept="image/*" hidden disabled={!!extension || uploadingOriginal} onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], setFirstFrame)} />
                    </label>
                    <label className="btn btn-sm" style={{ flex: 1 }}>
                      {lastFrame ? '已选尾帧 ✓' : '选尾帧图'}
                      <input type="file" accept="image/*" hidden disabled={uploadingOriginal} onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], setLastFrame)} />
                    </label>
                  </div>
                </div>
              </div>
              {firstFrame && (
                <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 10 }}>
                  <img src={firstFrame.url} alt="首帧" style={{ height: 56, borderRadius: 6 }} />
                  <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>已绑定首帧构图（将在本次生成中作为起始画面）</span>
                  <button type="button" className="btn btn-sm" onClick={() => setFirstFrame(null)}>移除</button>
                  <button type="button" className="btn btn-sm" disabled={refInputs.length >= maxRefs}
                    onClick={() => { setRefInputs([...refInputs, { ...firstFrame, role: '角色' }]); setFirstFrame(null) }}>改为造型参考</button>
                </div>
              )}
              {lastFrame && <div className="actions-bar">
                <img src={lastFrame.url} alt="尾帧" style={{ height: 56, borderRadius: 6 }} />
                <button type="button" className="btn btn-sm" onClick={() => setLastFrame(null)}>移除尾帧</button>
              </div>}
              <div className="actions-bar">
                {extension ? <>
                  <video className="studio-source-video" controls preload="metadata" src={extension.url} />
                  <button type="button" className="btn btn-sm" onClick={() => setExtension(null)}>移除续写原片</button>
                </> : <>
                  {!firstFrame && shots.length === 0 && <label className="btn btn-sm">续写原片 · 承接末 5 帧
                    <input type="file" accept=".mp4,.mov,.webm,.mkv" hidden disabled={uploadingOriginal}
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        e.target.value = ''
                        await handleFileUpload(file, (u) => { setExtension(u); setSourceVersionId(undefined) })
                      }} />
                  </label>}
                  <button type="button" className="btn btn-sm" disabled={shots.length >= 64 || refInputs.some((r) => r.pin != null)}
                    onClick={() => setShots([...shots, ...Array.from({ length: shots.length ? 1 : 2 }, () => ({ prompt: '', frames }))])}>
                    {shots.length ? '加一镜' : '按分镜生成'}
                  </button>
                  {shots.length > 0 && <span>共 {shots.reduce((n, s) => n + h3FrameCount(s.frames), 0)} 帧 · 各镜共用上方描述和造型参考</span>}
                </>}
              </div>
              {shots.map((shot, i) => {
                const change = (patch: Partial<typeof shot>) => setShots(shots.map((s, j) => j === i ? { ...s, ...patch } : s))
                return <div key={i} className="actions-bar">
                  <input className="input" style={{ flex: 1 }} aria-label={'镜头 ' + (i + 1)} placeholder={'镜头 ' + (i + 1)}
                    value={shot.prompt} onChange={(e) => change({ prompt: e.target.value })} />
                  <input className="input" type="number" aria-label={'镜头帧数 ' + (i + 1)} min={9} max={hardware?.tela.maxVideoFrames}
                    style={{ width: 74 }} value={shot.frames} onChange={(e) => change({ frames: Number(e.target.value) })} />
                  {i > 0 && <label><input type="checkbox" checked={shot.chain !== false} onChange={(e) => change({ chain: e.target.checked })} />承接上镜</label>}
                  <button type="button" className="btn btn-sm" onClick={() => setShots(shots.length === 2 ? [] : shots.filter((_, j) => j !== i))}>
                    {shots.length === 2 ? '退出分镜' : '移除'}
                  </button>
                </div>
              })}
            </div>
          )}

          {(mode === 'krea2-control' || mode === 'krea2-ref') && (
            <div className="field">
              <div className="field-label">{media ? '控制图类型' : '首张参考图预处理'}</div>
              <div className="seg-control studio-mode-tabs">
                {!media && <button type="button" className={'seg-btn' + (!refControl ? ' active' : '')}
                  onClick={() => {
                    setAutoControl('')
                    if (refInputs[0]?.role === '姿势') updateRef(0, { role: '通用' })
                  }}>使用原图</button>}
                {(Object.keys(CONTROL_LABELS) as ControlType[]).map((key) => (
                  <button key={key} type="button" className={'seg-btn' + (controlChoice === key ? ' active' : '')}
                    aria-pressed={controlChoice === key} onClick={() => media ? setControl(key) : setAutoControl(key)}>
                    {CONTROL_LABELS[key]}
                  </button>
                ))}
              </div>
              {refControl && !media && <p className="card-sub">自动提取{CONTROL_LABELS[refControl]}。先引导构图，再去掉控制条件收尾。第二张图作为额外参考。</p>}
              {refControl === 'pose' && !media && <p className="card-sub">控姿试用。请在提示词中写清人物相对位置和动作，检查手脚是否串色。</p>}
              {refControl === 'depth' && !media && <p className="card-sub">深度参考试用。UniDepth 引导空间布局，构图可能有偏移。</p>}
              {controlChoice === 'depth' && <p className="card-sub">Depth Anything V2 Large · 仅限非商业用途</p>}
            </div>
          )}

          {(media || videoEdit) && (
            <div className="field">
              <div className="field-label">{media?.title || '编辑原视频'}</div>
              <div className="actions-bar" style={{ marginTop: 0 }}>
                <input ref={originalPicker} type="file" hidden
                  accept={[acceptsImage && '.png,.jpg,.jpeg,.webp,.bmp', acceptsVideo && '.mp4,.mov,.webm,.mkv'].filter(Boolean).join(',')}
                  onChange={async (e) => {
                    const file = e.target.files?.[0]
                    if (!file) return
                    e.target.value = ''
                    await handleFileUpload(file, (u) => { setToolInput(u); setDub({}); setEditStart(undefined); setLoopEdit(false) })
                  }}
                />
                <button type="button" className="btn btn-sm" disabled={uploadingOriginal}
                  onClick={() => originalPicker.current?.click()}>
                  {uploadingOriginal ? '上传中…' : (toolInput ? '更换' : '选择') + (videoOnly ? '原片' : acceptsVideo ? '图片或视频' : '原图')}
                </button>
                {toolInput && <span className="badge badge-ok">{toolInput.path.split(/[\\/]/).pop()}</span>}
              </div>
              {toolInput && (inputIsVideo && acceptsVideo ? (
                <video ref={sourceVideo} className="studio-source-video" controls preload="metadata" src={toolInput.url}
                  onTimeUpdate={({ currentTarget: v }) => {
                    if (videoEdit && loopEdit && editStart !== undefined && !v.paused &&
                      (v.currentTime < editStart / 24 - 0.05 || v.currentTime >= (editStart + h3FrameCount(frames)) / 24)) v.currentTime = editStart / 24
                  }} />
              ) : !inputIsVideo && media && acceptsImage ? (
                <div className="actions-bar">
                  <button type="button" className="btn btn-sm" onClick={() => onPreviewImage({ url: toolInput.url, title: '原图' })}>
                    <img key={toolInput.url + mode} src={toolInput.url} alt="预览原图" style={{ maxWidth: 120, maxHeight: 144 }}
                      onLoad={({ currentTarget: img }) => setUpscaleSize(`${img.naturalWidth} × ${img.naturalHeight}` +
                        (media.scale > 1 ? ` → ${img.naturalWidth * media.scale} × ${img.naturalHeight * media.scale}` : ''))}
                      onError={() => setUpscaleSize('原图无法预览，请重新选择图片。')}
                    />
                  </button>
                  <span aria-live="polite">{upscaleSize}</span>
                </div>
              ) : <p className="card-sub">请更换为当前任务支持的素材。</p>)}
              {media && <p className="card-sub" style={{ marginTop: 6 }}>{media.hint}</p>}
              {mode === 'tela-dub' && <div className="actions-bar">
                {(['dubPath', 'subtitlePath'] as const).map((key) => <React.Fragment key={key}>
                  <label className="btn btn-sm">
                    {key === 'dubPath' ? '配音 WAV' : '字幕 SRT'}
                    <input type="file" hidden disabled={uploadingOriginal} accept={key === 'dubPath' ? '.wav' : '.srt'}
                      onChange={async (e) => {
                        const file = e.target.files?.[0]
                        if (!file) return
                        e.target.value = ''
                        await handleFileUpload(file, (f) => setDub((v) => ({ ...v, [key]: f.path })))
                      }} />
                  </label>
                  {dub[key] && <button type="button" className="btn btn-sm" onClick={() => setDub({ ...dub, [key]: undefined })}>
                    移除 {dub[key].split(/[\\/]/).pop()}
                  </button>}
                </React.Fragment>)}
              </div>}
              {videoEdit && <>
                <div className="actions-bar">
                  <label>输出帧数
                    <input className="input" type="number" min={9} max={hardware?.tela.maxVideoFrames || 121}
                      value={frames} onChange={(e) => setFrames(Number(e.target.value))} />
                  </label>
                  <label><input type="checkbox" checked={keepAudio} onChange={(e) => setKeepAudio(e.target.checked)} /> 保留源片音轨</label>
                </div>
                <div className="actions-bar">
                  <label><input type="checkbox" checked={editStart !== undefined}
                    onChange={(e) => { setEditStart(e.target.checked ? Math.floor((sourceVideo.current?.currentTime || 0) * 24) : undefined); setLoopEdit(false) }} />
                    只重做选段并保留整片</label>
                  {editStart !== undefined && <>
                    <label>起点帧（24 fps）
                      <input className="input" type="number" min={0} value={editStart} onChange={(e) => setEditStart(Number(e.target.value))} />
                    </label>
                    <button type="button" className="btn btn-sm" onClick={() => setEditStart(Math.floor((sourceVideo.current?.currentTime || 0) * 24))}>从当前画面开始</button>
                    <button type="button" className="btn btn-sm" onClick={() => {
                      const v = sourceVideo.current
                      if (!v) return
                      if (loopEdit) v.pause()
                      else { v.currentTime = editStart / 24; void v.play().catch(() => setLoopEdit(false)) }
                      setLoopEdit(!loopEdit)
                    }}>{loopEdit ? '结束循环' : '循环预览'}</button>
                  </>}
                </div>
                <p className="card-sub">{editStart === undefined ? '从开头另存片段' : '替换帧 ' + editStart + ' 至 ' + (editStart + h3FrameCount(frames) - 1) + '，原画幅另存整片'} ·
                  {h3FrameCount(frames)} 帧，约 {(h3FrameCount(frames) / 24).toFixed(1)} 秒。用 &lt;Video 1&gt; 指代原片，&lt;Picture 1&gt; 指代第一张参考图。</p>
              </>}
            </div>
          )}

          {oldService && <p className="badge badge-warn">当前服务尚未加载此功能，请重启工坊服务后刷新页面。</p>}
          {inventory && toolModel && !toolModel.installed && (
            <AssetItem inventory={inventory} item={toolModel} onToast={onToast} />
          )}

          {engine === 'krea2' && !media && (
            <div className="field">
              <label className="field-label"><span><input type="checkbox" checked={refining} disabled={!!aiReview} onChange={(e) => setRefining(e.target.checked)} /> 出图后交给 MOSS 精修{aiReview && '（先关闭 AI 审图）'}</span></label>
              {refining && <>
                <textarea className="textarea" value={refinePrompt} placeholder="描述精修后的画面和需要保留的细节"
                  onChange={(e) => setRefinePrompt(e.target.value)} />
                <p className="card-sub">单张生成，精修强度 0.32。作品库保留 Krea2 原稿和 MOSS 精修版。</p>
              </>}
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
                  hidden disabled={uploadingOriginal}
                  onChange={(e) => e.target.files?.[0] && handleFileUpload(e.target.files[0], (u) => { loadCanvas(u); setSourceVersionId(undefined) })}
                />
              </label>
              {mode === 'moss-inpaint' && (
                <label className="local-refine-option">
                  <input type="checkbox" checked={localRefine} onChange={(e) => setLocalRefine(e.target.checked)} />
                  局部精修 · 放大涂抹区域处理，保留原图尺寸和选区外像素
                </label>
              )}
              {canvasInput && mode === 'moss-inpaint' && (
                <MaskCanvas
                  key={canvasRevision}
                  imageUrl={canvasInput.url}
                  savedMaskPath={maskPath}
                  savedMaskUrl={maskPath ? pathToPreviewUrl(maskPath) : undefined}
                  regions={regions}
                  onDirtyChange={setMaskDirty}
                  onSelectRegion={(region) => {
                    setMaskPath(region.maskPath)
                    setRegions((all) => [...all.filter((r) => r.maskPath !== region.maskPath && r.name !== region.name), region])
                  }}
                  onSaveMask={async (dataUrl) => (await api.uploadInput(dataUrl, 'mask')).fullPath}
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
          {supportsRef && (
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
                void addReferences(Array.from(e.dataTransfer.files).filter((f) => f.type.startsWith('image/')))
              }}
            >
              <div className="field-label">
                <span>
                  参考图（最多 {maxRefs} 张 · 超 1280px 自动等比缩放 · 单张上限 50 MB · 支持拖入或 Ctrl+V）
                </span>
                <label className="btn btn-sm">
                  {uploadingRefs ? '上传中…' : '+ 添加参考图'} ({refInputs.length}/{maxRefs})
                  <input
                    type="file"
                    accept="image/*"
                    multiple
                    hidden disabled={uploadingOriginal || uploadingRefs}
                    onChange={(e) => {
                      void addReferences(Array.from(e.target.files || []))
                      e.target.value = ''
                    }}
                  />
                </label>
              </div>
              {mode === 'krea2-ref' && !controlChoice && (
                <p className="card-sub">换场景给人设图选「角色」。换人再加一张「通用」场景图。只借画风选「画风」。</p>
              )}
              {conflict && <p className="card-sub" role="alert">{conflict}</p>}
              {refInputs.length > 0 && (
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: mode === 'moss-ref-edit' ? 10 : 0 }}>
                  {refInputs.map((r, i) => (
                    <div key={i + r.path} style={{ position: 'relative' }}>
                      <img
                        src={r.url}
                        alt={`参考${i + 1}`}
                        style={{ height: 84, borderRadius: 8, border: '1px solid var(--border)', display: 'block' }}
                      />
                      <button
                        type="button"
                        className="btn btn-sm"
                        title="框选裁剪出人物主体（推荐用于多视图人设卡）"
                        style={{ position: 'absolute', top: 60, left: 3, padding: '1px 6px', fontSize: 11, background: 'rgba(15,23,42,0.82)', color: '#fff', border: '1px solid rgba(255,255,255,0.22)' }}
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
                      <select className="select" aria-label={'参考图 ' + (i + 1) + ' 用途'} value={r.role || '通用'}
                        disabled={i === 0 && mode === 'krea2-ref' && !!autoControl && !conflict}
                        onChange={(e) => updateRef(i, { role: e.target.value as ReferenceRole })}>
                        {REF_ROLES.map((role) => <option key={role}>{role}</option>)}
                      </select>
                      {mode === 'tela-video' && !shots.length && <label>定位帧
                        <input className="input" type="number" min={extension ? 5 : 1} max={h3FrameCount(frames) - 2}
                          value={r.pin ?? ''} placeholder="仅参考" style={{ maxWidth: 92 }}
                          onChange={(e) => updateRef(i, { pin: e.target.value === '' ? null : Number(e.target.value) })} />
                      </label>}
                    </div>
                  ))}
                </div>
              )}
              {mode === 'moss-ref-edit' && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginTop: 6 }}>
                  <span style={{ fontSize: 12, color: 'var(--text-dim)', fontWeight: 600 }}>参考图解析精度</span>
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
                  {mossPortraitPair({ mode, refPaths, refRoles }) && (
                    <span style={{ fontSize: 12, color: 'var(--text-dim)' }}>此处只调整原图精度，角色图单独提取外观。</span>
                  )}
                </div>
              )}
            </div>
          )}

          {/* LoRA 组合与强度 */}
          {!media && (() => {
            const isControlLora = (file: string, cat?: string) =>
              cat === '控制' || /dwpose|openpose|depth|canny|controlnet|control_lora/i.test(file)
            const activeControlLoras =
              engine === 'krea2'
                ? enabledLoras.filter((l) => {
                    const m = (localModels?.loras || []).find((f) => f.filename === l.file)
                    return isControlLora(l.file, m?.category)
                  })
                : []
            const isKreaTurboHighSteps =
              engine === 'krea2' &&
              steps > 12 &&
              /turbo/i.test(diffusionFile || selectedPresetId || 'turbo')
            const mossNonEditSum = mossRefEdit ? enabledLoras.reduce((sum, l) => sum + Math.abs(l.strength), 0) : 0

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

              {unusedReference && <p className="card-sub" role="alert">{unusedReference}</p>}
              {autoLora && (
                <div className="field-label" role="status">
                  <span title={autoLora.file}>Krea2 {refRoles?.includes('角色') ? '身份编辑' : '画风参考'} · 强度 {autoLora.strength} <span className="badge badge-ok">已自动启用</span></span>
                  <button type="button" className="btn btn-sm" onClick={() => setLoras(prev => [
                    { ...autoLora, enabled: true }, ...prev.filter(l => l.file !== autoLora.file)
                  ])}>调整强度</button>
                </div>
              )}
              {kreaPlan?.error && (
                <button type="button" className="btn btn-sm" onClick={() => onGoAssets(refRoles?.includes('角色') ? 'krea2-identity-edit-v2' : 'krea2-style-lora')}>前往引擎与模型</button>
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

              {activeControlLoras.length > 0 && !controlChoice && (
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

              {mossRefEdit && (
                <div className="field-label" role="status">
                  {editFile ? (
                    <span title={editFile}>MOSS 编辑适配器 · 强度 1.0 <span className="badge badge-ok">已自动启用</span></span>
                  ) : (
                    <>
                      <span>{editHint}</span>
                      {inventory && <button type="button" className="btn btn-sm" onClick={() => onGoAssets('moss-edit-lora')}>前往引擎与模型</button>}
                    </>
                  )}
                </div>
              )}

              {mossRefEdit && (enabledLoras.length > 2 || mossNonEditSum > 1.5) && (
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
                    ⚠ 当前额外叠加了 {enabledLoras.length} 个画风 LoRA（总强度 {mossNonEditSum.toFixed(1)}），过高会冲淡参考图人物一致性，建议保留 1–2 个且总强度 ≤ 1.2。
                  </span>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setLoras((prev) => prev.map((item) => ({ ...item, strength: Math.min(item.strength, 0.5) })))
                      onToast('已将画风 LoRA 强度下调至 ≤ 0.5，优先保住参考图人物特征。')
                    }}
                  >
                    一键降权至 ≤ 0.5
                  </button>
                </div>
              )}
              {!mossRefEdit && !autoLora && !controlChoice && loras.length === 0 && (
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

          {memoryTierGb && <p className="card-sub">沿用原作的 {memoryTierGb} GB 显存策略。<button type="button"
            className="btn btn-sm" onClick={() => setMemoryTier(undefined)}>恢复当前档位</button></p>}
          <DrawingOptions autoMemory={autoMemory}
            onMemory={mode.endsWith('-txt2img') ? value => {
              setAutoMemory(value)
              setMemoryTier(undefined)
              if (value) setAccelerate8Gb(false)
            } : undefined}
            aiReview={aiReview} count={batchCount} error={optionError}
            onReview={isReviewMode(mode) && !chainRefine ? value => {
              setReview(value)
              if (value) setShowBatch(false)
            } : undefined} />

          {!supportsRef && conflict && <p role="alert" className="card-sub">{conflict}</p>}
          {showAcceleration && (
            <div className="field">
              <label className="local-refine-option">
                <input type="checkbox" checked={accelerate8Gb} disabled={!accelerate8Gb && !!accelerationError}
                  onChange={e => {
                    setAccelerate8Gb(e.target.checked)
                    if (e.target.checked) { setAutoMemory(false); setMemoryTier(undefined) }
                  }} />
                8 GB 加速 · 单张文生图
              </label>
              <p className="card-sub">
                {engine === 'krea2' ? '约需 9 GiB 可提交内存，不使用常驻。同种子构图可能变化。'
                  : '会占用更多共享内存，建议至少留出 8 GiB 可提交内存。'}
              </p>
              {accelerationError && <p className="card-sub" role={accelerationBlocked ? 'alert' : undefined}>
                {accelerationError}{accelerationBlocked && ' 请调整参数或取消勾选后再提交。'}
              </p>}
              {mossStandard && inventory?.drawingFeatures?.accelerate8Gb && (
                <div className="field-label">
                  {!fourStep
                    ? <button type="button" className="btn btn-sm" onClick={() => onGoAssets('moss-4step-lora')}>检查四步 LoRA 是否已安装或重名</button>
                    : manual.some(l => l.file !== fourStep)
                      ? <span>请先停用其他 LoRA，再选用四步搭配。</span>
                      : <button type="button" className="btn btn-sm" disabled={steps === 4 && cfg === 1 && manual.length === 1 && manual[0].strength === 1}
                        onClick={() => {
                          setSteps(4)
                          setCfg(1)
                          setLoras(prev => [...prev.filter(l => l.file !== fourStep), { file: fourStep, strength: 1, enabled: true }])
                        }}>启用四步 LoRA · 4 步 · CFG 1</button>}
                  <button type="button" className="btn btn-sm" onClick={restoreMossSteps}>
                    关闭加速并恢复 {mossStandard.defaultSteps} 步 · CFG {mossStandard.defaultCfg}
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="actions-bar">
            <button type="button" className="btn btn-primary" disabled={submitDisabled} onClick={() => handleSubmit(false)}>
              {submitting ? '提交中…' : media ? '加入队列 · ' + media.title : chainRefine ? '生成并精修' : aiReview ? `生成 ${batchCount} 张并审图` : '加入单卡队列生成'}
            </button>
            <button type="button" className="btn" disabled={submitDisabled} onClick={() => handleSubmit(true)}>
              仅参数预检 (Dry-Run)
            </button>
            {basicRecipe && !accelerate8Gb && !aiReview && <button type="button" className="btn" onClick={() => setShowBatch((v) => !v)}>
              {showBatch ? '收起固定种子批测' : '固定种子对照批测'}
            </button>}
            {basicRecipe && <button type="button" className="btn" onClick={() => setShowRecipes((v) => !v)}>
              我的配方 ({recipes.length})
            </button>}
          </div>

          {basicRecipe && !accelerate8Gb && !aiReview && showBatch && (
            <div className="section-block" style={{ marginTop: 14, marginBottom: 0 }}>
              <div className="field-label">
                <span>固定种子单变量对照批测（一次串行出多张对比）</span>
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <select className="select" style={{ maxWidth: 190 }} value={batchType} onChange={(e) => setBatchType(e.target.value as 'lora-strength' | 'steps')}>
                  <option value="lora-strength">{mossRefEdit ? '首条附加 LoRA 强度对照' : '首条 LoRA 强度对照'}</option>
                  <option value="steps">采样步数 (Steps) 对照</option>
                </select>
                <input
                  className="input"
                  style={{ flex: 1, minWidth: 180 }}
                  value={batchValues}
                  onChange={(e) => setBatchValues(e.target.value)}
                  placeholder="逗号分隔 2–5 个值，如 0.4, 0.75, 1.1"
                />
                <button type="button" className="btn btn-sm btn-primary" disabled={submitDisabled} onClick={handleBatchSubmit}>
                  锁定种子批量入队
                </button>
              </div>
            </div>
          )}

          {basicRecipe && showRecipes && (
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
                <button type="button" className="btn btn-sm btn-primary" disabled={accelerationBlocked} onClick={handleSaveRecipe}>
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
                          {r.engine.toUpperCase()} · {r.width}×{r.height} · {r.steps}步 · LoRA {r.loras.filter(l => l.enabled !== false).length}个
                          {r.accelerate8Gb === true && ' · 8 GB 加速'}
                          {r.autoMemory === true && ' · 动态显存'}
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
        availableLoras={selectableLoras}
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
            if (refInputs[targetIdx]) {
              setRefInputs((all) => all.map((item) => item.path === refInputs[targetIdx].path ? { ...item, ...uploaded } : item))
              onToast('已应用裁剪后的参考图！')
            }
          })
        }}
      />
    </div>
  )
}
