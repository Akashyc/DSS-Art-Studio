import { execFile } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { DATASETS_ROOT, SETTINGS_ROOT, TRAINERS_ROOT } from '../config.js'
import { assertInsideRoot } from '../rules/validator.js'
import { getVisionApiKey } from './credentials.js'
import { getArtworkVersion } from './versions.js'

const execFileAsync = promisify(execFile)

export type DatasetKind = 'character' | 'style'

export interface DatasetImageItem {
  filename: string
  url: string
  caption: string
  sizeBytes: number
}

export interface TrainingDataset {
  id: string
  name: string
  kind: DatasetKind
  triggerWord: string
  createdAt: string
  updatedAt: string
  imageCount: number
  captionedCount: number
  images: DatasetImageItem[]
}

export interface VisionCaptionConfig {
  mode: 'local' | 'openai-api'
  apiBaseUrl: string
  apiModel: string
  localModelId: string
  language: 'en' | 'zh'
}

const CAPTION_CONFIG_FILE = path.join(SETTINGS_ROOT, 'caption-config.json')
const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.webp'])

const DEFAULT_CAPTION_CONFIG: VisionCaptionConfig = {
  mode: 'openai-api',
  apiBaseUrl: 'https://api.openai.com/v1',
  apiModel: 'gpt-4o-mini',
  localModelId: 'Qwen/Qwen2.5-VL-3B-Instruct',
  language: 'en'
}

export function loadCaptionConfig(): VisionCaptionConfig {
  try {
    if (fs.existsSync(CAPTION_CONFIG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CAPTION_CONFIG_FILE, 'utf-8')) as Partial<VisionCaptionConfig>
      return {
        mode: parsed.mode === 'local' ? 'local' : 'openai-api',
        apiBaseUrl: parsed.apiBaseUrl?.trim() || DEFAULT_CAPTION_CONFIG.apiBaseUrl,
        apiModel: parsed.apiModel?.trim() || DEFAULT_CAPTION_CONFIG.apiModel,
        localModelId: parsed.localModelId?.trim() || DEFAULT_CAPTION_CONFIG.localModelId,
        language: parsed.language === 'zh' ? 'zh' : 'en'
      }
    }
  } catch {
    // ignore
  }
  return { ...DEFAULT_CAPTION_CONFIG }
}

export function saveCaptionConfig(next: Partial<VisionCaptionConfig>): VisionCaptionConfig {
  const merged: VisionCaptionConfig = { ...loadCaptionConfig(), ...next }
  fs.mkdirSync(SETTINGS_ROOT, { recursive: true })
  fs.writeFileSync(CAPTION_CONFIG_FILE, JSON.stringify(merged, null, 2), 'utf-8')
  return merged
}

function getDatasetDir(id: string): string {
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`非法数据集 ID：${id}`)
  }
  const dir = path.join(DATASETS_ROOT, id)
  return assertInsideRoot(dir, DATASETS_ROOT, '训练集目录')
}

function readDataset(id: string): TrainingDataset | null {
  const dir = getDatasetDir(id)
  const metaPath = path.join(dir, 'dataset.json')
  if (!fs.existsSync(metaPath)) return null
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf-8')) as {
    id: string
    name: string
    kind: DatasetKind
    triggerWord: string
    createdAt: string
    updatedAt: string
  }
  const images: DatasetImageItem[] = []
  for (const name of fs.readdirSync(dir).sort()) {
    const ext = path.extname(name).toLowerCase()
    if (!IMAGE_EXTS.has(ext)) continue
    const full = path.join(dir, name)
    const stat = fs.statSync(full)
    if (!stat.isFile()) continue
    const txtPath = full.slice(0, -ext.length) + '.txt'
    const caption = fs.existsSync(txtPath) ? fs.readFileSync(txtPath, 'utf-8').trim() : ''
    images.push({
      filename: name,
      url: `/files/datasets/${id}/${encodeURIComponent(name)}`,
      caption,
      sizeBytes: stat.size
    })
  }
  return {
    ...meta,
    imageCount: images.length,
    captionedCount: images.filter((x) => x.caption.length > 0).length,
    images
  }
}

