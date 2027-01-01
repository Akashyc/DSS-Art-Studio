import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import { promisify } from 'node:util'
import { DATA_ROOT, DERIVED_ROOT } from '../config.js'
import { getHardwareProfile, HARDWARE_PROFILES, type HardwareProfile } from '../rules/hardware.js'
import { accelerationIssue, h3FrameCount, KREA_NVFP4, kreaIdentityEdit } from '../rules/media-modes.js'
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

export interface MemoryDecision {
  requestedVramGb: number
  effectiveVramGb: number
  ramTierGb: number | null
  ramGb: number
  ramTotalGiB: number
  ramFreeGiB: number
  accelerate8Gb: boolean
  reason: string
  vramFreeMiB: number | null
  commitFreeGiB: number | null
  diskFreeGiB: number | null
  sampledAt: string
}

// 按 1024 方图三轮实测峰值留余量。Krea2 常规冷启动比加速档占用更多，显存不足时不可盲退。
const coldMemory = {
  krea2: { regular: { vram: 5632, commit: 20 }, fast: { vram: 4800, commit: 9 } },
  moss: { regular: { vram: 2048, commit: 3 }, fast: { vram: 3328, commit: 8 } }
}

// 档位决定默认画幅和可选参数，内存策略只影响执行预算、分块和卸载。
export function withMemoryTier(profile: HardwareProfile, tier: HardwareProfile): HardwareProfile {
  if (tier.vramGb >= profile.vramGb) return profile
  const { vramGb, gpuBudgetGb, minFreeVramMiB } = tier
  const { offloadToCpu, clipOnCpu, vaeTiling } = tier.krea2
  return {
    ...profile, vramGb, gpuBudgetGb, minFreeVramMiB,
    krea2: { ...profile.krea2, offloadToCpu, clipOnCpu, vaeTiling },
    moss: { ...profile.moss, layerStreaming: tier.moss.layerStreaming },
    tela: { ...profile.tela, useDiskOffload: tier.tela.useDiskOffload }
  }
}

export function planMemory(res: SystemResources, profile: HardwareProfile, request: GenerationRequest,
  warm: boolean, preferResident = false): { request: GenerationRequest; profile: HardwareProfile; warning: string; decision?: MemoryDecision } {
  if (!request.autoMemory) return { request, profile, warning: checkResources(res, profile, request, warm) }
  if (request.accelerate8Gb) throw new Error('动态显存与手动 8 GB 加速不能同时启用。')

  const { ramTotalGiB, ramFreeGiB, commitFreeGiB, diskFreeGiB, sampledAt } = res
  const vramFreeMiB = res.gpuAvailable ? res.vramFreeMiB : null
  const requestedVramGb = getHardwareProfile(profile.id, profile.ramTierGb).vramGb
  const issue = accelerationIssue(request, requestedVramGb)
  let budget = !warm && !issue && request.engine !== 'tela' ? coldMemory[request.engine] : undefined
  let accelerate8Gb = false
  let reason: string
  if (request.diffusionFile?.toLowerCase() === KREA_NVFP4) reason = '保留已选 NVFP4 量化搭配，按 4.5 GiB 预算运行。'
  else if (warm) reason = `复用已加载的常驻模型，沿用 ${profile.vramGb} GB 策略。`
  else if (requestedVramGb > 8) {
    if (!request.dryRun) {
      const tier = HARDWARE_PROFILES.filter(p => p.vramGb <= requestedVramGb &&
        p.minFreeVramMiB <= (vramFreeMiB ?? 0) && p.gpuBudgetGb <= (commitFreeGiB ?? 0)).at(-1)
      profile = withMemoryTier(profile, tier ?? HARDWARE_PROFILES[0])
      if (profile.vramGb === 8 && request.engine !== 'tela') budget = coldMemory[request.engine]
    }
    reason = request.dryRun ? `预览 ${requestedVramGb} GB 档，生成前重新检查资源。`
      : profile.vramGb === requestedVramGb ? `资源充足，使用 ${profile.vramGb} GB 策略。`
      : `根据空闲显存和可提交内存，从 ${requestedVramGb} GB 改用 ${profile.vramGb} GB 内存策略，保留模型和画幅。`
  } else if (!budget) reason = '保留常规档。' + issue
  else if (vramFreeMiB === null || commitFreeGiB === null || diskFreeGiB === null) {
    reason = '资源读数不全，保留常规档。'
  } else if (preferResident && vramFreeMiB >= budget.regular.vram && commitFreeGiB >= budget.regular.commit) {
    reason = '已开启常驻，资源足以加载常规档。'
  } else if (request.engine === 'moss' && (vramFreeMiB < budget.fast.vram || commitFreeGiB < budget.fast.commit)) {
    reason = '平衡档需要更多显存或系统内存，选用 MOSS 最低显存档。'
  } else {
    accelerate8Gb = true
    reason = request.engine === 'krea2' ? '采用 Krea2 分段计算，减少冷启动内存占用。' : '资源充足，选用 MOSS 平衡档。'
  }

  // 自动选择仅对本次执行生效。保留队列原请求供重试，作品以实际所用档位复现。
  const applied = { ...request, accelerate8Gb }
  if (profile.vramGb < requestedVramGb) applied.memoryTierGb = profile.vramGb
  delete applied.autoMemory
  const warning = checkResources(res, profile, applied, warm, budget?.regular)
  return { request: applied, profile, warning, decision: {
    requestedVramGb, effectiveVramGb: profile.vramGb, ramTierGb: profile.ramTierGb, ramGb: profile.ramGb,
    ramTotalGiB, ramFreeGiB, accelerate8Gb, reason, vramFreeMiB, commitFreeGiB, diskFreeGiB, sampledAt
  } }
}

