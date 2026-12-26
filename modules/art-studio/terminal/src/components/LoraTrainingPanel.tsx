import React, { useEffect, useState } from 'react'
import { api } from '../api'
import type { ArtworkVersion, TrainerEnvStatus, TrainingDataset, TrainingRun, VisionCaptionConfig } from '../types'
import type { LightboxImage } from './ImageLightbox'

interface LoraTrainingPanelProps {
  gallery: ArtworkVersion[]
  trainingRuns: TrainingRun[]
  trainerEnv: TrainerEnvStatus | null
  onRefreshEnv: () => Promise<void>
  onRefreshRuns: () => Promise<void>
  onPreviewImage: (img: LightboxImage) => void
  onToast: (msg: string) => void
}

export const LoraTrainingPanel: React.FC<LoraTrainingPanelProps> = ({
  gallery,
  trainingRuns,
  trainerEnv,
  onRefreshEnv,
  onRefreshRuns,
  onPreviewImage,
  onToast
}) => {
  const [datasets, setDatasets] = useState<TrainingDataset[]>([])
  const [activeDsId, setActiveDsId] = useState<string>('')
  const [newDsName, setNewDsName] = useState('')
  const [newDsKind, setNewDsKind] = useState<'character' | 'style'>('character')
  const [newDsTrigger, setNewDsTrigger] = useState('my_oc_v1')
  const [uploading, setUploading] = useState(false)
  const [captioning, setCaptioning] = useState(false)
  const [galleryPickerOpen, setGalleryPickerOpen] = useState(false)
  const [pickedGalleryIds, setPickedGalleryIds] = useState<string[]>([])
  const [showInstallLogs, setShowInstallLogs] = useState(false)

  // Caption config (Local + OpenAI-compatible Vision API)
  const [captionCfg, setCaptionCfg] = useState<VisionCaptionConfig>({
    mode: 'openai-api',
    apiBaseUrl: 'https://api.openai.com/v1',
    apiModel: 'gpt-4o-mini',
    localModelId: 'Qwen/Qwen2.5-VL-3B-Instruct',
    language: 'en'
  })
  const [showCaptionCfg, setShowCaptionCfg] = useState(false)

  // Training form
  const [trainEngine, setTrainEngine] = useState<'moss' | 'krea2'>('moss')
  const [presetKind, setPresetKind] = useState<'character' | 'style'>('character')
  const [runName, setRunName] = useState('')
  const [steps, setSteps] = useState(1000)
  const [rank, setRank] = useState(16)
  const [lr, setLr] = useState(0.0001)
  const [resolution, setResolution] = useState(512)
  const [saveEvery, setSaveEvery] = useState(200)
  const [sampleEvery, setSampleEvery] = useState(200)
  const [blocksToSwap, setBlocksToSwap] = useState(24)
  const [samplePrompt, setSamplePrompt] = useState('')
  const [starting, setStarting] = useState(false)
  const [expandedRunId, setExpandedRunId] = useState<string | null>(null)

  const loadDatasets = async () => {
    try {
      const list = await api.listDatasets()
      setDatasets(list)
      if (!activeDsId && list.length > 0) setActiveDsId(list[0].id)
    } catch {
      // ignore
    }
  }

  useEffect(() => {
    void loadDatasets()
    void onRefreshEnv()
    void onRefreshRuns()
  }, [])

  useEffect(() => {
    if (trainerEnv?.captionConfig) {
      setCaptionCfg(trainerEnv.captionConfig)
    }
  }, [trainerEnv?.captionConfig])

  const activeDs = datasets.find((d) => d.id === activeDsId) || null

  const applyPreset = (kind: 'character' | 'style') => {
    setPresetKind(kind)
    if (kind === 'character') {
      setSteps(1000)
      setRank(16)
      setLr(0.0001)
      setResolution(512)
      setSaveEvery(200)
      setSampleEvery(200)
    } else {
      setSteps(1200)
      setRank(16)
      setLr(0.00008)
      setResolution(512)
      setSaveEvery(250)
      setSampleEvery(250)
    }
    onToast(`已套用「${kind === 'character' ? '人物 LoRA (8 GB 稳健档)' : '画风 LoRA (8 GB 稳健档)'}」推荐参数！`)
  }

  const handleCreateDataset = async () => {
    try {
      const ds = await api.createDataset(newDsName, newDsKind, newDsTrigger)
      setDatasets((prev) => [ds, ...prev])
      setActiveDsId(ds.id)
      setNewDsName('')
      onToast(`已创建训练集：${ds.name}`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleUploadDatasetFiles = async (fileList: FileList | File[]) => {
    if (!activeDs) return
    const files = Array.from(fileList).filter((f) => /\.(png|jpe?g|webp)$/i.test(f.name))
    if (files.length === 0) return
    setUploading(true)
    try {
      let latest = activeDs
      for (const f of files) {
        const res = await fetch(
          `/api/training/datasets/upload?datasetId=${encodeURIComponent(activeDs.id)}&filename=${encodeURIComponent(f.name)}`,
          { method: 'POST', body: f }
        )
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data?.error || `上传失败 (${res.status})`)
        latest = data as TrainingDataset
      }
      setDatasets((prev) => prev.map((d) => (d.id === latest.id ? latest : d)))
      onToast(`已向训练集添加 ${files.length} 张图片！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setUploading(false)
    }
  }

  const handleStartTrain = async (exportOnly: boolean) => {
    if (!activeDs) {
      onToast('请先选择或创建一个训练集。')
      return
    }
    setStarting(true)
    try {
      const run = await api.startTrainingRun({
        name: runName.trim() || `${activeDs.triggerWord}_${trainEngine}`,
        engine: trainEngine,
        datasetId: activeDs.id,
        presetKind,
        triggerWord: activeDs.triggerWord,
        steps,
        rank,
        learningRate: lr,
        resolution,
        saveEvery,
        sampleEvery,
        blocksToSwap,
        samplePrompt: samplePrompt.trim() || undefined,
        exportOnly
      })
      setExpandedRunId(run.id)
      await onRefreshRuns()
      onToast(exportOnly ? `已导出离线/云端训练包到 ${run.runDir}` : `已启动 ${trainEngine.toUpperCase()} LoRA 训练！`)
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setStarting(false)
    }
  }

  const imageGallery = gallery.filter((g) => g.mediaType === 'image')

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 1. 隔离训练环境状态栏 */}
      <div className="card">
        <div className="card-header" style={{ marginBottom: 10 }}>
          <div>
            <h2 className="card-title">LoRA 训练工坊 · 隔离环境 & 8 GB 显存炼丹闭环</h2>
            <p className="card-sub">
              独立隔离在 <code>.runtime/trainers/</code>（不改动全局 Python、不污染 38 MB 绿色分发包）；训练时自动卸载常驻显存并与生图队列互斥。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className={`badge ${trainerEnv?.venvReady ? 'badge-ok' : 'badge-warn'}`}>
              {trainerEnv?.venvReady ? '✓ 隔离 Python 就绪' : '待装隔离 Python'}
            </span>
            <span className={`badge ${trainerEnv?.aiToolkitReady ? 'badge-ok' : 'badge-warn'}`}>
              {trainerEnv?.aiToolkitReady ? '✓ MOSS (ai-toolkit)' : '待装 MOSS 训练器'}
            </span>
            <span className={`badge ${trainerEnv?.musubiReady ? 'badge-ok' : 'badge-warn'}`}>
              {trainerEnv?.musubiReady ? '✓ Krea2 (musubi)' : '待装 Krea2 训练器'}
            </span>
            <button
              type="button"
              className="btn btn-sm btn-primary"
              disabled={trainerEnv?.installing}
              onClick={async () => {
                setShowInstallLogs(true)
                await api.installTrainingEnv('all')
                onToast('已开始后台安装隔离训练环境（Python 3.12 + PyTorch + ai-toolkit + musubi-tuner）...')
              }}
            >
              {trainerEnv?.installing ? '正在安装隔离环境...' : '一键安装隔离训练环境'}
            </button>
            <button type="button" className="btn btn-sm" onClick={() => setShowCaptionCfg((v) => !v)}>
              ⚙ 自动打标设置 ({captionCfg.mode === 'local' ? '本机模型' : '视觉 API'})
            </button>
            {trainerEnv && trainerEnv.installLogs.length > 0 && (
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setShowInstallLogs((v) => !v)}>
                {showInstallLogs ? '收起安装日志' : '查看安装日志'}
              </button>
            )}
          </div>
        </div>

        {showInstallLogs && trainerEnv && (
          <div className="log-box" style={{ maxHeight: 160 }}>
            {trainerEnv.installLogs.join('\n') || '暂无安装日志'}
          </div>
        )}

        {showCaptionCfg && (
          <div className="section-block" style={{ marginTop: 12, marginBottom: 0 }}>
            <div className="field-label">
              <span>自动打标引擎设置（支持本机隔离视觉模型 + OpenAI 兼容视觉 API 双模式）</span>
              <div className="seg-control">
                <button
                  type="button"
                  className={`seg-btn ${captionCfg.mode === 'openai-api' ? 'active' : ''}`}
                  onClick={() => setCaptionCfg((c) => ({ ...c, mode: 'openai-api' }))}
                >
                  OpenAI 兼容视觉 API
                </button>
                <button
                  type="button"
                  className={`seg-btn ${captionCfg.mode === 'local' ? 'active' : ''}`}
                  onClick={() => setCaptionCfg((c) => ({ ...c, mode: 'local' }))}
                >
                  本机隔离视觉模型
                </button>
              </div>
            </div>

            {captionCfg.mode === 'openai-api' ? (
              <div className="row-3" style={{ alignItems: 'end' }}>
                <div>
                  <div className="field-label">API Base URL（兼容 OpenAI / Gemini / Qwen-VL 网关）</div>
                  <input
                    className="input"
                    value={captionCfg.apiBaseUrl}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, apiBaseUrl: e.target.value }))}
                  />
                </div>
                <div>
                  <div className="field-label">视觉模型名</div>
                  <input
                    className="input"
                    value={captionCfg.apiModel}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, apiModel: e.target.value }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className={`badge ${trainerEnv?.visionAuth?.configured ? 'badge-ok' : 'badge-warn'}`}>
                    {trainerEnv?.visionAuth?.configured ? '🔑 Key 已就绪' : '🔑 需存凭据 DSS-Art-Studio-VisionAPI'}
                  </span>
                  <button type="button" className="btn btn-sm" onClick={() => void api.openCredentialManager()}>
                    凭据管理器
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      await api.saveCaptionConfig(captionCfg)
                      await onRefreshEnv()
                      onToast('已保存视觉打标配置并刷新凭据！')
                    }}
                  >
                    保存配置
                  </button>
                </div>
              </div>
            ) : (
              <div className="row-3" style={{ alignItems: 'end' }}>
                <div>
                  <div className="field-label">本机 HuggingFace 视觉模型 ID</div>
                  <input
                    className="input"
                    value={captionCfg.localModelId}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, localModelId: e.target.value }))}
                  />
                </div>
                <div>
                  <div className="field-label">打标语言</div>
                  <select
                    className="select"
                    value={captionCfg.language}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, language: e.target.value as 'en' | 'zh' }))}
                  >
                    <option value="en">英文自然语言（通用推荐）</option>
                    <option value="zh">中文自然语言（适合 MOSS/Qwen）</option>
                  </select>
                </div>
                <div>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    onClick={async () => {
                      await api.saveCaptionConfig(captionCfg)
                      await onRefreshEnv()
                      onToast('已保存本机视觉打标配置！')
                    }}
                  >
                    保存配置
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. 主工作区：左数据集工坊 + 右训练配置与监控 */}
      <div className="grid-studio">
        {/* 左：数据集工坊 */}
        <div className="card">
          <div className="card-header" style={{ marginBottom: 12 }}>
            <div>
              <h3 className="card-title">步骤 1 · 训练集与自动打标（Dataset Studio）</h3>
              <p className="card-sub">人物建议 15–25 张多角度/多服装图；画风建议 25–50 张多主体图。</p>
            </div>
          </div>

          {/* 新建数据集 */}
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
            <input
              className="input"
              style={{ flex: 1, minWidth: 150 }}
              placeholder="训练集名称（如：林克斯人物v1）"
              value={newDsName}
              onChange={(e) => setNewDsName(e.target.value)}
            />
            <select
              className="select"
              style={{ width: 112 }}
              value={newDsKind}
              onChange={(e) => setNewDsKind(e.target.value as 'character' | 'style')}
            >
              <option value="character">🎭 人物</option>
              <option value="style">🎨 画风</option>
            </select>
            <input
              className="input"
              style={{ width: 136 }}
              placeholder="唯一触发词"
              value={newDsTrigger}
              onChange={(e) => setNewDsTrigger(e.target.value)}
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={handleCreateDataset}>
              + 新建训练集
            </button>
          </div>

          {/* 已有训练集切换 */}
          {datasets.length > 0 && (
            <div className="size-chips" style={{ marginBottom: 14 }}>
              {datasets.map((ds) => (
                <button
                  key={ds.id}
                  type="button"
                  className={`size-chip ${activeDsId === ds.id ? 'active' : ''}`}
                  onClick={() => {
                    setActiveDsId(ds.id)
                    setPresetKind(ds.kind)
                  }}
                >
                  {ds.kind === 'character' ? '🎭' : '🎨'} {ds.name} ({ds.imageCount}张)
                </button>
              ))}
            </div>
          )}

          {activeDs ? (
            <>
              <div className="section-block" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="badge badge-info">触发词：{activeDs.triggerWord || '未设'}</span>
                  <span className="badge badge-ok">已打标 {activeDs.captionedCount} / {activeDs.imageCount}</span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <label className="btn btn-sm btn-primary">
                    {uploading ? '上传中...' : '+ 添加本地图片'}
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      hidden
                      disabled={uploading}
                      onChange={(e) => {
                        if (e.target.files?.length) void handleUploadDatasetFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setPickedGalleryIds([])
                      setGalleryPickerOpen(true)
                    }}
                  >
                    从作品库导入
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={async () => {
                      const next = await api.applyTriggerToDataset(activeDs.id, activeDs.triggerWord)
                      setDatasets((prev) => prev.map((d) => (d.id === next.id ? next : d)))
                      onToast(`已将触发词「${activeDs.triggerWord}」批量写入所有图片！`)
                    }}
                  >
                    批量写触发词
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-primary"
                    disabled={captioning || activeDs.imageCount === 0}
                    onClick={async () => {
                      setCaptioning(true)
                      try {
                        const res = await api.autoCaptionDataset(activeDs.id, false)
                        setDatasets((prev) => prev.map((d) => (d.id === res.dataset.id ? res.dataset : d)))
                        onToast(
                          res.errors.length > 0
                            ? `自动打标完成 ${res.updated} 张，${res.errors.length} 张失败：${res.errors[0]}`
                            : `自动打标完成，共更新 ${res.updated} 张描述！`
                        )
                      } catch (e) {
                        onToast(e instanceof Error ? e.message : String(e))
                      } finally {
                        setCaptioning(false)
                      }
                    }}
                  >
                    {captioning ? '自动打标中...' : '✨ 一键自动打标'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-danger"
                    onClick={async () => {
                      if (!window.confirm(`确认删除训练集「${activeDs.name}」及其所有图片？`)) return
                      await api.deleteDataset(activeDs.id)
                      const next = datasets.filter((d) => d.id !== activeDs.id)
                      setDatasets(next)
                      setActiveDsId(next[0]?.id || '')
                      onToast(`已删除训练集：${activeDs.name}`)
                    }}
                  >
                    删训练集
                  </button>
                </div>
              </div>

              {activeDs.images.length === 0 ? (
                <div style={{ textAlign: 'center', padding: 36, color: 'var(--text-muted)', fontSize: 13 }}>
                  当前训练集还是空的，点上方「+ 添加本地图片」或「从作品库导入」放进 15–25 张图即可开始。
                </div>
              ) : (
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))', gap: 12 }}>
                  {activeDs.images.map((img) => (
                    <div
                      key={img.filename}
                      style={{
                        borderRadius: 12,
                        border: '1px solid var(--border)',
                        background: 'var(--bg-input)',
                        overflow: 'hidden',
                        display: 'flex',
                        flexDirection: 'column'
                      }}
                    >
                      <div style={{ position: 'relative', aspectRatio: '1 / 1', background: '#0b0f19' }}>
                        <img
                          src={img.url}
                          loading="lazy"
                          decoding="async"
                          alt={img.filename}
                          style={{ width: '100%', height: '100%', objectFit: 'cover', cursor: 'pointer' }}
                          onClick={() => onPreviewImage({ url: img.url, title: img.filename, prompt: img.caption })}
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          style={{ position: 'absolute', top: 6, right: 6, padding: '1px 6px' }}
                          onClick={async () => {
                            const next = await api.deleteDatasetImage(activeDs.id, img.filename)
                            setDatasets((prev) => prev.map((d) => (d.id === next.id ? next : d)))
                          }}
                        >
                          ×
                        </button>
                      </div>
                      <textarea
                        className="textarea"
                        style={{ minHeight: 68, border: 'none', borderTop: '1px solid var(--border)', borderRadius: 0, fontSize: 11.5, padding: 8 }}
                        defaultValue={img.caption}
                        placeholder="输入或自动生成此图训练描述..."
                        onBlur={async (e) => {
                          if (e.target.value.trim() !== img.caption) {
                            const next = await api.updateImageCaption(activeDs.id, img.filename, e.target.value)
                            setDatasets((prev) => prev.map((d) => (d.id === next.id ? next : d)))
                          }
                        }}
                      />
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div style={{ textAlign: 'center', padding: 40, color: 'var(--text-muted)', fontSize: 13 }}>
              先在上方输入名称和触发词，新建一个人物或画风训练集。
            </div>
          )}
        </div>

        {/* 右：训练配置与任务监控 */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div className="card">
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h3 className="card-title">步骤 2 · 炼丹参数（8 GB 显存优化）</h3>
                <p className="card-sub">MOSS (5B NF4) 首选最快；Krea2 Raw 走 56 GB 内存交换。</p>
              </div>
              <div className="seg-control">
                <button type="button" className={`seg-btn ${trainEngine === 'moss' ? 'active' : ''}`} onClick={() => setTrainEngine('moss')}>
                  MOSS (首选)
                </button>
                <button type="button" className={`seg-btn ${trainEngine === 'krea2' ? 'active' : ''}`} onClick={() => setTrainEngine('krea2')}>
                  Krea2 Raw
                </button>
              </div>
            </div>

            <div className="field">
              <div className="field-label">
                <span>一键傻瓜预设</span>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`size-chip ${presetKind === 'character' ? 'active' : ''}`}
                    onClick={() => applyPreset('character')}
                  >
                    🎭 人物 LoRA 预设
                  </button>
                  <button
                    type="button"
                    className={`size-chip ${presetKind === 'style' ? 'active' : ''}`}
                    onClick={() => applyPreset('style')}
                  >
                    🎨 画风 LoRA 预设
                  </button>
                </div>
              </div>
            </div>

            <div className="row-2 field">
              <div>
                <div className="field-label">输出 LoRA 名称</div>
                <input
                  className="input"
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                  placeholder={activeDs ? `${activeDs.triggerWord}_${trainEngine}` : 'my_lora_v1'}
                />
              </div>
              <div>
                <div className="field-label">训练分辨率 (8 GB 推荐 512)</div>
                <select className="select" value={resolution} onChange={(e) => setResolution(Number(e.target.value))}>
                  <option value={512}>512 × 512（8 GB 显存最稳）</option>
                  <option value={768}>768 × 768（12 GB+ 推荐）</option>
                  <option value={1024}>1024 × 1024（16 GB+ 推荐）</option>
                </select>
              </div>
            </div>

            <div className="row-3 field">
              <div>
                <div className="field-label">总步数 (Steps)</div>
                <input className="input" type="number" min={100} max={5000} step={100} value={steps} onChange={(e) => setSteps(Number(e.target.value))} />
              </div>
              <div>
                <div className="field-label">LoRA Rank</div>
                <input className="input" type="number" min={4} max={64} step={4} value={rank} onChange={(e) => setRank(Number(e.target.value))} />
              </div>
              <div>
                <div className="field-label">学习率 (LR)</div>
                <input className="input" type="number" step={0.00001} value={lr} onChange={(e) => setLr(Number(e.target.value))} />
              </div>
            </div>

            <div className="row-2 field">
              <div>
                <div className="field-label">每 N 步存检查点 / 出样张</div>
                <input className="input" type="number" min={50} max={1000} step={50} value={saveEvery} onChange={(e) => { const v = Number(e.target.value); setSaveEvery(v); setSampleEvery(v) }} />
              </div>
              {trainEngine === 'krea2' && (
                <div>
                  <div className="field-label">内存交换块数 (blocks_to_swap)</div>
                  <input className="input" type="number" min={0} max={36} value={blocksToSwap} onChange={(e) => setBlocksToSwap(Number(e.target.value))} />
                </div>
              )}
            </div>

            <div className="field">
              <div className="field-label">过程验证样张提示词（可选，留空自动用触发词生成）</div>
              <input
                className="input"
                value={samplePrompt}
                onChange={(e) => setSamplePrompt(e.target.value)}
                placeholder="例如 my_oc_v1, solo anime portrait, looking at viewer, warm lighting"
              />
            </div>

            <div className="actions-bar">
              <button type="button" className="btn btn-primary" disabled={starting} onClick={() => void handleStartTrain(false)}>
                {starting ? '启动中...' : '🔥 开始本机训练'}
              </button>
              <button type="button" className="btn" disabled={starting} onClick={() => void handleStartTrain(true)}>
                📦 仅导出离线/云端训练包
              </button>
            </div>
          </div>

          {/* 训练记录与一键入库 */}
          <div className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <h3 className="card-title">训练记录与择优入库 ({trainingRuns.length})</h3>
              {trainingRuns.some((r) => r.status === 'running') && (
                <button type="button" className="btn btn-sm btn-danger" onClick={() => void api.cancelTrainingRun()}>
                  停止当前训练
                </button>
              )}
            </div>
            {trainingRuns.length === 0 ? (
              <p className="card-sub">暂无训练记录。准备好数据集后可点击「开始本机训练」或先导出训练包。</p>
            ) : (
              <div className="task-list">
                {trainingRuns.slice(0, 6).map((run) => {
                  const pct = run.totalSteps > 0 ? Math.min(100, Math.round((run.currentStep / run.totalSteps) * 100)) : 0
                  const isOpen = expandedRunId === run.id
                  return (
                    <div key={run.id} className="task-item">
                      <div className="task-head">
                        <div className="task-title-wrap">
                          <div className="task-title">
                            {run.request.engine.toUpperCase()} · {run.request.name}
                          </div>
                          <div className="task-prompt">
                            {run.stage} {run.loss !== undefined ? `· Loss ${run.loss.toFixed(4)}` : ''}
                          </div>
                        </div>
                        <span className={`badge ${run.status === 'completed' || run.status === 'exported' ? 'badge-ok' : run.status === 'failed' ? 'badge-err' : 'badge-info'}`}>
                          {run.status === 'running' ? `${pct}%` : run.status === 'exported' ? '已导出' : run.status === 'completed' ? '已完成' : run.status === 'cancelled' ? '已停止' : '失败'}
                        </span>
                      </div>

                      {run.status === 'running' && (
                        <div className="progress-track">
                          <div className="progress-fill" style={{ width: `${Math.max(4, pct)}%` }} />
                        </div>
                      )}

                      {run.samples.length > 0 && (
                        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                          {run.samples.slice(-4).map((s) => (
                            <img
                              key={s.filename}
                              src={s.url}
                              alt={s.filename}
                              style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 6, cursor: 'pointer' }}
                              onClick={() => onPreviewImage({ url: s.url, title: `${run.request.name} · ${s.filename}` })}
                            />
                          ))}
                        </div>
                      )}

                      {run.checkpoints.length > 0 && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {run.checkpoints.map((ck) => (
                            <div key={ck.filename} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 }}>
                              <span className="mono" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                {ck.filename.split('/').pop()} ({(ck.sizeBytes / 1024 / 1024).toFixed(1)} MB)
                              </span>
                              <button
                                type="button"
                                className="btn btn-sm btn-primary"
                                onClick={async () => {
                                  try {
                                    const res = await api.importCheckpointToLoraCenter(run.id, ck.filename)
                                    onToast(`已入库到 LoRA 中心：${res.relPath}（已自动附带触发词与封面）！`)
                                  } catch (e) {
                                    onToast(e instanceof Error ? e.message : String(e))
                                  }
                                }}
                              >
                                一键入库 LoRA 中心
                              </button>
                            </div>
                          ))}
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>{run.id}</span>
                        <button type="button" className="btn btn-sm btn-ghost" onClick={() => setExpandedRunId(isOpen ? null : run.id)}>
                          {isOpen ? '收起日志' : '训练日志'}
                        </button>
                      </div>
                      {isOpen && <div className="log-box">{run.logs.join('\n')}</div>}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 从作品库导入弹窗 */}
      {galleryPickerOpen && activeDs && (
        <div className="modal-backdrop" onClick={() => setGalleryPickerOpen(false)}>
          <div className="picker-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">从「作品库」挑选图片加入训练集：{activeDs.name}</h3>
                <p className="card-sub">导入时会自动携带原图提示词并自动加上触发词「{activeDs.triggerWord}」。</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  disabled={pickedGalleryIds.length === 0}
                  onClick={async () => {
                    const res = await api.importGalleryToDataset(activeDs.id, pickedGalleryIds)
                    setDatasets((prev) => prev.map((d) => (d.id === res.dataset.id ? res.dataset : d)))
                    setGalleryPickerOpen(false)
                    onToast(`已从作品库导入 ${res.imported} 张图到训练集！`)
                  }}
                >
                  确认导入 ({pickedGalleryIds.length})
                </button>
                <button type="button" className="btn btn-sm" onClick={() => setGalleryPickerOpen(false)}>
                  关闭
                </button>
              </div>
            </div>
            <div className="picker-modal-body">
              <div className="civitai-grid picker-grid">
                {imageGallery.map((item) => {
                  const picked = pickedGalleryIds.includes(item.id)
                  return (
                    <div
                      key={item.id}
                      className={`poster-card ${picked ? 'selected' : ''}`}
                      style={{ cursor: 'pointer' }}
                      onClick={() =>
                        setPickedGalleryIds((prev) =>
                          prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id]
                        )
                      }
                    >
                      <img className="poster-img" loading="lazy" src={`/files/outputs/${item.relativePath}`} alt={item.id} />
                      <div className="poster-top-left">
                        <span className="poster-chip">{item.engine.toUpperCase()}</span>
                        {picked && <span className="poster-chip ok">✓ 已选</span>}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