export function listDatasets(): TrainingDataset[] {
  fs.mkdirSync(DATASETS_ROOT, { recursive: true })
  const out: TrainingDataset[] = []
  for (const entry of fs.readdirSync(DATASETS_ROOT, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    try {
      const ds = readDataset(entry.name)
      if (ds) out.push(ds)
    } catch {
      // skip invalid
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function getDataset(id: string): TrainingDataset {
  const ds = readDataset(id)
  if (!ds) throw new Error(`训练集不存在：${id}`)
  return ds
}

export function createDataset(name: string, kind: DatasetKind, triggerWord: string): TrainingDataset {
  fs.mkdirSync(DATASETS_ROOT, { recursive: true })
  const id = `ds-${Date.now().toString(36)}-${crypto.randomBytes(2).toString('hex')}`
  const dir = getDatasetDir(id)
  fs.mkdirSync(dir, { recursive: true })
  const now = new Date().toISOString()
  const cleanTrigger = triggerWord.trim() || (kind === 'character' ? 'my_oc_v1' : 'my_style_v1')
  const meta = {
    id,
    name: name.trim() || (kind === 'character' ? '专属人物训练集' : '专属画风训练集'),
    kind,
    triggerWord: cleanTrigger,
    createdAt: now,
    updatedAt: now
  }
  fs.writeFileSync(path.join(dir, 'dataset.json'), JSON.stringify(meta, null, 2), 'utf-8')
  return getDataset(id)
}

export function updateDatasetMeta(id: string, patch: { name?: string; kind?: DatasetKind; triggerWord?: string }): TrainingDataset {
  const dir = getDatasetDir(id)
  const metaPath = path.join(dir, 'dataset.json')
  if (!fs.existsSync(metaPath)) throw new Error(`训练集不存在：${id}`)
  const cur = JSON.parse(fs.readFileSync(metaPath, 'utf-8'))
  const next = {
    ...cur,
    name: patch.name?.trim() || cur.name,
    kind: patch.kind || cur.kind,
    triggerWord: patch.triggerWord !== undefined ? patch.triggerWord.trim() : cur.triggerWord,
    updatedAt: new Date().toISOString()
  }
  fs.writeFileSync(metaPath, JSON.stringify(next, null, 2), 'utf-8')
  return getDataset(id)
}

export function deleteDataset(id: string): boolean {
  const dir = getDatasetDir(id)
  if (!fs.existsSync(dir)) return false
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}

export function addDatasetImage(datasetId: string, origFilename: string, buffer: Buffer, initialCaption?: string): TrainingDataset {
  const ds = getDataset(datasetId)
  const dir = getDatasetDir(datasetId)
  const ext = path.extname(origFilename).toLowerCase()
  const safeExt = IMAGE_EXTS.has(ext) ? ext : '.png'
  const stem = `${Date.now().toString(36)}_${crypto.randomBytes(2).toString('hex')}`
  const filename = `${stem}${safeExt}`
  const imgPath = assertInsideRoot(path.join(dir, filename), dir, '训练图片')
  fs.writeFileSync(imgPath, buffer)

  const captionText = (initialCaption || '').trim()
  if (captionText) {
    const withTrigger =
      ds.triggerWord && !captionText.toLowerCase().includes(ds.triggerWord.toLowerCase())
        ? `${ds.triggerWord}, ${captionText}`
        : captionText
    fs.writeFileSync(path.join(dir, `${stem}.txt`), withTrigger, 'utf-8')
  }
  updateDatasetMeta(datasetId, {})
  return getDataset(datasetId)
}

export function importGalleryToDataset(datasetId: string, versionIds: string[]): { dataset: TrainingDataset; imported: number } {
  let imported = 0
  for (const vid of versionIds) {
    const ver = getArtworkVersion(vid)
    if (!ver || ver.mediaType !== 'image' || !fs.existsSync(ver.fullPath)) continue
    const buf = fs.readFileSync(ver.fullPath)
    addDatasetImage(datasetId, ver.filename, buf, ver.prompt)
    imported++
  }
  return { dataset: getDataset(datasetId), imported }
}

export function updateImageCaption(datasetId: string, filename: string, caption: string): TrainingDataset {
  const dir = getDatasetDir(datasetId)
  const safeName = path.basename(filename)
  const imgPath = assertInsideRoot(path.join(dir, safeName), dir, '训练图片')
  if (!fs.existsSync(imgPath)) throw new Error(`图片不存在：${safeName}`)
  const ext = path.extname(safeName)
  const txtPath = path.join(dir, safeName.slice(0, -ext.length) + '.txt')
  fs.writeFileSync(txtPath, caption.trim(), 'utf-8')
  updateDatasetMeta(datasetId, {})
  return getDataset(datasetId)
}

export function deleteDatasetImage(datasetId: string, filename: string): TrainingDataset {
  const dir = getDatasetDir(datasetId)
  const safeName = path.basename(filename)
  const imgPath = assertInsideRoot(path.join(dir, safeName), dir, '训练图片')
  const ext = path.extname(safeName)
  const txtPath = path.join(dir, safeName.slice(0, -ext.length) + '.txt')
  fs.rmSync(imgPath, { force: true })
  fs.rmSync(txtPath, { force: true })
  updateDatasetMeta(datasetId, {})
  return getDataset(datasetId)
}

export function applyTriggerToDataset(datasetId: string, triggerWord: string): TrainingDataset {
  const clean = triggerWord.trim()
  updateDatasetMeta(datasetId, { triggerWord: clean })
  const ds = getDataset(datasetId)
  const dir = getDatasetDir(datasetId)
  for (const img of ds.images) {
    const ext = path.extname(img.filename)
    const txtPath = path.join(dir, img.filename.slice(0, -ext.length) + '.txt')
    const cur = img.caption.trim()
    if (!clean) continue
    if (!cur) {
      fs.writeFileSync(txtPath, clean, 'utf-8')
    } else if (!cur.toLowerCase().includes(clean.toLowerCase())) {
      fs.writeFileSync(txtPath, `${clean}, ${cur}`, 'utf-8')
    }
  }
  return getDataset(datasetId)
}

function buildCaptionPrompt(kind: DatasetKind, language: 'en' | 'zh'): string {
  if (language === 'zh') {
    return kind === 'character'
      ? '请用简洁自然的中文描述这张图片中人物的姿势、表情、服装、背景和光影（不要描述人物固定的发色、瞳色、耳朵或名字，这些将由触发词统一绑定）。直接输出一行描述，不要加前缀。'
      : '请用简洁自然的中文描述这张画作的主体内容、构图、服饰与场景（不要描述画风、笔触或色调名词，这些将由触发词统一学习）。直接输出一行描述，不要加前缀。'
  }
  return kind === 'character'
    ? 'Describe the pose, expression, outfit, background, and lighting of this anime/illustration image in one concise natural English sentence for LoRA training. Omit fixed character identity traits (hair color, eye color, ears, name) since those are bound to the trigger word. Output caption text only.'
    : 'Describe the subject, pose, clothing, and scene of this illustration in one concise natural English sentence for style LoRA training. Omit art style, brushwork, or lighting aesthetic words since those are learned by the trigger word. Output caption text only.'
}

async function captionViaOpenAiApi(
  imgPath: string,
  kind: DatasetKind,
  cfg: VisionCaptionConfig
): Promise<string> {
  const apiKey = getVisionApiKey()
  if (!apiKey) {
    throw new Error('未检测到视觉打标 API Key：请将其存入 Windows 凭据管理器（名称：DSS-Art-Studio-VisionAPI）或设置环境变量 VISION_API_KEY。')
  }
  const ext = path.extname(imgPath).toLowerCase()
  const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
  const b64 = fs.readFileSync(imgPath).toString('base64')
  const endpoint = `${cfg.apiBaseUrl.replace(/\/+$/, '')}/chat/completions`

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      model: cfg.apiModel,
      max_tokens: 220,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: buildCaptionPrompt(kind, cfg.language) },
            { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }
          ]
        }
      ]
    }),
    signal: AbortSignal.timeout(45_000)
  })
  const data = (await res.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>
    error?: { message?: string }
  }
  if (!res.ok) {
    throw new Error(data?.error?.message || `视觉 API 调用失败 (HTTP ${res.status})`)
  }
  return (data.choices?.[0]?.message?.content || '').replace(/\r?\n/g, ' ').trim()
}

