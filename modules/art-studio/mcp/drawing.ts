import fs from 'node:fs'
import path from 'node:path'
import { DATA_ROOT, SERVER_HOST } from '../config.js'
import { loadActiveHardwareProfile } from '../rules/hardware.js'
import { isKreaControlLora, isKreaReferenceLora, isMossEditLora, kreaIdentityPair, mossPortraitPair, referenceNumbers } from '../rules/media-modes.js'
import { assertDataFile, validateGenerationRequest, type GenerationRequest } from '../rules/validator.js'
import { resolveLoras } from '../execution/reference-inputs.js'

export const DRAWING_GUIDE = '逐张核对用户指定的图片，按同一顺序传 refPaths 和 refRoles，不能只把图写进提示词。用人设图复刻原图时传 intent="recreate"，例如 [原图路径, 人设图路径] 对应 ["通用","角色"]，仅借动作时用 ["姿势","角色"]。可省略引擎和模式。双图复刻默认用 MOSS，明确指定 engine="krea2" 时使用一张通用原图和一张角色图。缺图或报错先补齐，禁止删图改用文生图。点名的 LoRA 从 art_capabilities 核对后传入。查询 art_task_status 后按成品回报实际参考图、用途和 LoRA 强度。'

export function planDrawing(args: Record<string, unknown>): GenerationRequest {
  const { intent, ...fields } = args
  const req = { prompt: '', ...fields } as GenerationRequest
  if (intent !== undefined && intent !== 'recreate') throw new Error('未知的参考意图。人设复刻请用 recreate。')
  const refs = req.refPaths ?? []
  const roles = req.refRoles ?? []
  if (!Array.isArray(refs) || !Array.isArray(roles)) throw new Error('请用列表分别传入 refPaths 和 refRoles。')
  if (roles.length > refs.length) throw new Error('缺少参考图 ' + (refs.length + 1) + '（' + roles[refs.length] + '），请核对每张图的路径。')
  const prompt = typeof req.prompt === 'string' ? req.prompt : ''
  if (/<lora:/i.test(prompt)) throw new Error('请把提示词里的 LoRA 标签改为 loras 列表，逐项传入文件名和强度。')
  const recreate = intent === 'recreate' || /(?:人设图|角色设定图).{0,10}复刻|复刻.{0,10}(?:另一张|原图).{0,10}人设图/.test(prompt)
  if (recreate && (refs.length < 2 || !roles.includes('角色') || !roles.some((role) => role !== '角色'))) {
    throw new Error('复刻需要两张不同的图。请提供原图和人设图，分别标为「通用」或「姿势」与「角色」。')
  }
  const count = refs.length || (req.canvasPath || req.upscaleInputPath ? 1 : 0)
  if (!count && /(?<!不|勿|不要|无需|不必|禁止)(?:根据|按|照着|参考|沿用|使用|(?<!使)用|如|见)(?:这张|提供的|上传的|另一张)?(?:人设图|角色设定图|参考图|附图|原图)/.test(prompt)) {
    throw new Error('提示词要求参考图片，但没有收到路径。请补充 refPaths 和 refRoles。')
  }
  const numbers = referenceNumbers(prompt)
  for (const index of numbers) {
    if (index > count) throw new Error('提示词提到了图 ' + index + '，实际只收到 ' + count + ' 张图片。')
  }
  if (!req.mode && refs.length) {
    if (!roles.length) throw new Error('自动选模式需要 refRoles，请按图片顺序标出每张图的用途。')
    const single = refs.length === 1 && ['角色', '画风', '姿势'].includes(roles[0])
    req.engine ??= single || req.controlType ? 'krea2' : 'moss'
    req.mode = req.engine === 'krea2' ? 'krea2-ref' : req.engine === 'tela' ? 'tela-image' : 'moss-ref-edit'
  }
  if (typeof req.mode !== 'string') throw new Error('请提供绘图模式，或一并提交参考图和用途以自动选择。')
  req.engine ??= req.mode.split('-')[0] as GenerationRequest['engine']
  if (req.mode === 'krea2-ref' && roles[0] === '姿势') req.controlType ??= 'pose'
  validateGenerationRequest(req, loadActiveHardwareProfile())
  if (req.mode === 'moss-ref-edit' && refs.length > 1 && !roles.length) {
    throw new Error('多图编辑需要逐张标明用途。请按 refPaths 的顺序填写 refRoles，避免把人设图当作原图。')
  }
  const identityPair = kreaIdentityPair(req)
  if (recreate || mossPortraitPair(req) || identityPair) {
    if (new Set(refs.map((file) => path.resolve(file).toLowerCase())).size !== refs.length) {
      throw new Error('原图与人设图不能重复使用同一文件，请补齐另一张图片。')
    }
    if (req.mode !== 'moss-ref-edit' && !identityPair) throw new Error('Krea2 复刻需要一张「通用」原图和一张「角色」人设图。其他组合请用 MOSS，或省略引擎与模式。')
    const original = roles.includes('通用') ? roles.indexOf('通用') : roles.indexOf('姿势')
    if (original < 0 || roles.filter((role) => role === '角色').length !== 1) throw new Error('请明确一张原图（通用或姿势）和一张人设图（角色）。')
    // 复刻按原图、人设图排列。提示词自带图号时不可擅自调换。
    if (original > 0) {
      if (numbers.length) throw new Error('复刻需把原图放在第一位，请同时调整路径、用途和提示词中的图号。')
      req.refPaths = [refs[original], ...refs.filter((_, i) => i !== original)]
      req.refRoles = [roles[original], ...roles.filter((_, i) => i !== original)]
    }
    if (!identityPair && roles[original] === '通用') req.prompt += '\n沿用参考图 1 的构图、镜位和动作，人物外观按参考图 ' + (req.refRoles!.indexOf('角色') + 1) + ' 的人设。'
  }
  if (req.mode === 'krea2-ref' && !req.controlType && req.loras?.some(l => isKreaControlLora(l.file))) {
    throw new Error('请用 controlType 指明控制 LoRA 对应的控制类型。')
  }
  if (req.mode === 'moss-ref-edit' && req.loras?.some((l) => isMossEditLora(l.file) && l.strength !== 1)) {
    throw new Error('MOSS 参考编辑的编辑适配器固定为 1.0，请删除冲突的强度设置，工坊会自动添加。')
  }
  if (req.mode.endsWith('-txt2img') && req.loras?.some(({ file }) =>
    isMossEditLora(file) || isKreaReferenceLora(file))) {
    throw new Error('使用参考适配器却没有图片，请提交真实参考图及用途。')
  }
  return resolveLoras(req)
}

