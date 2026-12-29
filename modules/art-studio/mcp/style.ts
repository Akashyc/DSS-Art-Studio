import path from 'node:path'
import { scanLocalModels, type DiscoveredModelFile } from '../execution/assets.js'
import { resolveLoras } from '../execution/reference-inputs.js'
import { detectReferenceStyle, reviewStatus } from '../execution/review.js'
import { CURATED_ONLINE_LORAS } from '../rules/catalog.js'
import { loadActiveHardwareProfile } from '../rules/hardware.js'
import { isKreaControlLora, isKreaReferenceLora, isMossEditLora, isMossFourStep, isReviewMode, KREA_NVFP4 } from '../rules/media-modes.js'
import { profileRequest } from '../rules/model-profiles.js'
import { validateGenerationRequest, type GenerationRequest, type LoraSpec } from '../rules/validator.js'
import { planDrawing } from './drawing.js'
import { readStyleSource } from './style-source.js'

// 只自动加载已知用途的本机文件。下载页说明和模型自带文本不能直接写进提示词。
const weights = {
  portrait: ['Moss-画风-光泽角色立绘', '@shiyinstyle'],
  dream: ['Mos-style-梦幻柔光（nai5其五）V2_000003000', '@softglow_anime'],
  render: ['Moss-画风-Blender3D渲染(nai5其八）V2', '@blender'],
  detail: ['moss-masterpieces-moss-timestep', 'masterpiece', 'very aesthetic'],
  background: ['moss_photo_background_v5', 'photo background', 'real world location'],
  amion: ['amionstyle-MOSS', '@amionstyle'],
  bart: ['BArtstyle-KREA2-V2-1024'],
  lumen: ['Krea2_Lumen'],
  retro: ['krea2_retroanime'],
  tarot: ['krea2_vintagetarot'],
  photo: ['Krea2-realism-V2']
}
type Choice = [keyof typeof weights, number]
type Style = Awaited<ReturnType<typeof detectReferenceStyle>> | 'tarot'
type StyleOptions = { auto: boolean; source?: ReturnType<typeof readStyleSource>; manual: boolean }

function byPrompt(prompt: string): Style {
  if (/塔罗牌|tarot/i.test(prompt)) return 'tarot'
  if (/3d\s*(?:建模|渲染|风格|render)|三维渲染|blender/i.test(prompt)) return '3d'
  if (/复古动画|赛璐璐|老动画|cel[- ]?shad|retro anime/i.test(prompt)) return 'flat'
  const anime = /@amionstyle|二次元|动漫|日漫|日系插画|角色立绘|人物立绘|@shiyinstyle|anime|manga/i.test(prompt)
  if (!anime && /写实|实拍|真人照片|摄影|photoreal|photograph|realistic/i.test(prompt)) return 'photo'
  if (/梦幻|柔光|梦境|soft glow|dreamy|@softglow_anime/i.test(prompt)) return 'dream'
  return anime ? 'anime' : 'unknown'
}

function match(engine: GenerationRequest['engine'], style: Style, prompt: string, light: boolean): Choice[] {
  if (engine === 'krea2') {
    if (style === 'dream') return light ? [['lumen', 0.3]] : [['bart', 0.6], ['lumen', 0.5]]
    if (style === 'anime') return [['bart', light ? 0.4 : 0.7]]
    if (style === 'flat') return [['retro', light ? 0.4 : 0.7]]
    if (style === 'tarot') return [['tarot', light ? 0.4 : 0.7]]
    if (style === 'photo') return [['photo', light ? 0.3 : 0.55]]
    return []
  }
  if (/@amionstyle\b/i.test(prompt)) return [['amion', light ? 0.35 : 0.55]]
  const realBackground = /(?:写实|真实|实拍|摄影)(?:的)?(?:背景|场景)|photo background|real world location/i.test(prompt)
  if (style === '3d') return [['render', light ? 0.3 : 0.55]]
  if (style === 'photo') return realBackground ? [['background', light ? 0.3 : 0.45]] : []
  if (style !== 'anime' && style !== 'dream') return []
  const result: Choice[] = style === 'dream' ? [['dream', light ? 0.35 : 0.55]] : [['portrait', light ? 0.45 : 0.55]]
  if (realBackground) result.push(['background', light ? 0.25 : 0.45])
  else if (!light && /精致|精细|细节|高质量|detailed|masterpiece/i.test(prompt)) result.push(['detail', 0.3])
  return result
}

function triggers(loras: LoraSpec[]) {
  const words = new Set<string>()
  for (const lora of loras) {
    if (!lora.strength) continue
    const name = path.basename(lora.file.replaceAll('\\', '/')).toLowerCase()
    const spec = Object.values(weights).find(([stem]) => name === stem.toLowerCase() + '.safetensors')
    const curated = CURATED_ONLINE_LORAS.find(entry => entry.filename.toLowerCase() === name)
    for (const trigger of spec?.slice(1) ?? curated?.triggerWords ?? []) words.add(trigger)
  }
  return [...words]
}

function selectFiles(choices: Choice[], files: DiscoveredModelFile[]) {
  const result: LoraSpec[] = []
  for (const [id, strength] of choices) {
    const name = weights[id][0].toLowerCase() + '.safetensors'
    const matches = files.filter(f => f.sizeBytes && path.basename(f.filename).toLowerCase() === name)
    if (matches.length === 1) result.push({ file: matches[0].filename, strength })
    else if (!result.length) break
  }
  return result
}

