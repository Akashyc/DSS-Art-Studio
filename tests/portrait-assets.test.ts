import './isolated-root.js'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import https from 'node:https'
import path from 'node:path'
import { Readable } from 'node:stream'
import { it } from 'node:test'
import { PROJECT_ROOT } from '../modules/art-studio/config.js'
import { getFullAssetInventory, scanCatalog } from '../modules/art-studio/execution/assets.js'
import { downloadManager, type DownloadState } from '../modules/art-studio/execution/downloader.js'
import { getCatalogEntry, PORTRAIT_ASSETS, PORTRAIT_MODEL_DIR } from '../modules/art-studio/rules/catalog.js'
import { getHardwareProfile, HARDWARE_PROFILES, RAM_TIERS_GB } from '../modules/art-studio/rules/hardware.js'
import { installationFor, presetsForProfile } from '../modules/art-studio/rules/model-profiles.js'

assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)

it('两款去背模型可单独补装，不进入任一显存和内存档位的必装清单', async () => {
  const inventory = await getFullAssetInventory()
  assert.equal(inventory.drawingFeatures.portrait, true)
  assert.equal(PORTRAIT_MODEL_DIR, path.join(PROJECT_ROOT, 'data/models/portrait'))
  const ids = ['portrait-anime', 'portrait-matting']
  assert.deepEqual(PORTRAIT_ASSETS.map(entry => entry.id), ids)
  for (const [id, filename, size] of [
    ['portrait-anime', 'isnetis.onnx', 176069933],
    ['portrait-matting', 'birefnet.onnx', 972667742]
  ] as const) {
    const entry = getCatalogEntry(id)!
    assert.equal(entry.kind, 'processor')
    assert.equal(entry.recommended, false)
    assert.equal(entry.files.length, 1)
    const file = entry.files[0]
    assert.equal(file.targetDir, PORTRAIT_MODEL_DIR)
    assert.equal(file.filename, filename)
    assert.equal(file.expectedSize, size)
    assert.match(file.sha256!, /^[a-f0-9]{64}$/)
    assert.equal(inventory.catalog.find(row => row.entry.id === id)?.installed, false)
  }
  for (const profile of HARDWARE_PROFILES) for (const ram of [null, ...RAM_TIERS_GB]) {
    const presets = presetsForProfile(getHardwareProfile(profile.id, ram))
    const required = Object.values(installationFor(presets)).flat()
    assert.ok(ids.every(id => !required.includes(id)))
  }
})

it('按需下载走各自的来源，校验失败不发布模型', async t => {
  const urls: string[] = []
  t.mock.method(https, 'request', (options: { hostname: string; path: string }, respond: (response: unknown) => void) => {
    urls.push(options.hostname + options.path)
    return Object.assign(new EventEmitter(), {
      end: () => respond(Object.assign(Readable.from([Buffer.from('bad')]), { statusCode: 200, headers: { 'content-length': '3' } }))
    })
  })
  for (const entry of PORTRAIT_ASSETS) {
    const state = await new Promise<DownloadState>(resolve => {
      function update(row: DownloadState) {
        if (!['completed', 'failed'].includes(row.status)) return
        downloadManager.off('update', update)
        resolve(row)
      }
      downloadManager.on('update', update)
      downloadManager.enqueue(entry.id)
    })
    assert.equal(state.status, 'failed')
    assert.match(state.error!, /SHA-256/)
    assert.deepEqual(fs.readdirSync(PORTRAIT_MODEL_DIR), [])
  }
  assert.deepEqual(urls, [
    'huggingface.co/skytnt/anime-seg/resolve/main/isnetis.onnx',
    'github.com/ZhengPeng7/BiRefNet/releases/download/v1/BiRefNet-matting-epoch_100.onnx'
  ])
})

it('手动放置后逐件复扫，损坏的去背模型不影响另一款的可用状态', async () => {
  const fixtures = PORTRAIT_ASSETS.map(entry => ({
    ...entry, files: [{ ...entry.files[0], expectedSize: 4, sha256: createHash('sha256').update('good').digest('hex') }]
  }))
  fs.mkdirSync(PORTRAIT_MODEL_DIR, { recursive: true })
  const [anime, matting] = fixtures.map(entry => path.join(PORTRAIT_MODEL_DIR, entry.files[0].filename))
  fs.writeFileSync(anime, 'good')
  fs.writeFileSync(matting, 'bad')
  const initial = await scanCatalog(fixtures)
  assert.deepEqual(initial.map(row => row.installed), [true, false])
  assert.match(initial[1].files[0].error!, /文件大小/)
  fs.writeFileSync(matting, 'oops')
  assert.match((await scanCatalog(fixtures))[1].files[0].error!, /SHA-256/)
  fs.writeFileSync(matting, 'good')
  fs.utimesSync(matting, 1, 1)
  assert.deepEqual((await scanCatalog(fixtures)).map(row => row.installed), [true, true])
})
