import React, { useState } from 'react'

import { TerminalButton } from '../nexus'
import type { AssetInventoryResponse, HardwareProfile } from '../types'
import { quickDrawing, quickPreset } from '../utils/quickDrawing'
import { DrawingOptions, drawingOptionError, type ReviewMode } from './DrawingOptions'

interface Props {
  inventory: AssetInventoryResponse | null
  hardware: HardwareProfile | null
  submitting: boolean
  onSubmit: (params: Record<string, unknown>) => void
  onGoAssets: (assetId: string) => void
}

export function QuickDraw({ inventory, hardware, submitting, onSubmit, onGoAssets }: Props) {
  const [prompt, setPrompt] = useState('')
  const [dynamic, setDynamic] = useState(false)
  const [aiReview, setReview] = useState<ReviewMode>('')
  const [candidates, setCandidates] = useState(1)
  const preset = inventory && quickPreset(inventory.presets)
  const request = preset?.ready && hardware ? quickDrawing(preset, hardware, prompt) : null
  const autoMemory = dynamic && request?.engine !== 'tela'
  const count = aiReview ? candidates : 1
  const error = drawingOptionError(inventory, autoMemory, aiReview)
  const hasTag = /<lora:/i.test(prompt)
  const missing = preset?.missingAssetIds.map((id) => inventory?.catalog.find((c) => c.entry.id === id)?.entry.name ?? id)
  return (
    <form
      className="card quick-draw"
      onSubmit={(event) => {
        event.preventDefault()
        if (request?.prompt && !submitting && !hasTag && !error) {
          onSubmit({ ...request, batchCount: count, aiReview: aiReview || undefined, autoMemory: autoMemory || undefined })
        }
      }}
    >
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <label htmlFor="quick-prompt">想画什么？</label>
          </h2>
          <p className="card-sub">用一句话描述画面，工坊自动搭配本机模型。手动创作的草稿和参考图会单独保留。</p>
        </div>
      </div>
      <textarea
        id="quick-prompt"
        className="textarea"
        rows={6}
        value={prompt}
        placeholder="例如，雨夜的旧书店里，一只橘猫趴在窗边，暖黄的台灯照亮翻开的书，水彩插画。"
        onChange={(e) => setPrompt(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            if (!e.repeat) e.currentTarget.form?.requestSubmit()
          }
        }}
      />
      {hasTag && (
        <p className="card-sub" role="alert">
          请去掉 LoRA 标签。需要附加权重时，请在手动创作中选择。
        </p>
      )}
      {request && (
        <DrawingOptions
          autoMemory={autoMemory}
          onMemory={request.engine !== 'tela' ? setDynamic : undefined}
          aiReview={aiReview}
          onReview={setReview}
          count={count}
          onCount={setCandidates}
          error={error}
        />
      )}
      <div className="actions-bar" aria-live="polite">
        {!inventory || !hardware ? (
          <span className="card-sub">正在检查本机模型…</span>
        ) : request ? (
          <>
            <div>
              <span className="badge" data-tone="success">
                本机就绪
              </span>
              <span className="card-sub">
                　{preset?.name} · {request.steps} 步 · {request.width} × {request.height}
              </span>
              <p className="card-sub">完成后自动存入作品库，可随时复现配方。</p>
            </div>
            <TerminalButton small primary type="submit" disabled={!request.prompt || submitting || hasTag || !!error}>
              {submitting ? '正在提交…' : aiReview ? `生成 ${count} 张并审图` : '生成一张'}
            </TerminalButton>
          </>
        ) : (
          <>
            <p className="card-sub">{preset ? `${preset.name} 还缺 ${missing?.join('、')}。` : '未找到可用的绘画搭配。'}安装后重新扫描即可继续。</p>
            <TerminalButton small onClick={() => onGoAssets(preset?.missingAssetIds[0] || '')}>
              前往引擎与模型
            </TerminalButton>
          </>
        )}
      </div>
    </form>
  )
}
