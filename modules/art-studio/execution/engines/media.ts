import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { INPUTS_ROOT, MODEL_DIRS, PROJECT_ROOT, RUNTIME_ROOT } from '../../config.js'
import { MEDIA_ASSETS } from '../../rules/catalog.js'
import { h3FrameCount } from '../../rules/media-modes.js'
import { assertDataFile, assertEngineBinary, assertInsideRoot } from '../../rules/validator.js'
import { inspectCatalogFile } from '../assets.js'
import { getActiveOutputRoot, getArtworkVersion } from '../versions.js'
import type { EngineRunContext, EngineRunResult } from './types.js'

const exec = promisify(execFile)

export function mediaSource(input: string, versionId?: string): string {
  const file = path.resolve(input)
  if (versionId) {
    const source = getArtworkVersion(versionId)
    if (!source || source.fullPath !== file) throw new Error('输入与所选作品版本不一致，请重新选择。')
    assertInsideRoot(file, getActiveOutputRoot(), '作品原件')
  } else {
    assertDataFile(file, '输入素材')
  }
  if (!fs.statSync(file).isFile()) throw new Error('请选择有效的媒体文件。')
  return file
}

export function pngSize(file: string) {
  const header = Buffer.alloc(24)
  const fd = fs.openSync(file, 'r')
  try {
    if (fs.readSync(fd, header) !== header.length || header.toString('hex', 0, 8) !== '89504e470d0a1a0a') {
      throw new Error('超分输出的 PNG 文件无效。')
    }
    return { width: header.readUInt32BE(16), height: header.readUInt32BE(20) }
  } finally {
    fs.closeSync(fd)
  }
}

export async function mediaWeights(id: string, index?: number): Promise<string[]> {
  const asset = MEDIA_ASSETS.find((a) => a.id === id)
  if (!asset) throw new Error('未知媒体组件')
  const files = index === undefined ? asset.files : [asset.files[index]]
  return Promise.all(files.map(async (file) => {
    const full = assertInsideRoot(path.join(file.targetDir, file.filename), MODEL_DIRS[asset.engine], '媒体模型')
    const status = await inspectCatalogFile(file)
    if (!status.installed) throw new Error(status.error || '请在「引擎与模型」中安装 ' + asset.name)
    return full
  }))
}

export async function probeClip(file: string, signal: AbortSignal, decode = false) {
  const exe = assertEngineBinary('tela', 'ffprobe.exe')
  const { stdout, stderr } = await exec(exe, ['-v', 'error', decode ? '-count_frames' : '-count_packets', '-show_entries',
    'stream=codec_type,width,height,nb_read_frames,nb_read_packets,nb_frames,avg_frame_rate,duration', '-of', 'json', file],
  { signal, windowsHide: true, timeout: 120000 })
  if (decode && stderr.trim()) throw new Error('成片解码异常，未写入作品库。' + stderr.trim().slice(-240))
  const streams = JSON.parse(stdout).streams as Array<{ codec_type: string; width: number; height: number;
    nb_frames?: string; nb_read_frames?: string; nb_read_packets?: string; avg_frame_rate: string; duration?: string }>
  const video = streams.find((s) => s.codec_type === 'video')
  if (!video) throw new Error('文件里没有可处理的视频画面。')
  const [num, den] = video.avg_frame_rate.split('/').map(Number)
  const frames = decode ? Number(video.nb_read_frames) : Number(video.nb_frames) || Number(video.nb_read_packets)
  const fps = num / den
  if (!(frames > 0 && fps > 0 && Number.isFinite(fps))) throw new Error('无法读取原片的帧数或帧率。')
  const audio = streams.find((s) => s.codec_type === 'audio')
  if (decode && audio && !(Number(audio.nb_read_frames) > 0)) throw new Error('成片音轨没有可解码内容。')
  return { frames, fps, width: video.width, height: video.height, duration: Number(video.duration) || frames / fps,
    subtitles: streams.some((s) => s.codec_type === 'subtitle' && Number(s.nb_frames || s.nb_read_packets || s.nb_read_frames) > 0),
    audio: Boolean(audio), audioDuration: Number(audio?.duration) || undefined }
}

