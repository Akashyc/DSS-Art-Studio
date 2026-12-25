import type { HardwareProfile } from '../../rules/hardware.js'
import type { GenerationRequest } from '../../rules/validator.js'

export interface EngineRunContext {
  taskId: string
  request: GenerationRequest
  profile: HardwareProfile
  outputDir: string
  tempDir: string
  signal: AbortSignal
  onLog: (line: string) => void
}

export interface EngineRunResult {
  outputPath: string
  /** 批量出图（batchCount > 1）时除主图外的其余成品路径 */
  extraOutputPaths?: string[]
  mediaType: 'image' | 'video'
  commandPreview: string
  dryRunOnly?: boolean
  stdoutSummary?: string
}

export interface EngineDoctorResult {
  engine: string
  ok: boolean
  binaryPath: string
  summary: string
  details: string
}

export interface EngineAdapter {
  doctor(): Promise<EngineDoctorResult>
  run(ctx: EngineRunContext): Promise<EngineRunResult>
}
