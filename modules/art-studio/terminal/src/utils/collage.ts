import { artworkLabel } from '../../../rules/media-modes'
import type { ArtworkVersion } from '../types'

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error(`加载图片失败：${url}`))
    img.src = url
  })
}

/**
 * Exports 2-4 gallery images as a crisp side-by-side or 2x2 comparison PNG with parameter labels.
 */
export async function exportComparisonCollage(items: ArtworkVersion[]): Promise<void> {
  const imagesOnly = items.filter((i) => i.mediaType === 'image').slice(0, 4)
  if (imagesOnly.length < 2) {
    throw new Error('请至少勾选 2 张图片进行对比拼图导出（最多 4 张）。')
  }

  const loaded = await Promise.all(
    imagesOnly.map(async (item) => ({
      item,
      img: await loadImage(`/files/outputs/${item.relativePath}`)
    }))
  )

  const cols = imagesOnly.length <= 3 ? imagesOnly.length : 2
  const rows = Math.ceil(imagesOnly.length / cols)
  const cellW = 768
  const cellH = 960
  const footerH = 68
  const gap = 20
  const pad = 24

  const totalW = pad * 2 + cols * cellW + (cols - 1) * gap
  const totalH = pad * 2 + rows * (cellH + footerH) + (rows - 1) * gap

  const canvas = document.createElement('canvas')
  canvas.width = totalW
  canvas.height = totalH
  const ctx = canvas.getContext('2d')!

  ctx.fillStyle = '#0c101b'
  ctx.fillRect(0, 0, totalW, totalH)

  loaded.forEach(({ item, img }, idx) => {
    const col = idx % cols
    const row = Math.floor(idx / cols)
    const x = pad + col * (cellW + gap)
    const y = pad + row * (cellH + footerH + gap)

    // Card background
    ctx.fillStyle = '#141a2b'
    ctx.fillRect(x, y, cellW, cellH + footerH)

    // Letterbox-fit image inside cellW x cellH
    const scale = Math.min(cellW / img.naturalWidth, cellH / img.naturalHeight)
    const dw = img.naturalWidth * scale
    const dh = img.naturalHeight * scale
    const dx = x + (cellW - dw) / 2
    const dy = y + (cellH - dh) / 2
    ctx.drawImage(img, dx, dy, dw, dh)

    // Footer parameter bar
    ctx.fillStyle = '#192136'
    ctx.fillRect(x, y + cellH, cellW, footerH)
    ctx.fillStyle = '#f1f5ff'
    ctx.font = 'bold 22px "Segoe UI", "Microsoft YaHei UI", sans-serif'
    const label = `${artworkLabel(item, true)} · ${(item.durationMs / 1000).toFixed(1)}s`
    ctx.fillText(label, x + 18, y + cellH + 30)

    ctx.fillStyle = '#9aa7c7'
    ctx.font = '16px "Segoe UI", "Microsoft YaHei UI", sans-serif'
    const loras = Array.isArray((item.params as { loras?: Array<{ file: string; strength: number }> })?.loras)
      ? ((item.params as { loras?: Array<{ file: string; strength: number }> }).loras || [])
          .map((l) => `${l.file.split('/').pop()?.replace(/\.safetensors$/i, '')}:${l.strength}`)
          .join(', ')
      : ''
    const sub = `${img.naturalWidth}×${img.naturalHeight}${loras ? ` · LoRA: ${loras}` : ''}`
    ctx.fillText(sub.slice(0, 74), x + 18, y + cellH + 55)
  })

  const dataUrl = canvas.toDataURL('image/png')
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = `DSS-Art-Comparison-${imagesOnly.length}x-${Date.now()}.png`
  a.click()
}
