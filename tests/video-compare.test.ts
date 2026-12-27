import assert from 'node:assert/strict'
import { it } from 'node:test'
import { comparisonTimeline } from '../modules/art-studio/terminal/src/components/VideoCompare.js'

it('按 A 实际帧率对齐，限定在共同可播范围，末帧不越界', () => {
  const a = { output: { width: 160, height: 96, frames: 48, fps: 24 }, params: { fps: 48 } }
  assert.deepEqual(comparisonTimeline(a, 2, 1.5), { fps: 24, rate: 24, last: 35 })
  assert.equal(comparisonTimeline(a, 2.001, 3)?.last, 47)
  assert.equal(comparisonTimeline(a, 2, Number.NaN), null)
})

it('缺少作品帧率时从帧数与时长恢复，仍未知时只按时间定位', () => {
  const a = { output: { width: 160, height: 96, frames: 72 }, params: {} }
  assert.equal(comparisonTimeline(a, 1.5, 2)?.fps, 48)
  assert.deepEqual(comparisonTimeline({ params: {} }, 1.5, 2), { fps: null, rate: 100, last: 149 })
})