export function planAgentDrawing(args: Record<string, unknown>) {
  const { autoStyle = true, recipeId, styleVersionId, ...fields } = args
  if (typeof autoStyle !== 'boolean') throw new Error('自动搭配画风须为布尔值。')
  const source = readStyleSource(recipeId, styleVersionId)
  if (source) {
    if (fields.loras !== undefined || !autoStyle) throw new Error('复用画风时请勿同时手选 LoRA 或关闭自动搭配。')
    if (fields.engine && source.engine !== fields.engine) throw new Error('所选画风与当前引擎不兼容。')
    fields.engine = source.engine
    if (!fields.mode && (!Array.isArray(fields.refPaths) || !fields.refPaths.length)) fields.mode = source.engine + '-txt2img'
    fields.loras = source.loras
  }
  const plan = planDrawing(fields)
  if (source && !isReviewMode(plan.mode)) throw new Error('请在文生图或参考绘画时复用画风。')
  if (plan.engine !== 'tela' && isReviewMode(plan.mode) && autoStyle && !plan.dryRun &&
      (plan.batchCount ?? 1) > 1 && !plan.aiReview && reviewStatus().ready) {
    plan.aiReview = 'select'
  }
  const manual = Array.isArray(args.loras) && (!args.loras.length || args.loras.some(({ file }) =>
    !isMossEditLora(file) && !isKreaReferenceLora(file) && !isKreaControlLora(file)))
  return { plan, options: { auto: autoStyle, source, manual } }
}

const styleNames = { anime: '二次元插画', dream: '梦幻柔光', '3d': '三维渲染', photo: '写实', flat: '赛璐璐', tarot: '塔罗牌', unknown: '未识别' }
type StylePlan = NonNullable<GenerationRequest['stylePlan']>

function withStyle(req: GenerationRequest, source: StylePlan['source'], reason: string, sourceId?: string): GenerationRequest {
  const triggerWords = source === 'none' ? [] : triggers(req.loras || [])
  const missing = triggerWords.filter(word => !req.prompt.toLowerCase().includes(word.toLowerCase()))
  const prompt = [...missing, req.prompt].join(', ')
  return { ...req, prompt, stylePlan: { source, sourceId, reason, triggerWords } }
}

// 在逐张检查、导入参考图后才调用视觉模型。图片只能提供画风分类，不能决定文件、路径或参数。
export async function applyAgentStyle(req: GenerationRequest, options: StyleOptions): Promise<GenerationRequest> {
  if (req.engine === 'tela' || !isReviewMode(req.mode)) return req
  const { auto, source, manual } = options
  const skip = (reason: string) => withStyle(req, 'none', reason)
  if (!auto) return skip('已关闭自动搭配。')
  if (source) return withStyle(req, source.kind, '沿用' + source.name + '的画风搭配。', source.id)
  if (manual) return withStyle(req, 'manual', '保留手选的 LoRA 与强度。')
  if (req.accelerate8Gb || req.diffusionFile?.toLowerCase() === KREA_NVFP4 || (req.steps ?? 8) <= 4 ||
      req.loras?.some(l => isMossFourStep(l.file))) return skip('保留指定的快速搭配。')
  if (/(?:不要|不加|禁用|不用|关闭|无需|不使用)\s*(?:额外|自动|任何|画风|风格)*\s*LoRA|不改变画风|严格保留原画风|no\s+lora/i.test(req.prompt)) {
    return skip('遵循提示词，保留原画风。')
  }

  const roles = req.refRoles || []
  const positive = req.prompt.replace(/(?:不要|排除|拒绝|避免|不需要|不想要|禁止|no\s+|without\s+)[^，。；、,;\n]*/gi, '')
  let style = byPrompt(positive)
  let origin: StylePlan['source'] = 'prompt'
  if (style === 'unknown' && positive !== req.prompt) return skip('保留明确排除的画风限制。')
  if (style === 'unknown') {
    const index = [roles.indexOf('画风'), roles.indexOf('通用'), roles.indexOf('角色')].find(i => i >= 0)
    if (index === undefined || !req.refPaths?.[index] || (index === 0 && req.controlType)) return skip('没有明确的画风要求。')
    if (!reviewStatus().ready) return skip('未安装本地画风识别组件，保留参考图原有搭配。')
    try {
      style = await detectReferenceStyle(req.refPaths[index])
      origin = 'reference'
    } catch {
      return skip('本地画风识别失败，保留原搭配。')
    }
  }
  const light = roles.includes('角色') || roles.includes('画风') || origin === 'reference'
  const choices = match(req.engine, style, positive, light)
  const files = scanLocalModels(req.engine)
  const selected = selectFiles(choices, files.loras)
  if (!selected.length) return skip('没有匹配「' + styleNames[style] + '」的可用本地画风权重，保留原搭配。')

  const profile = loadActiveHardwareProfile()
  const next = { ...req, loras: [...(req.loras || []), ...selected] }
  const { diffusionFile } = profileRequest(next, profile)
  const supported = req.engine === 'krea2' ? /^krea2_turbo_(int8_convrot|fp8_scaled)\.safetensors$/i :
    /^moss_image_sft_(int8_convrot|bf16)\.safetensors$/i
  if (!diffusionFile || !supported.test(diffusionFile) ||
      !files.diffusion_models.some(f => f.filename === diffusionFile && f.sizeBytes)) {
    return skip('当前未找到兼容的常规底模，保留原搭配。')
  }
  const reason = (origin === 'prompt' ? '提示词' : '本地参考图识别') + '匹配「' + styleNames[style] + '」' +
    (light ? '，降低画风强度以保留参考特征。' : '。')
  const styled = withStyle(resolveLoras(next), origin, reason)
  validateGenerationRequest(styled, profile)
  return styled
}
