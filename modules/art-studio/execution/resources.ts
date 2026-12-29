import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { promisify } from 'node:util'
import { DATA_ROOT, DERIVED_ROOT } from '../config.js'
import type { HardwareProfile } from '../rules/hardware.js'
import { h3FrameCount, kreaIdentityEdit } from '../rules/media-modes.js'
import type { GenerationRequest } from '../rules/validator.js'

const execFileAsync = promisify(execFile)

export interface SystemResources {
  cpuCores: number
  ramTotalGiB: number
  ramUsedGiB: number
  ramFreeGiB: number
  gpuAvailable: boolean
  gpuName: string
  vramTotalMiB: number
  vramUsedMiB: number
  vramFreeMiB: number
  gpuUtilPercent: number
  diskFreeGiB: number | null
  commitFreeGiB: number | null
  sampledAt: string
}

export function checkResources(res: SystemResources, profile: HardwareProfile, request: GenerationRequest, warm: boolean) {
  const cpu = request.mode === 'krea2-control' || request.mode === 'tela-interpolate' || request.mode === 'tela-dub'
  const video = request.mode === 'tela-video' || request.mode === 'tela-video-edit'
  const pixels = (request.width ?? profile.tela.defaultVideoWidth) * (request.height ?? profile.tela.defaultVideoHeight)
  // 分镜依次生成，按最长一段估算画面内存，按整片预留暂存空间。
  const frames = request.shots?.map(shot => h3FrameCount(shot.frames)) ?? [h3FrameCount(request.frames ?? profile.tela.defaultVideoFrames)]
  const perFrame = video ? 8 * pixels / 1024 ** 3 : 0
  // 独立推理进程无法复用常驻显存。按本机 1024² 的峰值预留专用显存和系统提交量。
  const budget = kreaIdentityEdit(request) ? { vram: 5500, commit: 20 }
    : request.accelerate8Gb ? (request.engine === 'krea2' ? { vram: 4800, commit: 9 } : { vram: 3328, commit: 8 })
    : undefined
  const vram = budget?.vram ?? profile.minFreeVramMiB
  const commit = budget?.commit ?? ((cpu || warm ? 0.25 : vram / 1024) + perFrame * Math.max(...frames))
  const disk = profile.minFreeDiskGiB + perFrame * frames.reduce((sum, n) => sum + n, 0)
  const issues: string[] = []
  const unknown: string[] = []
  if (res.diskFreeGiB === null) unknown.push('暂存磁盘')
  else if (res.diskFreeGiB < disk) issues.push(`暂存磁盘剩余 ${res.diskFreeGiB} GiB，建议至少 ${disk.toFixed(1)} GiB`)
  if (res.commitFreeGiB === null) unknown.push('系统可提交内存')
  else if (res.commitFreeGiB < commit) issues.push(`系统可提交内存剩余 ${res.commitFreeGiB} GiB，建议至少 ${commit.toFixed(1)} GiB`)
  if (!cpu && (!warm || budget)) {
    if (!res.gpuAvailable) unknown.push('显存')
    else if (res.vramFreeMiB < vram) {
      issues.push(`空闲显存 ${res.vramFreeMiB} MiB，建议至少 ${vram} MiB`)
    }
  }
  if (issues.length) throw new Error(issues.join('，') + '。请等待资源释放后重试' +
    (request.accelerate8Gb && request.engine === 'moss' ? '，也可取消 8 GB 加速，按常规档重新预检。' : video ? '，或缩短片段重新提交。' : '。'))
  return unknown.length ? '未能读取' + unknown.join('、') + '，请核实剩余资源。' : ''
}

export async function sampleSystemResources(): Promise<SystemResources> {
  const ramTotalBytes = os.totalmem()
  const ramFreeBytes = os.freemem()
  const ramUsedBytes = ramTotalBytes - ramFreeBytes

  let gpuAvailable = false
  let gpuName = '未检测到 NVIDIA GPU'
  let vramTotalMiB = 0
  let vramUsedMiB = 0
  let vramFreeMiB = 0
  let gpuUtilPercent = 0

  try {
    const { stdout } = await execFileAsync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu', '--format=csv,noheader,nounits'],
      { timeout: 3000, windowsHide: true }
    )
    const line = stdout.trim().split(/\r?\n/)[0]
    if (line) {
      const [name, total, used, free, util] = line.split(',').map((s) => s.trim())
      gpuAvailable = true
      gpuName = name || gpuName
      vramTotalMiB = Number(total) || 0
      vramUsedMiB = Number(used) || 0
      vramFreeMiB = Number(free) || 0
      gpuUtilPercent = Number(util) || 0
    }
  } catch {
    // nvidia-smi unavailable
  }

  let diskFreeGiB: number | null = null
  try {
    const disk = fs.statfsSync(fs.existsSync(DERIVED_ROOT) ? DERIVED_ROOT : DATA_ROOT)
    diskFreeGiB = Math.floor(disk.bavail * disk.bsize / 1024 ** 3 * 100) / 100
  } catch {
    // A missing or inaccessible volume is reported as unknown.
  }
  let commitFreeGiB: number | null = null
  if (process.platform === 'win32') try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', '$m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction Stop; if ($m.CommitLimit) { [double]$m.CommitLimit - [double]$m.CommittedBytes }'],
      { timeout: 3000, windowsHide: true }
    )
    if (/^\d+$/.test(stdout.trim())) commitFreeGiB = Math.floor(Number(stdout) / 1024 ** 3 * 100) / 100
  } catch {
    // Physical RAM alone does not tell us the available commit.
  }

  return {
    cpuCores: os.cpus().length,
    ramTotalGiB: Number((ramTotalBytes / 1024 ** 3).toFixed(1)),
    ramUsedGiB: Number((ramUsedBytes / 1024 ** 3).toFixed(1)),
    ramFreeGiB: Number((ramFreeBytes / 1024 ** 3).toFixed(1)),
    gpuAvailable,
    gpuName,
    vramTotalMiB,
    vramUsedMiB,
    vramFreeMiB,
    gpuUtilPercent,
    diskFreeGiB,
    commitFreeGiB,
    sampledAt: new Date().toISOString()
  }
}
