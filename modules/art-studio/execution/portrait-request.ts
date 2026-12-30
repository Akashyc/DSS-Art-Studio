import path from 'node:path'
import { INPUTS_ROOT } from '../config.js'
import { PORTRAIT_ASSETS } from '../rules/catalog.js'
import type { EngineRunContext, EngineRunResult } from './engines/types.js'
import { runPortrait } from './portrait.js'
import { CUTOUT_METHODS, type PortraitRequest } from '../rules/media-modes.js'
import { assertDataFile, assertInsideRoot, ValidationError, type GenerationRequest } from '../rules/validator.js'
import { assertPublicArtwork } from './albums.js'
import { getCharacter, planCharacter } from './characters.js'
import { mediaSource } from './engines/media.js'
import { getActiveOutputRoot, getArtworkVersion } from './versions.js'

function input(file: string | undefined, label: string) {
  if (typeof file !== 'string' || !file) throw new ValidationError(label + '缺失，请重新选择。')
  return assertInsideRoot(assertDataFile(file, label), INPUTS_ROOT, label)
}

function artwork(id: string, canvasPath?: string) {
  if (typeof id !== 'string' || !/^art-\d{14}-[0-9a-f]{6}$/.test(id)) {
    throw new ValidationError('原稿编号无效，请从作品库重新选择。')
  }
  assertPublicArtwork(id)
  const v = getArtworkVersion(id)
  if (!v || v.id !== id || v.mediaType !== 'image' || path.dirname(v.fullPath) !== path.join(getActiveOutputRoot(), id) ||
      (canvasPath !== undefined && v.fullPath !== canvasPath)) {
    throw new ValidationError('找不到对应的图片原稿，请核实作品版本。')
  }
  mediaSource(v.fullPath, id)
  return v
}

function portraitSource({ canvasPath, maskPath, sourceVersionId, maskBaseId }: GenerationRequest) {
  if (maskPath !== undefined) input(maskPath, '透明蒙版')
  const origin = sourceVersionId === undefined ? input(canvasPath, '立绘原稿') : artwork(sourceVersionId, canvasPath).fullPath
  if (!maskBaseId) return origin
  const base = artwork(maskBaseId)
  if (!maskPath || !base.portrait || base.params.canvasPath !== origin || base.sourceVersionId !== sourceVersionId) {
    throw new ValidationError('蒙版与立绘原稿不对应，请重新选择作品。')
  }
  // 复用上次处理过的 RGB，避免画笔外的发丝重新带上底色。
  return base.fullPath
}

export function portraitRequest(body: PortraitRequest): GenerationRequest {
  if (!body || !['generate', 'extract'].includes(body.operation)) throw new ValidationError('请选择原图去背或角色重绘。')
  const { operation, characterId, prompt, seed, canvasPath, maskPath, sourceVersionId, updatedAt, dryRun, method = 'auto' } = body
  if (!CUTOUT_METHODS.includes(method) || (dryRun !== undefined && typeof dryRun !== 'boolean')) {
    throw new ValidationError('请核对立绘去背方式和预检选项。')
  }
  const profile = characterId !== undefined ? getCharacter(characterId) : undefined
  if (updatedAt !== undefined && updatedAt !== profile?.updatedAt) throw new ValidationError('角色档案已更新，请重新选择。')
  if (operation === 'generate') {
    if (!profile || [canvasPath, maskPath, sourceVersionId].some(v => v !== undefined)) {
      throw new ValidationError('重绘只使用所选角色的全身参考，请核对档案。')
    }
    return { ...planCharacter(profile.id, prompt ?? ''), seed, dryRun, cutout: method }
  }
  if (seed !== undefined || prompt !== undefined ||
      [profile, canvasPath, sourceVersionId].filter(v => v !== undefined).length !== 1) {
    throw new ValidationError('原图去背只需指定一张原稿、一个作品版本或一个角色档案。')
  }
  if (profile && !profile.portraitPath) throw new ValidationError('请先从人设图裁出单人全身立绘。')
  const request: GenerationRequest = {
    engine: 'krea2', mode: 'krea2-cutout', prompt: (profile?.name || '原图') + ' · 透明立绘',
    canvasPath: profile?.portraitPath ?? canvasPath, sourceVersionId, maskPath, dryRun, cutout: method,
    characterId, characterName: profile?.name
  }
  if (maskPath !== undefined && sourceVersionId) {
    const base = artwork(sourceVersionId)
    if (!base.portrait) throw new ValidationError('请从透明立绘版本修正蒙版。')
    request.prompt = base.prompt
    request.maskBaseId = base.id
    request.characterId = base.params.characterId
    request.characterName = base.params.characterName
    request.sourceVersionId = base.sourceVersionId
    request.canvasPath = base.params.canvasPath
    portraitSource(request)
  } else request.canvasPath = portraitSource(request)
  return request
}

export async function runCutout({ request, outputDir, signal, onLog }: EngineRunContext): Promise<EngineRunResult> {
  const source = portraitSource(request)
  onLog('[立绘] 核对原稿和透明通道，使用本机 CPU 处理。')
  const info = await runPortrait(source, outputDir, request.cutout!, request.maskPath, signal, !!request.dryRun)
  const { width, height, method } = info
  const models = PORTRAIT_ASSETS.filter(e => method === 'dual' || e.id === 'portrait-' + method).map(e => e.files[0].filename)
  const commandPreview = '透明立绘 · ' + (method === 'original' ? '保留原透明通道' : method === 'mask' ? '修正蒙版' : models.join(' + '))
  onLog('[立绘] ' + commandPreview + ' · ' + width + ' × ' + height)
  return {
    outputPath: path.join(outputDir, 'output.png'), mediaType: 'image', imageSize: { width, height },
    dryRunOnly: request.dryRun, stdoutSummary: commandPreview, commandPreview, models, portrait: info
  }
}
