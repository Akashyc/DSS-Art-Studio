import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, DERIVED_ROOT, INPUTS_ROOT } from '../config.js'
import { PORTRAIT_ASSETS, PORTRAIT_MODEL_DIR } from '../rules/catalog.js'
import { CUTOUT_METHODS, type CutoutMethod } from '../rules/media-modes.js'
import { assertInsideRoot } from '../rules/validator.js'
import { scanCatalog } from './assets.js'
import { mediaToolFiles, pngSize, runMediaTool } from './engines/media.js'
import { getActiveOutputRoot } from './versions.js'

export interface PortraitInfo {
  method: Exclude<CutoutMethod, 'auto'> | 'original' | 'mask'
  width: number
  height: number
  transparent: number
  partial: number
  opaque: number
}
type ToolResult = PortraitInfo | (Omit<PortraitInfo, 'method'> & { method: 'reference' })

function modelDirectory() {
  const dir = assertInsideRoot(PORTRAIT_MODEL_DIR, DATA_ROOT, '去背模型目录')
  for (const entry of PORTRAIT_ASSETS) {
    for (const file of entry.files) assertInsideRoot(path.join(dir, file.filename), DATA_ROOT, '去背模型')
  }
  return dir
}

export async function portraitStatus() {
  modelDirectory()
  const rows = await scanCatalog(PORTRAIT_ASSETS)
  const installed = (id: string) => rows.some(row => row.entry.id === id && row.installed)
  // NVFP4 单独安装时也有 Python，但只有 NumPy。
  const tools = mediaToolFiles('portrait.py')
  const runtime = !!tools && ['PIL', 'numpy', 'cv2', 'onnxruntime'].every(pkg =>
    fs.existsSync(path.resolve(path.dirname(tools.python), '../Lib/site-packages', pkg, '__init__.py')))
  return { runtime, anime: installed('portrait-anime'), matting: installed('portrait-matting') }
}

function modelArgs(method: CutoutMethod) {
  if (!CUTOUT_METHODS.includes(method)) throw new Error('请选择有效的立绘去背方式。')
  return ['--method', method, '--models', modelDirectory()]
}

function sourceFile(source: string, mask = false) {
  if (!path.isAbsolute(source) || /[:\0]/.test(source.slice(path.parse(source).root.length))) {
    throw new Error('请选择工坊内的立绘原稿或蒙版。')
  }
  const file = path.resolve(source)
  const rel = path.relative(DATA_ROOT, file)
  const outside = path.isAbsolute(rel) || rel.startsWith('..')
  const root = mask ? assertInsideRoot(INPUTS_ROOT, DATA_ROOT) : outside ? getActiveOutputRoot() : DATA_ROOT
  assertInsideRoot(file, root, mask ? '修正蒙版' : '立绘原稿')
  if (!(mask ? /\.png$/i : /\.(png|jpe?g|webp|bmp)$/i).test(file) ||
      !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) {
    throw new Error(mask ? '请选择有效的 PNG 修正蒙版。' : '请选择有效的立绘原稿。')
  }
  return file
}

function outputFolder(dir: string, temporary: boolean) {
  const root = temporary ? assertInsideRoot(DERIVED_ROOT, DATA_ROOT) : getActiveOutputRoot()
  const full = assertInsideRoot(dir, root, '立绘输出目录')
  if (path.dirname(full) !== root || (!temporary && !fs.statSync(full, { throwIfNoEntry: false })?.isDirectory())) {
    throw new Error('请使用工坊分配的立绘输出目录。')
  }
  return full
}

function verifyPng(file: string, dir: string, info: { width: number; height: number }) {
  assertInsideRoot(file, dir, '立绘输出')
  let size
  try {
    size = pngSize(file)
  } catch {
    throw new Error(`立绘工具未生成有效的 ${path.basename(file)}。`)
  }
  if (size.width !== info.width || size.height !== info.height) throw new Error('立绘工具输出的图片尺寸不符。')
}

async function invoke(args: string[], tempDir: string, signal: AbortSignal): Promise<ToolResult> {
  const line = await runMediaTool({ tempDir, signal }, args, 'portrait.py')
  signal.throwIfAborted()
  let result: ToolResult
  try {
    result = JSON.parse(line)
  } catch {
    throw new Error('立绘工具未返回有效的处理结果。')
  }
  const { method, width, height, transparent, partial, opaque } = result ?? {}
  const modelCheck = !args.includes('--input')
  const unknownAlpha = args.includes('--check') && matchesModel(method, 'auto') && !transparent && !partial && !opaque
  const validSize = modelCheck ? width === 0 && height === 0
    : width > 0 && height > 0 && width * height <= 8192 ** 2 && Math.max(width, height) <= 16384
  if (!validSize || ![width, height, transparent, partial, opaque].every(n => Number.isSafeInteger(n) && n >= 0) ||
      (!unknownAlpha && transparent + partial + opaque !== width * height)) {
    throw new Error('立绘工具返回的尺寸或透明度统计无效。')
  }
  return { method, width, height, transparent, partial, opaque }
}

function matchesModel(actual: string, requested: CutoutMethod) {
  return CUTOUT_METHODS.some(m => m !== 'auto' && m === actual) && (requested === 'auto' || requested === actual)
}

export async function requirePortraitModels(method: CutoutMethod, signal = new AbortController().signal): Promise<void> {
  signal.throwIfAborted()
  const dir = assertInsideRoot(DERIVED_ROOT, DATA_ROOT, '立绘暂存目录')
  const info = await invoke(['--check', ...modelArgs(method)], dir, signal)
  if (!matchesModel(info.method, method)) throw new Error('去背模型预检结果与所选方式不符。')
}

export async function preparePortraitReference(source: string, dest: string, signal: AbortSignal): Promise<void> {
  signal.throwIfAborted()
  const dir = outputFolder(path.dirname(dest), true)
  const output = assertInsideRoot(dest, dir, '立绘参考图')
  if (!/^[^:]+\.png$/i.test(path.basename(output))) throw new Error('立绘参考图需保存为 PNG。')
  const info = await invoke(['--reference', '--input', sourceFile(source), '--output', output], dir, signal)
  if (info.method !== 'reference' || info.width !== 832 || info.height !== 1248 || info.opaque !== 832 * 1248) {
    throw new Error('立绘工具返回的角色参考图无效。')
  }
  verifyPng(output, dir, info)
}

export async function runPortrait(
  source: string, outputDir: string, method: CutoutMethod, mask: string | undefined, signal: AbortSignal, check: boolean
): Promise<PortraitInfo> {
  signal.throwIfAborted()
  const dir = outputFolder(outputDir, check)
  const output = assertInsideRoot(path.join(dir, 'output.png'), dir, '透明立绘')
  const alpha = assertInsideRoot(path.join(dir, 'mask.png'), dir, '立绘蒙版')
  // 先让本机工具读取原图和修正蒙版，只有确实要推理时才校验并加载去背权重。
  const args = ['--input', sourceFile(source), '--output', output, '--mask-out', alpha, ...modelArgs(method)]
  if (mask !== undefined) args.push('--mask-in', sourceFile(mask, true))
  if (check) args.push('--check')
  const info = await invoke(args, dir, signal)
  if (info.method === 'reference' ||
      (mask !== undefined ? info.method !== 'mask' : info.method !== 'original' && !matchesModel(info.method, method))) {
    throw new Error('立绘工具返回的去背方式与任务不符。')
  }
  if (!check) {
    verifyPng(output, dir, info)
    verifyPng(alpha, dir, info)
  }
  return info
}
