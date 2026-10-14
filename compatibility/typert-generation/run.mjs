#!/usr/bin/env node
// External package probe; all generated files and installed dependencies stay outside the project.
import { mkdir, writeFile, readFile, access, cp } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { spawnSync } from 'node:child_process'

const root = resolve(process.argv[2] ?? '/tmp/dsh-standby-dev/typert-probe')
const packageRoot = join(root, 'packages/probe')
const packageName = 'dsh-codex-standby-desktop-probe'
const write = async (path, value) => { await mkdir(resolve(path, '..'), { recursive: true }); await writeFile(path, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n') }
const run = (command, args) => {
  const result = spawnSync(command, args, { cwd: root, encoding: 'utf8' })
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed (${result.status}):\n${result.stdout}\n${result.stderr}`)
  if (result.stdout.trim()) console.log(result.stdout.trim())
}
// This script writes only its dedicated temporary workspace; existing package files are explicitly probed/read before replacement.
const observedWrite = async (path, value) => { try { await readFile(path, 'utf8') } catch (error) { if (error.code !== 'ENOENT') throw error } await write(path, value) }
await observedWrite(join(root, 'package.json'), {
  name: 'codex-standby-typert-probe-workspace', private: true, type: 'module',
  dependencies: {
    '@deepseek-ai/dsh-typert-generator': '0.2.0-rc.2', '@deepseek-ai/dsh-typert-protocol': '0.2.0-rc.2',
    '@deepseek-ai/cordis': '4.0.4', '@deepseek-ai/dsh-agent': '0.2.0-rc.2', '@deepseek-ai/dsh-client-connection': '0.2.0-rc.2', '@types/node': '25.0.0',
    '@deepseek-ai/dsh-tools': '0.2.0-rc.2', '@deepseek-ai/dsh-llm': '0.2.0-rc.2',
  },
})
try {
  await access(join(root, 'node_modules/@deepseek-ai/dsh-typert-generator/lib/index.js'))
  await access(join(root, 'node_modules/@deepseek-ai/dsh-client-connection/package.json'))
  await access(join(root, 'node_modules/@deepseek-ai/dsh-tools/package.json'))
  await access(join(root, 'node_modules/@deepseek-ai/dsh-llm/package.json'))
} catch { run('npm', ['install', '--ignore-scripts']) }
// The analyzer requires registered protocol symbol identity and named lookup wire types.
// Use exact tagged protocol source plus exact published Agent/Session declarations in build-only projects.
const protocolRoot = join(root, 'packages/protocol-types')
await mkdir(protocolRoot, { recursive: true })
await cp(join(root, 'node_modules/@deepseek-ai/dsh-typert-protocol/lib/types'), join(protocolRoot, 'lib/types'), { recursive: true })
await mkdir(join(protocolRoot, 'src'), { recursive: true })
for (const file of ['index.ts', 'types.ts', 'json-value.ts', 'owned-value.ts', 'remote-error.ts']) {
  const downloaded = spawnSync('gh', ['api', `repos/deepseek-ai/deepseek-harness/contents/packages/typert/protocol/src/${file}?ref=dsh-v0.2.0-rc.2`, '-H', 'Accept: application/vnd.github.raw'], { encoding: 'utf8' })
  if (downloaded.status !== 0) throw new Error(downloaded.stderr)
  await observedWrite(join(protocolRoot, 'src', file), downloaded.stdout)
}
const protocolManifest = JSON.parse(await readFile(join(root, 'node_modules/@deepseek-ai/dsh-typert-protocol/package.json'), 'utf8'))
await observedWrite(join(protocolRoot, 'package.json'), { name: protocolManifest.name, type: 'module', exports: protocolManifest.exports })
const compilerOptions = { target: 'ES2024', types: ['node'], lib: ['ESNext', 'DOM'], module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, skipLibCheck: true, declaration: true, composite: true, rootDir: 'src', outDir: 'lib/types', allowImportingTsExtensions: true, rewriteRelativeImportExtensions: true }
await observedWrite(join(protocolRoot, 'tsconfig.json'), { compilerOptions, include: ['src/**/*.ts'] })
const sessionRoot = join(root, 'packages/session-types')
await cp(join(root, 'node_modules/@deepseek-ai/dsh-session/lib/types'), join(sessionRoot, 'decl'), { recursive: true })
const sessionManifest = JSON.parse(await readFile(join(root, 'node_modules/@deepseek-ai/dsh-session/package.json'), 'utf8'))
const remap = value => typeof value === 'string' ? value.replace('./lib/types/', './decl/') : Array.isArray(value) ? value.map(remap) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item)])) : value
await observedWrite(join(sessionRoot, 'package.json'), { name: sessionManifest.name, type: 'module', exports: remap(sessionManifest.exports) })
await observedWrite(join(sessionRoot, 'tsconfig.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'build' }, include: ['decl/**/*.d.ts'] })
const agentRoot = join(root, 'packages/agent-types')
await cp(join(root, 'node_modules/@deepseek-ai/dsh-agent/lib/types'), join(agentRoot, 'decl'), { recursive: true })
const agentManifest = JSON.parse(await readFile(join(root, 'node_modules/@deepseek-ai/dsh-agent/package.json'), 'utf8'))
await observedWrite(join(agentRoot, 'package.json'), { name: agentManifest.name, type: 'module', exports: remap(agentManifest.exports) })
await observedWrite(join(agentRoot, 'tsconfig.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'build' }, include: ['decl/**/*.d.ts'] })
const toolsRoot = join(root, 'packages/tools-types')
await cp(join(root, 'node_modules/@deepseek-ai/dsh-tools/lib/types'), join(toolsRoot, 'decl'), { recursive: true })
const toolsManifest = JSON.parse(await readFile(join(root, 'node_modules/@deepseek-ai/dsh-tools/package.json'), 'utf8'))
await observedWrite(join(toolsRoot, 'package.json'), { name: toolsManifest.name, type: 'module', exports: remap(toolsManifest.exports) })
await observedWrite(join(toolsRoot, 'tsconfig.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'build' }, include: ['decl/**/*.d.ts'] })
const additionalTypeRoots = []
const additionalTypePaths = {}
for (const name of ['dsh-user-approval', 'dsh-sandbox-policy']) {
  const typeRoot = join(root, 'packages', `${name}-types`)
  await cp(join(root, `node_modules/@deepseek-ai/${name}/lib/types`), join(typeRoot, 'decl'), { recursive: true })
  const manifest = JSON.parse(await readFile(join(root, `node_modules/@deepseek-ai/${name}/package.json`), 'utf8'))
  await observedWrite(join(typeRoot, 'package.json'), { name: manifest.name, type: 'module', exports: remap(manifest.exports) })
  await observedWrite(join(typeRoot, 'tsconfig.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'build' }, include: ['decl/**/*.d.ts'] })
  additionalTypePaths[`@deepseek-ai/${name}`] = [join(typeRoot, 'decl/index.d.ts')]
  additionalTypePaths[`@deepseek-ai/${name}/*`] = [join(typeRoot, 'decl/*')]
  additionalTypeRoots.push({ path: `./packages/${name}-types/tsconfig.json` })
}
await observedWrite(join(root, 'tsconfig.host.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'host-build', paths: { ...additionalTypePaths, '@deepseek-ai/dsh-typert-protocol': [join(protocolRoot, 'src/index.ts')], '@deepseek-ai/dsh-typert-protocol/*': [join(protocolRoot, 'src/*')], '@deepseek-ai/dsh-tools': [join(toolsRoot, 'decl/index.d.ts')], '@deepseek-ai/dsh-tools/*': [join(toolsRoot, 'decl/*')], '@deepseek-ai/dsh-agent': [join(agentRoot, 'decl/index.d.ts')], '@deepseek-ai/dsh-agent/types': [join(agentRoot, 'decl/types.d.ts')], '@deepseek-ai/dsh-session': [join(sessionRoot, 'decl/index.d.ts')], '@deepseek-ai/dsh-session/types': [join(sessionRoot, 'decl/types.d.ts')], '@deepseek-ai/dsh-session/*': [join(sessionRoot, 'decl/*')] } }, files: [], references: [...additionalTypeRoots, { path: './packages/probe/tsconfig.json' }, { path: './packages/protocol-types/tsconfig.json' }, { path: './packages/session-types/tsconfig.json' }, { path: './packages/agent-types/tsconfig.json' }, { path: './packages/tools-types/tsconfig.json' }] })
await observedWrite(join(packageRoot, 'tsconfig.json'), { compilerOptions, include: ['src/index.ts', 'src/types.ts'] })
await observedWrite(join(packageRoot, 'package.json'), {
  name: packageName, version: '0.0.0-probe', private: true, type: 'module',
  exports: {
    '.': { types: './lib/types/index.d.ts', default: './lib/types/index.js' },
    './types': { types: './lib/types/types.d.ts', default: './lib/types/types.js' },
    './typert': { types: './lib/typert.host.d.ts', default: './lib/typert.host.js' },
    './remote': { types: './lib/typert.remote-client.d.ts', default: './lib/typert.remote-client.js' },
  },
  files: ['lib/types', 'lib/typert.host.js', 'lib/typert.host.d.ts', 'lib/typert.remote-client.js', 'lib/typert.remote-client.d.ts'],
})
for (const file of ['index.ts', 'types.ts']) {
  const source = await readFile(new URL(`../desktop-probe/generated-source/${file}`, import.meta.url), 'utf8')
  await observedWrite(join(packageRoot, 'src', file), source)
}
run(process.execPath, ['node_modules/typescript/bin/tsc', '-b', 'tsconfig.host.json'])
const { WorkspaceTypertGenerator } = await import(join(root, 'node_modules/@deepseek-ai/dsh-typert-generator/lib/index.js'))
const generator = new WorkspaceTypertGenerator(root)
const discovered = generator.discover(['host'])
if (!discovered.some(row => row.package === packageName)) throw new Error('Probe was not discovered')
const artifacts = generator.generate([packageName], ['host'])
for (const artifact of artifacts) {
  const output = join(root, artifact.packageRoot, 'lib')
  await observedWrite(join(output, `typert.${artifact.face}.js`), artifact.js)
  await observedWrite(join(output, `typert.${artifact.face}.d.ts`), artifact.dts)
  if (!artifact.remote) throw new Error('Remote artifacts were not generated')
  await observedWrite(join(output, 'typert.remote-client.js'), artifact.remote.js)
  await observedWrite(join(output, 'typert.remote-client.d.ts'), artifact.remote.dts)
  await observedWrite(join(output, 'typert.remote-client.d.ts.map'), artifact.remote.dtsMap)
}
// Package-local self-reference resolves generated /remote declarations through real exports.
await observedWrite(join(packageRoot, 'src/consumer.ts'), `import type { Context } from '@deepseek-ai/cordis'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type {} from '${packageName}/remote'
import type { TypertRemoteNamespace } from '@deepseek-ai/dsh-typert-protocol'

export async function consume(remote: TypertRemoteNamespace<'codexStandbyProbe'>, agentId: SessionId, signal: AbortSignal) {
  const ping = await remote.ping()
  if (ping.ok) { const text: string = ping.value; void text }
  const pending = await remote.pending()
  if (pending.ok) { const text: string = pending.value; void text }
  const identity = await remote.hostIdentity(agentId)
  if (identity.ok) { const available: boolean = identity.value.cwdAvailable; void available }
  const toolIdentity = await remote.toolIdentity(agentId, signal)
  if (toolIdentity.ok) { const text: string = toolIdentity.value; void text }
  const directStatus = await remote.directStatus()
  if (directStatus.ok) { const text: string = directStatus.value; void text }
  const directSend = await remote.directSend('synthetic-direct-send-probe')
  if (directSend.ok) { const text: string = directSend.value; void text }
  for await (const row of remote.events(agentId, 0, signal)) {
    const seq: number = row.seq; const owner: string = row.agentId; void seq; void owner
  }
  for await (const row of remote.ticks(0, signal)) { const seq: number = row.seq; void seq }
  const declined = await remote.reply('synthetic-pending', 'decline')
  if (declined.ok) { const text: string = declined.value; void text }
}
// ctx.remote is supplied by the Client API package, which this Host generator probe does not install.
`)
await observedWrite(join(packageRoot, 'tsconfig.consumer.json'), { compilerOptions: { ...compilerOptions, composite: false, noEmit: true }, include: ['src/consumer.ts'] })
run(process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'packages/probe/tsconfig.consumer.json'])
const host = await import(join(packageRoot, 'lib/typert.host.js'))
const client = await import(join(packageRoot, 'lib/typert.remote-client.js'))
const result = { version: '0.2.0-rc.2', root, packageRoot, discovered, artifactCount: artifacts.length, remoteMethods: host.TYPERT.invocations.map(row => row.method), sourceFiles: ['compatibility/desktop-probe/generated-source/index.ts', 'compatibility/desktop-probe/generated-source/types.ts'], strictHostTypecheck: true, strictConsumerTypecheck: true, skipLibCheck: true, hostExports: Object.keys(host), remoteExports: Object.keys(client), generatedFiles: ['lib/typert.host.js', 'lib/typert.host.d.ts', 'lib/typert.remote-client.js', 'lib/typert.remote-client.d.ts'], limitations: ['No Desktop loading is covered here.', 'Official generator discovers projects only under the build workspace packages directory.', 'Dependency declaration files use skipLibCheck; probe and consumer sources use strict mode.'] }
await observedWrite(join(root, 'result.json'), result)
console.log(JSON.stringify(result, null, 2))
