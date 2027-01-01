import React, { useCallback, useEffect, useRef, useState } from 'react'

import { api } from '../api'
import { TerminalButton } from '../nexus'
import type { ArtworkVersion, AssetInventoryResponse, CharacterProfile, CutoutMethod, PortraitRequest, StudioTask } from '../types'
import { CharacterEditor } from './CharacterEditor'
import { PortraitMaskEditor } from './PortraitMaskEditor'
import { RefCropModal } from './RefCropModal'
import { TurnaroundPanel } from './TurnaroundPanel'

import './portrait.css'

export interface PortraitSource {
  path: string
  sourceVersionId?: string
  result?: ArtworkVersion
}

interface Props {
  inventory: AssetInventoryResponse | null
  tasks: StudioTask[]
  incoming?: PortraitSource
  onToast: (message: string) => void
}

const methods = { auto: '自动', anime: '动漫', matting: '精细', dual: '双模型' } as const
const resultLabels = { ...methods, original: '保留原透明通道', mask: '手修蒙版' }
const backgrounds = { grid: '棋盘格', light: '浅底', dark: '深底' }
const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))
const outputUrl = (id: string, name: string) => `/files/outputs/${encodeURIComponent(id)}/${encodeURIComponent(name)}`

export function PortraitPanel({ inventory, tasks, incoming, onToast }: Props) {
  const [profiles, setProfiles] = useState<CharacterProfile[]>([])
  const [selected, setSelected] = useState('')
  const [editing, setEditing] = useState<CharacterProfile | 'new'>()
  const [source, setSource] = useState(incoming)
  const [operation, setOperation] = useState<PortraitRequest['operation'] | 'turnaround'>('extract')
  const [prompt, setPrompt] = useState('')
  const [method, setMethod] = useState<CutoutMethod>('auto')
  const [tools, setTools] = useState<Awaited<ReturnType<typeof api.portraitStatus>>>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [taskId, setTaskId] = useState('')
  const [background, setBackground] = useState<keyof typeof backgrounds>('grid')
  const [crop, setCrop] = useState(false)
  const [fix, setFix] = useState(false)
  const closeCrop = useCallback(() => setCrop(false), [])
  const upload = useRef<HTMLInputElement>(null)
  const current = profiles.find((p) => p.id === selected)
  const task = tasks.find((t) => t.id === taskId)
  const pending = task?.status === 'queued' || task?.status === 'running'
  const result = task?.version?.portrait ? task.version : !taskId ? source?.result : undefined
  const original = result ? { path: String(result.params.canvasPath), sourceVersionId: result.sourceVersionId } : source
  const file = original?.path || current?.portraitPath
  const url = original?.sourceVersionId ? outputUrl(original.sourceVersionId, original.path.split(/[\\/]/).pop()!) : file ? api.characterImage(file) : ''
  const maskUrl = result && outputUrl(result.id, 'mask.png')
  const resultUrl = result && outputUrl(result.id, result.filename)
  const generate = operation === 'generate'
  const turn = operation === 'turnaround'
  const locked = busy || !!pending
  const downloads = inventory?.downloads.filter((d) => d.assetId.startsWith('portrait-')) || []
  const installed = downloads.filter((d) => d.status === 'completed').length

  useEffect(() => {
    let live = true
    api.listCharacters().then(
      (list) => {
        if (live) setProfiles(list)
      },
      (e) => {
        if (live) setError(errorText(e))
      }
    )
    return () => {
      live = false
    }
  }, [])
  useEffect(() => {
    let live = true
    api.portraitStatus().then(
      (v) => {
        if (live) setTools(v)
      },
      (e) => {
        if (live) setError(errorText(e))
      }
    )
    return () => {
      live = false
    }
  }, [installed])

  const choose = useCallback((profile?: CharacterProfile, image?: PortraitSource) => {
    setSelected(profile?.id || '')
    setSource(image)
    setTaskId('')
    setError('')
    setFix(false)
    setPrompt('')
    setOperation((previous) => (profile && previous === 'turnaround' ? previous : 'extract'))
    setEditing(undefined)
  }, [])

  useEffect(() => {
    if (incoming) choose(undefined, incoming)
  }, [incoming, choose])

  async function uploadImage(file: File) {
    setBusy(true)
    try {
      choose(undefined, await api.uploadCharacterImage(file))
    } catch (e) {
      setError(errorText(e))
      throw e
    } finally {
      setBusy(false)
    }
  }

  async function submit(mask?: File) {
    if (turn) return
    setBusy(true)
    setError('')
    try {
      const body: PortraitRequest = { operation: mask ? 'extract' : operation, method }
      if (mask) {
        if (!result) throw new Error('请重新打开要修改的立绘。')
        body.maskPath = (await api.uploadCharacterImage(mask)).path
        body.sourceVersionId = result.id
      } else if (current) {
        body.characterId = current.id
        body.updatedAt = current.updatedAt
        if (generate) body.prompt = prompt
      } else if (source?.sourceVersionId) body.sourceVersionId = source.sourceVersionId
      else body.canvasPath = source?.path
      const queued = await api.submitPortrait(body)
      setTaskId(queued.id)
      onToast(mask ? '修正蒙版已提交，将保存为新版本。' : '立绘任务已加入队列。')
    } catch (e) {
      if (mask) throw e
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const ready = tools && (method === 'auto' ? tools.anime || tools.matting : method === 'dual' ? tools.anime && tools.matting : tools[method])
  const submitDisabled = locked || !file || !tools?.runtime || (generate && !ready)
  const missing = (['anime', 'matting'] as const).filter((m) => !tools?.[m] && (method === m || method === 'auto' || method === 'dual'))
  return (
    <section className="card portrait-panel" aria-label="角色立绘">
      <header className="portrait-heading">
        <div>
          <h2 className="card-title">角色档案</h2>
          <p className="card-sub">绑定人设和全身图，保存角色特征、LoRA 与触发词。</p>
        </div>
        <TerminalButton small disabled={busy} onClick={() => setEditing('new')}>
          ＋ 新建档案
        </TerminalButton>
      </header>
      <div className="portrait-profiles">
        <button type="button" disabled={busy} className="portrait-upload" aria-pressed={!current && !!source} onClick={() => upload.current?.click()}>
          <span aria-hidden="true">↑</span>
          <span>
            {source?.sourceVersionId ? '作品原稿' : source ? '更换原图' : '上传原图'}
            <small>也可裁选人设图</small>
          </span>
        </button>
        <input
          hidden
          ref={upload}
          type="file"
          accept=".png,.jpg,.jpeg,.webp,.bmp"
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void uploadImage(f).catch(() => {})
          }}
        />
        {profiles.map((p) => (
          <button key={p.id} type="button" disabled={busy} aria-pressed={p.id === selected} onClick={() => choose(p)}>
            <img loading="lazy" src={api.characterImage(p.portraitPath || p.sheetPath!)} alt="" />
            <span>
              {p.name}
              <small>
                {p.engine === 'krea2' ? 'Krea2' : 'MOSS'} · {p.portraitPath ? `${p.loras.length} 个 LoRA` : '待裁选全身图'}
              </small>
            </span>
          </button>
        ))}
      </div>

      <div className={`portrait-content${turn ? ' portrait-turnaround' : ''}`}>
        <div className="portrait-settings">
          <div className="portrait-heading">
            <h3 className="card-title">{current?.name || (source?.sourceVersionId ? '作品原稿' : '原图去背')}</h3>
            {current && (
              <TerminalButton small disabled={busy} onClick={() => setEditing(current)}>
                编辑档案
              </TerminalButton>
            )}
            {source && (
              <TerminalButton small disabled={busy} onClick={() => setCrop(true)}>
                裁选人物
              </TerminalButton>
            )}
          </div>
          {current && (
            <div className="seg-control" role="group" aria-label="制作方式">
              <button type="button" aria-pressed={operation === 'extract'} className="seg-btn" onClick={() => setOperation('extract')}>
                原图去背
              </button>
              <button type="button" aria-pressed={generate} className="seg-btn" onClick={() => setOperation('generate')}>
                按角色重绘
              </button>
              <button type="button" aria-pressed={turn} className="seg-btn" onClick={() => setOperation('turnaround')}>
                三视图
              </button>
            </div>
          )}
          {current && !current.portraitPath ? (
            <p className="card-sub">请编辑档案，从人设图裁出一张单人全身图。</p>
          ) : current && (generate || turn) ? (
            <>
              {generate && (
                <>
                  <label htmlFor="portrait-pose">动作与表情</label>
                  <textarea
                    id="portrait-pose"
                    rows={3}
                    className="textarea"
                    value={prompt}
                    onChange={(e) => setPrompt(e.target.value)}
                    placeholder="留空为正面自然站姿，或写下想要的动作。"
                  />
                </>
              )}
              <p className="card-sub">
                {current.engine === 'krea2' ? 'Krea2 身份编辑' : 'MOSS 参考编辑'} · 832 × 1248 · 保留原稿
                {current.loras.map((l) => (
                  <span className="portrait-lora" key={l.file}>
                    {l.file
                      .split('/')
                      .pop()
                      ?.replace(/\.safetensors$/i, '')}{' '}
                    × {l.strength}
                  </span>
                ))}
                {current.triggerWords && <span className="portrait-lora">{current.triggerWords}</span>}
              </p>
            </>
          ) : (
            <p className="card-sub">已有透明通道时直接保留。普通底图在本机去背，按原尺寸保存 PNG 和蒙版。</p>
          )}
          <div className="seg-control" role="group" aria-label="去背模型">
            {(Object.keys(methods) as CutoutMethod[]).map((m) => (
              <button type="button" key={m} aria-pressed={m === method} className="seg-btn" onClick={() => setMethod(m)}>
                {methods[m]}
              </button>
            ))}
          </div>
          <p className="card-sub">
            {
              {
                auto: '优先使用双模型，只有一个时用已安装的模型。',
                anime: '较快，适合轮廓清晰的动漫人物。',
                matting: '细化发丝和柔软边缘。',
                dual: '结合两套模型，保护浅色服装和半透明边缘。'
              }[method]
            }
          </p>
          {tools && (!tools.runtime || missing.length > 0) && (
            <div className="portrait-tools">
              {!tools.runtime && (
                <p className="card-sub">
                  安装 uv 后，在工坊目录用 PowerShell 运行 <code>.\scripts\install-media-tools.ps1 -PortraitOnly</code>，再点重新检查。
                </p>
              )}
              {missing.map((m) => {
                const id = `portrait-${m}`
                const dl = downloads.find((d) => d.assetId === id)
                const loading = dl && ['queued', 'downloading', 'verifying'].includes(dl.status)
                return (
                  <div key={id}>
                    <TerminalButton
                      small
                      disabled={loading}
                      onClick={() => {
                        setError('')
                        void api.startDownload(id).catch((e) => setError(errorText(e)))
                      }}
                    >
                      {loading ? `下载中 ${Math.floor((100 * dl.downloadedBytes) / (dl.totalBytes || 1))}%` : '下载'} ·{' '}
                      {m === 'anime' ? '动漫 168 MiB' : '精细 928 MiB'}
                    </TerminalButton>
                    {dl?.error && (
                      <p role="alert">
                        {dl.error}。可在「引擎与模型」检查下载设置，或手动放入 data/models/portrait/{m === 'anime' ? 'isnetis.onnx' : 'birefnet.onnx'}。
                      </p>
                    )}
                  </div>
                )
              })}
              <TerminalButton small onClick={() => void api.portraitStatus().then(setTools, (e) => setError(errorText(e)))}>
                重新检查
              </TerminalButton>
            </div>
          )}
          {!turn && (
            <>
              <TerminalButton small primary disabled={submitDisabled} onClick={() => void submit()}>
                {busy ? '正在提交…' : pending ? task.stage : generate ? '重绘并生成透明立绘' : '生成透明立绘'}
              </TerminalButton>
              {task?.error && <p role="alert">{task.error}</p>}
              {task?.step === 'cutout' && task.version && <p className="card-sub">原稿已入库。去背失败时可在队列里直接重试去背。</p>}
            </>
          )}
        </div>
        {turn && current ? (
          <TurnaroundPanel key={current.id} profile={current} method={method} ready={!!ready} toolsReady={!!tools?.runtime} tasks={tasks} onToast={onToast} />
        ) : (
          <div className="portrait-preview">
            <div className="portrait-heading">
              <strong>{result ? '透明立绘' : '原图'}</strong>
              <div className="seg-control" role="group" aria-label="预览底色">
                {(Object.keys(backgrounds) as (keyof typeof backgrounds)[]).map((b) => (
                  <button type="button" key={b} className="seg-btn" aria-pressed={background === b} onClick={() => setBackground(b)}>
                    {backgrounds[b]}
                  </button>
                ))}
              </div>
            </div>
            <div className="portrait-canvas" data-background={background}>
              {resultUrl || url ? (
                <img src={resultUrl || url} alt={result ? '透明立绘成品' : '全身立绘原图'} onError={() => setError('图片无法读取，请核对原始素材。')} />
              ) : (
                <TerminalButton small disabled={busy} onClick={() => (current ? setEditing(current) : upload.current?.click())}>
                  {current ? '从人设图裁选' : '选择一张全身图'}
                </TerminalButton>
              )}
            </div>
            {result?.portrait && (
              <div className="portrait-export">
                <p className="card-sub">
                  {resultLabels[result.portrait.method]} · {result.portrait.width} × {result.portrait.height}
                </p>
                <a className="btn btn-sm btn-primary" href={resultUrl} download={`${result.id}.png`}>
                  下载 PNG
                </a>
                <a className="btn btn-sm" href={maskUrl} download={`${result.id}-mask.png`}>
                  下载蒙版
                </a>
                <TerminalButton small disabled={locked} onClick={() => setFix(true)}>
                  修正蒙版
                </TerminalButton>
              </div>
            )}
          </div>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {editing && (
        <CharacterEditor
          profile={editing === 'new' ? undefined : editing}
          inventory={inventory}
          onClose={() => setEditing(undefined)}
          onDeleted={(id) => {
            setProfiles((list) => list.filter((p) => p.id !== id))
            choose()
          }}
          onSaved={(p) => {
            setProfiles((list) => [p, ...list.filter((other) => other.id !== p.id)])
            choose(p)
          }}
        />
      )}
      {crop && <RefCropModal nativeSize imageUrl={url} onApply={uploadImage} onClose={closeCrop} />}
      {fix && maskUrl && <PortraitMaskEditor imageUrl={url} maskUrl={maskUrl} onClose={() => setFix(false)} onApply={submit} />}
    </section>
  )
}