type Clip = Omit<Awaited<ReturnType<typeof probeClip>>, 'subtitles'> & { subtitles?: boolean }

export async function replaceClip(ctx: EngineRunContext, source: string, segment: string, output: string) {
  const { request, signal, profile } = ctx
  const original = await probeClip(source, signal)
  const patch = await probeClip(segment, signal, true)
  verifyVideo({ request: { ...request, editStartFrame: undefined, audioMode: 'off' }, profile }, patch, original)
  const start = request.editStartFrame!
  if (start + patch.frames > Math.round(original.duration * 24)) throw new Error('所选片段超出原片时长。')
  // 用原片的时间轴合成，避免把整段 30/60 fps 素材都转成 24 fps。
  const filter = '[0:v]setpts=PTS-STARTPTS[base];[1:v]scale=' + original.width + ':' + original.height +
    ',setsar=1,setpts=PTS-STARTPTS+' + start + '/24/TB[part];[base][part]overlay=eof_action=repeat:enable=\'gte(t,' +
    start + '/24)*lt(t,' + (start + patch.frames) + '/24)\'[out]'
  const audio = request.audioMode !== 'off' && original.audio ? ['-map', '0:a:0', '-c:a', 'aac', '-af', 'apad', '-shortest'] : ['-an']
  await exec(assertEngineBinary('tela', 'ffmpeg.exe'), ['-v', 'error', '-nostdin', '-n', '-i', source, '-i', segment,
    '-filter_complex', filter, '-map', '[out]', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p', '-fps_mode', 'passthrough',
    ...audio, '-map_metadata', '-1', output], { signal, windowsHide: true })
}

export function verifyVideo({ request, profile }: Pick<EngineRunContext, 'request' | 'profile'>, video: Clip, original?: Clip) {
  const edit = request.mode === 'tela-video-edit'
  const render = edit || request.mode === 'tela-video'
  const interpolate = request.mode === 'tela-interpolate'
  const whole = edit && request.editStartFrame !== undefined
  const generated = render && !whole
  const frames = request.shots ? request.shots.reduce((n, s) => n + h3FrameCount(s.frames), 0)
    : generated ? h3FrameCount(request.frames ?? profile.tela.defaultVideoFrames) : original!.frames * (interpolate ? 2 : 1)
  if (video.frames !== frames) throw new Error(`成片为 ${video.frames} 帧，预期 ${frames} 帧，未写入作品库。`)
  const dub = request.mode === 'tela-dub'
  const scale = interpolate || whole || dub ? 1 : 2
  const width = generated ? request.width ?? profile.tela.defaultVideoWidth : original!.width * scale
  const height = generated ? request.height ?? profile.tela.defaultVideoHeight : original!.height * scale
  const fps = generated ? 24 : original!.fps * (interpolate ? 2 : 1)
  if (video.width !== width || video.height !== height) throw new Error('成片尺寸与预期不符，未写入作品库。')
  if (Math.abs(video.fps - fps) > 0.1) throw new Error('成片帧率与预期不符，未写入作品库。')
  const duration = generated ? frames / fps : original!.duration
  if (Math.abs(video.duration - duration) > 1 / (generated ? fps : original!.fps) + 0.01) {
    throw new Error('成片时长与预期不符，请检查源视频帧率。')
  }
  const expectedAudio = dub && request.dubPath ? true : render && request.audioMode === 'off' ? false : original?.audio
    ?? (request.audioMode === 'sync' || request.audioMode === 'keep' ? true : undefined)
  if (expectedAudio !== undefined && video.audio !== expectedAudio) {
    throw new Error(expectedAudio ? '成片缺少预期的音轨。' : '成片包含意外音轨。')
  }
  if ((render || dub) && video.audioDuration && Math.abs(video.audioDuration - duration) > 0.15) throw new Error('成片音轨时长与画面不符。')
  if (request.subtitlePath && !video.subtitles) throw new Error('成片缺少预期字幕。')
}

