import fs from 'node:fs'
import { CONTROL_LORAS } from '../rules/catalog.js'
import { isMossEditLora, MOSS_EDIT_LORA, mossEditFile, withMossEdit } from '../rules/media-modes.js'
import { assertDataFile, assertModelFile, ValidationError, type GenerationRequest } from '../rules/validator.js'
import { scanLocalModels } from './assets.js'

export function resolveLoras(request: GenerationRequest): GenerationRequest {
  let loras = request.loras ?? []
  if (request.mode === 'moss-ref-edit') {
    const files = scanLocalModels('moss').loras
    const file = mossEditFile(files)
    if (!file) {
      const why = files.some((f) => isMossEditLora(f.filename)) ? '适配器重名或文件为空' : '缺少编辑适配器'
      throw new ValidationError('MOSS 参考编辑' + why + '。请在「引擎与模型」安装或核对 moss/loras/' + MOSS_EDIT_LORA)
    }
    loras = withMossEdit(loras, file)
  }
  if (request.mode === 'krea2-ref' && request.controlType) {
    const { file, strength } = CONTROL_LORAS[request.controlType]
    const selected = loras.find((l) => l.file === file)
    if (selected && selected.strength <= 0) throw new ValidationError('控制图所需的 LoRA 强度须大于 0：' + file)
    loras = [selected ?? { file, strength }, ...loras.filter((l) => l.file !== file)]
  }
  const seen = new Set<string>()
  for (const { file } of loras) {
    const full = assertModelFile(request.engine, 'loras', file)
    if (!fs.statSync(full).size) throw new ValidationError('LoRA 文件为空：' + file)
    const key = process.platform === 'win32' ? full.toLowerCase() : full
    if (seen.has(key)) throw new ValidationError('重复指定了同一个 LoRA，请合并强度：' + file)
    seen.add(key)
  }
  return loras.length ? { ...request, loras } : request
}

export function prepareInputs(request: GenerationRequest): GenerationRequest {
  request.refPaths?.forEach((file, i) => {
    const label = '参考图 ' + (i + 1) + '（' + (request.refRoles?.[i] || '通用') + '）'
    if (!fs.statSync(assertDataFile(file, label)).size) throw new ValidationError(label + ' 文件为空。')
  })
  return resolveLoras(request)
}
