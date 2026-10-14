import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { WorkspaceTypertGenerator } from '@deepseek-ai/dsh-typert-generator'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, 'package.json'))
// dsh-v0.2.0-rc.2 resolves to this immutable public upstream commit.
const baseline = { version: '0.2.0-rc.2', tag: 'dsh-v0.2.0-rc.2', commit: '639ed015397290b3745d163aafe02ffee4aa3f84' }
const protocolHashes = {
  'index.ts': 'd44d7bd7811f975dd7937e818f43360a6d683e465e688002dfc0aa25c3f65a33',
  'types.ts': '5ffb787a9d0751c7296723de83a4ec54abaf814bc41dbc7dd62d2de30cb32e94',
  'json-value.ts': 'c5d58b60b7e085004041326055737f7e718e719f5df7b7df5b09d2fb147e57c0',
  'owned-value.ts': '096c583e2093cd814d0cef5bc3f8161f6aabfe8cfe97eff78c3a340c0c95a44d',
  'remote-error.ts': 'bb902ec537e1dfbc74885e77a01192e6532b50a959a5bc4cc55c1fbf52e0a368',
}
const digest = value => createHash('sha256').update(value).digest('hex')
// Observe every existing target before replacing it; unchanged outputs keep their mtime.
const observedWrite = async (path, value) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n'
  try { if (await readFile(path, 'utf8') === text) return } catch (error) { if (error.code !== 'ENOENT') throw error }
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, text)
}
const cache = join(tmpdir(), 'dsh-codex-standby-typert-cache', baseline.commit)
async function protocolSource(file) {
  const cached = join(cache, file)
  try {
    const text = await readFile(cached, 'utf8')
    if (digest(text) === protocolHashes[file]) return text
  } catch (error) { if (error.code !== 'ENOENT') throw error }
  const sourcePath = `packages/typert/protocol/src/${file}`
  let text
  try {
    const response = await fetch(`https://raw.githubusercontent.com/deepseek-ai/deepseek-harness/${baseline.commit}/${sourcePath}`, { signal: AbortSignal.timeout(30_000) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    text = await response.text()
  } catch (downloadError) {
    const result = spawnSync('gh', ['api', `repos/deepseek-ai/deepseek-harness/contents/${sourcePath}?ref=${baseline.commit}`, '-H', 'Accept: application/vnd.github.raw'], { encoding: 'utf8', timeout: 30_000 })
    if (result.status !== 0) throw new Error(`Cannot download pinned public protocol source ${file}: ${downloadError.message}; gh exit ${result.status}: ${result.stderr ?? result.error?.message}`)
    text = result.stdout
  }
  if (digest(text) !== protocolHashes[file]) throw new Error(`Pinned protocol source hash mismatch: ${file}`)
  await observedWrite(cached, text)
  return text
}
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
function packageManifest(name) {
  try { return require.resolve(`${name}/package.json`) } catch (initialError) {
    for (const anchor of ['@deepseek-ai/dsh-agent', '@deepseek-ai/dsh-tools']) {
      try { return createRequire(require.resolve(`${anchor}/package.json`)).resolve(`${name}/package.json`) } catch {}
    }
    throw initialError
  }
}
const compilerOptions = {
  target: 'ES2024', types: ['node'], lib: ['ESNext', 'DOM'], module: 'ESNext', moduleResolution: 'Bundler',
  strict: true, skipLibCheck: true, declaration: true, composite: true, rootDir: 'src', outDir: 'lib/types',
  allowImportingTsExtensions: true, rewriteRelativeImportExtensions: true,
}
const prefix = join(tmpdir(), 'dsh-codex-standby-generate-')
const workspace = await realpath(await mkdtemp(prefix))
try {
  await symlink(join(root, 'node_modules'), join(workspace, 'node_modules'), 'dir')
  await observedWrite(join(workspace, 'package.json'), { name: 'codex-standby-generation-workspace', private: true, type: 'module' })
  const paths = {}
  const references = []
  for (const shortName of ['protocol', 'session', 'agent', 'tools', 'user-approval', 'sandbox-policy', 'subagent']) {
    const name = `@deepseek-ai/dsh-${shortName === 'protocol' ? 'typert-protocol' : shortName}`
    const installedManifest = packageManifest(name)
    const published = JSON.parse(await readFile(installedManifest, 'utf8'))
    if (published.version !== baseline.version) throw new Error(`${name} must be ${baseline.version}; found ${published.version}`)
    const project = join(workspace, 'packages', `${shortName}-types`)
    references.push({ path: `./packages/${shortName}-types/tsconfig.json` })
    // pnpm isolates transitive dependencies; preserve each published package's own resolution context.
    await mkdir(project, { recursive: true })
    await symlink(resolve(dirname(installedManifest), '../..'), join(project, 'node_modules'), 'dir')
    const remap = value => typeof value === 'string' ? value.replace('./lib/types/', './decl/') : Array.isArray(value) ? value.map(remap) : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, remap(item)])) : value
    if (shortName === 'protocol') {
      for (const file of Object.keys(protocolHashes)) await observedWrite(join(project, 'src', file), await protocolSource(file))
      await observedWrite(join(project, 'package.json'), { name, type: 'module', exports: published.exports })
      await observedWrite(join(project, 'tsconfig.json'), { compilerOptions, include: ['src/**/*.ts'] })
      paths[name] = [join(project, 'src/index.ts')]
      paths[`${name}/*`] = [join(project, 'src/*')]
    } else {
      // These are the exact published declarations, never handwritten stand-ins.
      await cp(join(dirname(installedManifest), 'lib/types'), join(project, 'decl'), { recursive: true })
      await observedWrite(join(project, 'package.json'), { name, type: 'module', exports: remap(published.exports) })
      await observedWrite(join(project, 'tsconfig.json'), { compilerOptions: { ...compilerOptions, rootDir: '.', outDir: 'build' }, include: ['decl/**/*.d.ts'] })
      paths[name] = [join(project, 'decl/index.d.ts')]
      paths[`${name}/*`] = [join(project, 'decl/*')]
    }
  }
  const packageRoot = join(workspace, 'packages/dsh-codex-standby')
  await cp(join(root, 'src'), join(packageRoot, 'src'), { recursive: true, filter: source => source !== join(root, 'src/client') })
  // A build-only public entry exposes the unchanged production class and contracts.
  // It avoids the production activation entry's dependency on not-yet-generated metadata.
  await observedWrite(join(packageRoot, 'src/index.ts'), "export { CodexStandby } from './service/remote.ts'\nexport type * from './types.ts'\n")
  await observedWrite(join(packageRoot, 'package.json'), {
    name: manifest.name, version: manifest.version, private: true, type: 'module',
    exports: {
      '.': { types: './lib/types/index.d.ts', default: './lib/index.js' },
      './types': { types: './lib/types/types.d.ts', default: './lib/types/types.js' },
      // The official generator validates this export in its build workspace only.
      './typert': { types: './lib/typert.host.d.ts', default: './lib/typert.host.js' },
      './remote': { types: './lib/typert.remote-client.d.ts', default: './lib/typert.remote-client.js' },
    },
    files: ['lib/typert.host.js', 'lib/typert.host.d.ts', 'lib/typert.remote-client.js', 'lib/typert.remote-client.d.ts', 'lib/typert.remote-client.d.ts.map'],
  })
  const hostOptions = { ...compilerOptions, paths }
  await observedWrite(join(packageRoot, 'tsconfig.json'), { compilerOptions: hostOptions, include: ['src/index.ts', 'src/types.ts', 'src/service/remote.ts'] })
  await observedWrite(join(workspace, 'tsconfig.host.json'), { compilerOptions: { ...hostOptions, rootDir: '.', outDir: 'host-build' }, files: [], references: [...references, { path: './packages/dsh-codex-standby/tsconfig.json' }] })
  const generatorManifest = JSON.parse(await readFile(packageManifest('@deepseek-ai/dsh-typert-generator'), 'utf8'))
  if (generatorManifest.version !== baseline.version) throw new Error(`Generator must be ${baseline.version}`)
  const generator = new WorkspaceTypertGenerator(workspace)
  if (!generator.discover(['host']).some(row => row.package === manifest.name)) throw new Error('Production Remote service was not discovered')
  const artifacts = generator.generate([manifest.name], ['host'])
  if (artifacts.length !== 1 || !artifacts[0].remote) throw new Error('Expected one production host artifact with Remote client output')
  const artifact = artifacts[0]
  for (const [file, text] of Object.entries({
    'typert.host.js': artifact.js, 'typert.host.d.ts': artifact.dts,
    'typert.remote-client.js': artifact.remote.js, 'typert.remote-client.d.ts': artifact.remote.dts,
    'typert.remote-client.d.ts.map': artifact.remote.dtsMap,
  })) await observedWrite(join(root, 'lib', file), text)
  console.log(`Generated ${manifest.name} production Typert host and codexStandby Remote client (${baseline.tag}, ${baseline.commit})`)
} finally {
  // Verify the absolute deletion target belongs to this invocation's mkdtemp workspace.
  const actual = await realpath(workspace)
  const expectedPrefix = join(await realpath(tmpdir()), 'dsh-codex-standby-generate-')
  if (!actual.startsWith(expectedPrefix) || dirname(actual) !== await realpath(tmpdir())) throw new Error(`Refusing to remove unexpected workspace ${actual}`)
  await rm(actual, { recursive: true, force: true })
}
