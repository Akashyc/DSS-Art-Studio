import path from 'node:path'
import { INPUTS_ROOT } from '../config.js'
import type { portraitStatus } from '../execution/portrait.js'
import { getActiveOutputRoot } from '../execution/versions.js'
import { CUTOUT_METHODS, type PortraitRequest } from '../rules/media-modes.js'
import { assertDataFile, assertInsideRoot } from '../rules/validator.js'
import { importReferences } from './drawing.js'

export const PORTRAIT_GUIDE = '透明立绘先查 art_capabilities 的 characters 和 portrait。指定角色重绘后去背只传 characterId，可加动作 prompt、seed、cutout 和 dryRun。原图去背用 mode="krea2-cutout"，原稿从 characterId、单张 refPaths、已上传的 canvasPath 或公开作品 sourceVersionId 中选一项。已有透明度直接保留。缺件时提示安装，不要改走普通绘画。'

interface PortraitPlan {
  body: PortraitRequest
  attachment?: { file: string; role: '角色' | '通用' }
}

export function planAgentPortrait(args: Record<string, unknown>): PortraitPlan | undefined {
  const extract = args.mode === 'krea2-cutout'
  if (!extract && !Object.hasOwn(args, 'characterId') && !Object.hasOwn(args, 'cutout')) return
  const allowed = ['characterId', 'cutout', 'dryRun', ...(extract
    ? ['mode', 'sourceVersionId', 'canvasPath', 'refPaths', 'refRoles'] : ['prompt', 'seed'])]
  const extra = Object.keys(args).filter(key => !allowed.includes(key))
  if (extra.length) throw new Error((extract ? '原图去背' : '角色重绘') + '不接受 ' + extra.join('、') + '，请核对后重试。')
  const { characterId, cutout = 'auto', dryRun, prompt, seed, canvasPath, sourceVersionId, refPaths, refRoles } = args
  if (characterId !== undefined && (typeof characterId !== 'string' || !characterId.trim())) throw new Error('请提供有效的角色档案 ID。')
  const method = CUTOUT_METHODS.find(value => value === cutout)
  if (!method) throw new Error('去背方式 cutout 只支持 auto、anime、matting 或 dual。')
  if (dryRun !== undefined && typeof dryRun !== 'boolean') throw new Error('预检选项 dryRun 必须为布尔值。')
  const body: PortraitRequest = { operation: extract ? 'extract' : 'generate', characterId, method, dryRun }
  if (!extract) {
    if (!characterId) throw new Error('角色重绘需要 characterId。原图去背请指定 mode="krea2-cutout"。')
    if (prompt !== undefined && (typeof prompt !== 'string' || /<lora:/i.test(prompt))) {
      throw new Error('动作提示请使用普通文字。角色 LoRA 和触发词由档案提供。')
    }
    if (seed !== undefined && (typeof seed !== 'number' || !Number.isSafeInteger(seed) || seed < -1 || seed > 0xffffffff)) {
      throw new Error('种子须为整数，0 或 -1 表示随机。')
    }
    return { body: { ...body, prompt, seed } }
  }
  if ([characterId, sourceVersionId, canvasPath, refPaths].filter(v => v !== undefined).length !== 1) {
    throw new Error('原图去背只能指定一个来源，请在 characterId、sourceVersionId、canvasPath 和单张 refPaths 中选择。')
  }
  if (refRoles !== undefined && (refPaths === undefined || !Array.isArray(refRoles) ||
      refRoles.length !== 1 || !['角色', '通用'].includes(refRoles[0]))) {
    throw new Error('原图去背的 refRoles 只能为一张原稿标明「角色」或「通用」。')
  }
  if (refPaths !== undefined) {
    if (!Array.isArray(refPaths) || refPaths.length !== 1 || typeof refPaths[0] !== 'string' ||
        !/\.(png|jpe?g|webp|bmp)$/i.test(refPaths[0])) throw new Error('refPaths 请只传一张 PNG、JPEG、WebP 或 BMP 原稿。')
    return { body, attachment: { file: refPaths[0], role: refRoles?.[0] ?? '角色' } }
  }
  if (sourceVersionId !== undefined && (typeof sourceVersionId !== 'string' || !sourceVersionId.trim())) throw new Error('请指定原稿作品版本 ID。')
  if (canvasPath !== undefined && (typeof canvasPath !== 'string' || !path.isAbsolute(canvasPath) ||
      !/\.(png|jpe?g|webp|bmp)$/i.test(canvasPath))) throw new Error('请指定已上传的原稿图片路径。')
  return { body: { ...body, sourceVersionId, canvasPath } }
}

export async function prepareAgentPortrait(
  { body, attachment }: PortraitPlan, status: Awaited<ReturnType<typeof portraitStatus>>, baseURL: string
): Promise<PortraitRequest> {
  if (!status.runtime) throw new Error('请先在工坊运行 .\\scripts\\install-media-tools.ps1 -PortraitOnly 安装本机立绘工具。')
  // 原图可能已有可用透明通道，只有重绘确定需要去背模型。
  if (body.operation === 'generate') {
    const { anime, matting } = status
    const ready = { anime, matting, dual: anime && matting, auto: anime || matting }
    const method = body.method ?? 'auto'
    const needed = { anime: '动漫', matting: '精细', dual: '动漫和精细两种', auto: '至少一种' }
    if (!ready[method]) throw new Error('请先在透明立绘工具中安装' + needed[method] + '去背模型。')
  }
  let canvasPath = body.canvasPath
  if (attachment) {
    const rel = path.relative(getActiveOutputRoot(), attachment.file)
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) throw new Error('作品库原稿请使用 sourceVersionId。')
    const imported = await importReferences({
      engine: 'krea2', mode: 'krea2-cutout', prompt: '', refPaths: [attachment.file], refRoles: [attachment.role]
    }, baseURL)
    canvasPath = imported.refPaths![0]
  }
  if (canvasPath === undefined) return body
  return { ...body, canvasPath: assertDataFile(assertInsideRoot(canvasPath, INPUTS_ROOT, '已上传的立绘原稿'), '立绘原稿') }
}
