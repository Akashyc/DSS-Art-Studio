// 画布用透明度显示选区，PNG 用不透明灰度表示权重。撤销只保留这一通道。
export function readMask(data: Uint8ClampedArray, source: 'overlay' | 'png') {
  const values = new Uint8Array(data.length / 4)
  for (let i = 0, p = 0; i < values.length; i++, p += 4) {
    values[i] = source === 'overlay'
      ? data[p + 3]
      : Math.round((299 * data[p] + 587 * data[p + 1] + 114 * data[p + 2]) / 1000)
  }
  return values
}

export function writeMask(data: Uint8ClampedArray, values: Uint8Array, target: 'overlay' | 'png') {
  const png = target === 'png'
  for (let i = 0, p = 0; i < values.length; i++, p += 4) {
    data[p] = png ? values[i] : 0
    data[p + 1] = png ? values[i] : 200
    data[p + 2] = png ? values[i] : 255
    data[p + 3] = png ? 255 : values[i]
  }
}

export function rememberMask(history: Uint8Array[], values: Uint8Array) {
  const limit = Math.max(1, Math.min(20, Math.floor((64 * 1024 * 1024) / values.byteLength)))
  if (history.length >= limit) history.shift()
  history.push(values)
}
