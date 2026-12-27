import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build as buildWeb } from 'vite'

const root = path.resolve(import.meta.dirname, '..')
const source = path.join(root, 'modules/art-studio')
const { build: esbuild } = createRequire(import.meta.resolve('vite'))('esbuild')

export async function buildStudio(dist, part) {
  if (part !== 'ui') {
    const tsc = createRequire(import.meta.url).resolve('typescript/bin/tsc')
    execFileSync(process.execPath, [tsc, '--noEmit'], { cwd: root, stdio: 'inherit' })
    await esbuild({
      entryPoints: [path.join(source, 'server/index.ts'), path.join(source, 'mcp/server.ts')],
      outbase: source,
      outdir: dist,
      outExtension: { '.js': '.mjs' },
      bundle: true,
      platform: 'node',
      format: 'esm',
      target: 'node22'
    })
  }
  if (part !== 'server') {
    await buildWeb({
      configFile: path.join(source, 'terminal/vite.config.ts'),
      build: { outDir: path.join(dist, 'web'), emptyOutDir: false }
    })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await buildStudio(path.join(root, 'dist'), process.argv[2])
}
