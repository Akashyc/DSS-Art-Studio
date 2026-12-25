import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after, describe, it } from 'node:test'
import { DATA_ROOT } from '../modules/art-studio/config.js'
import { loadResidentSettings, residentManager, saveResidentSettings } from '../modules/art-studio/execution/resident.js'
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
