import { artworkLabel } from '../../rules/media-modes'
import React, { useCallback, useEffect, useRef, useState } from 'react'
import { api } from './api'
import { AgentMcpPanel } from './components/AgentMcpPanel'
import { AssetLibrary } from './components/AssetLibrary'
import { GalleryPanel } from './components/GalleryPanel'
import { ImageLightbox, type LightboxImage } from './components/ImageLightbox'
import { LoraCenterPanel, type UseLoraPayload } from './components/LoraCenterPanel'
import { LoraTrainingPanel } from './components/LoraTrainingPanel'
import { StudioPanel, type ChainedInput } from './components/StudioPanel'
import type {
  ArtworkVersion,
  AssetInventoryResponse,
  DownloadState,
  HardwareOptions,
  LoraDownloadJob,
  StudioRecipe,
  StudioTask,
  SystemResources,
  TrainerEnvStatus,
  TrainingRun
} from './types'
import { playCompletionChime } from './utils/sound'

type TabId = 'studio' | 'loras' | 'training' | 'assets' | 'gallery' | 'mcp'
type ThemeMode = 'dark' | 'light'

class PanelErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props)
    this.state = { hasError: false, message: '' }
  }
  static getDerivedStateFromError(err: Error) {
    return { hasError: true, message: err?.message || '页面渲染异常' }
  }
  render() {
    if (this.state.hasError) {
      return (
        <div className="card">
          <h3 className="card-title">当前板块渲染遇到异常</h3>
          <p className="card-sub" style={{ marginTop: 8 }}>{this.state.message}</p>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            style={{ marginTop: 12 }}
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            重试加载
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>('studio')
  const [theme, setTheme] = useState<ThemeMode>(() => {
    const saved = window.localStorage.getItem('dss-art-studio-theme')
    return saved === 'light' ? 'light' : 'dark'
  })
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => {
    return window.localStorage.getItem('dss-art-studio-sound') !== 'off'
  })
  const soundRef = useRef(soundEnabled)
  useEffect(() => {
    soundRef.current = soundEnabled
    window.localStorage.setItem('dss-art-studio-sound', soundEnabled ? 'on' : 'off')
  }, [soundEnabled])

  const [assetTarget, setAssetTarget] = useState('')
  const [inventory, setInventory] = useState<AssetInventoryResponse | null>(null)
  const [hardware, setHardware] = useState<HardwareOptions | null>(null)
  const [resources, setResources] = useState<SystemResources | null>(null)
  const [tasks, setTasks] = useState<StudioTask[]>([])
  const [gallery, setGallery] = useState<ArtworkVersion[]>([])
  const [favorites, setFavorites] = useState<string[]>([])
  const [recipes, setRecipes] = useState<StudioRecipe[]>([])
  const [chainedInput, setChainedInput] = useState<ChainedInput | null>(null)
  const [pendingLora, setPendingLora] = useState<UseLoraPayload | null>(null)
  const [replayVersion, setReplayVersion] = useState<ArtworkVersion | null>(null)
  const [loraDownloads, setLoraDownloads] = useState<LoraDownloadJob[]>([])
  const [trainingRuns, setTrainingRuns] = useState<TrainingRun[]>([])
  const [trainerEnv, setTrainerEnv] = useState<TrainerEnvStatus | null>(null)
  const [lightboxImage, setLightboxImage] = useState<LightboxImage | null>(null)
  const [lightboxScope, setLightboxScope] = useState<ArtworkVersion[] | null>(null)
  const [toast, setToast] = useState<string>('')

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('dss-art-studio-theme', theme)
  }, [theme])

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 4200)
  }, [])

  const loadAll = useCallback(async () => {
    await Promise.all([
      api.getAssets().then(setInventory),
      api.getHardware().then(setHardware),
      api.listTasks().then(setTasks),
      api.listGallery().then(setGallery),
      api.getFavoriteLoras().then(setFavorites).catch(() => {}),
      api.listRecipes().then(setRecipes).catch(() => {})
    ])
  }, [])

  useEffect(() => {
    void loadAll().catch(e => showToast(e instanceof Error ? e.message : String(e)))
    const pollRes = () => {
      if (document.hidden) return
      void api.getResources().then(setResources).catch(() => {})
    }
    pollRes()
    const timer = window.setInterval(pollRes, 3000)
    const onVis = () => {
      if (!document.hidden) pollRes()
    }
    document.addEventListener('visibilitychange', onVis)

    const es = new EventSource('/api/events')
    let connected = false
    es.addEventListener('connected', () => {
      if (connected) {
        void api.listTasks().then(setTasks).catch(() => {})
        void api.listGallery().then(setGallery).catch(() => {})
      }
      connected = true
    })
    es.addEventListener('download', (e) => {
      const dl = JSON.parse((e as MessageEvent).data) as DownloadState
      setInventory((prev) => {
        if (!prev) return prev
        const rest = prev.downloads.filter((d) => d.assetId !== dl.assetId)
        return { ...prev, downloads: [...rest, dl] }
      })
    })
    es.addEventListener('inventory', (e) => {
      const inv = JSON.parse((e as MessageEvent).data)
      setInventory((prev) => (prev ? { ...prev, ...inv } : { downloads: [], ...inv }))
    })
    es.addEventListener('lora-download', (e) => {
      const job = JSON.parse((e as MessageEvent).data) as LoraDownloadJob
      setLoraDownloads((prev) => [...prev.filter((j) => j.id !== job.id), job])
    })
    es.addEventListener('task', (e) => {
      const task = JSON.parse((e as MessageEvent).data) as StudioTask
      setTasks((prev) => {
        const idx = prev.findIndex((x) => x.id === task.id)
        if (idx >= 0) {
          const copy = [...prev]
          copy[idx] = task
          return copy
        }
        return [task, ...prev]
      })
    })
    es.addEventListener('tasks-sync', (e) => {
      const list = JSON.parse((e as MessageEvent).data) as StudioTask[]
      setTasks(list)
    })
    es.addEventListener('gallery', (e) => {
      const version = JSON.parse((e as MessageEvent).data) as ArtworkVersion
      setGallery((prev) => [version, ...prev.filter((x) => x.id !== version.id)])
      if (soundRef.current && (!version.review || version.review.selected)) {
        playCompletionChime()
      }
    })
    es.addEventListener('training-run', (e) => {
      const run = JSON.parse((e as MessageEvent).data) as TrainingRun
      setTrainingRuns((prev) => [run, ...prev.filter((x) => x.id !== run.id)])
    })
    es.addEventListener('training-env', (e) => {
      const env = JSON.parse((e as MessageEvent).data) as TrainerEnvStatus
      setTrainerEnv((prev) => ({ ...(prev || env), ...env }))
    })

    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVis)
      es.close()
    }
  }, [loadAll, showToast])

  const vramPct =
    resources && resources.vramTotalMiB > 0
      ? Math.min(100, (resources.vramUsedMiB / resources.vramTotalMiB) * 100)
      : 0

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">A</div>
          <div>
            <div className="brand-title">DSS 艺术工坊 · Art Studio</div>
            <div className="brand-sub">模块 09 独立 Web Demo · Tela / Krea2 / MOSS</div>
          </div>
        </div>

        <nav className="nav-tabs">
          <button type="button" className={`nav-tab ${tab === 'studio' ? 'active' : ''}`} onClick={() => setTab('studio')}>
            创作台
          </button>
          <button type="button" className={`nav-tab ${tab === 'gallery' ? 'active' : ''}`} onClick={() => setTab('gallery')}>
            作品库 ({gallery.length})
          </button>
          <button type="button" className={`nav-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => { setAssetTarget(''); setTab('assets') }}>
            引擎与模型
          </button>
          <button type="button" className={`nav-tab ${tab === 'loras' ? 'active' : ''}`} onClick={() => setTab('loras')}>
            LoRA 中心
          </button>
          <button type="button" className={`nav-tab ${tab === 'training' ? 'active' : ''}`} onClick={() => setTab('training')}>
            LoRA 训练
          </button>
          <button type="button" className={`nav-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
            Agent 连接
          </button>
        </nav>

        <div className="topbar-right">
          <div className="resource-pill">
            {resources?.gpuAvailable ? (
              <>
                <span>
                  显存 <strong>{(resources.vramUsedMiB / 1024).toFixed(1)}</strong> / {(resources.vramTotalMiB / 1024).toFixed(1)} GiB
                </span>
                <div className="vram-bar">
                  <div className="vram-bar-fill" style={{ width: `${vramPct}%` }} />
                </div>
                <span>
                  内存 <strong>{resources.ramUsedGiB}</strong>/{resources.ramTotalGiB} GiB
                </span>
                {resources.diskFreeGiB !== null && (
                  <span>
                    磁盘余 <strong>{resources.diskFreeGiB}</strong> GiB
                  </span>
                )}
                {resources.commitFreeGiB != null && (
                  <span>可提交余量 <strong>{resources.commitFreeGiB}</strong> GiB</span>
                )}
              </>
            ) : (
              <span>正在采样硬件资源...</span>
            )}
          </div>

          <button
            type="button"
            className="theme-toggle"
            title={soundEnabled ? '任务完成提示音：已开启（点击静音）' : '任务完成提示音：已静音（点击开启）'}
            onClick={() => {
              setSoundEnabled((v) => {
                const next = !v
                if (next) playCompletionChime()
                return next
              })
            }}
          >
            {soundEnabled ? '🔔' : '🔕'}
          </button>

          <button
            type="button"
            className="theme-toggle"
            title={theme === 'dark' ? '切换到亮色模式' : '切换到暗色模式'}
            onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
          >
            {theme === 'dark' ? '☀' : '🌙'}
          </button>
        </div>
      </header>

      <main className="main-content">
        {/* 保持创作台常驻挂载，切换标签页时草稿、参考图与已选 LoRA 不丢失 */}
        <div style={{ display: tab === 'studio' ? 'block' : 'none' }}>
          <PanelErrorBoundary>
            <StudioPanel
              inventory={inventory}
              hardware={inventory?.profileId && (inventory.profileId !== hardware?.active.id ||
                inventory.ramTierGb !== hardware.active.ramTierGb) ? null : hardware?.active || null}
              tasks={tasks}
              favorites={favorites}
              recipes={recipes}
              onRefreshRecipes={async () => setRecipes(await api.listRecipes())}
              chainedInput={chainedInput}
              onConsumeChained={() => setChainedInput(null)}
              pendingLora={pendingLora}
              onConsumeLora={() => setPendingLora(null)}
              replayVersion={replayVersion}
              onConsumeReplay={() => setReplayVersion(null)}
              onToast={showToast}
              onGoAssets={assetId => { setAssetTarget(assetId); setTab('assets') }}
              onPreviewImage={setLightboxImage}
              isActiveTab={tab === 'studio'}
            />
          </PanelErrorBoundary>
        </div>

        <PanelErrorBoundary key={tab}>
          {tab === 'loras' && (
            <LoraCenterPanel
              inventory={inventory}
              loraDownloads={loraDownloads}
              favorites={favorites}
              onToggleFavorite={async (key) => {
                const next = await api.toggleFavoriteLora(key)
                setFavorites(next)
              }}
              onRefresh={async () => {
                const inv = await api.scanAssets()
                setInventory((prev) => ({ ...inv, proxy: prev?.proxy || { proxy: '', useHfMirror: false } }))
              }}
              onUseInStudio={(payload) => {
                setPendingLora(payload)
                setTab('studio')
                showToast(`已将 LoRA 带入创作台！`)
              }}
              onPreviewImage={setLightboxImage}
              onToast={showToast}
            />
          )}
          {tab === 'assets' && (
            <AssetLibrary
              targetId={assetTarget}
              vramMiB={resources?.vramTotalMiB}
              inventory={inventory}
              hardware={hardware}
              onRefresh={async profile => {
                if (profile) await api.setHardware(profile.id, profile.ramTierGb)
                const hw = await api.getHardware()
                setHardware(hw)
                const inv = await api.scanAssets()
                if (inv.profileId && (inv.profileId !== hw.active.id || inv.ramTierGb !== hw.active.ramTierGb)) throw new Error('档位已变更，请重新扫描本地目录。')
                setInventory((prev) => ({ ...inv, proxy: prev?.proxy || { proxy: '', useHfMirror: false } }))
              }}
              onToast={showToast}
            />
          )}
          {tab === 'gallery' && (
            <GalleryPanel
              items={gallery}
              onChain={(input) => {
                setChainedInput(input)
                setTab('studio')
                showToast(`已将作品 ${input.sourceVersionId} 送入创作台！`)
              }}
              onReplay={(version) => {
                setReplayVersion(version)
                setTab('studio')
                showToast(version.replay === 'resolved' ? '已回填原作的实际配方。' : '缺少完整的生成记录，仅复用配置。')
              }}
              onRefresh={async () => setGallery(await api.listGallery())}
              onToast={showToast}
              onPreviewImage={(img, scope) => {
                setLightboxScope(scope || null)
                setLightboxImage(img)
              }}
            />
          )}
          {tab === 'training' && (
            <LoraTrainingPanel
              gallery={gallery}
              trainingRuns={trainingRuns}
              trainerEnv={trainerEnv}
              onRefreshEnv={async () => setTrainerEnv(await api.getTrainingEnv())}
              onRefreshRuns={async () => setTrainingRuns(await api.listTrainingRuns())}
              onPreviewImage={setLightboxImage}
              onToast={showToast}
            />
          )}
          {tab === 'mcp' && <AgentMcpPanel onToast={showToast} />}
        </PanelErrorBoundary>
      </main>

      {(() => {
        const sourceList = lightboxScope ?? gallery
        const imageItems = sourceList.filter((g) => g.mediaType === 'image')
        const curIdx = lightboxImage
          ? imageItems.findIndex((g) => `/files/outputs/${g.relativePath}` === lightboxImage.url)
          : -1
        const openByIdx = (idx: number) => {
          const item = imageItems[idx]
          if (!item) return
          setLightboxImage({
            url: `/files/outputs/${item.relativePath}`,
            title: `${artworkLabel(item, true)} · ${item.id}`,
            prompt: item.prompt,
            downloadName: item.filename
          })
        }
        return (
          <ImageLightbox
            image={lightboxImage}
            onClose={() => {
              setLightboxImage(null)
              setLightboxScope(null)
            }}
            onPrev={curIdx > 0 ? () => openByIdx(curIdx - 1) : undefined}
            onNext={curIdx >= 0 && curIdx < imageItems.length - 1 ? () => openByIdx(curIdx + 1) : undefined}
          />
        )
      })()}
      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