export async function checkVideo(ctx: EngineRunContext, output: string) {
  const { request, signal } = ctx
  const video = await probeClip(output, signal, true)
  const original = request.mode === 'tela-video' ? undefined
    : await probeClip(mediaSource(request.videoInputPath || request.upscaleInputPath!, request.sourceVersionId), signal)
  verifyVideo(ctx, video, original)
  ctx.onLog(`[视频核对] ${video.width}×${video.height} · ${video.frames} 帧 · ${video.fps.toFixed(2)} fps · ${video.audio ? '有音轨' : '无音轨'}`)
  return video
}

type MediaScript = 'run.py' | 'portrait.py'

export function mediaToolFiles(file: MediaScript) {
  if (file !== 'run.py' && file !== 'portrait.py') throw new Error('不支持的媒体工具。')
  const python = assertInsideRoot(path.join(RUNTIME_ROOT, 'media-tools/Scripts/python.exe'), RUNTIME_ROOT)
  const script = assertInsideRoot(path.join(PROJECT_ROOT, 'scripts/media-tools', file), PROJECT_ROOT)
  for (const target of [python, script]) {
    const stat = fs.statSync(target, { throwIfNoEntry: false })
    if (!stat?.isFile() || !stat.size) return undefined
  }
  return { python, script }
}

export async function runMediaTool(
  ctx: Pick<EngineRunContext, 'signal' | 'tempDir'> & Partial<Pick<EngineRunContext, 'onLog'>>,
  args: string[], file: MediaScript = 'run.py'
): Promise<string> {
  ctx.signal.throwIfAborted()
  const files = mediaToolFiles(file)
  if (!files) throw new Error('请先运行 scripts/install-media-tools.ps1，安装工坊独立媒体工具。')
  const { python, script } = files
  fs.mkdirSync(ctx.tempDir, { recursive: true })
  const child = exec(python, ['-I', '-B', '-X', 'utf8', '-u', script, ...args], {
    cwd: ctx.tempDir, signal: ctx.signal, windowsHide: true,
    env: { ...process.env, HF_HUB_OFFLINE: '1', CUDA_VISIBLE_DEVICES: '', TMP: ctx.tempDir, TEMP: ctx.tempDir }
  })
  child.child.stderr?.on('data', (data) => {
    for (const line of String(data).split(/\r?\n/)) if (line.trim()) ctx.onLog?.(line.trim())
  })
  try {
    const { stdout } = await child
    return stdout.trim().split(/\r?\n/).at(-1) || ''
  } catch (error) {
    if (ctx.signal.aborted) throw new Error('任务已取消')
    const err = error as { stderr?: string; message?: string }
    throw new Error('媒体处理失败，' + (err.stderr || err.message || '').trim().slice(-500))
  }
}