async function captionViaLocalVlm(
  dir: string,
  imageNames: string[],
  kind: DatasetKind,
  cfg: VisionCaptionConfig
): Promise<Map<string, string>> {
  const venvPy = path.join(TRAINERS_ROOT, 'venv-train', 'Scripts', 'python.exe')
  if (!fs.existsSync(venvPy)) {
    throw new Error('尚未安装隔离训练环境（.runtime/trainers/venv-train），请先在上方点击「一键安装隔离训练环境」，或切换为「OpenAI 兼容视觉 API」打标。')
  }
  const scriptPath = path.join(TRAINERS_ROOT, 'local_caption.py')
  const pyCode = `
import json, os, sys
from PIL import Image
import torch
from transformers import AutoProcessor, AutoModelForImageTextToText

model_id = sys.argv[1]
prompt = sys.argv[2]
ds_dir = sys.argv[3]
files = json.loads(sys.argv[4])

processor = AutoProcessor.from_pretrained(model_id, trust_remote_code=True)
model = AutoModelForImageTextToText.from_pretrained(
    model_id,
    torch_dtype=torch.float16 if torch.cuda.is_available() else torch.float32,
    device_map="auto",
    trust_remote_code=True
)
out = {}
for fn in files:
    img = Image.open(os.path.join(ds_dir, fn)).convert("RGB")
    messages = [{"role": "user", "content": [{"type": "image", "image": img}, {"type": "text", "text": prompt}]}]
    text = processor.apply_chat_template(messages, tokenize=False, add_generation_prompt=True)
    inputs = processor(text=[text], images=[img], return_tensors="pt").to(model.device)
    with torch.no_grad():
        gen = model.generate(**inputs, max_new_tokens=160)
    trimmed = gen[:, inputs.input_ids.shape[1]:]
    cap = processor.batch_decode(trimmed, skip_special_tokens=True)[0].strip().replace("\\n", " ")
    out[fn] = cap
print("CAPTION_JSON:" + json.dumps(out, ensure_ascii=False))
`
  fs.mkdirSync(TRAINERS_ROOT, { recursive: true })
  fs.writeFileSync(scriptPath, pyCode, 'utf-8')
  const { stdout } = await execFileAsync(
    venvPy,
    [scriptPath, cfg.localModelId, buildCaptionPrompt(kind, cfg.language), dir, JSON.stringify(imageNames)],
    { timeout: 600_000, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }
  )
  const line = stdout.split(/\r?\n/).find((l) => l.startsWith('CAPTION_JSON:'))
  if (!line) throw new Error('本地视觉模型未返回有效打标结果，请确认已安装 transformers 与对应本地视觉权重。')
  const parsed = JSON.parse(line.slice('CAPTION_JSON:'.length)) as Record<string, string>
  return new Map(Object.entries(parsed))
}

