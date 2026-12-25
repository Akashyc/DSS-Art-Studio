import React, { useEffect, useState } from 'react'
import { api } from '../api'
import type {
  AssetInventoryResponse,
  EngineDoctorResult,
  EngineId,
  HardwareProfile,
  ProxySettings,
  ResidentStatus
} from '../types'

interface AssetLibraryProps {
  inventory: AssetInventoryResponse | null
  hardware: { active: HardwareProfile; profiles: HardwareProfile[] } | null
  onRefresh: () => Promise<void>
  onToast: (msg: string) => void
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = bytes
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  return `${v.toFixed(i >= 2 ? 2 : 0)} ${units[i]}`
}

export const AssetLibrary: React.FC<AssetLibraryProps> = ({ inventory, hardware, onRefresh, onToast }) => {
  const [proxy, setProxy] = useState<ProxySettings>({ proxy: '', useHfMirror: false })
  const [testing, setTesting] = useState(false)
  const [testResult, setTestResult] = useState<string>('')
  const [guideOpen, setGuideOpen] = useState<Record<string, boolean>>({})
  const [doctor, setDoctor] = useState<Record<EngineId, EngineDoctorResult> | null>(null)
  const [checkingDoctor, setCheckingDoctor] = useState(false)
  const [resident, setResident] = useState<ResidentStatus | null>(null)
  const [savingResident, setSavingResident] = useState(false)

  useEffect(() => {
    void api.getResidentStatus().then(setResident).catch(() => {})
  }, [])

  const handleUpdateResident = async (patch: { enabled?: boolean; idleUnloadMinutes?: number; keepKrea2?: boolean; keepTela?: boolean }) => {
    setSavingResident(true)
    try {
      const next = await api.saveResidentSettings(patch)
      setResident(next)
      onToast(next.settings.enabled ? '已开启常驻热缓存配置！' : '已关闭常驻热缓存（每次出完图自动释放全部显存）。')
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setSavingResident(false)
    }
  }

  const handleUnloadResident = async () => {
    setSavingResident(true)
    try {
      const res = await api.unloadResident()
      setResident(res.status)
      onToast(res.unloaded ? '已释放常驻引擎进程与显存！' : '当前没有运行中的常驻进程。')
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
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
      onToast('下载代理与镜像设置已保存！')
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    }
  }

  const handleTestProxy = async () => {
    setTesting(true)
    setTestResult('')
    try {
      const res = await api.testProxy(proxy)
      setTestResult(
        res.ok
          ? `连接正常：耗时 ${res.latencyMs} ms（测试地址：${res.url}）`
          : `连接失败：${res.error || '未知错误'}`
      )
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
      onToast('三套引擎本机诊断已完成。')
    } catch (e) {
      onToast(e instanceof Error ? e.message : String(e))
    } finally {
      setCheckingDoctor(false)
    }
  }

  const copyText = async (text: string) => {
    await navigator.clipboard.writeText(text)
    onToast(`已复制：${text}`)
  }

  const downloadMap = new Map((inventory?.downloads || []).map((d) => [d.assetId, d]))

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      {/* 下载设置与工具栏 */}
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">下载设置与目录扫描</h2>
            <p className="card-sub">
              参考 DSS-Chara-Presence 清单机制：分段断点续传（.dss-part）、校验后入库、手动放入免重启自动识别。
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={handleDoctor} disabled={checkingDoctor}>
              {checkingDoctor ? '诊断中...' : '运行引擎诊断 (Doctor)'}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={onRefresh}>
              重新扫描本地目录
            </button>
          </div>
        </div>

        <div className="row-3" style={{ alignItems: 'end' }}>
          <div>
            <div className="field-label">HTTP 下载代理（留空跟随系统，格式 http://127.0.0.1:7890）</div>
            <input
              className="input"
              placeholder="http://127.0.0.1:7890"
              value={proxy.proxy}
              onChange={(e) => setProxy((p) => ({ ...p, proxy: e.target.value }))}
            />
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, height: 38 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={proxy.useHfMirror}
                onChange={(e) => setProxy((p) => ({ ...p, useHfMirror: e.target.checked }))}
              />
              Hugging Face 使用国内镜像站 (hf-mirror.com)
            </label>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn btn-sm" onClick={handleTestProxy} disabled={testing}>
              {testing ? '测试中...' : '测试连接'}
            </button>
            <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveProxy}>
              保存设置
            </button>
          </div>
        </div>
        {testResult && <div style={{ marginTop: 8, fontSize: 12, color: 'var(--accent)' }}>{testResult}</div>}

        {doctor && (
          <div className="row-3" style={{ marginTop: 12 }}>
            {(['tela', 'krea2', 'moss'] as EngineId[]).map((id) => (
              <div key={id} style={{ padding: 12, borderRadius: 11, background: 'var(--bg-card-subtle)', border: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', marginBottom: 4 }}>
                  <strong style={{ fontSize: 13 }}>{id.toUpperCase()}</strong>
                  <span className={`badge ${doctor[id].ok ? 'badge-ok' : 'badge-warn'}`}>
                    {doctor[id].ok ? '正常' : '待安装'}
                  </span>
                </div>
                <div style={{ fontSize: 12, color: 'var(--text-dim)' }}>{doctor[id].summary}</div>
                <div className="log-box" style={{ maxHeight: 90 }}>{doctor[id].details}</div>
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
              <h2 className="card-title">引擎常驻热缓存（连抽提速 · 可选配置）</h2>
              <p className="card-sub">
                由你决定是否保留模型在内存中以跳过重复加载；8 GB 显存下默认关闭，开启后切引擎或闲置会自动释放。
              </p>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <span className={`badge ${resident.activeEngine ? 'badge-ok' : 'badge-info'}`}>
                {resident.activeEngine
                  ? `🔥 ${resident.activeEngine.toUpperCase()} 常驻中 · ${resident.loadedModelLabel || ''}`
                  : resident.settings.enabled
                    ? '已开启（首次出图后自动常驻）'
                    : '未开启（用完即放显存）'}
              </span>
              {resident.activeEngine && (
                <button type="button" className="btn btn-sm btn-danger" disabled={savingResident} onClick={handleUnloadResident}>
                  立即释放常驻显存
                </button>
              )}
            </div>
          </div>

          <div className="row-3" style={{ alignItems: 'center', marginBottom: 12 }}>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  disabled={savingResident || (!resident.sdServerAvailable && !resident.telaServerAvailable)}
                  checked={resident.settings.enabled}
                  onChange={(e) => void handleUpdateResident({ enabled: e.target.checked })}
                />
                启用引擎常驻热缓存总开关
              </label>
              {resident.settings.enabled && (
                <div style={{ display: 'flex', gap: 14, paddingLeft: 20, fontSize: 12.5, flexWrap: 'wrap' }}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      disabled={savingResident || !resident.sdServerAvailable}
                      checked={resident.settings.keepKrea2}
                      onChange={(e) => void handleUpdateResident({ keepKrea2: e.target.checked })}
                    />
                    Krea2 (sd-server)
                  </label>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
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
              <select
                className="select"
                disabled={savingResident}
                value={resident.settings.idleUnloadMinutes}
                onChange={(e) => void handleUpdateResident({ idleUnloadMinutes: Number(e.target.value) })}
              >
                <option value={3}>闲置 3 分钟自动释放（最省显存）</option>
                <option value={5}>闲置 5 分钟自动释放（推荐）</option>
                <option value={10}>闲置 10 分钟自动释放</option>
                <option value={30}>闲置 30 分钟自动释放</option>
                <option value={0}>不自动释放（仅切引擎或手动释放）</option>
              </select>
            </div>

            <div style={{ fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.55 }}>
              {resident.activeEngine
                ? `常驻端口 127.0.0.1:${resident.port} · PID ${resident.pid}`
                : '提示：如需单次出多张，也可直接在创作台选「连续生成 2–8 张」，无需常驻也能一次加载出多图。'}
            </div>
          </div>

          <div className="guide-box" style={{ marginTop: 0 }}>
            <strong>配置说明（如何取舍）：</strong>
            <div style={{ marginTop: 4, lineHeight: 1.75 }}>
              · <strong>关闭（默认）</strong>：每次出完图立刻彻底释放 8 GB 显存，适合同时开游戏、浏览器视频或频繁切换底模。<br />
              · <strong>开启常驻</strong>：Krea2（<code>sd-server.exe</code>）与 Tela（<code>tela serve</code>）连续出图时跳过十几 GB 底模冷加载，速度接近 ComfyUI 热缓存；切换引擎前或达到闲置时间会自动关停释放显存。<br />
              · <strong>适用范围</strong>：支持 Krea2 纯文生图与 Tela 单帧生图常驻；Krea2 参考图、MOSS（v2.4 CLI 暂未提供常驻接口）与视频/超分仍按次运行。
            </div>
          </div>
        </div>
      )}

      {/* 硬件配置档位 */}
      {hardware && (
        <div className="card">
          <div className="card-header">
            <div>
              <h3 className="card-title">硬件显存配置档位（当前重点适配 8 GB，预留多档位扩展）</h3>
              <p className="card-sub">{hardware.active.description}</p>
            </div>
          </div>
          <div className="row-4">
            {hardware.profiles.map((p) => {
              const active = p.id === hardware.active.id
              return (
                <button
                  key={p.id}
                  type="button"
                  className={`engine-btn ${active ? 'active' : ''}`}
                  onClick={async () => {
                    await api.setHardware(p.id)
                    await onRefresh()
                    onToast(`已切换硬件档位：${p.name}`)
                  }}
                >
                  <div className="engine-btn-top">
                    <span style={{ fontWeight: 700, fontSize: 13 }}>{p.vramGb} GB 显存</span>
                    <span className={`badge ${p.supportedNow ? 'badge-ok' : 'badge-info'}`}>
                      {p.supportedNow ? '已实测适配' : '预留档位'}
                    </span>
                  </div>
                  <div style={{ fontSize: 11.5, color: 'var(--text-dim)' }}>{p.name}</div>
                </button>
              )
            })}
          </div>
        </div>
      )}

      {/* 三套引擎资产清单 */}
      {(['tela', 'krea2', 'moss'] as EngineId[]).map((engineId) => {
        const items = (inventory?.catalog || []).filter((c) => c.entry.engine === engineId)
        return (
          <div key={engineId} className="card">
            <div className="card-header">
              <div>
                <h3 className="card-title">{engineId.toUpperCase()} · 引擎与模型清单</h3>
                <p className="card-sub">
                  已就绪 {items.filter((i) => i.installed).length} / {items.length} 项 · 也可手动将任意兼容权重放入对应目录后点「重新扫描」
                </p>
              </div>
            </div>

            <div className="asset-grid">
              {items.map((item) => {
                const dl = downloadMap.get(item.entry.id)
                const activeDl = dl && ['queued', 'downloading', 'extracting', 'verifying'].includes(dl.status)
                const pct = dl && dl.totalBytes > 0 ? Math.min(100, (dl.downloadedBytes / dl.totalBytes) * 100) : 0
                const isGuideOpen = Boolean(guideOpen[item.entry.id])

                return (
                  <div
                    key={item.entry.id}
                    style={{
                      padding: 15,
                      borderRadius: 13,
                      background: 'var(--bg-card-subtle)',
                      border: '1px solid var(--border)',
                      display: 'flex',
                      flexDirection: 'column',
                      justifyContent: 'space-between',
                      gap: 10
                    }}
                  >
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
                        <div>
                          <strong style={{ fontSize: 13.5 }}>{item.entry.name}</strong>
                          <div style={{ fontSize: 11.5, color: 'var(--text-dim)', marginTop: 2 }}>
                            {item.entry.vramHint} · {item.entry.license}
                          </div>
                        </div>
                        <span
                          className={`badge ${
                            item.installed ? 'badge-ok' : item.partial ? 'badge-info' : 'badge-warn'
                          }`}
                        >
                          {item.installed ? `已就绪 (${formatBytes(item.totalBytes)})` : item.partial ? '部分存在' : '未安装'}
                        </span>
                      </div>
                      <p style={{ fontSize: 12, color: 'var(--text-dim)', margin: '8px 0 0', lineHeight: 1.45 }}>
                        {item.entry.description}
                      </p>

                      {!item.installed && dl && dl.status !== 'completed' && dl.status !== 'cancelled' && (
                        <div style={{ marginTop: 8 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 11.5, color: 'var(--accent)' }}>
                            <span>
                              {dl.status === 'downloading'
                                ? `下载中 (${dl.fileIndex}/${dl.fileCount}) ${dl.currentFile || ''}`
                                : dl.status === 'extracting'
                                  ? '正在解压引擎包...'
                                  : dl.status === 'verifying'
                                    ? '正在校验...'
                                    : dl.status}
                            </span>
                            <span>
                              {dl.speedBytesPerSec > 0 ? `${formatBytes(dl.speedBytesPerSec)}/s` : ''}
                            </span>
                          </div>
                          <div className="progress-track">
                            <div className="progress-fill" style={{ width: `${pct}%` }} />
                          </div>
                          {dl.error && <div style={{ color: 'var(--err)', fontSize: 11.5 }}>{dl.error}</div>}
                        </div>
                      )}

                      {isGuideOpen && (
                        <div className="guide-box">
                          <div style={{ fontWeight: 700, marginBottom: 6, color: 'var(--accent)' }}>
                            手动下载指路（放好文件后点右上角「重新扫描本地目录」即可识别）
                          </div>
                          {item.files.map((f) => (
                            <div key={f.id} className="guide-file">
                              <div>
                                <strong>{f.filename}</strong>{' '}
                                <span className={`badge ${f.installed ? 'badge-ok' : 'badge-warn'}`}>
                                  {f.installed ? '已到位' : '缺失'}
                                </span>
                              </div>
                              <div style={{ marginTop: 4 }}>
                                存放目录：<span className="mono">{f.targetDir}</span>{' '}
                                <button type="button" className="btn btn-sm" style={{ padding: '2px 6px' }} onClick={() => copyText(f.targetDir)}>
                                  复制路径
                                </button>
                              </div>
                              <div style={{ marginTop: 4, display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                                <a href={f.guideUrl} target="_blank" rel="noreferrer">
                                  打开官方下载页 ↗
                                </a>
                                <a href={f.url} target="_blank" rel="noreferrer">
                                  官方直链下载 ↗
                                </a>
                                <button type="button" className="btn btn-sm" style={{ padding: '2px 6px' }} onClick={() => copyText(f.url)}>
                                  复制直链
                                </button>
                              </div>
                              {f.note && <div style={{ color: 'var(--text-dim)', marginTop: 4 }}>提示：{f.note}</div>}
                              {f.error && <div style={{ color: 'var(--err)', marginTop: 4 }}>{f.error}</div>}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      {!item.installed && !activeDl && (
                        <button
                          type="button"
                          className="btn btn-sm btn-primary"
                          onClick={async () => {
                            try {
                              await api.startDownload(item.entry.id)
                              onToast(`已加入下载队列：${item.entry.name}`)
                            } catch (e) {
                              onToast(e instanceof Error ? e.message : String(e))
                            }
                          }}
                        >
                          {dl?.status === 'paused' ? '继续下载' : '一键下载'}
                        </button>
                      )}
                      {activeDl && (
                        <>
                          <button type="button" className="btn btn-sm" onClick={() => api.pauseDownload(item.entry.id)}>
                            暂停
                          </button>
                          <button type="button" className="btn btn-sm btn-danger" onClick={() => api.cancelDownload(item.entry.id)}>
                            取消
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setGuideOpen((prev) => ({ ...prev, [item.entry.id]: !prev[item.entry.id] }))}
                      >
                        {isGuideOpen ? '收起指路' : '手动下载指路'}
                      </button>
                      {item.installed && (
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={async () => {
                            if (!window.confirm(`确认永久删除「${item.entry.name}」的本地文件？此操作不会经过回收站。`)) return
                            try {
                              await api.deleteAsset(item.entry.id)
                              await onRefresh()
                              onToast(`已删除：${item.entry.name}`)
                            } catch (e) {
                              onToast(e instanceof Error ? e.message : String(e))
                            }
                          }}
                        >
                          删除
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}
