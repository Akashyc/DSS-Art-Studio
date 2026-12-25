import { execFile } from 'node:child_process'
import os from 'node:os'
import { promisify } from 'node:util'
import { DATA_ROOT } from '../config.js'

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
  sampledAt: string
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
    const driveLetter = DATA_ROOT.slice(0, 1)
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-Command', `(Get-PSDrive -Name '${driveLetter}').Free`],
      { timeout: 3000, windowsHide: true }
    )
    const freeBytes = Number(stdout.trim())
    if (Number.isFinite(freeBytes) && freeBytes > 0) {
      diskFreeGiB = Number((freeBytes / 1024 ** 3).toFixed(1))
    }
  } catch {
    // ignore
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
    sampledAt: new Date().toISOString()
  }
}
