import React, { useEffect, useState } from 'react'

import { api } from '../api'
import { TerminalButton, ModuleField, ModuleSwitch } from '../nexus'
import type {
  AssetInventoryResponse,
  AssetStatus,
  HardwareOptions,
  EngineDoctorResult,
  EngineId,
  HardwareProfile,
  ProxySettings,
  ResidentSettings,
  ResidentStatus
} from '../types'
import { confirmAction } from '../utils/confirmAction'

interface AssetLibraryProps {
  targetId?: string
  vramMiB?: number
  inventory: AssetInventoryResponse | null
  hardware: HardwareOptions | null
  onRefresh: (profile?: HardwareProfile) => Promise<void>
  onToast: (msg: string) => void
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`
}

export const AssetLibrary: React.FC<AssetLibraryProps> = ({ inventory, hardware, onRefresh, onToast, targetId, vramMiB }) => {
  const [proxy, setProxy] = useState<ProxySettings>({ proxy: '', useHfMirror: false })
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string>('')
  const [scanning, setScanning] = useState(false)
  const mismatch = !!inventory?.profileId && (inventory.profileId !== hardware?.active.id || inventory.ramTierGb !== hardware.active.ramTierGb)
  const refreshing = scanning || mismatch
  const [refreshError, setRefreshError] = useState('')
  const [doctor, setDoctor] = useState<Record<EngineId, EngineDoctorResult> | null>(null)
  const [checkingDoctor, setCheckingDoctor] = useState(false)
  const [resident, setResident] = useState<ResidentStatus | null>(null)
  const [savingResident, setSavingResident] = useState(false)
  const [settingsMessage, setSettingsMessage] = useState('')

  useEffect(() => {
    if (savingResident) return
    let active = true
    const refresh = () =>
      void api
        .getResidentStatus()
        .then((status) => {
          if (active) setResident(status)
        })
        .catch(() => {})
    refresh()
    const timer = window.setInterval(refresh, 5000)
    return () => {
      active = false
      window.clearInterval(timer)
    }
  }, [savingResident])

  const handleUpdateResident = async (patch: Partial<ResidentSettings>) => {
    setSavingResident(true)
    try {
      const next = await api.saveResidentSettings(patch)
      setResident(next)
      setSettingsMessage(
        next.activeEngine === 'moss' && (!next.settings.enabled || !next.settings.keepMoss)
          ? 'MOSS 正在出图，本张完成后释放。'
          : next.settings.enabled
            ? '已保存常驻设置。'
            : '已关闭常驻。'
      )
    } catch (e) {
      setSettingsMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingResident(false)
    }
  }

  const handleUnloadResident = async () => {
    setSavingResident(true)
    try {
      const res = await api.unloadResident()
      setResident(res.status)
      setSettingsMessage(
        res.unloaded ? '已释放常驻引擎。' : res.status.activeEngine === 'moss' ? 'MOSS 正在出图，本张完成后释放。' : '当前没有运行中的常驻进程。'
      )
    } catch (e) {
      setSettingsMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingResident(false)
    }
  }

  useEffect(() => {
    if (inventory?.proxy) setProxy(inventory.proxy)
  }, [inventory?.proxy])

  const handleSaveProxy = async () => {
    try {
      const saved = await api.saveProxy(proxy)
      setProxy(saved)
      setSettingsMessage('下载代理与镜像设置已保存！')
    } catch (e) {
      setSettingsMessage(e instanceof Error ? e.message : String(e))
    }
  }

  const handleTestProxy = async () => {
    setTesting(true)
    setTestResult('')
    try {
      const res = await api.testProxy(proxy)
      setTestResult(res.ok ? `连接正常：耗时 ${res.latencyMs} ms（测试地址：${res.url}）` : `连接失败：${res.error || '未知错误'}`)
    } catch (e) {
      setTestResult(e instanceof Error ? e.message : String(e))
    } finally {
      setTesting(false)
    }
  }

  const handleDoctor = async () => {
    setCheckingDoctor(true)
    try {
      const res = await api.doctorEngines()
      setDoctor(res)
      setSettingsMessage('三套引擎本机诊断已完成。')
    } catch (e) {
      setSettingsMessage(e instanceof Error ? e.message : String(e))
    } finally {
      setCheckingDoctor(false)
    }
  }

  const refreshAssets = async (profile?: HardwareProfile) => {
    setScanning(true)
    setRefreshError('')
    try {
      await onRefresh(profile)
      onToast(profile ? `显存 ${profile.vramGb} GB · 内存 ${profile.ramGb} GB，已更新适配模型。` : '已重新扫描本地目录。')
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e)
      setRefreshError(error)
    } finally {
      setScanning(false)
    }
  }

  const settings = React.useRef<HTMLDialogElement>(null)
  const active = hardware?.active
  const list = inventory?.installation
  const catalog = new Map(inventory?.catalog.map((item) => [item.entry.id, item]))
  const ordered = (ids: string[]) => ids.flatMap((id) => catalog.get(id) ?? [])
  const row = (item: AssetStatus, recommended = false) =>
    inventory && (
      <AssetItem
        key={item.entry.id}
        item={item}
        inventory={inventory}
        recommended={recommended}
        onRefresh={onRefresh}
        onToast={onToast}
        highlight={item.entry.id === targetId}
      />
    )
  const group = (ids: string[]) =>
    (Object.keys(engineNames) as EngineId[]).map((engine) => {
      const items = ordered(ids).filter((item) => item.entry.engine === engine)
      if (!items.length) return null
      const ready = items.filter((item) => item.installed).length
      const tiered = ids === list?.models
      const preferred = inventory?.presets.find((p) => p.engine === engine)?.requiredAssetIds
      if (tiered) items.sort((a, b) => a.entry.kind.localeCompare(b.entry.kind))
      return (
        <section className="asset-family" key={engine} data-family={engine}>
          <h3>
            {engineNames[engine]}
            <span>
              已安装 {ready}
              {tiered ? ' 款' : ` / ${items.length}`}
            </span>
          </h3>
          {items.map((item) =>
            row(item, tiered && preferred?.includes(item.entry.id) && items.some((other) => other !== item && other.entry.kind === item.entry.kind))
          )}
        </section>
      )
    })
  const ready = !!list
  useEffect(() => {
    if (targetId && ready) document.getElementById(`asset-${targetId}`)?.scrollIntoView({ block: 'center' })
  }, [targetId, ready])
  const overVram = !!(active && vramMiB && vramMiB + 512 < active.vramGb * 1024)
  const overRam = !!(hardware && active && active.ramGb > hardware.detectedRamGb)

  return (
    <div className="asset-library">
      <section className="card">
        <div className="card-header">
          <h2 className="card-title">推理引擎</h2>
          <div className="asset-actions">
            <TerminalButton small onClick={() => settings.current?.showModal()}>
              下载与引擎设置
            </TerminalButton>
            <TerminalButton small disabled={scanning} onClick={() => void refreshAssets()}>
              {scanning ? '正在核对…' : '重新扫描'}
            </TerminalButton>
          </div>
        </div>
        {list && <div className="asset-engines">{ordered(list.engines).map((item) => row(item))}</div>}
        {refreshError && (
          <p role="alert" className="asset-error">
            {refreshError}
          </p>
        )}
        {inventory && !list && (
          <p role="alert" className="asset-error">
            当前服务仍为旧版。请在任务完成后重启工坊服务，再刷新页面加载引擎与模型清单。
          </p>
        )}
        {!inventory && !refreshError && (
          <p role="status" className="card-sub">
            正在核对本地文件，首次校验大模型可能需要几十秒。
          </p>
        )}
      </section>
      {list && hardware && active && (
        <div className="asset-columns">
          <section className="card asset-specific" aria-busy={refreshing}>
            <div className="card-header">
              <h2 className="card-title">适配模型</h2>
              <span className="card-sub">
                本机{vramMiB ? ` · ${(vramMiB / 1024).toFixed(1)} GB 显存` : ''} · {hardware.detectedRamGb} GB 内存
              </span>
            </div>
            <div className="asset-tiers">
              <div role="group" aria-label="显存">
                <strong>显存</strong>
                {hardware.profiles.map((p) => (
                  <button
                    type="button"
                    className="seg-btn"
                    key={p.id}
                    disabled={scanning || !p.supportedNow}
                    aria-pressed={p.id === active.id}
                    onClick={() => {
                      if (p.id !== active.id) void refreshAssets({ ...p, ramTierGb: active.ramTierGb, ramGb: active.ramGb })
                    }}
                  >
                    {p.vramGb} GB{p.vramGb === 24 && '+'}
                  </button>
                ))}
              </div>
              <div role="group" aria-label="系统内存">
                <strong>内存</strong>
                {[null, ...hardware.ramTiers].map((ram) => (
                  <button
                    type="button"
                    className="seg-btn"
                    key={ram ?? 'auto'}
                    disabled={scanning}
                    aria-pressed={ram === active.ramTierGb}
                    onClick={() => {
                      if (ram !== active.ramTierGb) void refreshAssets({ ...active, ramTierGb: ram, ramGb: ram ?? hardware.detectedRamGb })
                    }}
                  >
                    {ram ? `${ram} GB${ram === 64 ? '+' : ''}` : '自动'}
                  </button>
                ))}
              </div>
            </div>
            {(overVram || overRam) && (
              <p className="asset-error" role="alert">
                所选{overVram && '显存'}
                {overVram && overRam && '和'}
                {overRam && '内存'}超过本机容量。可预览和下载，生成前请切回本机支持的档位。
              </p>
            )}
            {mismatch ? (
              <div role="status">
                <p className="card-sub">{scanning ? '正在校验此档模型…' : '档位已变化，请重新扫描。'}</p>
                {hardware.modelNames.map((name) => (
                  <p className="asset-item card-sub" key={name}>
                    {name}
                  </p>
                ))}
              </div>
            ) : (
              <div aria-live="polite">
                <p className="card-sub">同系列有多款时，优先安装标有「推荐」的型号。</p>
                {group(list.models)}
              </div>
            )}
          </section>
          <section className="card">
            <div className="card-header">
              <h2 className="card-title">通用模型</h2>
              <span className="card-sub">所有档位共用</span>
            </div>
            {group(list.common)}
          </section>
        </div>
      )}
      <dialog ref={settings} className="asset-settings" onClose={() => setSettingsMessage('')} aria-label="下载与引擎设置">
        <div className="asset-settings-head">
          <strong>下载与引擎设置</strong>
          <span className="card-sub" role="status">
            {settingsMessage}
          </span>
          <TerminalButton small onClick={() => settings.current?.close()}>
            关闭
          </TerminalButton>
        </div>
        {/* 下载设置与工具栏 */}
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">下载设置与诊断</h2>
              <p className="card-sub">下载支持断点续传，完成校验后自动入库。</p>
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <TerminalButton small onClick={handleDoctor} disabled={checkingDoctor}>
                {checkingDoctor ? '诊断中...' : '运行引擎诊断 (Doctor)'}
              </TerminalButton>
            </div>
          </div>

          <div className="row-3" style={{ alignItems: 'end' }}>
            <div>
              <div className="field-label">HTTP 下载代理（留空跟随系统，格式 http://127.0.0.1:7890）</div>
              <ModuleField
                aria-label="HTTP 下载代理"
                placeholder="http://127.0.0.1:7890"
                value={proxy.proxy}
                onChange={(e) => setProxy((p) => ({ ...p, proxy: e.target.value }))}
              />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 28 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
                <ModuleSwitch checked={proxy.useHfMirror} onChange={(e) => setProxy((p) => ({ ...p, useHfMirror: e.target.checked }))} />
                Hugging Face 使用国内镜像站 (hf-mirror.com)
              </label>
            </div>
            <div className="asset-actions">
              <TerminalButton small onClick={handleTestProxy} disabled={testing}>
                {testing ? '测试中...' : '测试连接'}
              </TerminalButton>
              <TerminalButton small primary onClick={handleSaveProxy}>
                保存设置
              </TerminalButton>
            </div>
          </div>
          {testResult && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--accent)' }}>{testResult}</div>}

          {doctor && (
            <div className="row-3" style={{ marginTop: 12 }}>
              {(['tela', 'krea2', 'moss'] as EngineId[]).map((id) => (
                <div key={id} style={{ padding: 12, borderRadius: 4, background: 'var(--bg-card-subtle)', border: '1px solid var(--border)' }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                    <strong style={{ fontSize: 13 }}>{id.toUpperCase()}</strong>
                    <span className="badge" data-tone={doctor[id].ok ? 'success' : 'warning'}>
                      {doctor[id].ok ? '正常' : '待安装'}
                    </span>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{doctor[id].summary}</div>
                  <div className="log-box" style={{ maxHeight: 90 }}>
                    {doctor[id].details}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 引擎常驻热缓存（可选配置） */}
        {resident && (
          <div className="card">
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h2 className="card-title">引擎常驻</h2>
                <p className="card-sub">保留已加载的模型，减少连续出图时的等待。默认关闭，切换引擎或达到闲置时间后自动释放。</p>
              </div>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <span className="badge" data-tone={resident.activeEngine ? 'success' : 'info'}>
                  {resident.activeEngine
                    ? `${resident.activeEngine.toUpperCase()} 常驻中 · ${resident.loadedModelLabel || ''}`
                    : resident.settings.enabled
                      ? '已开启（首次出图后自动常驻）'
                      : '未开启（用完即放显存）'}
                </span>
                {resident.activeEngine && (
                  <TerminalButton small danger disabled={savingResident} onClick={handleUnloadResident}>
                    立即释放常驻显存
                  </TerminalButton>
                )}
              </div>
            </div>

            <div className="row-3" style={{ alignItems: 'center', marginBottom: 12 }}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                  <ModuleSwitch
                    disabled={
                      savingResident ||
                      (!resident.settings.enabled && !resident.sdServerAvailable && !resident.telaServerAvailable && !resident.mossServerAvailable)
                    }
                    checked={resident.settings.enabled}
                    onChange={(e) => void handleUpdateResident({ enabled: e.target.checked })}
                  />
                  启用引擎常驻
                </label>
                {resident.settings.enabled && (
                  <div style={{ display: 'flex', gap: 14, paddingLeft: 20, fontSize: 12.5, flexWrap: 'wrap' }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <ModuleSwitch
                        disabled={savingResident || !resident.sdServerAvailable}
                        checked={resident.settings.keepKrea2}
                        onChange={(e) => void handleUpdateResident({ keepKrea2: e.target.checked })}
                      />
                      Krea2 (sd-server)
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <ModuleSwitch
                        disabled={savingResident || (!resident.mossServerAvailable && !resident.settings.keepMoss)}
                        checked={resident.settings.keepMoss === true}
                        onChange={(e) => void handleUpdateResident({ keepMoss: e.target.checked })}
                      />
                      MOSS (moss-server){!resident.mossServerAvailable && ' · 需补齐引擎包'}
                    </label>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                      <ModuleSwitch
                        disabled={savingResident || !resident.telaServerAvailable}
                        checked={resident.settings.keepTela}
                        onChange={(e) => void handleUpdateResident({ keepTela: e.target.checked })}
                      />
                      Tela (tela serve)
                    </label>
                  </div>
                )}
              </div>

              <div>
                <div className="field-label">闲置自动释放显存</div>
                <div className="asset-actions">
                  {[...new Set([3, 5, 10, 30, resident.settings.idleUnloadMinutes, 0])].map((minutes) => (
                    <TerminalButton
                      small
                      key={minutes}
                      disabled={savingResident}
                      aria-pressed={resident.settings.idleUnloadMinutes === minutes}
                      onClick={() => void handleUpdateResident({ idleUnloadMinutes: minutes })}
                    >
                      {minutes ? `${minutes} 分钟` : '不自动释放'}
                    </TerminalButton>
                  ))}
                </div>
              </div>

              <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.55 }}>
                {resident.activeEngine
                  ? `${resident.port ? `127.0.0.1:${resident.port}` : '本地进程'} · PID ${resident.pid}`
                  : '在创作台设置连续出图张数，工坊会按顺序保存每张作品和种子。'}
              </div>
            </div>

            <div className="guide-box" style={{ marginTop: 0 }}>
              <strong>常驻适用范围</strong>
              <div style={{ marginTop: 4, lineHeight: 1.75 }}>
                MOSS 支持常规采样和四步 LoRA。修改模型、LoRA、尺寸或采样配置会重新加载。低显存模式仍会分批读取权重。
                <br />
                Krea2 常规文生图和 MOSS 文生图可复用模型。NVFP4、手动加速、参考编辑与指定编码器的 Tela 搭配按次运行。
              </div>
            </div>
          </div>
        )}
      </dialog>
    </div>
  )
}

const engineNames = { krea2: 'Krea2', moss: 'MOSS', tela: 'Tela' }
const kindNames: Record<string, string> = {
  engine: '引擎',
  diffusion: '底模',
  text_encoder: '编码器',
  vae: '解码器',
  config: '配置',
  lora: '适配器',
  mmproj: '视觉投影',
  upscaler: '超分',
  processor: '预处理'
}
const downloadStates = {
  queued: '排队中',
  downloading: '下载中',
  extracting: '正在解压引擎包',
  verifying: '正在校验',
  paused: '已暂停',
  failed: '下载失败',
  completed: '已完成',
  cancelled: '已取消'
}

export function AssetItem({
  item,
  inventory,
  onToast,
  onRefresh,
  highlight,
  recommended
}: {
  item: AssetStatus
  inventory: AssetInventoryResponse
  onToast: AssetLibraryProps['onToast']
  onRefresh?: AssetLibraryProps['onRefresh']
  highlight?: boolean
  recommended?: boolean
}) {
  const [guideOpen, setGuideOpen] = useState(false)
  const { entry } = item
  const { id } = entry
  const missingServer = item.installed && id === 'engine-moss-infer' && inventory.mossServerReady === false
  const engine = entry.kind === 'engine'
  const bytes = item.installed ? item.totalBytes : item.files.every((f) => f.expectedSize) ? item.files.reduce((sum, f) => sum + f.expectedSize!, 0) : 0
  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      onToast('已复制到剪贴板。')
    } catch {
      onToast('无法访问剪贴板，请手动复制。')
    }
  }

  const localConversion = id === 'krea2-turbo-nvfp4' && inventory.nvfp4Source
  const dl = inventory.downloads.find((d) => d.assetId === id)
  const active = dl && ['queued', 'downloading', 'extracting', 'verifying'].includes(dl.status)
  const showProgress = dl && !item.installed && dl.status !== 'completed' && dl.status !== 'cancelled'
  const pct = dl && dl.totalBytes > 0 ? Math.min(100, (dl.downloadedBytes / dl.totalBytes) * 100) : 0
  const status = showProgress
    ? dl.status === 'extracting' && id === 'krea2-turbo-nvfp4'
      ? '正在重排量化权重'
      : downloadStates[dl.status]
    : missingServer
      ? '缺少组件'
      : item.installed
        ? '已就绪'
        : localConversion
          ? '待转换'
          : item.partial
            ? '部分到位'
            : '未安装'
  const toggle = (action: 'startDownload' | 'pauseDownload' | 'cancelDownload') =>
    api[action](id)
      .then(() => {
        if (action === 'startDownload') onToast(`${entry.name} 已加入下载队列。`)
      })
      .catch((e) => onToast(e instanceof Error ? e.message : String(e)))
  return (
    <article id={`asset-${id}`} className={`asset-item${highlight ? ' asset-highlight' : ''}`} data-family={entry.engine}>
      <div className="asset-line">
        <div className="asset-title">
          <span>{engine ? engineNames[entry.engine] : (kindNames[entry.kind] ?? '组件')}</span>
          <div>
            <strong title={entry.name}>{entry.name}</strong>
            {recommended && <span className="asset-recommended">推荐</span>}
            <p className="card-sub">{engine ? entry.version : `${bytes ? formatBytes(bytes) : entry.vramHint} · ${entry.license}`}</p>
          </div>
        </div>
        <span className="status-dot" data-tone={item.installed && !missingServer ? 'success' : active ? 'info' : 'warning'}>
          {status}
        </span>
        <div className="asset-actions">
          {!item.installed && !active && (
            <TerminalButton small primary onClick={() => void toggle('startDownload')}>
              {localConversion ? '本地转换' : dl?.status === 'paused' ? '继续下载' : dl?.status === 'failed' ? '重试下载' : '下载'}
            </TerminalButton>
          )}
          {active && (
            <>
              <TerminalButton small onClick={() => void toggle('pauseDownload')}>
                暂停
              </TerminalButton>
              <TerminalButton small danger onClick={() => void toggle('cancelDownload')}>
                取消
              </TerminalButton>
            </>
          )}
          <TerminalButton small aria-expanded={guideOpen} title="手动下载指路和本地文件" onClick={() => setGuideOpen(!guideOpen)}>
            {guideOpen ? '收起' : '详情'}
          </TerminalButton>
        </div>
      </div>
      {missingServer && <p className="asset-error">缺少同包的 moss-server.exe，请在详情中查看下载地址。</p>}
      {showProgress && (
        <div className="asset-progress">
          <div className="task-progress-row">
            <span>
              {dl.fileCount > 1 && dl.fileIndex > 0 && `文件 ${dl.fileIndex}/${dl.fileCount} · `}
              {dl.currentFile}
            </span>
            <span>
              {dl.speedBytesPerSec > 0 && `${formatBytes(dl.speedBytesPerSec)}/s · `}
              {dl.totalBytes > 0 ? `${pct.toFixed(1)}%` : formatBytes(dl.downloadedBytes)}
            </span>
          </div>
          <div className="progress-track" role="progressbar" aria-label={entry.name} aria-valuenow={dl.totalBytes > 0 ? Math.round(pct) : undefined}>
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          {dl.error && (
            <p role="alert" className="asset-error">
              {dl.error}
            </p>
          )}
        </div>
      )}

      {guideOpen && (
        <div className="guide-box">
          <div className="asset-guide-heading">
            <div>
              <strong>{entry.description}</strong>
              <p className="card-sub">
                {engine && 'Windows x64 · '}
                {entry.vramHint} · {entry.license}
              </p>
            </div>
            {onRefresh && item.installed && !active && (
              <TerminalButton
                small
                danger
                onClick={async () => {
                  if (!(await confirmAction(`确认永久删除「${entry.name}」的本地文件？此操作不会经过回收站。`))) return
                  try {
                    await api.deleteAsset(id)
                    await onRefresh()
                    onToast(`已删除「${entry.name}」。`)
                  } catch (e) {
                    onToast(e instanceof Error ? e.message : String(e))
                  }
                }}
              >
                删除本地文件
              </TerminalButton>
            )}
          </div>
          {item.files.map((f) => (
            <div key={f.id} className="guide-file">
              <div>
                <strong>{f.filename}</strong>{' '}
                <span className="badge" data-tone={f.installed ? 'success' : 'warning'}>
                  {f.installed ? '已到位' : '缺失'}
                </span>
              </div>
              <div style={{ marginTop: 4 }}>
                存放目录 · <span className="mono">{f.targetDir}</span>{' '}
                <TerminalButton small onClick={() => copyText(f.targetDir)}>
                  复制路径
                </TerminalButton>
              </div>
              <div style={{ marginTop: 4, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                <a href={f.guideUrl} target="_blank" rel="noreferrer">
                  打开来源页 ↗
                </a>
                <a href={f.url} target="_blank" rel="noreferrer">
                  下载源文件 ↗
                </a>
                <TerminalButton small onClick={() => copyText(f.url)}>
                  复制直链
                </TerminalButton>
              </div>
              {f.note && <div style={{ color: 'var(--text-dim)', marginTop: 4 }}>{f.note}</div>}
              {f.error && <div style={{ color: 'var(--err)', marginTop: 4 }}>{f.error}</div>}
            </div>
          ))}
        </div>
      )}
    </article>
  )
}
