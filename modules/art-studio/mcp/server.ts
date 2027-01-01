/**
 * DSS-Art-Studio MCP stdio bridge (zero extra dependencies, JSON-RPC 2.0).
 * Connects AI Agents (DeepSeek Harness, Codex, Cursor, Antigravity, etc.) to the local Art Studio HTTP service.
 */
import path from 'node:path'
import readline from 'node:readline'
import { SERVER_HOST, SERVER_PORT } from '../config.js'
import type { getFullAssetInventory } from '../execution/assets.js'
import type { CharacterProfile } from '../execution/characters.js'
import type { portraitStatus } from '../execution/portrait.js'
import type { StudioTask } from '../execution/queue.js'
import { artworkReferences } from '../execution/versions.js'
import { CUTOUT_METHODS, KREA_NVFP4, kreaIdentityEdit, REF_ROLES, TASK_MODES } from '../rules/media-modes.js'
import { DRAWING_GUIDE, importReferences } from './drawing.js'
import { planAgentPortrait, PORTRAIT_GUIDE, prepareAgentPortrait } from './portrait.js'
import { applyAgentStyle, planAgentDrawing } from './style.js'
import { listStyleRecipes } from './style-source.js'

const BASE_URL = process.env.DSS_ART_STUDIO_URL || `http://${SERVER_HOST}:${SERVER_PORT}`
const GUIDE = DRAWING_GUIDE + PORTRAIT_GUIDE

async function callStudio(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method, redirect: 'error',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })
  const data = await res.json().catch(() => ({}))
  if (!res.ok) {
    throw new Error((data as { error?: string })?.error || `Art Studio API 错误 (${res.status})`)
  }
  return data
}