export async function autoCaptionDataset(
  datasetId: string,
  overwrite = false
): Promise<{ dataset: TrainingDataset; updated: number; errors: string[] }> {
  const ds = getDataset(datasetId)
  const dir = getDatasetDir(datasetId)
  const cfg = loadCaptionConfig()
  const targets = ds.images.filter((img) => overwrite || !img.caption.trim())
  if (targets.length === 0) {
    return { dataset: ds, updated: 0, errors: [] }
  }

  let updated = 0
  const errors: string[] = []

  if (cfg.mode === 'local') {
    const map = await captionViaLocalVlm(
      dir,
      targets.map((t) => t.filename),
      ds.kind,
      cfg
    )
    for (const img of targets) {
      const cap = map.get(img.filename)
      if (!cap) continue
      const finalCap = ds.triggerWord ? `${ds.triggerWord}, ${cap}` : cap
      updateImageCaption(datasetId, img.filename, finalCap)
      updated++
    }
    return { dataset: getDataset(datasetId), updated, errors }
  }

  for (const img of targets) {
    try {
      const fullPath = path.join(dir, img.filename)
      const cap = await captionViaOpenAiApi(fullPath, ds.kind, cfg)
      if (cap) {
        const finalCap = ds.triggerWord ? `${ds.triggerWord}, ${cap}` : cap
        updateImageCaption(datasetId, img.filename, finalCap)
        updated++
      }
    } catch (e) {
      errors.push(`${img.filename}: ${e instanceof Error ? e.message : String(e)}`)
      if (errors.length === 1 && String(e).includes('未检测到视觉打标 API Key')) {
        break
      }
    }
  }
  return { dataset: getDataset(datasetId), updated, errors }
}
