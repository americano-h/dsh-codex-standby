// Fixed-version official generator, launched only through the official ctx.subprocess seam.
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { join, relative } from 'node:path';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const runtime = process.argv[2] ?? '/tmp/dsh-standby-dev/runtime';
const codex = process.argv[3] ?? '/tmp/dsh-standby-dev/codex';
const generated = process.argv[4] ?? '/tmp/dsh-standby-dev/generated';
const req = createRequire(join(runtime, 'package.json'));
const load = s => import(pathToFileURL(req.resolve(s)).href);
const { Context } = await load('@deepseek-ai/cordis');
const { default: LocalSubprocessRuntime } = await load('@deepseek-ai/dsh-subprocess-local');
const ctx = new Context();
const fork = await ctx.plugin(LocalSubprocessRuntime);
const wrapper = join(codex, 'node_modules/@openai/codex/bin/codex.js');
const checks = [];
async function run(args) {
  const h = ctx.subprocess.spawn({ argv: [process.execPath, wrapper, ...args], cwd: codex, stdio: {stdin:'ignore',stdout:'pipe',stderr:'pipe'}, graceMs: 1000 });
  let out = '', err = '';
  h.stdout.on('data', b => { out += b; });
  h.stderr.on('data', b => { err += b; });
  const result = await h.done;
  if (!await h.waitForExit(AbortSignal.timeout(10000))) throw new Error('managed range did not exit');
  checks.push({args, ...result, stdout:out, stderr:err});
  if (result.exitCode !== 0) throw new Error(`generator command failed: ${result.exitCode}`);
}
try {
  await run(['--version']);
  for (const experimental of [false,true]) {
    const suffix = experimental ? '-experimental' : '';
    for (const kind of ['ts','json-schema']) {
      const out = join(generated, `${kind}${suffix}`);
      await mkdir(out, {recursive:true});
      await run(['app-server', `generate-${kind}`, '--out', out, ...(experimental ? ['--experimental'] : [])]);
    }
  }
  const files = [];
  async function walk(dir) {
    for (const ent of (await readdir(dir,{withFileTypes:true})).sort((a,b)=>a.name.localeCompare(b.name))) {
      const p = join(dir,ent.name);
      if(ent.isDirectory()) await walk(p);
      else files.push({path:relative(generated,p), sha256:createHash('sha256').update(await readFile(p)).digest('hex')});
    }
  }
  await walk(generated);
  const manifest = {version:'0.153.4', generated, commands:checks, files, manifestSha256:createHash('sha256').update(JSON.stringify(files)).digest('hex')};
  const target = new URL('./schema-hashes.json',import.meta.url);
  try { await writeFile(target,JSON.stringify(manifest,null,2)+'\n',{flag:'wx'}); }
  catch (error) { if(error.code!=='EEXIST')throw error; await writeFile(new URL(`./schema-hashes-${new Date().toISOString().replaceAll(':','-')}.json`,import.meta.url),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'}); }
  console.log(JSON.stringify({pass:true,fileCount:files.length,manifestSha256:manifest.manifestSha256}));
} finally { await fork.dispose(); }