// 只有桌面 MCP 可导入用户逐张指定的附件。HTTP 任务接口始终只接受工坊内路径。
export async function importReferences(req: GenerationRequest, baseURL: string) {
  if (!req.refPaths?.length) return req
  const imports = await Promise.all(req.refPaths.map(async (file, i) => {
    const label = '参考图 ' + (i + 1) + '（' + (req.refRoles?.[i] || '通用') + '）'
    if (!path.isAbsolute(file) || /^[\\/]{2}/.test(file)) throw new Error(label + ' 需要本机绝对路径，不能使用网络路径。')
    const rel = path.relative(DATA_ROOT, file)
    if (!rel.startsWith('..') && !path.isAbsolute(rel)) {
      if (!fs.statSync(assertDataFile(file, label)).size) throw new Error(label + ' 文件为空。')
      return
    }
    if (!req.refRoles?.[i] || new URL(baseURL).hostname !== SERVER_HOST) {
      throw new Error(label + ' 请先导入工坊，或在本机连接下标明用户指定图片的用途。')
    }
    const stat = fs.lstatSync(file, { throwIfNoEntry: false })
    if (!stat?.isFile() || path.relative(fs.realpathSync(file), file)) throw new Error(label + ' 不存在或不是普通文件：' + path.basename(file))
    if (!stat.size || stat.size > 50 * 1024 * 1024) throw new Error(label + ' 为空或超过 50 MB。')
    const blob = await fs.openAsBlob(file)
    const head = Buffer.from(await blob.slice(0, 12).arrayBuffer()).toString('hex')
    const ext = path.extname(file).toLowerCase()
    const matches = ext === '.png' ? head.startsWith('89504e470d0a1a0a') :
      ext === '.webp' ? /^52494646.{8}57454250/.test(head) :
      ext === '.bmp' ? head.startsWith('424d') : head.startsWith('ffd8ff')
    if (!matches) throw new Error(label + ' 内容与图片格式不符，请检查原文件。')
    return { blob, ext }
  }))
  const refPaths = [...req.refPaths]
  for (const [i, input] of imports.entries()) {
    if (!input) continue
    const response = await fetch(baseURL + '/api/inputs/upload-file?filename=ref' + input.ext, {
      method: 'POST', body: input.blob, redirect: 'error'
    })
    const result = await response.json()
    if (!response.ok || !result.fullPath) throw new Error(result.error || '导入参考图 ' + (i + 1) + ' 失败。')
    refPaths[i] = assertDataFile(result.fullPath, '导入的参考图')
  }
  return { ...req, refPaths, refSourceNames: req.refPaths.map((file) => path.basename(file)) }
}
