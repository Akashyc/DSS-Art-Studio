import './isolated-root.js'
import assert from 'node:assert/strict'
import childProcess, { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { it } from 'node:test'
import { DATA_ROOT, ENGINE_DIRS, MODEL_DIRS, PROJECT_ROOT } from '../modules/art-studio/config.js'
import { canReuseMoss, canStartMossResident, mossAdapter } from '../modules/art-studio/execution/engines/moss.js'
import { residentManager, saveResidentSettings } from '../modules/art-studio/execution/resident.js'
import { detectedRamGb, getHardwareProfile, loadActiveHardwareProfile } from '../modules/art-studio/rules/hardware.js'
import { MOSS_FOUR_STEP, MOSS_SFT } from '../modules/art-studio/rules/media-modes.js'
import type { GenerationRequest } from '../modules/art-studio/rules/validator.js'

// 真实管道，模拟协议 2。重复 load 会失败，非参考成品报告不带 references。
const server = `
  let loaded = false
  let ramBudget
  require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
    const {id, method, params: p} = JSON.parse(line)
    const send = body => console.log(JSON.stringify({id, ...body}))
    if (method === 'load' && !loaded) {
      loaded = true
      ramBudget = p.host_ram_budget_bytes
      return send({result: {model: p.model}})
    }
    if (!loaded || method !== 'generate') return send({error: {message: 'load 顺序错误'}})
    send({result: {accepted: true}})
    if (p.prompt === 'cancel') return send({event: 'progress', phase: 'denoise', step: 1, total_steps: p.steps})
    if (p.prompt === 'release') send({event: 'progress', phase: 'decode'})
    if (p.prompt === 'wrong') return send({id: 'stale', event: 'done'})
    require('node:fs').writeFileSync(p.output, p.prompt === 'budget' ? String(ramBudget) : p.prompt)
    send({event: 'done', status: 'ok', image: p.output, report: {
      seed_used: p.seed, steps_run: p.steps,
      loras: p.loras.map(l => ({file: require('node:path').basename(l.path), strength: l.strength, adapters: 252}))
    }})
  })`

it('MOSS 常驻只在勾选后启用，连续出图按配置复用，取消、异常和关停释放进程', async t => {
  assert.equal(PROJECT_ROOT, process.env.DSS_ART_TEST_ROOT)
  const profile = loadActiveHardwareProfile()
  const req: GenerationRequest = {engine: 'moss', mode: 'moss-txt2img', prompt: '天空', seed: 123}
  saveResidentSettings({enabled: true, idleUnloadMinutes: 0})
  assert.equal(residentManager.getStatus().settings.keepMoss, false)
  saveResidentSettings({keepMoss: true})
  assert.equal(canStartMossResident(req, profile), false)
  for (const file of [
    path.join(ENGINE_DIRS.moss, 'moss-server.exe'),
    ...['config/transformer/config.json', 'config/tokenizer/tokenizer.json', 'diffusion_models/' + MOSS_SFT.diffusionFile,
      'text_encoders/' + MOSS_SFT.textEncoderFile, 'vae/' + MOSS_SFT.vaeFile, 'loras/' + MOSS_FOUR_STEP]
      .map(name => path.join(MODEL_DIRS.moss, name))
  ]) {
    fs.mkdirSync(path.dirname(file), {recursive: true})
    fs.writeFileSync(file, 'fixture')
  }
  t.after(async () => { await residentManager.unloadAll() })
  const launch = t.mock.method(childProcess, 'spawn', () => spawn(process.execPath, ['-e', server], {windowsHide: true}))
  const run = (request: GenerationRequest, hardware = profile) => {
    const controller = new AbortController()
    return mossAdapter.run({
      request, profile: hardware, taskId: 'test', tempDir: DATA_ROOT, outputDir: path.join(DATA_ROOT, String(request.seed)),
      signal: controller.signal, onLog: line => {
        if (line.includes('step 1/')) controller.abort()
        if (line.includes('VAE decode')) saveResidentSettings({keepMoss: false})
      }
    })
  }
  assert.equal(canStartMossResident(req, profile), true)
  assert.equal(canStartMossResident({...req, dryRun: true}, profile), false)
  assert.equal(canStartMossResident({...req, accelerate8Gb: true}, profile), false)
  assert.equal(canStartMossResident({...req, mode: 'moss-img2img'}, profile), false)
  const first = await run(req)
  assert.ok(residentManager.getStatus().pid)
  const next = {...req, seed: 124, prompt: '大海'}
  assert.equal(canReuseMoss(next, profile), true)
  const second = await run(next)
  assert.equal(launch.mock.callCount(), 1)
  assert.deepEqual([first.applied?.seed, second.applied?.seed], [123, 124])
  assert.equal(fs.readFileSync(first.outputPath, 'utf8'), '天空')
  assert.equal(fs.readFileSync(second.outputPath, 'utf8'), '大海')
  assert.equal(canReuseMoss({...req, width: 512}, profile), false)
  const fast = {...req, seed: 125, steps: 4, cfg: 1, loras: [{file: MOSS_FOUR_STEP, strength: 1}]}
  assert.equal(canReuseMoss(fast, profile), false)
  assert.deepEqual((await run(fast)).applied?.loras, fast.loras)
  assert.equal(canReuseMoss(fast, profile), true)
  assert.equal(canReuseMoss({...fast, loras: [{file: MOSS_FOUR_STEP, strength: 0.5}]}, profile), false)
  assert.equal(launch.mock.callCount(), 2)
  await assert.rejects(run({...fast, prompt: 'cancel'}), /已取消/)
  assert.equal(residentManager.getStatus().pid, null)
  await assert.rejects(run({...req, prompt: 'wrong'}), /编号/)
  assert.equal(residentManager.getStatus().pid, null)
  const limited = getHardwareProfile(profile.id, 16)
  const budget = await run({...req, seed: 128, prompt: 'budget'}, limited)
  assert.equal(fs.readFileSync(budget.outputPath, 'utf8'), String(detectedRamGb > 16 ? 8 * 1024 ** 3 : undefined))
  assert.equal(canReuseMoss(req, limited), true)
  assert.equal(canReuseMoss(req, profile), detectedRamGb <= 16)
  const automatic = await run({...req, seed: 129, prompt: 'budget'})
  assert.equal(fs.readFileSync(automatic.outputPath, 'utf8'), 'undefined')
  const last = await run({...req, seed: 126, prompt: 'release'})
  assert.equal(fs.readFileSync(last.outputPath, 'utf8'), 'release')
  assert.equal(residentManager.getStatus().activeEngine, null)
  saveResidentSettings({keepMoss: true})
  await run({...req, seed: 127})
  t.mock.timers.enable({apis: ['setTimeout']})
  saveResidentSettings({idleUnloadMinutes: 1})
  t.mock.timers.tick(59_999)
  assert.equal(residentManager.getStatus().activeEngine, 'moss')
  t.mock.timers.tick(1)
  assert.equal(residentManager.getStatus().activeEngine, null)
})
