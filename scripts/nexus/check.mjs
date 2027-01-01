// 在三个仓库完成构建后运行；所有网络请求只读本地构建产物或返回隔离样本。
import assert from 'node:assert/strict'
import { existsSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'

const workspace = resolve(import.meta.dirname, '../../..')
const portraits = resolve(workspace, 'DSS-Chara-Presence/modules/living-portraits')
const { chromium } = createRequire(resolve(portraits, 'package.json'))('playwright-core')
const browser = await chromium.launch({ channel: 'chrome' })
// 与声音服务 start_reply 保持一致，不能只验证无响应头的静态文件。
const voicePolicy = "default-src 'self'; font-src 'self' data:; media-src blob:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
const pages = [
  ['art', 'DSS-Art-Studio/dist/web', 6],
  ['voice', 'DSS-Chara-Presence/modules/voice/web', 3],
  ['live', 'DSS-Chara-Presence/modules/living-portraits/dist', 0],
  ['qq', 'DSS-QQ-Bridge/public', 5]
]

// 用相同的长选项测试左侧模型、右侧音色，以及窄屏换行后的音色。只改页面样本。
async function checkVoiceMenus(page) {
  await page.getByRole('tab').nth(1).click()
  await page.evaluate(() => {
    for (const id of ['model', 'voice']) {
      const select = document.getElementById(id)
      select.disabled = false
      select.onchange = null
      select.replaceChildren(
        ...Array.from({ length: 12 }, (_, i) => new Option(i === 2 ? 'Breeze 在线 · 中英' : `MOSS-TTS 8B Q4_K_M · 分体版 · 长名称回归测试 ${i}`, String(i)))
      )
      select.selectedIndex = 2
    }
  })
  for (const width of [1360, 750, 390]) {
    await page.setViewportSize({ width, height: 780 })
    for (const id of ['model', 'voice']) {
      const picker = page.locator(`.module-select:has(> #${id})`)
      await picker.locator('.dss-select-trigger').click()
      const menu = picker.getByRole('listbox')
      await menu.waitFor()
      assert.ok(
        await menu.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          const panel = el.closest('.dss-nexus-panel').getBoundingClientRect()
          return (
            rect.left >= panel.left - 1 &&
            rect.right <= panel.right + 1 &&
            rect.top >= panel.top - 1 &&
            rect.bottom <= panel.bottom + 1 &&
            el.scrollWidth <= el.clientWidth + 1
          )
        }),
        `${id} ${width}: 菜单超出面板`
      )
      await page.keyboard.press('End')
      assert.ok(
        await menu
          .getByRole('option')
          .last()
          .evaluate((el) => {
            const rect = el.getBoundingClientRect()
            return el === document.activeElement && el.contains(document.elementFromPoint(rect.left + rect.width / 2, rect.bottom - 4))
          }),
        `${id} ${width}: 末项被遮挡`
      )
      await page.keyboard.press('Escape')
      assert.equal(await page.locator(`#${id}`).inputValue(), '2')
    }
  }
}