const TOOLS = [
  {
    name: 'art_capabilities',
    description: '查询本机角色档案、透明立绘工具状态、已就绪的引擎、模型、各引擎 LoRA 文件名与触发词、推荐搭配和显存档位。点名风格或 LoRA 时先核对本地文件，不能只在提示词里写名称。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'art_generate',
    description:
      GUIDE + ' 其他模式需指定 mode。krea2-upscale 为 Anime 6B 4×，tela-seedvr2、tela-upscale 分别为 SeedVR2、RelayVSR 2×。krea2-control 提取控制图，tela-interpolate 为 RIFE 双倍帧率。tela-video-edit 编辑原片，tela-dub 配音或加字幕。',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        intent: { type: 'string', enum: ['recreate'], description: '以人设图复刻另一张图时必填。原图和角色必须是不同文件。' },
        characterId: { type: 'string', description: '从 art_capabilities.characters 选择有全身图的档案。省略 mode 按档案重绘并去背，krea2-cutout 只提取原立绘。' },
        cutout: { type: 'string', enum: CUTOUT_METHODS, description: '透明立绘的去背方式。默认 auto，也可选动漫 anime、精细 matting 或双模型 dual。' },
        engine: { type: 'string', enum: ['tela', 'krea2', 'moss'], description: '通常省略，指定时须与模式和 LoRA 匹配。' },
        mode: {
          type: 'string',
          enum: TASK_MODES.filter(mode => mode !== 'krea2-sheet'),
          description: '参考图逐张标明用途后可省略。单张角色、画风、姿势走 Krea2，复刻和多图组合走 MOSS。'
        },
        prompt: { type: 'string', description: '超分、控制图提取和插帧可省略。H3 编辑用 <Video 1> 指原视频，<Picture 1> 指首张参考图。' },
        negativePrompt: { type: 'string', description: '负面提示词（可选）' },
        width: { type: 'number', description: '宽度（Tela 须为 32 倍数，Krea2/MOSS 须为 16 倍数）' },
        height: { type: 'number', description: '高度（Tela 须为 32 倍数，Krea2/MOSS 须为 16 倍数）' },
        steps: { type: 'number', description: '采样步数' },
        cfg: { type: 'number', description: '提示词引导强度' },
        denoise: { type: 'number', description: '图生图或局部重绘的重绘幅度' },
        batchCount: { type: 'integer', minimum: 1, maximum: 8, description: '默认一张。要求多图选优时传候选数量，自动搭配且本地审图已就绪时会逐张对照推荐。' },
        autoStyle: { type: 'boolean', description: '默认按提示词或已授权参考图选择本地画风 LoRA 并补触发词。传 false 保留原搭配，不自动审图。' },
        recipeId: { type: 'string', description: '沿用用户指定的配方画风，ID 从 art_capabilities.styleRecipes 获取。' },
        styleVersionId: { type: 'string', description: '只复用用户指定的满意作品的画风 LoRA 和强度，不带入旧提示词、旧图或种子。不能与 recipeId 或手选混用。' },
        autoMemory: { type: 'boolean', description: 'Krea2 / MOSS 文生图按每次执行前的余量选择显存策略，保留所选模型和画幅。不能与手动 8 GB 加速同时使用。' },
        aiReview: { type: 'string', enum: ['select', 'repair'], description: '可选本地 AI 审图。select 逐张评分并推荐，repair 最多额外修复一张并复审。保留所有原稿。需先检查 art_capabilities 返回的 review.ready。' },
        accelerate8Gb: { type: 'boolean', description: '可选 8 GB 单张文生图加速，最多 1024² 像素。Krea2 Turbo INT8 搭配 8 步 CFG 1 无 LoRA，或 MOSS SFT 4 步 CFG 1 仅配四步 LoRA 强度 1。MOSS 需更多系统内存，Krea2 构图可能改变。' },
        referenceMaxEdge: { type: 'integer', description: 'MOSS 参考图解析长边，默认 1024。双图复刻时只调整原图，人设图单独提取外观。' },
        seed: { type: 'number', description: '随机种子（0 为随机）' },
        frames: { type: 'number', description: 'H3 生成或编辑的帧数，如 73≈3 秒' },
        audioMode: { type: 'string', enum: ['off', 'sync', 'keep'], description: '视频音频模式' },
        diffusionFile: { type: 'string', description: '省略时按显存档位与用途选模。Krea2 可用 ' + KREA_NVFP4 + '，仅限 1024² 像素以内无 LoRA 的文生图。' },
        textEncoderFile: { type: 'string', description: '自定义文本编码器文件名（可选）' },
        vaeFile: { type: 'string', description: '自定义 VAE 文件名（可选）' },
        mmprojFile: { type: 'string', description: 'Krea2 视觉投影文件名（可选）' },
        loras: {
          type: 'array',
          description: '手选 LoRA 优先，传文件名及强度。空列表不自动加画风。必需适配器自动补齐，无需手填。不得把 LoRA 名称写在提示词里代替挂载。',
          items: {
            type: 'object',
            required: ['file', 'strength'],
            properties: {
              file: { type: 'string' },
              strength: { type: 'number' }
            }
          }
        },
        firstFramePath: { type: 'string', description: '视频首帧路径（工坊 data/ 目录内）' },
        lastFramePath: { type: 'string', description: '视频尾帧路径（工坊 data/ 目录内）' },
        canvasPath: { type: 'string', description: '图生图、蒙版重绘或控制图提取的原图路径（工坊 data/ 目录内）。原图去背仅用已上传的 data/inputs 路径。' },
        controlType: { type: 'string', enum: ['lineart', 'coarse', 'pose', 'depth'], description: 'krea2-control 必填。krea2-ref 选填，先从首张参考图提取，再加载同类控制 LoRA。' },
        refinePrompt: { type: 'string', description: 'Krea2 单张出图后交给 MOSS 的精修指令，同时保存两版。' },
        localRefine: { type: 'boolean', description: '仅 moss-inpaint，裁出涂抹区域精修后贴回，原图其余像素保持不变。' },
        videoInputPath: { type: 'string', description: 'H3 视频编辑、RIFE 插帧的源视频路径，支持 MP4、MOV、WebM、MKV。' },
        dubPath: { type: 'string', description: 'tela-dub 工坊 inputs 已导入的 PCM16 WAV。' },
        subtitlePath: { type: 'string', description: 'tela-dub 工坊 inputs 已导入的 UTF-8 SRT 字幕。' },
        maskPath: { type: 'string', description: '重绘蒙版路径（工坊 data/ 目录内）' },
        upscaleInputPath: { type: 'string', description: '超分必填，工坊 data/ 内原图的绝对路径。仅 Tela 支持视频。' },
        sourceVersionId: { type: 'string', description: '从作品库承接时填写原版作品 ID' },
        refPaths: { type: 'array', maxItems: 4, items: { type: 'string' }, description: '按用户给图顺序逐张传入绝对路径。工坊 data/ 内直接使用，本机其他位置仅导入用户明确指定且标明用途的图片。不可遗漏人设图。' },
        refRoles: { type: 'array', maxItems: 4, items: { type: 'string', enum: REF_ROLES }, description: '先列全所有应使用的图，再逐张传路径。人设图选角色，原图构图选通用，仅借动作选姿势。' },
        refPins: { type: 'array', items: { type: ['integer', 'null'] }, description: 'H3 中间关键帧，从 0 计数，null 表示仅作参考。' },
        editStartFrame: { type: 'integer', minimum: 0, description: '视频编辑，按 24 fps 定位，填入后只替换该片段，保留首尾。' },
        extendPath: { type: 'string', description: 'H3 续写原片，取结尾 5 帧作为新片起点。' },
        shots: { type: 'array', items: { type: 'object', required: ['prompt', 'frames'], properties: {
          prompt: { type: 'string' }, frames: { type: 'integer' }, chain: { type: 'boolean' }
        } }, description: 'H3 分镜，第二镜起默认承接上镜尾帧。' },
        maskRegions: { type: 'array', items: { type: 'object', required: ['name', 'maskPath', 'prompt'], properties: {
          name: { type: 'string' }, maskPath: { type: 'string' }, prompt: { type: 'string' }
        } }, description: '保存选区及各自的指令，只执行当前 maskPath。' },
        dryRun: { type: 'boolean', description: '仅预检，不渲染。工坊外的指定图片仍会导入本机 inputs，可复用回执里的路径。' }
      }
    }
  },
  {
    name: 'art_task_status',
    description: '按 taskId 查状态与成品路径。向用户逐项回报 materials 中实际采用的图片、用途与 LoRA 强度。透明立绘核对原稿版本、portrait 与 maskPath，预检或排队不能当成已生成。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '指定任务 ID；留空返回最近任务列表' }
      }
    }
  },
  {
    name: 'art_retry_task',
    description: '先用 art_task_status 核实任务和原稿。仅在明确要求重试时沿原编号恢复失败步骤，不重复已完成的生成。',
    inputSchema: {
      type: 'object', required: ['taskId'], properties: { taskId: { type: 'string', description: '失败或中断的原任务编号' } }
    }
  },
  {
    name: 'art_list_gallery',
    description: '列出艺术工坊作品版本库中已保存的图片与视频版本、参数及本地文件路径。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'art_cancel_task',
    description: '取消排队中或正在运行的艺术工坊任务。',
    inputSchema: {
      type: 'object',
      required: ['taskId'],
      properties: {
        taskId: { type: 'string', description: '要取消的任务 ID' }
      }
    }
  }
]

