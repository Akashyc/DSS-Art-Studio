/**
 * DSS-Art-Studio 绿色便携版分发打包脚本（方案 A：内置便携 Node.js，零依赖解压即用）
 * 用法: pnpm run pack
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { buildStudio } from './build.mjs'

const ROOT = path.resolve(import.meta.dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'))
const VERSION = pkg.version || '0.1.0-demo'
const port = Number(process.env.DSS_ART_STUDIO_PORT || 8736)
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('DSS_ART_STUDIO_PORT 端口无效')
const RELEASE_ROOT = path.join(ROOT, 'release')
const base = `DSS-Art-Studio-v${VERSION}-win-x64-portable`
const name = fs.existsSync(path.join(RELEASE_ROOT, base)) || fs.existsSync(path.join(RELEASE_ROOT, base + '.zip'))
  ? base + '-' + new Date().toISOString().replace(/\D/g, '').slice(0, 14) : base
const STAGE_DIR = path.join(RELEASE_ROOT, name)
const ZIP_PATH = STAGE_DIR + '.zip'

console.log('[pack] 1/4 检查类型并构建网页、服务和 MCP...')
fs.mkdirSync(RELEASE_ROOT, { recursive: true })
fs.mkdirSync(STAGE_DIR)
await buildStudio(path.join(STAGE_DIR, 'dist'))

console.log(`[pack] 2/4 组装纯净绿色目录: ${STAGE_DIR}`)
fs.mkdirSync(path.join(STAGE_DIR, 'scripts/media-tools'), { recursive: true })
for (const file of ['install-media-tools.ps1', 'install-review.ps1', 'media-tools/krea_nvfp4.py', 'media-tools/run.py', 'media-tools/controls.py', 'media-tools/portrait.py', 'media-tools/rife.py', 'media-tools/krea-control.dgl', 'media-tools/krea-identity.dgl']) {
  fs.copyFileSync(path.join(ROOT, 'scripts', file), path.join(STAGE_DIR, 'scripts', file))
}

// Copy portable node.exe
const nodeExeSrc = process.execPath
const nodeExeDestDir = path.join(STAGE_DIR, 'runtime/node')
fs.mkdirSync(nodeExeDestDir, { recursive: true })
fs.copyFileSync(nodeExeSrc, path.join(nodeExeDestDir, 'node.exe'))

// Create clean empty directory skeleton for engines, models, inputs, outputs
const emptyDirs = [
  '.runtime/engines/tela',
  '.runtime/engines/sd-cpp',
  '.runtime/engines/moss-infer',
  '.runtime/review',
  '.runtime/cache',
  'data/inputs',
  'data/outputs',
  'data/derived',
  'data/settings',
  'data/models/review',
  'data/models/portrait',
  'data/models/tela/diffusion_models',
  'data/models/tela/text_encoders',
  'data/models/tela/vae',
  'data/models/tela/upscale_models',
  'data/models/tela/loras',
  'data/models/krea2/diffusion_models',
  'data/models/krea2/text_encoders',
  'data/models/krea2/vae',
  'data/models/krea2/mmproj',
  'data/models/krea2/upscale_models',
  'data/models/krea2/loras',
  'data/models/moss/diffusion_models',
  'data/models/moss/text_encoders',
  'data/models/moss/vae',
  'data/models/moss/config',
  'data/models/moss/loras'
]
for (const rel of emptyDirs) {
  fs.mkdirSync(path.join(STAGE_DIR, rel), { recursive: true })
}

// Write portable start.cmd (zero external runtime dependencies)
const portableStartCmd = `@echo off
chcp 65001 >nul
setlocal
set "DSS_ART_STUDIO_PORT=${port}"
cd /d "%~dp0"
set "NODE_EXE=%~dp0runtime\\node\\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

echo ============================================================
echo   DSS 艺术工坊 · Art Studio（绿色便携版 v${VERSION}）
echo   本地服务地址: http://127.0.0.1:${port}/
echo ============================================================
echo.

powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:${port}/api/health' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  echo [提示] 艺术工坊服务已在运行中，正在直接打开浏览器...
  start "" "http://127.0.0.1:${port}/"
  exit /b 0
)

echo [启动] 正在启动本地艺术工坊服务（关闭本窗口即可停止服务）...
start "" "http://127.0.0.1:${port}/"
"%NODE_EXE%" "dist\\server\\index.mjs"
if errorlevel 1 (
  echo.
  echo [异常] 服务异常退出，请查看上方报错信息。
  pause
)
`
fs.writeFileSync(path.join(STAGE_DIR, 'start.cmd'), portableStartCmd.replace(/\r?\n/g, '\r\n'), 'utf-8')

// Write portable quick-start guide
const guideText = `DSS 艺术工坊 · Art Studio（Windows x64 绿色便携版 v${VERSION}）
================================================================

1. 快速启动（免安装 Node.js / Python / pnpm）
   - 将整个文件夹解压到任意无中文/无特殊符号的目录（推荐如 D:\\DSS-Art-Studio）。
   - 双击 start.cmd 即可自动启动本地服务并在浏览器打开 http://127.0.0.1:${port}/。
   - 保持黑色命令行窗口开启，关闭窗口即停止服务。

2. 首次使用：下载引擎与模型
   - 透明立绘、提取控制图、局部精修和插帧还需要独立的 CPU 工具。安装 uv 后在 PowerShell 运行 .\\scripts\\install-media-tools.ps1，Python 与依赖均保存在工坊内。
   - 只做立绘可改用 .\\scripts\\install-media-tools.ps1 -PortraitOnly。打开「创作台 → 角色立绘」，上传原图或新建档案。多视角人设图先裁出单人全身图。
   - 选中有全身图的档案，切到「三视图」，依次生成正面、侧面、背面。可单张重做。确认前请保留任务记录，点「确认三张并排版」后自动保存 2496 × 1248 透明 PNG。重做后需重新确认。
   - 立绘已有透明通道时可直接保留。需要去背时按提示安装模型，也可将动漫去背模型 isnetis.onnx 或精细去背模型 birefnet.onnx 放入 data/models/portrait 后重新扫描。
   - 打开网页顶部「引擎与模型」：
     * 上方单独列出三套引擎。显存可选 8、12、16 或 24 GB+，系统内存默认自动，也可手选 16、24、32、48 或 64 GB+。
     * 适配模型随显存和内存一起筛选。同类有多款时，优先安装推荐型号。通用模型包括必需的解码器、MOSS 四步和 pi-H3 四步等权重。切档保留已安装文件。
     * 8 GB 显存、约 56 GB 系统内存本机已实测。其余硬件组合待真机验证。控制图、超分和插帧专用模型在创作台按需补装。
     * 8 GB 的 Krea2 NVFP4 适用于普通文生图，参考或叠加 LoRA 用 INT8。首次转换请安装 uv，在工坊目录运行 .\\scripts\\install-media-tools.ps1 -Nvfp4Only，预留 16 GB 磁盘。
     * 可选 AI 审图在 PowerShell 运行 .\\scripts\\install-review.ps1，安装后重新扫描。修复还需 MOSS SFT 标准搭配。
     * 若网络访问 GitHub / Hugging Face / Civitai 需要代理，先在「下载与引擎设置」填入本机代理地址（如 http://127.0.0.1:7890）并点击「测试连接」。
     * 可直接点击「下载」，或在「详情」里打开来源页，手动下载后放到界面提示的目录，点「重新扫描」即可识别。

   - 在「创作台 → 一键出图」写一句话，点「生成一张」。完成后可从作品库复现配方。手动创作保留独立草稿。
   - 「手动创作」的 8 GB 单张文生图可选择加速。Krea2 Turbo INT8 使用 8 步，构图可能变化。MOSS 先启用四步 LoRA，会用到更多系统内存。
   - Krea2 参考图中，人设选「角色」，换人时另加「通用」原图。工坊会匹配身份编辑适配器，画风参考请单独使用。
   - 画图时可选动态显存或 AI 审图。按需修复最多重画一次，原稿和修复版均保留，评分供人工挑选参考。
   - 连续出图可在「引擎与模型 → 下载与引擎设置」开启常驻并勾选 MOSS。更换模型或闲置后释放，在创作台可设置连续张数。

3. LoRA 中心与 Civitai 下载说明
   - 「LoRA 中心」支持本地 3:4 海报墙管理、拖拽 .safetensors 自动识别底模归位、以及 Civitai 精准底模在线浏览下载。
   - 若部分 Civitai 模型下载提示 HTTP 401，点页面右上角「配置 Civitai Key」按 3 步指引将 API Key 存入 Windows 凭据管理器（名称：DSS-Art-Studio-Civitai），无需重启即可生效。

4. 独立原型的 Agent 连接（MCP）。Nexus 整合版沿用原宿主配置。
   - 打开网页顶部「Agent 连接」，可直接一键复制适配当前绿色版路径的 MCP 配置，接入 Codex / Cursor / Antigravity / DeepSeek Harness 等客户端。
   - 用 art_capabilities 查看 characters 和 portrait。art_generate 提供 characterId 可重绘并去背，再指定 mode="krea2-cutout" 则直接提取原立绘。用 art_task_status 查看原稿、成品和 maskPath。
   - 先用 art_capabilities 查看当前档位和缺件。art_generate 的 autoMemory 控制动态显存，aiReview 可填 select 或 repair。
   - Krea2、MOSS 默认按提示词或授权图片搭配已安装的画风 LoRA。手选优先，autoStyle 传 false 可关闭。指定满意作品用 styleVersionId，配方用 recipeId。
   - 需要选优时传 batchCount。本地审图就绪后，多张候选会自动评分并保留全部原稿。
   - MOSS 多图参考编辑会自动加载编辑适配器，强度为 1.0。缺少时请在「引擎与模型」安装。
   - 双图复刻默认使用 MossInfer 2.4.0 完整包里的 moss-server.exe。选「通用」或「姿势」的原图用于编辑，选「角色」的人设图单独提取外观。任务结束后程序自动退出。
   - 指定 engine="krea2" 时可使用单张「角色」或一张「通用」原图配一张「角色」人设图。单张文生图可用 accelerate8Gb=true 申请 8 GB 加速。
   - 用人设图复刻另一张图片时，art_generate 传 intent="recreate"，refPaths 按原图、人设图的顺序，refRoles 填 ["通用","角色"]。只借原图动作用 ["姿势","角色"]。
   - 指定的外部图片在预检时也会导入本机 data/inputs。用 art_task_status 查看成品实际采用的图片和 LoRA。

5. 目录说明
   - .runtime\\engines\\   三大推理引擎可执行文件（Tela / sd.cpp / MossInfer）
   - data\\models\\        本地底模、编码器、VAE、LoRA 权重（完全独立，不污染其他软件）
   - data\\outputs\\       默认生成成品输出目录（可在「引擎与模型」自定义）
   - data\\inputs\\        上传的参考图与局部重绘蒙版
   - data\\tasks\\         任务记录，重启后可按原编号查找，失败项先核实后重试

视频编辑可另存整片。配音与字幕支持导入语音室 WAV 和 SRT，需使用 Tela 包内的 FFmpeg 与 FFprobe。独立字幕轨仅供本地播放，QQ 投递会提示改选无字幕轨版本。
`
fs.writeFileSync(path.join(STAGE_DIR, '使用说明.txt'), guideText.replace(/\r?\n/g, '\r\n'), 'utf-8')

console.log(`[pack] 3/4 压缩生成分发包: ${ZIP_PATH}`)
const pyZip = `
import os, sys, zipfile
stage, out_zip = sys.argv[1:]
parent = os.path.dirname(stage)
with zipfile.ZipFile(out_zip, 'x', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
    for root, dirs, files in os.walk(stage):
        if not dirs and not files:
            rel = os.path.relpath(root, parent).replace('\\\\', '/') + '/'
            zf.writestr(rel, '')
        for f in files:
            full = os.path.join(root, f)
            rel = os.path.relpath(full, parent).replace('\\\\', '/')
            zf.write(full, rel)
print('ZIP_OK', os.path.getsize(out_zip))
`
execFileSync('python', ['-c', pyZip, STAGE_DIR, ZIP_PATH], { stdio: 'inherit' })

const zipMB = (fs.statSync(ZIP_PATH).size / 1024 / 1024).toFixed(2)
console.log(`[pack] 4/4 打包完成！输出文件: ${ZIP_PATH} (${zipMB} MB)`)