export function checkResources(res: SystemResources, profile: HardwareProfile, request: GenerationRequest, warm: boolean,
  autoReserve?: { vram: number; commit: number }) {
  const cpu = request.mode === 'krea2-sheet' || request.mode === 'krea2-cutout' || request.mode === 'krea2-control' || request.mode === 'tela-interpolate' || request.mode === 'tela-dub'
  const selected = getHardwareProfile(profile.id, profile.ramTierGb)
  // 手选档或从不同硬件恢复的自动档必须核对物理总量，页面文件增加的提交额度不能补足内存档位。
  const pinnedRam = profile.ramTierGb != null || profile.ramGb !== selected.ramGb
  if (pinnedRam && (!Number.isFinite(res.ramTotalGiB) || Math.round(res.ramTotalGiB) < profile.ramGb)) {
    if (request.dryRun) return '仅预览所选档位，实际生成前会检查本机物理内存和显存。'
    const detected = Number.isFinite(res.ramTotalGiB) && res.ramTotalGiB > 0
      ? `本机物理内存共 ${res.ramTotalGiB} GiB` : '未能读取本机物理内存总量'
    throw new Error(`${detected}，无法使用 ${profile.ramGb} GB 内存档。请在「引擎与模型」选择自动识别或较低内存档后重新提交。`)
  }
  if (!cpu && selected.vramGb > 8) {
    if (request.dryRun) return '仅预览所选档位，实际生成前会检查本机显存。'
    if (!res.gpuAvailable || !Number.isFinite(res.vramTotalMiB) || res.vramTotalMiB <= 0) {
      throw new Error('未能读取显卡总显存，请检查 NVIDIA 驱动，或在「引擎与模型」改用 8 GB 档。')
    }
    // 驱动会预留部分显存。只按一张卡的物理总量判断，不能用当前空闲量或共享内存代替。
    const total = res.vramTotalMiB + 512
    if (total < selected.vramGb * 1024) {
      const supported = HARDWARE_PROFILES.filter(p => p.vramGb * 1024 <= total).at(-1)
      const tip = supported ? `请在「引擎与模型」改用 ${supported.vramGb} GB 档。` : '请使用至少 8 GB 显存的显卡。'
      throw new Error(`本机总显存 ${res.vramTotalMiB} MiB，无法使用 ${selected.vramGb} GB 档。${tip}`)
    }
  }
  const video = request.mode === 'tela-video' || request.mode === 'tela-video-edit'
  const pixels = (request.width ?? profile.tela.defaultVideoWidth) * (request.height ?? profile.tela.defaultVideoHeight)
  // 分镜依次生成，按最长一段估算画面内存，按整片预留暂存空间。
  const frames = request.shots?.map(shot => h3FrameCount(shot.frames)) ?? [h3FrameCount(request.frames ?? profile.tela.defaultVideoFrames)]
  const perFrame = video ? 8 * pixels / 1024 ** 3 : 0
  // 独立推理进程无法复用常驻显存。按本机 1024² 的峰值预留专用显存和系统提交量。
  const budget = kreaIdentityEdit(request) ? { vram: Math.max(5500, profile.minFreeVramMiB), commit: 20 }
    : request.diffusionFile?.toLowerCase() === KREA_NVFP4 ? { vram: 4900, commit: 10 }
    : request.accelerate8Gb ? (request.engine === 'krea2' ? coldMemory.krea2.fast : coldMemory.moss.fast)
    : request.memoryTierGb === 8 && request.engine !== 'tela' && !warm ? coldMemory[request.engine].regular
    : autoReserve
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
    (request.accelerate8Gb && request.engine === 'moss' && !autoReserve ? '，也可取消 8 GB 加速，按常规档重新预检。' : video ? '，或缩短片段重新提交。' : '。'))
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
