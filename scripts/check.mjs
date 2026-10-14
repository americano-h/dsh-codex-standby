import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(resolve(root, 'package.json'))
// Generation and build mutate lib; keep all steps sequential and fail at the first error.
for (const [label, args] of [
  ['generate', ['scripts/generate.mjs']],
  ['typecheck', ['scripts/typecheck.mjs']],
  ['test', [require.resolve('tsx/cli'), '--test', 'tests/unit/*.test.ts', 'tests/integration/*.test.ts']],
  ['build', ['scripts/build.mjs']],
]) {
  console.log(`\n[check] ${label}`)
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) {
    console.error(`[check] ${label} failed (exit ${result.status ?? 1}${result.signal ? `, signal ${result.signal}` : ''})`)
    process.exit(result.status ?? 1)
  }
}
console.log('\n[check] generate, typecheck, test and build passed')
