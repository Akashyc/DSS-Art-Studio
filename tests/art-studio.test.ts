import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { DATA_ROOT } from '../modules/art-studio/config.js'
import {
  createAlbum,
  deleteAlbum,
  listAlbumsForClient,
  lockAllAlbums,
  modifyAlbumItems,
  pruneDeletedArtworkFromAlbums,
  unlockAlbum,
  updateAlbum
} from '../modules/art-studio/execution/albums.js'
import { loadResidentSettings, residentManager, saveResidentSettings } from '../modules/art-studio/execution/resident.js'
import { addDatasetImage, applyTriggerToDataset, createDataset, deleteDataset } from '../modules/art-studio/execution/training-datasets.js'
import { deleteArtworkVersion, getArtworkVersion } from '../modules/art-studio/execution/versions.js'
import { HARDWARE_PROFILES } from '../modules/art-studio/rules/hardware.js'
import { assertInsideRoot, validateGenerationRequest, ValidationError } from '../modules/art-studio/rules/validator.js'

const vram8g = HARDWARE_PROFILES.find((p) => p.id === 'vram-8g')!

describe('DSS-Art-Studio 核心规则与隔离校验', () => {
  it('assertInsideRoot 允许目录内路径并拒绝目录穿越与外部路径', () => {
    const inside = path.join(DATA_ROOT, 'inputs', 'test.png')
    assert.equal(assertInsideRoot(inside, DATA_ROOT), path.resolve(inside))

    assert.throws(
      () => assertInsideRoot(path.join(DATA_ROOT, '..', '..', 'Windows', 'win.ini'), DATA_ROOT),
      ValidationError
    )
    assert.throws(() => assertInsideRoot(os.tmpdir(), DATA_ROOT), ValidationError)
  })

  it('validateGenerationRequest 校验 Tela 32px 对齐与 Krea2 16px 对齐', () => {
    assert.doesNotThrow(() =>
      validateGenerationRequest(
        { engine: 'tela', mode: 'tela-image', prompt: 'sunset cat', width: 768, height: 1024, steps: 4 },
        vram8g
      )
    )
    assert.throws(
      () =>
        validateGenerationRequest(
          { engine: 'tela', mode: 'tela-image', prompt: 'sunset cat', width: 1920, height: 1080, steps: 4 },
          vram8g
        ),
      ValidationError
    )
    assert.doesNotThrow(() =>
      validateGenerationRequest(
        { engine: 'krea2', mode: 'krea2-txt2img', prompt: 'anime portrait', width: 768, height: 1024, steps: 8, batchCount: 4 },
        vram8g
      )
    )
    assert.throws(
      () =>
        validateGenerationRequest(
          { engine: 'krea2', mode: 'krea2-txt2img', prompt: '   ', width: 768, height: 1024, steps: 8 },
          vram8g
        ),
      ValidationError
    )
  })

  it('versions 读写拒绝非法作品 ID 路径穿越', () => {
    assert.equal(getArtworkVersion('../secret'), undefined)
    assert.equal(getArtworkVersion('a/b'), undefined)
    assert.equal(deleteArtworkVersion('..\\secret'), false)
  })
})

describe('DSS-Art-Studio 常驻热缓存配置', () => {
  const backup = loadResidentSettings()
  const settingsPath = path.join(DATA_ROOT, 'settings', 'resident-settings.json')
  const existedBefore = fs.existsSync(settingsPath)

  after(() => {
    if (existedBefore) {
      saveResidentSettings(backup)
    } else {
      fs.rmSync(settingsPath, { force: true })
    }
  })

  it('可正确保存并读取 Krea2/Tela 常驻开关与闲置时长', () => {
    const saved = saveResidentSettings({ enabled: true, idleUnloadMinutes: 10, keepKrea2: true, keepTela: false })
    assert.equal(saved.enabled, true)
    assert.equal(saved.idleUnloadMinutes, 10)
    assert.equal(saved.keepKrea2, true)
    assert.equal(saved.keepTela, false)

    const status = residentManager.getStatus()
    assert.equal(status.settings.idleUnloadMinutes, 10)
    assert.equal(status.activeEngine, null)
  })
})

