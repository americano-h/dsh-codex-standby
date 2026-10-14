import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
const root = resolve(import.meta.dirname, '..')
for (const config of ['tsconfig.json', 'tsconfig.tests.json', ...(existsSync(resolve(root, 'src/client/index.tsx')) ? ['tsconfig.client.json'] : [])]) {
  const result = spawnSync(process.execPath, [resolve(root, 'node_modules/typescript/bin/tsc'), '--project', config, '--noEmit', '--composite', 'false'], { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) process.exit(result.status ?? 1)
}
