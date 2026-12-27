import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { after } from 'node:test'

// 在导入任何工坊模块前隔离设置、作品、任务记录和模拟引擎。
if (!process.env.NODE_TEST_CONTEXT) throw new Error('请用 pnpm test 运行工坊测试。')
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dss-art-test-'))
process.env.DSS_ART_TEST_ROOT = root
after(() => fs.rmSync(root, { recursive: true }))
