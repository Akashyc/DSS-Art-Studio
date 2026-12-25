/**
 * DSS-Art-Studio MCP stdio bridge (zero extra dependencies, JSON-RPC 2.0).
 * Connects AI Agents (DeepSeek Harness, Codex, Cursor, Antigravity, etc.) to the local Art Studio HTTP service.
 */
import readline from 'node:readline'
import { SERVER_HOST, SERVER_PORT } from '../config.js'

const BASE_URL = process.env.DSS_ART_STUDIO_URL || `http://${SERVER_HOST}:${SERVER_PORT}`

async function callStudio(path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const res = await fetch(`${BASE_URL}${path}`, {
    method,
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
    description: '查询艺术工坊当前已就绪的引擎（Tela/Krea2/MOSS）、本地模型与 LoRA 清单、推荐搭配以及硬件显存档位。',
    inputSchema: { type: 'object', properties: {} }
  },
  {
    name: 'art_generate',
    description:
      '向艺术工坊单卡串行队列提交图像生成、局部改图、视频生成或 2x 超分任务。支持 Tela、Krea2、MOSS 与多 LoRA 权重。',
    inputSchema: {
      type: 'object',
      required: ['engine', 'mode', 'prompt'],
      properties: {
        engine: { type: 'string', enum: ['tela', 'krea2', 'moss'], description: '使用的本地引擎' },
        mode: {
          type: 'string',
          enum: [
            'tela-image',
            'tela-video',
            'tela-upscale',
            'krea2-txt2img',
            'krea2-ref',
            'moss-txt2img',
            'moss-img2img',
            'moss-inpaint',
            'moss-ref-edit'
          ],
          description: '创作模式'
        },
        prompt: { type: 'string', description: '创作提示词' },
        negativePrompt: { type: 'string', description: '负面提示词（可选）' },
        width: { type: 'number', description: '宽度（Tela 须为 32 倍数，Krea2/MOSS 须为 16 倍数）' },
        height: { type: 'number', description: '高度（Tela 须为 32 倍数，Krea2/MOSS 须为 16 倍数）' },
        steps: { type: 'number', description: '采样步数' },
        seed: { type: 'number', description: '随机种子（0 为随机）' },
        frames: { type: 'number', description: '视频帧数（仅 tela-video，如 73≈3 秒）' },
        audioMode: { type: 'string', enum: ['off', 'sync', 'keep'], description: '视频音频模式' },
        diffusionFile: { type: 'string', description: '自定义底模文件名（可选）' },
        textEncoderFile: { type: 'string', description: '自定义文本编码器文件名（可选）' },
        vaeFile: { type: 'string', description: '自定义 VAE 文件名（可选）' },
        loras: {
          type: 'array',
          description: '附加 LoRA 列表',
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
        canvasPath: { type: 'string', description: '图生图/蒙版重绘底图路径（工坊 data/ 目录内）' },
        maskPath: { type: 'string', description: '重绘蒙版路径（工坊 data/ 目录内）' },
        upscaleInputPath: { type: 'string', description: '超分输入图片或视频路径（工坊 data/ 目录内）' },
        refPaths: { type: 'array', items: { type: 'string' }, description: '参考图路径列表（工坊 data/ 目录内）' },
        dryRun: { type: 'boolean', description: '为 true 时仅执行参数预检，不实际渲染' }
      }
    }
  },
  {
    name: 'art_task_status',
    description: '查询艺术工坊任务队列状态、运行日志与已完成作品路径。',
    inputSchema: {
      type: 'object',
      properties: {
        taskId: { type: 'string', description: '指定任务 ID；留空返回最近任务列表' }
      }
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

async function handleToolCall(name: string, args: Record<string, unknown>) {
  if (name === 'art_capabilities') {
    const [assets, hw, res] = await Promise.all([
      callStudio('/api/assets'),
      callStudio('/api/hardware'),
      callStudio('/api/resources')
    ])
    return { assets, hardware: hw, resources: res }
  }
  if (name === 'art_generate') {
    return await callStudio('/api/tasks', 'POST', args)
  }
  if (name === 'art_task_status') {
    const tasks = (await callStudio('/api/tasks')) as Array<{ id: string }>
    if (args.taskId) {
      return tasks.find((t) => t.id === args.taskId) ?? { error: `未找到任务 ${args.taskId}` }
    }
    return tasks.slice(0, 10)
  }
  if (name === 'art_list_gallery') {
    return await callStudio('/api/gallery')
  }
  if (name === 'art_cancel_task') {
    return await callStudio(`/api/tasks/${encodeURIComponent(String(args.taskId || ''))}/cancel`, 'POST')
  }
  throw new Error(`未知工具：${name}`)
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })

rl.on('line', async (line) => {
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
})
