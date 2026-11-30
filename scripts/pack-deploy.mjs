// Copy only install-time files from the archive already tested in DSH Web.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const { name, version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const archive = join(root, 'release', name + '-' + version + '.tgz')
const readEntry = path => execFileSync('tar', ['-xOf', archive, 'package/' + path], { maxBuffer: 16 * 1024 * 1024 })
const readSource = path => ['README.md', 'README-en.md'].includes(path)
  ? readFileSync(join(root, path))
  : readEntry(path)
const source = JSON.parse(readEntry('package.json'))
if (source.name !== name || source.version !== version) throw new Error('Tested archive version mismatch')
const files = [
  'README.md', 'README-en.md',
  'lib/index.js', 'lib/client.js', 'lib/tools.js', 'lib/typert.remote-client.js',
  'config/config.default.json', 'cordis.patch.yml', 'icon.png',
  ...['de', 'en', 'es', 'fr', 'ja', 'pt', 'ru', 'zh'].map(lang => 'locale/' + lang + '.json'),
]
const manifest = Object.fromEntries(['name', 'version', 'description', 'private', 'type', 'main', 'dsh', 'engines',
  'dependencies', 'peerDependencies', 'icon'].map(key => [key, source[key]]))
if (!version.split('+', 1)[0].includes('-')) delete manifest.private
manifest.exports = {}
for (const [key, target] of Object.entries(source.exports)) {
  const runtime = typeof target === 'string' ? target : target.default
  if (runtime) manifest.exports[key] = runtime
}
const staging = mkdtempSync(join(tmpdir(), 'codex-standby-pack-'))
try {
  for (const file of files) {
    const destination = join(staging, 'package', file)
    mkdirSync(dirname(destination), { recursive: true })
    writeFileSync(destination, readSource(file))
  }
  writeFileSync(join(staging, 'package', 'package.json'), JSON.stringify(manifest, null, 2) + '\n')
  const output = join(root, 'deploy')
  mkdirSync(output, { recursive: true })
  execFileSync('npm', ['pack', '--ignore-scripts', '--pack-destination', output, '--cache', join(staging, 'cache'), '--silent'], { cwd: join(staging, 'package'), stdio: 'inherit' })
} finally {
  rmSync(staging, { recursive: true, force: true })
}
