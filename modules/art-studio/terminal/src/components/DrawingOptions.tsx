import React from 'react'

import { ModuleSwitch, ModuleSelect } from '../nexus'
import type { ArtworkVersion, AssetInventoryResponse } from '../types'

export type ReviewMode = '' | 'select' | 'repair'

export function drawingOptionError(inventory: AssetInventoryResponse | null, autoMemory: boolean, aiReview: ReviewMode) {
  if ((autoMemory && !inventory?.drawingFeatures?.autoMemory) || (aiReview && !inventory?.drawingFeatures?.aiReview)) {
    return '当前服务尚未加载所选功能，请重启工坊服务后刷新页面。'
  }
  if (aiReview && !inventory?.review?.ready) {
    const missing = inventory?.review?.missing.join('、')
    return `本地审图组件未就绪${missing ? `，缺少 ${missing}` : ''}。请在工坊目录运行 scripts/install-review.ps1 后重新扫描。`
  }
  if (aiReview === 'repair' && !inventory?.presets.some((p) => p.engine === 'moss' && p.ready)) {
    return '修复需要当前档位的 MOSS SFT 搭配。可先选择「审图并推荐」，或前往「引擎与模型」补齐。'
  }
  return ''
}

interface DrawingOptionsProps {
  autoMemory: boolean
  onMemory?: (value: boolean) => void
  aiReview: ReviewMode
  onReview?: (value: ReviewMode) => void
  count: number
  onCount?: (value: number) => void
  error: string
}

export function DrawingOptions({ autoMemory, onMemory, aiReview, onReview, count, onCount, error }: DrawingOptionsProps) {
  if (!onMemory && !onReview) return null
  return (
    <div className="drawing-options">
      <div className="drawing-options-row">
        {onMemory && (
          <label>
            <ModuleSwitch checked={autoMemory} onChange={(e) => onMemory(e.target.checked)} />
            动态显存
          </label>
        )}
        {onReview && (
          <label>
            AI 审图
            <ModuleSelect aria-label="AI 审图" value={aiReview} onValueChange={(value) => onReview(value as ReviewMode)}>
              <option value="">关闭</option>
              <option value="select">审图并推荐</option>
              <option value="repair">推荐并按需修复</option>
            </ModuleSelect>
          </label>
        )}
        {aiReview && onCount && (
          <label>
            候选张数
            <ModuleSelect aria-label="候选张数" value={count} onValueChange={(value) => onCount(Number(value))}>
              {[1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                <option key={n} value={n}>
                  {n} 张
                </option>
              ))}
            </ModuleSelect>
          </label>
        )}
      </div>
      {autoMemory && <p className="card-sub">生成前按可用资源选择显存策略，优先复用常驻模型，保留所选模型和画幅。Krea2 切换策略可能影响构图。</p>}
      {aiReview && (
        <p className="card-sub">
          {count === 1 ? '本机评估这张图。' : `本机从 ${count} 张中推荐一张，保留全部候选。`}
          {aiReview === 'repair' && '发现问题时由 MOSS 另存一次修复版并复审。重影修复会大幅重绘，角色和细节可能变化。'}
        </p>
      )}
      {error && (
        <p className="card-sub" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function ReviewSummary({ review, expanded }: { review: NonNullable<ArtworkVersion['review']>; expanded?: boolean }) {
  return (
    <details className="review-summary" open={expanded}>
      <summary>
        <span className="badge" data-tone={review.selected ? 'success' : 'info'}>
          {review.selected ? 'AI 推荐' : 'AI 审图'} · {review.score} 分
        </span>
        {review.repairedFrom ? '修复版' : `原稿 ${review.index}/${review.count}`}
      </summary>
      <p>{review.reason}</p>
      {review.repair && <p>修复建议 · {review.repair}</p>}
      {review.repairedFrom && <p>原稿 · {review.repairedFrom}</p>}
      <small>{review.model}</small>
    </details>
  )
}
