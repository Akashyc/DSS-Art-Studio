/**
 * DSS-Art-Studio 绿色便携版分发打包脚本（方案 A：内置便携 Node.js，零依赖解压即用）
 * 用法: pnpm run pack
 */
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const viteRequire = createRequire(fileURLToPath(import.meta.resolve('vite')))
const { build: esbuild } = viteRequire('esbuild')

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf-8'))
const VERSION = pkg.version || '0.1.0-demo'
const RELEASE_NAME = `DSS-Art-Studio-v${VERSION}-win-x64-portable`
const RELEASE_ROOT = path.join(ROOT, 'release')
const STAGE_DIR = path.join(RELEASE_ROOT, RELEASE_NAME)
const ZIP_PATH = path.join(RELEASE_ROOT, `${RELEASE_NAME}.zip`)

function run(cmd, args) {
  const res = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit', shell: true })
  if (res.status !== 0) {
    throw new Error(`命令执行失败: ${cmd} ${args.join(' ')}`)
  }
}

console.log(`[pack] 1/5 构建前端与类型检查...`)
run('pnpm', ['run', 'build'])

console.log(`[pack] 2/5 使用 esbuild 编译后端与 MCP 单文件产物...`)
await esbuild({
  entryPoints: [path.join(ROOT, 'modules/art-studio/server/index.ts')],
  outfile: path.join(ROOT, 'dist/server/index.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false
})
await esbuild({
  entryPoints: [path.join(ROOT, 'modules/art-studio/mcp/server.ts')],
  outfile: path.join(ROOT, 'dist/mcp/server.mjs'),
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  minify: false
})

console.log(`[pack] 3/5 组装纯净绿色目录: ${STAGE_DIR}`)
fs.rmSync(STAGE_DIR, { recursive: true, force: true })
fs.rmSync(ZIP_PATH, { force: true })
fs.mkdirSync(STAGE_DIR, { recursive: true })

// Copy built web, server, mcp
fs.cpSync(path.join(ROOT, 'dist/web'), path.join(STAGE_DIR, 'dist/web'), { recursive: true })
fs.cpSync(path.join(ROOT, 'dist/server'), path.join(STAGE_DIR, 'dist/server'), { recursive: true })
fs.cpSync(path.join(ROOT, 'dist/mcp'), path.join(STAGE_DIR, 'dist/mcp'), { recursive: true })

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
  '.runtime/cache',
  'data/inputs',
  'data/outputs',
  'data/derived',
  'data/settings',
  'data/models/tela/diffusion_models',
  'data/models/tela/text_encoders',
  'data/models/tela/vae',
  'data/models/tela/upscale_models',
  'data/models/tela/loras',
  'data/models/krea2/diffusion_models',
  'data/models/krea2/text_encoders',
  'data/models/krea2/vae',
  'data/models/krea2/mmproj',
  'data/models/krea2/loras',
  'data/models/moss/diffusion_models',
  'data/models/moss/text_encoders',
  'data/models/moss/vae',
  'data/models/moss/configs',
  'data/models/moss/loras'
]
for (const rel of emptyDirs) {
  fs.mkdirSync(path.join(STAGE_DIR, rel), { recursive: true })
}

// Write portable start.cmd (zero external runtime dependencies)
const portableStartCmd = `@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "NODE_EXE=%~dp0runtime\\node\\node.exe"
if not exist "%NODE_EXE%" set "NODE_EXE=node"

echo ============================================================
echo   DSS 艺术工坊 · Art Studio（绿色便携版 v${VERSION}）
echo   本地服务地址: http://127.0.0.1:8736/
echo ============================================================
echo.

powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8736/api/health' -TimeoutSec 2 | Out-Null; exit 0 } catch { exit 1 }"
if %errorlevel%==0 (
  echo [提示] 艺术工坊服务已在运行中，正在直接打开浏览器...
  start "" "http://127.0.0.1:8736/"
  exit /b 0
)

echo [启动] 正在启动本地艺术工坊服务（关闭本窗口即可停止服务）...
start "" "http://127.0.0.1:8736/"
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
   - 双击 start.cmd 即可自动启动本地服务并在浏览器打开 http://127.0.0.1:8736/。
   - 保持黑色命令行窗口开启，关闭窗口即停止服务。

2. 首次使用：下载引擎与模型
   - 打开网页顶部「引擎与模型」：
     * 支持 Tela (MiniMax-H3)、Krea2 (sd.cpp)、MOSS (MossInfer) 三大本地引擎；
     * 若网络访问 GitHub / Hugging Face / Civitai 需要代理，先在页面顶部填入本机代理地址（如 http://127.0.0.1:7890）并点击「测试连通性」；
     * 可直接点击「一键下载」，或点击「官方下载页」手动下载后放到界面提示的 data/models/ 对应子目录，点「重新扫描」即可识别。

3. LoRA 中心与 Civitai 下载说明
   - 「LoRA 中心」支持本地 3:4 海报墙管理、拖拽 .safetensors 自动识别底模归位、以及 Civitai 精准底模在线浏览下载。
   - 若部分 Civitai 模型下载提示 HTTP 401，点页面右上角「配置 Civitai Key」按 3 步指引将 API Key 存入 Windows 凭据管理器（名称：DSS-Art-Studio-Civitai），无需重启即可生效。

4. AI Agent 连接（MCP）
   - 打开网页顶部「Agent 连接」，可直接一键复制适配当前绿色版路径的 MCP 配置，接入 Codex / Cursor / Antigravity / DeepSeek Harness 等客户端。

5. 目录说明
   - .runtime\\engines\\   三大推理引擎可执行文件（Tela / sd.cpp / MossInfer）
   - data\\models\\        本地底模、编码器、VAE、LoRA 权重（完全独立，不污染其他软件）
   - data\\outputs\\       默认生成成品输出目录（可在「引擎与模型」自定义）
   - data\\inputs\\        上传的参考图与局部重绘蒙版
`
fs.writeFileSync(path.join(STAGE_DIR, '使用说明.txt'), guideText.replace(/\r?\n/g, '\r\n'), 'utf-8')

console.log(`[pack] 4/5 压缩生成分发包: ${ZIP_PATH}`)
const pyZip = `
import os, zipfile
stage = r'''${STAGE_DIR}'''
out_zip = r'''${ZIP_PATH}'''
parent = os.path.dirname(stage)
with zipfile.ZipFile(out_zip, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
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
execFileSync('python', ['-c', pyZip], { stdio: 'inherit' })

const zipMB = (fs.statSync(ZIP_PATH).size / 1024 / 1024).toFixed(2)
console.log(`[pack] 5/5 打包完成！输出文件: ${ZIP_PATH} (${zipMB} MB)`)
