import React, { useEffect, useState } from 'react'
import { api } from '../api'

interface McpConfigData {
  serviceUrl: string
  entryPath: string
  genericJson: Record<string, unknown>
  codexCmd: string
  tools: Array<{ name: string; desc: string }>
}

export const AgentMcpPanel: React.FC<{ onToast: (msg: string) => void }> = ({ onToast }) => {
  const [config, setConfig] = useState<McpConfigData | null>(null)
  const [error, setError] = useState<string>('')
  const [format, setFormat] = useState<'generic' | 'codex'>('generic')

  const load = () => {
    setError('')
    api
      .getMcpConfig()
      .then((data) => {
        if (!data || !Array.isArray(data.tools)) {
          setError('检测到当前运行的是旧版后台服务（未加载最新 MCP 接口），请关闭并重新双击 start.cmd 后刷新页面。')
          return
        }
        setConfig(data)
      })
      .catch((e) => {
        setError(e instanceof Error ? e.message : '无法读取 MCP 配置，请重启 start.cmd 后重试。')
      })
  }

  useEffect(() => {
    load()
  }, [])

  if (error) {
    return (
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Agent 连接 · MCP 暂未就绪</h2>
            <p className="card-sub">{error}</p>
          </div>
          <button type="button" className="btn btn-sm btn-primary" onClick={load}>
            重新检测
          </button>
        </div>
      </div>
    )
  }

  if (!config) {
    return <div className="card">正在加载 MCP 连接配置...</div>
  }

  const textToCopy =
    format === 'generic' ? JSON.stringify(config.genericJson || {}, null, 2) : config.codexCmd || ''

  const copy = async () => {
    await navigator.clipboard.writeText(textToCopy)
    onToast(format === 'generic' ? '已复制通用 MCP JSON 配置！' : '已复制 Codex CLI 启动命令！')
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">Agent 连接 · MCP (Model Context Protocol)</h2>
            <p className="card-sub">
              让 DeepSeek Harness、Codex、Antigravity 或 Cursor 等宿主直接调用本机艺术工坊（共用同一单卡队列与模型隔离规则）。
            </p>
          </div>
          <span className="badge badge-ok">本机服务在线 · {config.serviceUrl}</span>
        </div>

        <div className="field">
          <div className="field-label">
            <span>选择宿主配置格式</span>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <div className="seg-control">
                <button
                  type="button"
                  className={`seg-btn ${format === 'generic' ? 'active' : ''}`}
                  onClick={() => setFormat('generic')}
                >
                  通用 MCP JSON
                </button>
                <button
                  type="button"
                  className={`seg-btn ${format === 'codex' ? 'active' : ''}`}
                  onClick={() => setFormat('codex')}
                >
                  Codex CLI 单次命令
                </button>
              </div>
              <button type="button" className="btn btn-sm btn-primary" onClick={copy}>
                一键复制配置
              </button>
            </div>
          </div>
          <pre className="log-box" style={{ maxHeight: 260, fontSize: 12 }}>
            {textToCopy}
          </pre>
          <p className="card-sub" style={{ marginTop: 8 }}>
            桥接入口：<span className="mono">{config.entryPath}</span>（请保持艺术工坊本机服务运行）。
          </p>
        </div>
      </div>

      <div className="card">
        <div className="card-header">
          <div>
            <h3 className="card-title">已开放给 Agent 的 MCP 工具清单</h3>
            <p className="card-sub">界面与 Agent 走同一套参数校验、模型目录隔离和单卡串行队列。</p>
          </div>
        </div>
        <div className="asset-grid">
          {(config.tools || []).map((t) => (
            <div
              key={t.name}
              style={{
                padding: 14,
                borderRadius: 12,
                background: 'var(--bg-card-subtle)',
                border: '1px solid var(--border)'
              }}
            >
              <div className="mono" style={{ fontWeight: 700, color: 'var(--accent)', marginBottom: 4 }}>
                {t.name}
              </div>
              <div style={{ fontSize: 12.5, color: 'var(--text-dim)', lineHeight: 1.45 }}>{t.desc}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
