import React, { useEffect, useRef, useState } from 'react'

import { TerminalButton, ModuleSwitch } from '../nexus'
import type { ArtworkVersion } from '../types'

interface VideoCompareProps {
  a: ArtworkVersion
  b: ArtworkVersion
}

export function comparisonTimeline(a: Pick<ArtworkVersion, 'output' | 'params'>, durationA: number, durationB: number) {
  const duration = Math.min(durationA, durationB)
  if (!Number.isFinite(duration) || duration <= 0) return null
  const actual = a.output?.fps || Number(a.params.fps) || (a.output?.frames || 0) / durationA
  const fps = Number.isFinite(actual) && actual > 0 ? actual : null
  // 旧版没有帧率时，仅允许按百分之一秒定位。
  const rate = fps || 100
  const last = Math.max(0, Math.ceil(duration * rate - 1e-6) - 1)
  return { fps, rate, last: a.output?.frames ? Math.min(last, a.output.frames - 1) : last }
}

export function VideoCompare({ a, b }: VideoCompareProps) {
  const left = useRef<HTMLVideoElement>(null)
  const right = useRef<HTMLVideoElement>(null)
  const [timeline, setTimeline] = useState<ReturnType<typeof comparisonTimeline>>(null)
  const [frame, setFrame] = useState(0)
  const [start, setStart] = useState(0)
  const [end, setEnd] = useState(0)
  const [loop, setLoop] = useState(true)
  const [playing, setPlaying] = useState(false)
  const [error, setError] = useState('')
  const { fps, rate, last } = timeline || { fps: null, rate: 1, last: 0 }
  const stamp = (n: number) => `${(n / rate).toFixed(3)} 秒`
  const position = (n: number) => (fps ? `第 ${n + 1} 帧 · ${stamp(n)}` : stamp(n))

  useEffect(() => {
    const pair = [left.current!, right.current!]
    pair[0].src = `/files/outputs/${a.relativePath}`
    pair[1].src = `/files/outputs/${b.relativePath}`
    return () => {
      for (const video of pair) {
        video.pause()
        video.removeAttribute('src')
        video.load()
      }
    }
  }, [a.relativePath, b.relativePath])

  const ready = () => {
    const next = comparisonTimeline(a, left.current!.duration, right.current!.duration)
    if (!next) return
    setTimeline(next)
    setEnd(next.last)
  }

  const pause = () => {
    left.current?.pause()
    right.current?.pause()
    setPlaying(false)
  }

  const seek = React.useCallback(
    (index: number) => {
      const next = Math.min(last, Math.max(0, index))
      left.current!.currentTime = right.current!.currentTime = next / rate
      setFrame(next)
    },
    [last, rate]
  )

  const play = () => {
    const primary = left.current!
    const secondary = right.current!
    setPlaying(true)
    Promise.all([primary.play(), secondary.play()]).catch((e) => {
      if (e.name === 'AbortError' || left.current !== primary) return
      pause()
      setError('视频播放失败，请检查两个版本的文件及浏览器格式支持。')
    })
  }

  useEffect(() => {
    if (!playing) return
    const primary = left.current!
    const secondary = right.current!
    let timer: number
    const sync = () => {
      if (left.current !== primary || right.current !== secondary) return
      const current = Math.floor(primary.currentTime * rate + 1e-6)
      if (current > end || primary.ended || secondary.ended) {
        if (!loop) {
          pause()
          seek(end)
          return
        }
        seek(start)
        if (primary.paused || secondary.paused) play()
      } else {
        setFrame(current)
        if (!secondary.seeking && Math.abs(primary.currentTime - secondary.currentTime) >= 1 / rate) {
          secondary.currentTime = primary.currentTime
        }
      }
      timer = requestAnimationFrame(sync)
    }
    timer = requestAnimationFrame(sync)
    return () => cancelAnimationFrame(timer)
  }, [playing, loop, start, end, rate, seek])

  const move = (index: number) => {
    pause()
    seek(index)
  }

  return (
    <div style={{ overflowY: 'auto' }}>
      <div className="row-2">
        {[a, b].map((version, i) => (
          <video
            key={version.id}
            ref={i ? right : left}
            aria-label={i ? '视频 B' : '视频 A'}
            muted
            playsInline
            disablePictureInPicture
            disableRemotePlayback
            preload="auto"
            style={{ width: '100%', height: 'min(42vh, 300px)', objectFit: 'contain', background: '#05070d', borderRadius: 4 }}
            onLoadedMetadata={ready}
            onError={() => {
              pause()
              setError(`视频 ${i ? 'B' : 'A'} 载入失败，请检查文件是否可用。`)
            }}
          />
        ))}
      </div>
      {error ? (
        <p role="alert" style={{ color: 'var(--err)' }}>
          {error}
        </p>
      ) : !timeline ? (
        <p className="card-sub">正在读取两个视频的时长…</p>
      ) : (
        <>
          <div className="actions-bar">
            <TerminalButton
              small
              primary
              onClick={() => {
                if (playing) return move(frame)
                if (frame < start || frame >= end) seek(start)
                play()
              }}
            >
              {playing ? '暂停' : '同步播放'}
            </TerminalButton>
            <TerminalButton small disabled={!fps || !frame} onClick={() => move(frame - 1)}>
              上一帧
            </TerminalButton>
            <TerminalButton small disabled={!fps || frame >= last} onClick={() => move(frame + 1)}>
              下一帧
            </TerminalButton>
            <span className="mono">{position(frame)}</span>
            <label className="card-sub">
              <ModuleSwitch checked={loop} onChange={(e) => setLoop(e.target.checked)} /> 片段循环
            </label>
          </div>
          <input
            type="range"
            style={{ width: '100%', marginTop: 14 }}
            min={0}
            max={last}
            step={1}
            value={frame}
            aria-label="同步定位"
            aria-valuetext={position(frame)}
            onChange={(e) => move(Number(e.target.value))}
          />
          <div className="actions-bar" style={{ marginTop: 8 }}>
            <TerminalButton
              small
              disabled={frame > end}
              onClick={() => {
                move(frame)
                setStart(frame)
              }}
            >
              设为起点
            </TerminalButton>
            <TerminalButton
              small
              disabled={frame < start}
              onClick={() => {
                move(frame)
                setEnd(frame)
              }}
            >
              设为终点
            </TerminalButton>
            <span className="mono">
              {stamp(start)} 至 {stamp(end)}
            </span>
            <TerminalButton
              small
              onClick={() => {
                setStart(0)
                setEnd(last)
              }}
            >
              恢复全段
            </TerminalButton>
          </div>
          <p className="card-sub">静音对齐两个版本的共同时间段。{fps ? `按 A 的 ${Number(fps.toFixed(3))} fps 逐帧定位。` : 'A 未记录帧率，仅按时间定位。'}</p>
        </>
      )}
    </div>
  )
}