function writeRpc(msg: Record<string, unknown>) {
  process.stdout.write(`${JSON.stringify(msg)}\n`)
}

function taskReport(task: StudioTask) {
  const versions = [task.version, ...(task.extraVersions || [])].filter((v) => v !== undefined)
  const materials = versions.length ? {
    phase: task.request.cutout && !versions.some(v => v.portrait) ? '原稿已入库，透明立绘尚未完成' : '已入库',
    versions: versions.map((v) => ({
      id: v.id, mode: v.mode, references: v.references, sourceNames: v.params.refSourceNames, loras: v.params.loras, stylePlan: v.params.stylePlan,
      characterId: v.params.characterId, characterName: v.params.characterName, cutout: v.params.cutout,
      ...(v.portrait && {
        portrait: v.portrait, maskPath: path.join(path.dirname(v.fullPath), 'mask.png'),
        sourceVersionId: v.sourceVersionId ?? v.params.sourceVersionId
      }),
      accelerate8Gb: v.params.accelerate8Gb, diffusionFile: v.params.diffusionFile, textEncoderFile: v.params.textEncoderFile,
      hardwareProfileId: v.hardwareProfileId, memoryDecision: v.memoryDecision, review: v.review
    }))
  } : {
    phase: task.request.dryRun ? '预检参数，未生成' : '提交参数，尚无成品',
    mode: task.request.mode, references: artworkReferences(task.request), loras: task.request.loras || [], stylePlan: task.request.stylePlan,
    characterId: task.request.characterId, characterName: task.request.characterName, cutout: task.request.cutout,
    ...(task.request.cutout && { sourceVersionId: task.request.sourceVersionId }),
    sourceNames: task.request.refSourceNames, accelerate8Gb: task.request.accelerate8Gb
  }
  return { materials, ...task }
}

async function getPortraitStatus() {
  const { runtime, anime, matting } = await callStudio('/api/portraits/status') as Awaited<ReturnType<typeof portraitStatus>>
  return { runtime: runtime === true, anime: anime === true, matting: matting === true }
}

