import assert from 'node:assert/strict'
import { it } from 'node:test'
import { readMask, rememberMask, writeMask } from '../modules/art-studio/terminal/src/components/maskPixels.js'

it('蒙版的全部 256 级羽化权重可在画布与不透明 PNG 间往返', () => {
  const values = Uint8Array.from({ length: 256 }, (_, index) => index)
  const rgba = new Uint8ClampedArray(4 * values.length)
  writeMask(rgba, values, 'png')
  for (const value of values) {
    assert.deepEqual([...rgba.slice(value * 4, value * 4 + 4)], [value, value, value, 255])
  }
  writeMask(rgba, readMask(rgba, 'png'), 'overlay')
  assert.deepEqual(readMask(rgba, 'overlay'), values)
})

it('清空和反选互不覆盖历史记录，撤销依次恢复先前的选区', () => {
  const history: Uint8Array[] = []
  const rgba = new Uint8ClampedArray([0, 200, 255, 0, 0, 200, 255, 191])
  rememberMask(history, readMask(rgba, 'overlay'))
  rgba[3] = 255
  rgba[7] = 64
  rememberMask(history, readMask(rgba, 'overlay'))
  rgba.fill(0)
  assert.equal(readMask(rgba, 'overlay').some(Boolean), false)
  assert.deepEqual(history.pop(), Uint8Array.of(255, 64))
  assert.deepEqual(history.pop(), Uint8Array.of(0, 191))
})
