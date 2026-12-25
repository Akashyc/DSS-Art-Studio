# DSS-Art-Studio · 艺术工坊 Web Demo

DSS 模块 09（艺术工坊）的独立可运行本地 Web 原型，统一调度 **Tela (MiniMax-H3)**、**Krea2 (`stable-diffusion.cpp`)** 与 **MOSS-Image (`MossInfer`)** 三套本地引擎，支持推荐搭配与自由搭配、模型与引擎一键下载/手动指路识别、8 GB 显存单卡串行调度与作品版本流转。

## 快速启动

双击根目录的 `start.cmd`，或在终端执行：

```powershell
pnpm install
pnpm run build
pnpm run start
```

打开浏览器访问 `http://127.0.0.1:8736/`。

## 目录结构（完全模型隔离，不扫描外部 ComfyUI / 工作台目录）

| 路径 | 用途 |
| --- | --- |
| `modules/art-studio/rules/` | 清单元数据、硬件档位（默认 8 GB，预留 12/16/24 GB+）、隔离与参数校验 |
| `modules/art-studio/execution/` | 本地目录扫描、断点续传下载器、单卡串行队列、硬件采样、作品版本库、三引擎适配器 |
| `modules/art-studio/server/` | 本机 HTTP + SSE 服务（默认端口 `8736`） |
| `modules/art-studio/terminal/` | React + TypeScript 创作台、蒙版局部重绘画布、引擎与模型中心、作品版本库 |
| `.runtime/engines/` | 独立引擎二进制（`tela/`、`sd-cpp/`、`moss-infer/`），不纳入 Git |
| `data/models/` | 独立模型根目录（`tela/`、`krea2/`、`moss/`），按子目录自动扫描识别，不纳入 Git |
| `data/outputs/` | 作品版本与 `meta.json` 归档，不纳入 Git |
| `data/settings/` | 代理设置、镜像设置与硬件档位配置，不纳入 Git |
| `data/derived/` | 引擎运行期临时暂存区（按任务隔离并自动清理），不纳入 Git |

## 手动下载与一键下载

- **一键下载**：在「引擎与模型中心」点击任意缺失引擎或模型的「一键下载」，支持自定义 HTTP 代理、Hugging Face 镜像站切换、测试连接、`.dss-part` 断点续传、暂停/继续/取消与自动解压。
- **手动下载指路**：点击「手动下载指路」即可看到每个文件的官方发布页、官方直链和本机绝对存放目录（一键复制路径）。放入原文件后点「重新扫描本地目录」即可免重启识别。
- **用户自由搭配**：切到「用户自由搭配」后，工坊会列出对应引擎目录下所有已放入的 `.safetensors` / `.gguf` 底模、编码器、VAE 与 LoRA 供自由组合。
