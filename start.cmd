@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [DSS-Art-Studio] 正在启动本地艺术工坊服务...
if not exist "node_modules" (
  echo [DSS-Art-Studio] 首次运行，正在安装依赖...
  call pnpm install
)
if not exist "dist\web\index.html" (
  echo [DSS-Art-Studio] 正在构建前端界面...
  call pnpm run build:ui
)
start "" "http://127.0.0.1:8736/"
call pnpm run start