describe('DSS-Art-Studio 训练集管理与触发词写入', () => {
  let dsId = ''
  after(() => {
    if (dsId) deleteDataset(dsId)
  })

  it('可创建训练集、添加图片、批量写入触发词并安全清理', () => {
    const ds = createDataset('测试人物集', 'character', 'test_oc_v1')
    dsId = ds.id
    assert.equal(ds.imageCount, 0)

    const updated = addDatasetImage(ds.id, 'sample1.png', Buffer.from([0x89, 0x50, 0x4e, 0x47]), 'smiling portrait')
    assert.equal(updated.imageCount, 1)
    assert.equal(updated.captionedCount, 1)
    assert.match(updated.images[0].caption, /^test_oc_v1, smiling portrait$/)

    const triggered = applyTriggerToDataset(ds.id, 'new_trig')
    assert.match(triggered.images[0].caption, /new_trig/)
  })
})

describe('DSS-Art-Studio 作品相册、隐藏与密码加密保护', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-art-albums-'))
  const albumsFile = path.join(tmpDir, 'albums.json')

  after(() => {
    lockAllAlbums()
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      // ignore
    }
  })

  it('支持新建普通/隐藏/加密相册，未解锁时不泄露封面与作品 ID，解锁与一键上锁生效', () => {
    const pub = createAlbum({ name: '角色立绘', description: '公开角色合集' }, albumsFile)
    const vault = createAlbum({ name: '私密收藏', hidden: true, password: 'my-secret-pass' }, albumsFile)

    assert.equal(pub.locked, false)
    assert.equal(vault.hidden, true)
    assert.equal(vault.locked, true)
    assert.equal(vault.unlocked, false)

    modifyAlbumItems(pub.id, 'add', ['art-001', 'art-002'], [], albumsFile)
    // 即使加密相册未解锁，仍支持直接把作品收入相册
    modifyAlbumItems(vault.id, 'add', ['art-003', 'art-004'], [], albumsFile)

    // 未解锁前：隐藏/加密相册里的作品被列入 protectedArtworkIds，且加密相册不返回真实 artworkIds 与封面
    const lockedList = listAlbumsForClient([], albumsFile)
    assert.equal(lockedList.hiddenCount, 1)
    assert.deepEqual(new Set(lockedList.protectedArtworkIds), new Set(['art-003', 'art-004']))
    const lockedVault = lockedList.albums.find((a) => a.id === vault.id)!
    assert.equal(lockedVault.artworkCount, 2)
    assert.deepEqual(lockedVault.artworkIds, [])
    assert.equal(lockedVault.coverArtworkId, undefined)

    // 错误密码被拒
    const bad = unlockAlbum(vault.id, 'wrong-pass', albumsFile)
    assert.equal(bad.ok, false)

    // 正确密码解锁后拿到会话 token 并可见作品列表
    const ok = unlockAlbum(vault.id, 'my-secret-pass', albumsFile)
    assert.equal(ok.ok, true)
    assert.ok(ok.token)
    assert.deepEqual(ok.album?.artworkIds, ['art-003', 'art-004'])

    const unlockedList = listAlbumsForClient([ok.token!], albumsFile)
    assert.equal(unlockedList.unlockedCount, 1)
    assert.equal(unlockedList.albums.find((a) => a.id === vault.id)?.unlocked, true)

    // 作品删除时同步清理相册引用
    pruneDeletedArtworkFromAlbums('art-004', albumsFile)
    assert.deepEqual(listAlbumsForClient([ok.token!], albumsFile).albums.find((a) => a.id === vault.id)?.artworkIds, ['art-003'])

    // 修改密码 / 取消加密
    updateAlbum(vault.id, { name: '私密画册', removePassword: true }, [ok.token!], albumsFile)
    const afterRemovePwd = listAlbumsForClient([], albumsFile).albums.find((a) => a.id === vault.id)!
    assert.equal(afterRemovePwd.name, '私密画册')
    assert.equal(afterRemovePwd.locked, false)

    // 一键上锁 & 删除相册
    lockAllAlbums()
    assert.equal(deleteAlbum(pub.id, [], undefined, albumsFile), true)
    assert.equal(listAlbumsForClient([], albumsFile).albums.length, 1)
  })
})
