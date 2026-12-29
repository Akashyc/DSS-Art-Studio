import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { it } from 'node:test'
import type { DownloadState } from '../modules/art-studio/execution/downloader.js'

it('NVFP4 重试仅重置超长或校验失败的下载断点，保留暂停进度、手工来源及成品', async t => {
  // Use an in-memory file view. No large fixture, subprocess or network request.
  const root = path.join(os.tmpdir(), 'dss-nvfp4-mock-' + process.pid)
  const original = process.env.DSS_ART_TEST_ROOT
  process.env.DSS_ART_TEST_ROOT = root
  t.after(() => {
    if (original === undefined) delete process.env.DSS_ART_TEST_ROOT
    else process.env.DSS_ART_TEST_ROOT = original
  })
  const { NVFP4_MODEL } = await import('../modules/art-studio/rules/catalog.js')
  const { KREA_NVFP4_SOURCE } = await import('../modules/art-studio/rules/media-modes.js')
  const { downloadManager } = await import('../modules/art-studio/execution/downloader.js')
  assert.ok(NVFP4_MODEL.targetDir.startsWith(root + path.sep))
  const dest = path.join(NVFP4_MODEL.targetDir, NVFP4_MODEL.filename)
  const part = dest + '.dss-part'
  const manual = path.join(NVFP4_MODEL.targetDir, KREA_NVFP4_SOURCE)
  const id = 'krea2-turbo-nvfp4'
  const full = 7673668448
  const files = new Map<string, number>()
  const requests: (string | undefined)[] = []
  const stat = (p: string) => files.has(p) ? {
    size: files.get(p)!, nlink: 1, isFile: () => true, isSymbolicLink: () => false
  } : undefined
  t.mock.method(fs, 'existsSync', (p: string) => files.has(p) || /python\.exe|krea_nvfp4\.py/.test(p))
  t.mock.method(fs, 'statSync', stat)
  t.mock.method(fs, 'lstatSync', stat)
  t.mock.method(fs, 'realpathSync', (p: string) => p)
  t.mock.method(fs, 'mkdirSync', () => {})
  t.mock.method(fs, 'statfsSync', () => ({ bavail: files.has(manual) ? 0 : 3 * full, bsize: 1 }))
  t.mock.method(fs, 'createReadStream', () => Readable.from([Buffer.from('bad digest')]))
  t.mock.method(fs, 'unlinkSync', (p: string) => { assert.equal(p, part); files.delete(p) })
  t.mock.method(fs, 'createWriteStream', () => { throw new Error('unexpected write') })
  t.mock.method(https, 'request', (options: { headers: { Range?: string } }, respond: (response: unknown) => void) => {
    requests.push(options.headers.Range)
    if (options.headers.Range) return Object.assign(new EventEmitter(), {
      end: () => respond({ statusCode: 206, headers: { 'content-range': `bytes 0-80/${full}` }, destroy() {} })
    })
    throw new Error('mock offline')
  })
  const attempt = (pauseAt?: DownloadState['status']) => new Promise<DownloadState>(resolve => {
    function update(state: DownloadState) {
      if (state.status === pauseAt) downloadManager.pause(id)
      if (state.status === 'failed' || state.status === 'paused') {
        downloadManager.off('update', update)
        resolve(state)
      }
    }
    downloadManager.on('update', update)
    downloadManager.enqueue(id)
  })

  files.set(part, full + 4)
  assert.equal((await attempt()).error, 'mock offline')
  assert.ok(!files.has(part))
  files.set(part, full)
  assert.equal((await attempt('verifying')).status, 'paused')
  assert.equal(files.get(part), full)
  assert.equal((await attempt()).error, 'mock offline')
  assert.ok(!files.has(part))
  files.set(part, 81)
  assert.equal((await attempt('downloading')).status, 'paused')
  const resumed = await attempt()
  assert.equal(resumed.downloadedBytes, 81)
  assert.match(resumed.error!, /续传范围不匹配/)
  assert.equal(files.get(part), 81)
  files.set(part, full + 4)
  files.set(manual, full)
  assert.match((await attempt()).error!, /可用磁盘/)
  files.set(dest, 1024)
  assert.match((await attempt()).error!, /大小不匹配/)
  assert.deepEqual([...files.values()], [full + 4, full, 1024])
  assert.deepEqual(requests, [undefined, undefined, 'bytes=81-'])
})
