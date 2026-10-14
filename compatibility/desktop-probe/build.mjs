import { mkdir, copyFile } from 'node:fs/promises'
import {realpathSync} from 'node:fs'
const runtimeRequire = createRequire('/tmp/dsh-standby-dev/runtime/package.json')
const runtimeExports = {name:'runtime-public-exports',setup(build){build.onResolve({filter:/^@deepseek-ai\//}, args=>({path:runtimeRequire.resolve(args.path).replace(realpathSync('/tmp/dsh-standby-dev/runtime'),'/Applications/DeepSeek Harness.app/Contents/Resources/app.asar/dsh'),external:true}))}}
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
const require = createRequire(resolve(process.env.STANDBY_PROBE_TOOLS ?? '/tmp/dsh-standby-dev/desktop-probe-tools', 'package.json'))
const { build } = require('esbuild')
const generatedRoot=resolve(process.env.STANDBY_PROBE_GENERATED_ROOT??'/tmp/dsh-standby-dev/typert-probe')
const generatedResolve={name:'generated-probe-root',setup(build){build.onResolve({filter:/^\/tmp\/dsh-standby-dev\/typert-probe\//},args=>({path:args.path.replace('/tmp/dsh-standby-dev/typert-probe',generatedRoot)}))}}
await mkdir(new URL('./lib/', import.meta.url), { recursive: true })
for (const name of ['typert.host.js', 'typert.remote-client.js']) await copyFile(`${generatedRoot}/packages/probe/lib/${name}`, new URL(`./lib/${name}`, import.meta.url))
await build({ entryPoints: [new URL('./index.ts', import.meta.url).pathname], outfile: new URL('./lib/index-v16.js', import.meta.url).pathname, bundle: true, platform: 'node', format: 'esm', plugins:[generatedResolve,runtimeExports], nodePaths: [resolve(generatedRoot,'node_modules')], target: 'node22' })
await build({ entryPoints: [new URL('./client.tsx', import.meta.url).pathname], outfile: new URL('./lib/client.js', import.meta.url).pathname, bundle: true, platform: 'browser', format: 'cjs', external: ['react', 'react/jsx-runtime', '@deepseek-ai/*'], plugins:[generatedResolve], nodePaths: [resolve(generatedRoot,'node_modules')], jsx: 'automatic', target: 'es2022', banner: { js: 'window.__ModuleLoader__.load({id:"dsh-codex-standby-desktop-probe",factory(require){var module={exports:{}};var exports=module.exports;' }, footer: { js: 'return module.exports;}});' } })