export async function handleToolCall(name: string, args: Record<string, unknown>) {
  if (name === 'art_capabilities') {
    const [inventory, hw, res] = await Promise.all([
      callStudio('/api/assets') as Promise<Awaited<ReturnType<typeof getFullAssetInventory>>>,
      callStudio('/api/hardware'),
      callStudio('/api/resources')
    ])
    const { catalog, presets, localModels } = inventory
    const assets = {
      presets, installation: inventory.installation, mossServerReady: inventory.mossServerReady,
      catalog: catalog.map(({ entry: { id, engine, kind, name }, installed }) => ({ entry: { id, engine, kind, name }, installed })),
      localModels: Object.fromEntries(Object.entries(localModels).map(([engine, groups]) => [
        engine, Object.fromEntries(Object.entries(groups).map(([kind, files]: [string, typeof groups.loras]) => [
          kind, files.map(({ filename, displayName, category, triggerWords }) => ({ filename, displayName, category, triggerWords }))
        ]))
      ]))
    }
    const result = { guide: DRAWING_GUIDE, styleRecipes: listStyleRecipes(), drawingFeatures: inventory.drawingFeatures, assets, review: inventory.review, hardware: hw, resources: res }
    if (inventory.drawingFeatures?.portrait !== true) return result
    const [profiles, portrait] = await Promise.all([callStudio('/api/characters') as Promise<CharacterProfile[]>, getPortraitStatus()])
    const characters = profiles.map(({ id, name, engine, portraitPath }) => ({ id, name, engine, hasPortrait: !!portraitPath }))
    return { ...result, guide: GUIDE, characters, portrait }
  }
  if (name === 'art_generate') {
    const fields = TOOLS.find((tool) => tool.name === name)!.inputSchema.properties
    const unknown = Object.keys(args).filter((key) => !Object.hasOwn(fields, key))
    if (unknown.length) throw new Error('工坊无法使用这些参数：' + unknown.join('、') + '。参考图请用 refPaths 和 refRoles，LoRA 请用 loras。')
    const portrait = planAgentPortrait(args)
    if (portrait) {
      const health = await callStudio('/api/health') as { drawingFeatures?: Record<string, boolean> }
      if (health.drawingFeatures?.portrait !== true) throw new Error('当前服务尚未加载角色档案和透明立绘，请更新并重启工坊服务。')
      const request = await prepareAgentPortrait(portrait, await getPortraitStatus(), BASE_URL)
      return taskReport(await callStudio('/api/portraits', 'POST', request) as StudioTask)
    }
    const { plan, options } = planAgentDrawing(args)
    const required = {
      agentStyle: plan.aiReview && plan.refRoles?.includes('角色') && '角色对照审图',
      kreaIdentity: kreaIdentityEdit(plan) && 'Krea2 身份编辑', accelerate8Gb: plan.accelerate8Gb && '8 GB 加速',
      autoMemory: plan.autoMemory && '动态显存', aiReview: plan.aiReview && 'AI 审图',
      nvfp4: plan.diffusionFile?.toLowerCase() === KREA_NVFP4 && 'NVFP4'
    }
    if (Object.values(required).some(Boolean)) {
      const health = await callStudio('/api/health') as { drawingFeatures?: Record<string, boolean> }
      const missing = Object.entries(required).filter(([id, label]) => label && !health.drawingFeatures?.[id])
      if (missing.length) throw new Error('当前服务尚未加载 ' + missing.map(([, label]) => label).join('、') + '，请重启工坊服务。')
    }
    const request = await applyAgentStyle(await importReferences(plan, BASE_URL), options)
    const task = await callStudio('/api/tasks', 'POST', request) as StudioTask
    return taskReport(task)
  }
  if (name === 'art_task_status') {
    if (args.taskId) return taskReport(await callStudio('/api/tasks/' + encodeURIComponent(String(args.taskId))) as StudioTask)
    const tasks = await callStudio('/api/tasks') as StudioTask[]
    return tasks.slice(0, 10).map((task) => taskReport(task))
  }
  if (name === 'art_retry_task') {
    return taskReport(await callStudio(`/api/tasks/${encodeURIComponent(String(args.taskId || ''))}/retry`, 'POST') as StudioTask)
  }
  if (name === 'art_list_gallery') {
    return await callStudio('/api/gallery')
  }
  if (name === 'art_cancel_task') {
    return await callStudio(`/api/tasks/${encodeURIComponent(String(args.taskId || ''))}/cancel`, 'POST')
  }
  throw new Error(`未知工具：${name}`)
}

if (process.argv[1] && !path.relative(process.argv[1], import.meta.filename)) {
  readline.createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', handleLine)
}

async function handleLine(line: string) {
  const trimmed = line.trim()
  if (!trimmed) return
  let req: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> }
  try {
    req = JSON.parse(trimmed)
  } catch {
    return
  }
  const { id, method, params } = req
  if (id === undefined) return // notification

  try {
    if (method === 'initialize') {
      writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: '2024-11-05',
          capabilities: { tools: {} },
          instructions: GUIDE,
          serverInfo: { name: 'dss-art-studio', version: '0.1.0-demo' }
        }
      })
      return
    }
    if (method === 'tools/list') {
      writeRpc({ jsonrpc: '2.0', id, result: { tools: TOOLS } })
      return
    }
    if (method === 'tools/call') {
      const toolName = String(params?.name || '')
      const toolArgs = (params?.arguments as Record<string, unknown>) || {}
      const output = await handleToolCall(toolName, toolArgs)
      writeRpc({
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(output, null, 2) }]
        }
      })
      return
    }
    writeRpc({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } })
  } catch (err) {
    writeRpc({
      jsonrpc: '2.0',
      id,
      result: {
        isError: true,
        content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }]
      }
    })
  }
}
