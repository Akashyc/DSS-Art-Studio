import React, { useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { TerminalButton, ModuleField, ModuleSelect } from '../nexus'
import type { ArtworkVersion, TrainerEnvStatus, TrainingDataset, TrainingRun, VisionCaptionConfig } from '../types'
import { confirmAction } from '../utils/confirmAction'
import type { LightboxImage } from './ImageLightbox'
import { PanelOverlay } from './PanelOverlay'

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

  const initialized = useRef(false)
  useEffect(() => {
    // 父级会在资源轮询时重建回调，训练数据只在进入面板时加载一次。
    if (initialized.current) return
    initialized.current = true
    void api
      .listDatasets()
      .then((list) => {
        setDatasets((current) => [...current, ...list.filter((ds) => !current.some((item) => item.id === ds.id))])
        setActiveDsId((current) => current || list[0]?.id || '')
      })
      .catch(() => {})
    void Promise.all([onRefreshEnv(), onRefreshRuns()]).catch((error) => {
      onToast(`训练状态读取失败：${error instanceof Error ? error.message : String(error)}`)
    })
  }, [onRefreshEnv, onRefreshRuns, onToast])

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
        const res = await fetch(`/api/training/datasets/upload?datasetId=${encodeURIComponent(activeDs.id)}&filename=${encodeURIComponent(f.name)}`, {
          method: 'POST',
          body: f
        })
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
        <div className="card-header">
          <div>
            <h2 className="card-title">LoRA 训练环境</h2>
            <p className="card-sub">
              独立安装在 <code>.runtime/trainers/</code>，不影响系统 Python。训练与出图不能同时运行。
            </p>
          </div>
          <div className="actions-bar">
            <TerminalButton
              small
              primary
              disabled={trainerEnv?.installing}
              onClick={async () => {
                setShowInstallLogs(true)
                await api.installTrainingEnv('all')
                onToast('已开始后台安装隔离训练环境（Python 3.12 + PyTorch + ai-toolkit + musubi-tuner）...')
              }}
            >
              {trainerEnv?.installing ? '正在安装隔离环境...' : '安装训练环境'}
            </TerminalButton>
            <TerminalButton small onClick={() => setShowCaptionCfg((v) => !v)}>
              自动打标设置 ({captionCfg.mode === 'local' ? '本机模型' : '视觉 API'})
            </TerminalButton>
            {trainerEnv && trainerEnv.installLogs.length > 0 && (
              <TerminalButton small onClick={() => setShowInstallLogs((v) => !v)}>
                {showInstallLogs ? '收起安装日志' : '查看安装日志'}
              </TerminalButton>
            )}
          </div>
        </div>
        <div className="training-status">
          {Object.entries({ Python: trainerEnv?.venvReady, MOSS: trainerEnv?.aiToolkitReady, Krea2: trainerEnv?.musubiReady }).map(([name, ready]) => (
            <span key={name} className="status-dot" data-tone={ready ? 'success' : 'warning'}>
              {name} · {ready == null ? '未检测' : ready ? '已就绪' : '待安装'}
            </span>
          ))}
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
                  className="seg-btn"
                  aria-pressed={captionCfg.mode === 'openai-api'}
                  onClick={() => setCaptionCfg((c) => ({ ...c, mode: 'openai-api' }))}
                >
                  OpenAI 兼容视觉 API
                </button>
                <button
                  type="button"
                  className="seg-btn"
                  aria-pressed={captionCfg.mode === 'local'}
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
                  <ModuleField
                    aria-label="API Base URL"
                    value={captionCfg.apiBaseUrl}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, apiBaseUrl: e.target.value }))}
                  />
                </div>
                <div>
                  <div className="field-label">视觉模型名</div>
                  <ModuleField
                    aria-label="视觉模型名"
                    value={captionCfg.apiModel}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, apiModel: e.target.value }))}
                  />
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <span className="badge" data-tone={trainerEnv?.visionAuth?.configured ? 'success' : 'warning'}>
                    {trainerEnv?.visionAuth?.configured ? 'Key 已就绪' : '需存凭据 DSS-Art-Studio-VisionAPI'}
                  </span>
                  <TerminalButton small onClick={() => void api.openCredentialManager()}>
                    凭据管理器
                  </TerminalButton>
                  <TerminalButton
                    small
                    primary
                    onClick={async () => {
                      await api.saveCaptionConfig(captionCfg)
                      await onRefreshEnv()
                      onToast('已保存视觉打标配置并刷新凭据！')
                    }}
                  >
                    保存配置
                  </TerminalButton>
                </div>
              </div>
            ) : (
              <div className="row-3" style={{ alignItems: 'end' }}>
                <div>
                  <div className="field-label">本机 HuggingFace 视觉模型 ID</div>
                  <ModuleField
                    aria-label="本机 HuggingFace 视觉模型 ID"
                    value={captionCfg.localModelId}
                    onChange={(e) => setCaptionCfg((c) => ({ ...c, localModelId: e.target.value }))}
                  />
                </div>
                <div>
                  <div className="field-label">打标语言</div>
                  <ModuleSelect
                    aria-label="打标语言"
                    value={captionCfg.language}
                    onValueChange={(value) => setCaptionCfg((c) => ({ ...c, language: value as 'en' | 'zh' }))}
                  >
                    <option value="en">英文自然语言（通用推荐）</option>
                    <option value="zh">中文自然语言（适合 MOSS/Qwen）</option>
                  </ModuleSelect>
                </div>
                <div>
                  <TerminalButton
                    small
                    primary
                    onClick={async () => {
                      await api.saveCaptionConfig(captionCfg)
                      await onRefreshEnv()
                      onToast('已保存本机视觉打标配置！')
                    }}
                  >
                    保存配置
                  </TerminalButton>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2. 主工作区：左数据集工坊 + 右训练配置与监控 */}
      <div className="training-grid">
        {/* 左：数据集工坊 */}
        <div className="card">
          <div className="card-header" style={{ marginBottom: 12 }}>
            <div>
              <h3 className="card-title">训练集与自动打标</h3>
              <p className="card-sub">人物建议 15–25 张多角度/多服装图；画风建议 25–50 张多主体图。</p>
            </div>
          </div>

          {/* 新建数据集 */}
          <div className="dataset-create">
            <ModuleField aria-label="训练集名称" placeholder="训练集名称" value={newDsName} onChange={(e) => setNewDsName(e.target.value)} />
            <ModuleSelect aria-label="训练集类型" value={newDsKind} onValueChange={(value) => setNewDsKind(value as 'character' | 'style')}>
              <option value="character">人物</option>
              <option value="style">画风</option>
            </ModuleSelect>
            <ModuleField aria-label="唯一触发词" placeholder="唯一触发词" value={newDsTrigger} onChange={(e) => setNewDsTrigger(e.target.value)} />
            <TerminalButton small primary onClick={handleCreateDataset}>
              新建训练集
            </TerminalButton>
          </div>

          {/* 已有训练集切换 */}
          {datasets.length > 0 && (
            <div className="size-chips" style={{ marginBottom: 14 }}>
              {datasets.map((ds) => (
                <button
                  key={ds.id}
                  type="button"
                  className="size-chip"
                  aria-pressed={activeDsId === ds.id}
                  onClick={() => {
                    setActiveDsId(ds.id)
                    setPresetKind(ds.kind)
                  }}
                >
                  {ds.kind === 'character' ? '人物' : '画风'} {ds.name} ({ds.imageCount}张)
                </button>
              ))}
            </div>
          )}

          {activeDs ? (
            <>
              <div className="section-block" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span className="badge" data-tone="info">
                    触发词：{activeDs.triggerWord || '未设'}
                  </span>
                  <span className="badge" data-tone="success">
                    已打标 {activeDs.captionedCount} / {activeDs.imageCount}
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  <label className="btn btn-sm btn-primary">
                    {uploading ? '上传中...' : '+ 添加本地图片'}
                    <input
                      type="file"
                      accept="image/*"
                      multiple
                      aria-label="上传训练图片"
                      disabled={uploading}
                      onChange={(e) => {
                        if (e.target.files?.length) void handleUploadDatasetFiles(e.target.files)
                        e.target.value = ''
                      }}
                    />
                  </label>
                  <TerminalButton
                    small
                    onClick={() => {
                      setPickedGalleryIds([])
                      setGalleryPickerOpen(true)
                    }}
                  >
                    从作品库导入
                  </TerminalButton>
                  <TerminalButton
                    small
                    onClick={async () => {
                      const next = await api.applyTriggerToDataset(activeDs.id, activeDs.triggerWord)
                      setDatasets((prev) => prev.map((d) => (d.id === next.id ? next : d)))
                      onToast(`已将触发词「${activeDs.triggerWord}」批量写入所有图片！`)
                    }}
                  >
                    批量写触发词
                  </TerminalButton>
                  <TerminalButton
                    small
                    primary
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
                    {captioning ? '自动打标中...' : '一键自动打标'}
                  </TerminalButton>
                  <TerminalButton
                    small
                    danger
                    onClick={async () => {
                      if (!(await confirmAction(`确认删除训练集「${activeDs.name}」及其所有图片？`))) return
                      await api.deleteDataset(activeDs.id)
                      const next = datasets.filter((d) => d.id !== activeDs.id)
                      setDatasets(next)
                      setActiveDsId(next[0]?.id || '')
                      onToast(`已删除训练集：${activeDs.name}`)
                    }}
                  >
                    删训练集
                  </TerminalButton>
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
                        borderRadius: 4,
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
                          className="icon-action btn-danger"
                          aria-label="移除"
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
                        aria-label={`${img.filename} 训练描述`}
                        className="textarea"
                        style={{ minHeight: 68 }}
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
                <h3 className="card-title">训练参数</h3>
                <p className="card-sub">推荐 MOSS 5B NF4。Krea2 Raw 使用 56 GB 内存交换。</p>
              </div>
            </div>
            <div className="field-label">
              <span>训练引擎</span>
              <div className="seg-control">
                <button type="button" className="seg-btn" aria-pressed={trainEngine === 'moss'} onClick={() => setTrainEngine('moss')}>
                  MOSS
                </button>
                <button type="button" className="seg-btn" aria-pressed={trainEngine === 'krea2'} onClick={() => setTrainEngine('krea2')}>
                  Krea2 Raw
                </button>
              </div>
            </div>

            <div className="field">
              <div className="field-label">
                <span>训练预设</span>
                <div className="seg-control">
                  <button type="button" className="size-chip" aria-pressed={presetKind === 'character'} onClick={() => applyPreset('character')}>
                    人物
                  </button>
                  <button type="button" className="size-chip" aria-pressed={presetKind === 'style'} onClick={() => applyPreset('style')}>
                    画风
                  </button>
                </div>
              </div>
            </div>

            <div className="row-2 field">
              <div>
                <div className="field-label">输出名称</div>
                <ModuleField
                  aria-label="输出名称"
                  value={runName}
                  onChange={(e) => setRunName(e.target.value)}
                  placeholder={activeDs ? `${activeDs.triggerWord}_${trainEngine}` : 'my_lora_v1'}
                />
              </div>
              <div>
                <div className="field-label">训练分辨率</div>
                <ModuleSelect aria-label="训练分辨率" value={resolution} onValueChange={(value) => setResolution(Number(value))}>
                  <option value={512}>512 × 512</option>
                  <option value={768}>768 × 768</option>
                  <option value={1024}>1024 × 1024</option>
                </ModuleSelect>
              </div>
            </div>

            <p className="card-sub training-hint">建议分辨率：8 GB 选 512，12 GB 选 768，16 GB 以上选 1024。</p>
            <div className="row-3 field">
              <div>
                <div className="field-label">总步数</div>
                <ModuleField
                  aria-label="总步数"
                  type="number"
                  min={100}
                  max={5000}
                  step={100}
                  value={steps}
                  onChange={(e) => setSteps(Number(e.target.value))}
                />
              </div>
              <div>
                <div className="field-label">LoRA Rank</div>
                <ModuleField aria-label="LoRA Rank" type="number" min={4} max={64} step={4} value={rank} onChange={(e) => setRank(Number(e.target.value))} />
              </div>
              <div>
                <div className="field-label">学习率</div>
                <ModuleField aria-label="学习率" type="number" step={0.00001} value={lr} onChange={(e) => setLr(Number(e.target.value))} />
              </div>
            </div>

            <div className="row-2 field">
              <div>
                <div className="field-label">保存间隔（步）</div>
                <ModuleField
                  aria-label="保存间隔（步）"
                  type="number"
                  min={50}
                  max={1000}
                  step={50}
                  value={saveEvery}
                  onChange={(e) => {
                    const v = Number(e.target.value)
                    setSaveEvery(v)
                    setSampleEvery(v)
                  }}
                />
              </div>
              {trainEngine === 'krea2' && (
                <div>
                  <div className="field-label">内存交换块数</div>
                  <ModuleField
                    aria-label="内存交换块数"
                    type="number"
                    min={0}
                    max={36}
                    value={blocksToSwap}
                    onChange={(e) => setBlocksToSwap(Number(e.target.value))}
                  />
                </div>
              )}
            </div>

            <div className="field">
              <div className="field-label">样张提示词（可选）</div>
              <ModuleField
                aria-label="样张提示词（可选）"
                value={samplePrompt}
                onChange={(e) => setSamplePrompt(e.target.value)}
                placeholder="留空使用触发词，每次保存检查点时生成样张"
              />
            </div>

            <div className="actions-bar">
              <TerminalButton small primary disabled={starting} onClick={() => void handleStartTrain(false)}>
                {starting ? '启动中...' : '开始本机训练'}
              </TerminalButton>
              <TerminalButton small disabled={starting} onClick={() => void handleStartTrain(true)}>
                导出训练包
              </TerminalButton>
            </div>
          </div>

          {/* 训练记录与一键入库 */}
          <div className="card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <h3 className="card-title">训练记录与择优入库 ({trainingRuns.length})</h3>
              {trainingRuns.some((r) => r.status === 'running') && (
                <TerminalButton small danger onClick={() => void api.cancelTrainingRun()}>
                  停止当前训练
                </TerminalButton>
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
                        <span
                          className="badge"
                          data-tone={run.status === 'completed' || run.status === 'exported' ? 'success' : run.status === 'failed' ? 'danger' : 'info'}
                        >
                          {run.status === 'running'
                            ? `${pct}%`
                            : run.status === 'exported'
                              ? '已导出'
                              : run.status === 'completed'
                                ? '已完成'
                                : run.status === 'cancelled'
                                  ? '已停止'
                                  : '失败'}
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
                              style={{ width: '100%', aspectRatio: '1 / 1', objectFit: 'cover', borderRadius: 4, cursor: 'pointer' }}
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
                              <TerminalButton
                                small
                                primary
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
                              </TerminalButton>
                            </div>
                          ))}
                        </div>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                          {run.id}
                        </span>
                        <TerminalButton small onClick={() => setExpandedRunId(isOpen ? null : run.id)}>
                          {isOpen ? '收起日志' : '训练日志'}
                        </TerminalButton>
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
        <PanelOverlay className="modal-backdrop" aria-label="从作品库导入训练图片" onDismiss={() => setGalleryPickerOpen(false)}>
          <div className="picker-modal-card">
            <div className="card-header" style={{ marginBottom: 10 }}>
              <div>
                <h3 className="card-title">从「作品库」挑选图片加入训练集：{activeDs.name}</h3>
                <p className="card-sub">导入时会自动携带原图提示词并自动加上触发词「{activeDs.triggerWord}」。</p>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                <TerminalButton
                  small
                  primary
                  disabled={pickedGalleryIds.length === 0}
                  onClick={async () => {
                    const res = await api.importGalleryToDataset(activeDs.id, pickedGalleryIds)
                    setDatasets((prev) => prev.map((d) => (d.id === res.dataset.id ? res.dataset : d)))
                    setGalleryPickerOpen(false)
                    onToast(`已从作品库导入 ${res.imported} 张图到训练集！`)
                  }}
                >
                  确认导入 ({pickedGalleryIds.length})
                </TerminalButton>
                <TerminalButton small onClick={() => setGalleryPickerOpen(false)}>
                  关闭
                </TerminalButton>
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
                      onClick={() => setPickedGalleryIds((prev) => (prev.includes(item.id) ? prev.filter((x) => x !== item.id) : [...prev, item.id]))}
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
        </PanelOverlay>
      )}
    </div>
  )
}