export async function dubClip(ctx: EngineRunContext): Promise<EngineRunResult> {
  const { request, signal, outputDir } = ctx
  const source = mediaSource(request.videoInputPath!, request.sourceVersionId)
  const clip = await probeClip(source, signal)
  const dubbing = request.dubPath && assertInsideRoot(request.dubPath, INPUTS_ROOT, '配音文件')
  const subtitles = request.subtitlePath && assertInsideRoot(request.subtitlePath, INPUTS_ROOT, '字幕文件')
  const args = ['-v', 'error', '-nostdin', '-n', '-i', source]
  if (dubbing) {
    const { stdout } = await exec(assertEngineBinary('tela', 'ffprobe.exe'), ['-v', 'error', '-f', 'wav', '-show_entries',
      'stream=duration,codec_name', '-of', 'json', dubbing], { signal, windowsHide: true })
    const audio = JSON.parse(stdout).streams?.[0]
    if (audio?.codec_name !== 'pcm_s16le' || !(Number(audio.duration) > 0)) throw new Error('请使用有效的 PCM16 WAV 配音。')
    if (Number(audio.duration) > clip.duration + 0.001) throw new Error('配音长于原片，请缩短台词或延长画面。')
    args.push('-f', 'wav', '-i', dubbing)
  }
  if (subtitles) {
    if (fs.statSync(subtitles).size > 1024 * 1024) throw new Error('字幕文件过大，请分段导出。')
    const srt = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(subtitles))
    let end = 0
    for (const block of srt.trim().split(/\r?\n\s*\r?\n/)) {
      const lines = block.split(/\r?\n/)
      const range = lines[1]?.split(/\s+-->\s+/).map((time) => {
        if (!/^\d{2,}:[0-5]\d:[0-5]\d,\d{3}$/.test(time)) return NaN
        const [h, m, s, ms] = time.split(/[:,]/).map(Number)
        return h * 3600 + m * 60 + s + ms / 1000
      })
      if (!/^\d+$/.test(lines[0]) || !lines[2]?.trim() || range?.length !== 2 ||
          !(range[0] >= end && range[1] > range[0] && range[1] <= clip.duration + 0.001)) {
        throw new Error('字幕格式、先后顺序或时长不符，请按原片时间轴导出 SRT。')
      }
      end = range[1]
    }
    args.push('-f', 'srt', '-i', subtitles)
  }
  args.push('-map', '0:v:0', '-c:v', 'copy', '-map', dubbing ? '1:a:0' : '0:a:0?', '-c:a', 'aac')
  if (dubbing) args.push('-af', 'apad')
  if (subtitles) args.push('-map', dubbing ? '2:s:0' : '1:s:0', '-c:s', 'mov_text', '-disposition:s:0', 'default')
  const outputPath = path.join(outputDir, 'dubbed.mp4')
  const commandPreview = 'FFmpeg · 原画面' + (dubbing ? ' + 配音' : ' + 沿用原声') + (subtitles ? ' + 可关闭字幕' : '')
  if (request.dryRun) return { outputPath: '', mediaType: 'video', commandPreview, dryRunOnly: true, stdoutSummary: '素材及时间轴已核对' }
  await exec(assertEngineBinary('tela', 'ffmpeg.exe'), [...args, '-map_metadata', '-1', '-t', String(clip.duration), outputPath],
    { signal, windowsHide: true })
  return { outputPath, mediaType: 'video', commandPreview, models: ['FFmpeg'] }
}

export async function processMedia(ctx: EngineRunContext): Promise<EngineRunResult> {
  const { request, outputDir, tempDir } = ctx
  const video = request.mode === 'tela-interpolate'
  const standalone = request.mode !== 'krea2-ref'
  const method = video ? 'rife' : request.controlType!
  const input = mediaSource(video ? request.videoInputPath! : standalone ? request.canvasPath! : request.refPaths![0],
    standalone ? request.sourceVersionId : undefined)
  const models = video ? await mediaWeights('tela-interpolate') :
    method === 'lineart' || method === 'coarse' ? await mediaWeights('control-lineart', method === 'coarse' ? 1 : 0) :
    await mediaWeights('control-' + method)
  const dir = standalone ? outputDir : tempDir
  fs.mkdirSync(dir, { recursive: true })
  const output = path.join(dir, video ? 'output_rife.mp4' : method + '.png')
  const args = [method, input, output, ...models]
  if (video) args.push(assertEngineBinary('tela', 'ffmpeg.exe'), assertEngineBinary('tela', 'ffprobe.exe'))
  const commandPreview = 'media-tools ' + args.map((arg) => JSON.stringify(arg)).join(' ')
  const mediaType = video ? 'video' : 'image'
  ctx.onLog('[媒体工具] ' + (video ? 'RIFE 2× 插帧' : '控制图提取 · ' + method))
  if (request.dryRun) args.push('--check')
  const summary = await runMediaTool(ctx, args)
  if (request.dryRun) return { outputPath: '', mediaType, commandPreview, dryRunOnly: true, stdoutSummary: summary }
  if (!fs.statSync(output).size) throw new Error('媒体处理未生成有效文件。')
  const { width, height } = JSON.parse(summary)
  return { outputPath: output, mediaType, commandPreview, imageSize: { width, height }, models: models.map((p) => path.basename(p)) }
}
