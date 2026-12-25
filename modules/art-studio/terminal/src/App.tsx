import React, { useCallback, useEffect, useState } from 'react'
import { api } from './api'
import { AgentMcpPanel } from './components/AgentMcpPanel'
import { AssetLibrary } from './components/AssetLibrary'
import { GalleryPanel } from './components/GalleryPanel'
import { StudioPanel, type ChainedInput } from './components/StudioPanel'
import type {
  ArtworkVersion,
  AssetInventoryResponse,
  DownloadState,
  HardwareProfile,
  StudioTask,
  SystemResources
} from './types'

type TabId = 'studio' | 'assets' | 'gallery' | 'mcp'

export const App: React.FC = () => {
  const [tab, setTab] = useState<TabId>('studio')
  const [inventory, setInventory] = useState<AssetInventoryResponse | null>(null)
  const [hardware, setHardware] = useState<{ active: HardwareProfile; profiles: HardwareProfile[] } | null>(null)
  const [resources, setResources] = useState<SystemResources | null>(null)
  const [tasks, setTasks] = useState<StudioTask[]>([])
  const [gallery, setGallery] = useState<ArtworkVersion[]>([])
  const [chainedInput, setChainedInput] = useState<ChainedInput | null>(null)
  const [toast, setToast] = useState<string>('')

  const showToast = useCallback((msg: string) => {
    setToast(msg)
    window.setTimeout(() => setToast((cur) => (cur === msg ? '' : cur)), 4200)
  }, [])

  const loadAll = useCallback(async () => {
    const [inv, hw, t, g] = await Promise.all([
      api.getAssets(),
      api.getHardware(),
      api.listTasks(),
      api.listGallery()
    ])
    setInventory(inv)
    setHardware(hw)
    setTasks(t)
    setGallery(g)
  }, [])

  useEffect(() => {
    void loadAll()
    const pollRes = () => void api.getResources().then(setResources).catch(() => {})
    pollRes()
    const timer = window.setInterval(pollRes, 3000)

    const es = new EventSource('/api/events')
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
      setInventory((prev) => (prev ? { ...prev, ...inv } : inv))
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
    es.addEventListener('gallery', (e) => {
      const version = JSON.parse((e as MessageEvent).data) as ArtworkVersion
      setGallery((prev) => [version, ...prev.filter((x) => x.id !== version.id)])
    })

    return () => {
      window.clearInterval(timer)
      es.close()
    }
  }, [loadAll])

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
          <button type="button" className={`nav-tab ${tab === 'assets' ? 'active' : ''}`} onClick={() => setTab('assets')}>
            引擎与模型中心
          </button>
          <button type="button" className={`nav-tab ${tab === 'gallery' ? 'active' : ''}`} onClick={() => setTab('gallery')}>
            作品版本库 ({gallery.length})
          </button>
          <button type="button" className={`nav-tab ${tab === 'mcp' ? 'active' : ''}`} onClick={() => setTab('mcp')}>
            Agent 连接 (MCP)
          </button>
        </nav>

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
            </>
          ) : (
            <span>正在采样硬件资源...</span>
          )}
        </div>
      </header>

      <main className="main-content">
        {tab === 'studio' && (
          <StudioPanel
            inventory={inventory}
            hardware={hardware?.active || null}
            tasks={tasks}
            chainedInput={chainedInput}
            onConsumeChained={() => setChainedInput(null)}
            onToast={showToast}
            onGoAssets={() => setTab('assets')}
          />
        )}
        {tab === 'assets' && (
          <AssetLibrary
            inventory={inventory}
            hardware={hardware}
            onRefresh={async () => {
              const inv = await api.scanAssets()
              const hw = await api.getHardware()
              setInventory((prev) => ({ ...inv, proxy: prev?.proxy || { proxy: '', useHfMirror: false } }))
              setHardware(hw)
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
            onRefresh={async () => setGallery(await api.listGallery())}
            onToast={showToast}
          />
        )}
        {tab === 'mcp' && <AgentMcpPanel onToast={showToast} />}
      </main>

      {toast && <div className="toast">{toast}</div>}
    </div>
  )
}