/** 同时检查真实组件层级、可见的原生控件和动态菜单回写。 */
async function check(name, directory, count) {
  const root = resolve(workspace, directory)
  const page = await browser.newPage({ reducedMotion: 'reduce' })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.addInitScript(() => {
    window.styleBlocks = []
    document.addEventListener('securitypolicyviolation', (event) => {
      if (event.effectiveDirective.startsWith('style-src')) window.styleBlocks.push(event.blockedURI)
    })
  })
  page.setDefaultTimeout(3500)
  await page.routeWebSocket('**/*', () => {})
  await page.route('**/*', (route) => {
    const path = new URL(route.request().url()).pathname
    const file = resolve(root, path === '/' ? 'index.html' : `.${path}`)
    if (name === 'voice' && path === '/') {
      return route.fulfill({ path: file, headers: { 'Content-Security-Policy': voicePolicy } })
    }
    if (file.startsWith(root + sep) && existsSync(file) && statSync(file).isFile()) return route.fulfill({ path: file })
    if (name === 'qq' && path === '/api/state')
      return route.fulfill({
        json: {
          globalEnabled: true,
          timezone: 'Asia/Shanghai',
          accounts: [],
          pendingApprovals: [],
          sessions: [],
          drivers: [],
          activeBindChallenges: [],
          stickers: [],
          liveStream: [],
          tasks: [],
          diagnostics: []
        }
      })
    if (name === 'art' && path.includes('albums')) return route.fulfill({ json: { albums: [], hiddenCount: 0 } })
    if (name === 'art' && /tasks|gallery|favorites|recipes|characters|loras|datasets|runs/.test(path)) return route.fulfill({ json: [] })
    return route.fulfill({ status: 503, json: { error: '预览离线' } })
  })
  if (name === 'live')
    await page.addInitScript(() => {
      window.__TAURI_INTERNALS__ = { invoke: async () => null }
    })
  await page.goto('http://localhost/')
  await page.locator('.dss-nexus[data-dss-skin="explore-whale"] .dss-nexus-sections > nav .dss-nexus-brand').waitFor()
  const tabs = page.getByRole('tab')
  assert.equal(await tabs.count(), count)
  for (const width of [1920, 1360, 390]) {
    await page.setViewportSize({ width, height: 840 })
    const toggle = page.locator('.dss-nexus-top .theme-toggle')
    assert.deepEqual(
      await toggle.evaluate((el) => [el.offsetWidth, el.offsetHeight, el.querySelector('svg').getAttribute('width'), el.hasAttribute('data-dss-whale-button')]),
      [28, 28, '17', false]
    )
    if (name === 'voice') {
      const scheme = width === 390 ? 'dark' : 'light'
      await page.emulateMedia({ colorScheme: scheme })
      await page.locator(`.dss-nexus[data-dss-scheme="${scheme}"]`).waitFor()
      assert.equal(await page.locator('.dss-nexus-sections').evaluate((el) => getComputedStyle(el).display), 'grid')
    }
    for (let i = 0; i < Math.max(1, count); i++) {
      if (count) await tabs.nth(i).click()
      const panel = page.locator('.dss-nexus-panel:visible')
      await panel.waitFor()
      assert.equal(await panel.count(), 1)
      assert.ok(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${name} ${width} #${i}: 横向溢出`)
      assert.equal(await page.locator('select:visible,audio[controls]:visible,video[controls]:visible,input[type=file]:visible:not([aria-label])').count(), 0)
      if (name === 'art' && i === 0 && width === 1920) {
        await page.locator('.engine-btn').filter({ hasText: 'Krea2' }).click()
        await page.getByText('画风 / 人物参考', { exact: true }).click()
        const data = await page.evaluate(() => document.createElement('canvas').toDataURL())
        await page.route('**/api/inputs/upload-file*', (route) => route.fulfill({ json: { filename: 'sample.png', fullPath: 'sample.png', url: data } }))
        await page
          .locator('.dss-nexus-panel:visible input[type=file][multiple]')
          .first()
          .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: Buffer.from(data.split(',')[1], 'base64') })
        const role = page.getByRole('button', { name: '参考图 1 用途' })
        await role.click()

        await page.getByRole('option', { name: '角色', exact: true }).click()
        assert.equal(await role.innerText(), '角色')
        await panel.getByRole('button', { name: '一键出图', exact: true }).click()
        const editor = await panel.locator('.quick-draw').boundingBox()
        const queue = await panel.locator('.task-queue').boundingBox()
        assert.ok(Math.abs(editor.y - queue.y) < 1 && editor.x + editor.width < queue.x)
      }
      if (name === 'art' && i === 4) {
        const heights = await panel.locator('.dataset-create > *').evaluateAll((els) => els.map((el) => el.offsetHeight))
        assert.deepEqual(heights, [28, 28, 28, 28])
      }
      if (name === 'art' && i === 1) {
        const opener = panel.getByRole('button', { name: '新建相册', exact: true })
        await opener.click()
        const dialog = page.locator('dialog.modal-backdrop:modal')
        await dialog.waitFor()
        assert.equal((await dialog.locator('input[data-dss-whale-input]').count()) > 0, true)
        await page.keyboard.press('Escape')
        await dialog.waitFor({ state: 'detached' })

        assert.ok(await opener.evaluate((el) => el === document.activeElement))
        await opener.click()
        await dialog.click({ position: { x: 2, y: 2 } })
      }
    }
  }
  if (name === 'art') {
    await tabs.nth(3).click()
    await page.getByText('+ 拖入导入 LoRA', { exact: true }).click()
    await page.locator('dialog:modal .dss-select-trigger').click()
    await page.keyboard.press('End')
    await page.keyboard.press('Escape')
    await page.locator('dialog:modal .dss-select-trigger:focus').waitFor()
    await page.keyboard.press('Escape')
    await page.locator('dialog:modal').waitFor({ state: 'detached' })
  }
  if (name === 'qq') {
    await tabs.nth(2).click()
    await page.evaluate(() => {
      STATE.sessions = [{ sessionId: 'sample', name: '示例群', channelType: 'group' }]
      switchSessSubtab('preview')
    })
    await page.locator('.sim-options [data-dss-whale-switch-face]').first().waitFor()
    await page.locator('.sim-options label').first().click()
    assert.equal(await page.locator('#sim-at').isChecked(), false)
    assert.ok(await page.locator('.simulator').evaluate((el) => el.scrollWidth <= el.clientWidth + 1))
    await page.evaluate(() => {
      STATE.sessions[0].resolved = new Proxy({}, { get: () => ({ source: 'session-override', effectiveValue: 0 }) })
      switchSessSubtab('express')
    })
    const reset = page.waitForRequest('**/api/session/update')
    await page.locator('[onclick*="clearOverride("]').first().click()
    assert.deepEqual((await reset).postDataJSON(), { sessionId: 'sample', clearOverrideKeys: ['emojiStyle'] })
    await tabs.nth(3).click()
    const picker = page.locator('.module-select:has(#stk-page-size)')
    const trigger = picker.getByRole('button').first()
    await trigger.click()
    await picker.getByRole('listbox').waitFor()
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    assert.equal(await page.locator('#stk-page-size').inputValue(), '96')
    await page.evaluate(() => {
      window.answer = 'pending'
      requestText('名称').then((v) => (window.answer = v))
    })
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.answer === null)
    await page.evaluate(() => {
      requestText('名称', '初始').then((v) => (window.answer = v))
    })
    await page.locator('dialog:modal input:focus').waitFor()
    await page.keyboard.type('new')
    await page.keyboard.press('Enter')
    await page.waitForFunction(() => window.answer === 'new')
    await page.evaluate(() => {
      ask('很长的提示。'.repeat(500)).then((v) => (window.answer = v))
    })
    assert.ok(
      await page
        .locator('dialog:modal .dss-native-dialog-body')
        .evaluate((el) => el.scrollHeight > el.clientHeight && el.nextElementSibling.getBoundingClientRect().bottom <= innerHeight)
    )
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => window.answer === false)
  }
  if (name === 'voice') {
    await tabs.first().click()
    await page.locator('#replyModes label').last().click()
    assert.equal(await page.locator('#replyModes :checked').inputValue(), 'message')
    await page.locator('#helpBtn').click()
    await page.locator('#helpDialog:modal').waitFor()
    assert.ok(
      await page.locator('#helpDialog').evaluate((el) => {
        el.scrollTop = el.scrollHeight
        return el.scrollTop > 0
      })
    )
    await page.keyboard.press('Escape')
    await page.evaluate(() => {
      const el = document.getElementById('scriptEditor')
      el.hidden = false
      el.disabled = true
      document.getElementById('projectLines').append(document.getElementById('lineTemplate').content.cloneNode(true))
      const voice = el.querySelector('select[name=voice]')
      const saved = new Option('已选公开音色', 'saved')
      saved.hidden = true
      voice.replaceChildren(saved, new Option('私有音色', 'private'))
      voice.value = 'saved'
      document.getElementById('projectDialog').showModal()
    })
    const scriptVoice = page.locator('#projectLines .module-select:has(select[name=voice])')
    const trigger = scriptVoice.locator('.dss-select-trigger')
    await trigger.waitFor()
    assert.equal(await trigger.isDisabled(), true)
    await page.evaluate(() => (document.getElementById('scriptEditor').disabled = false))
    await trigger.click()
    assert.equal(await trigger.innerText(), '已选公开音色')
    assert.deepEqual(await scriptVoice.getByRole('option').allTextContents(), ['私有音色'])
    await page.keyboard.press('Escape')
    assert.ok(await trigger.evaluate((el) => el === document.activeElement))
    await page.keyboard.press('Escape')
    await page.locator('#projectDialog:modal').waitFor({ state: 'hidden' })
    await checkVoiceMenus(page)
  }
  if (name === 'live') assert.equal(await page.locator('#choose').getAttribute('data-dss-whale-button'), 'primary')
  const next = (await page.locator('.dss-nexus').getAttribute('data-dss-scheme')) === 'dark' ? 'light' : 'dark'
  await page.locator('.theme-toggle').click()
  const themed = page.locator(`html[data-theme=${next}] .dss-nexus[data-dss-scheme=${next}]`)
  await themed.waitFor()
  assert.deepEqual(await page.evaluate(() => window.styleBlocks), [])
  await page.reload()
  await themed.waitFor()
  assert.deepEqual(await page.evaluate(() => window.styleBlocks), [])
  assert.deepEqual(errors, [])
  await page.close()
  console.log(name, 'passed')
}
try {
  for (const args of pages) await check(...args)
} finally {
  await browser.close()
}
