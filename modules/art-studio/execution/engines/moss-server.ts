import { spawn } from 'node:child_process'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { ENGINE_DIRS } from '../../config.js'
import type { EngineRunContext } from './types.js'

interface MossReport {
  seed_used: number
  steps_run: number
  loras: { file: string; strength: number; adapters: number }[]
  references: { count: number }
  plan?: { explanation?: string }
}

export async function runMossServer(
  { request, signal, onLog }: EngineRunContext,
  exe: string,
  load: Record<string, unknown>,
  params: Record<string, unknown>
): Promise<{ summary: string; report?: MossReport }> {
  if (signal.aborted) throw new Error('任务已取消')
  return new Promise((resolve, reject) => {
    const cwd = path.dirname(exe)
    const child = spawn(exe, ['--parent-pid', String(process.pid)], {
      cwd, windowsHide: true,
      env: { ...process.env, PATH: `${cwd};${ENGINE_DIRS.moss};${process.env.PATH || ''}` }
    })
    let method = request.dryRun ? 'check' : 'load'
    let accepted = false
    let summary = ''
    let report: MossReport | undefined
    let failure: Error | undefined
    let stderr = ''
    const fail = (error: Error) => {
      if (failure) return
      failure = error
      child.kill('SIGKILL')
    }
    const abort = () => fail(new Error('任务已取消'))
    signal.addEventListener('abort', abort, { once: true })
    let timer = setTimeout(() => fail(new Error('moss-server 长时间未返回进度')), 600_000)
    child.on('error', fail)
    child.stdin.on('error', fail)
    child.stderr.setEncoding('utf8').on('data', text => { stderr = (stderr + text).slice(-500) })
    child.on('close', code => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
      if (failure) return reject(failure)
      if (code !== 0 || !summary) return reject(new Error(`moss-server 未正常完成 (exit ${code}) ${stderr}`))
      resolve({ summary, report })
    })

    const send = (data: Record<string, unknown>) =>
      child.stdin.write(JSON.stringify({ id: method, method, params: data }) + '\n')
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity })
    lines.on('error', fail)
    lines.on('line', line => {
      if (!line.trim() || failure || summary) return
      try {
        const msg = JSON.parse(line)
        if (msg.error) throw new Error(msg.error.message || 'MOSS 引擎执行失败')
        if (msg.event === 'log') return onLog(String(msg.message))
        if (msg.id !== method) throw new Error('moss-server 返回了不匹配的任务编号')
        timer.refresh()
        if (msg.event === 'progress') {
          const stage = msg.phase === 'denoise' ? `step ${msg.step}/${msg.total_steps}` :
            msg.phase === 'decode' ? 'VAE decode' : msg.phase
          return onLog(`[MOSS] ${stage}`)
        }
        if (msg.event === 'plan' || msg.event === 'preview') return
        if (method === 'check') {
          if (msg.result?.ok !== true) throw new Error(msg.result?.error?.message || 'MOSS 预检未通过')
          summary = ['MOSS 双图预检通过', msg.result.explanation, ...(msg.result.warnings || []),
            ...(msg.result.notes || [])].filter(Boolean).join('\n')
        } else if (method === 'load') {
          if (!msg.result?.model) throw new Error('MOSS 未确认加载模型')
          method = 'generate'
          send(params)
          return
        } else if (msg.result?.accepted === true) {
          accepted = true
          return
        } else {
          if (msg.status === 'cancelled') throw new Error('任务已取消')
          if (!accepted || msg.event !== 'done' || msg.status !== 'ok' || !msg.image || msg.image !== params.output)
            throw new Error('MOSS 未确认生成指定图片')
          const r: MossReport = msg.report
          if (!Number.isInteger(r?.seed_used) || !Number.isInteger(r.steps_run) || r.steps_run < 1 ||
              !Number.isInteger(r.references?.count) || !Array.isArray(r.loras) ||
              !r.loras.every(l => typeof l?.file === 'string' && Number.isFinite(l.strength) && Number.isInteger(l.adapters)))
            throw new Error('MOSS 成品缺少有效的生成报告')
          report = r
          // 2.4 的 references.count 只统计编辑参考，视觉编码结果另列在执行说明里。
          const vision = r.plan?.explanation?.split('\n').find(line => line.startsWith('Vision references:'))
          if (vision) onLog('[MOSS] ' + vision)
          summary = [`MOSS 生成完成，种子 ${r.seed_used}，采样 ${r.steps_run} 步`, ...(msg.warnings || [])].join('\n')
        }
        // 关闭输入会取消未完成的生成，必须等到 done。
        child.stdin.end()
        clearTimeout(timer)
        timer = setTimeout(() => fail(new Error('moss-server 退出超时')), 10_000)
      } catch (err) {
        fail(err instanceof Error ? err : new Error(String(err)))
      }
    })
    send(request.dryRun ? { load, generate: params } : load)
  })
}
