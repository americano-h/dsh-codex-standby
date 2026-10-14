// Import only in existing Desktop probe attempt18; inject ['subprocess'].
// Only placeholder synthetic ambient entries are touched, synchronously around spawn.
// No Codex, inference, session/history access, environment dumps or replacement host.
import {randomUUID, createHash} from 'node:crypto';
import {mkdir, writeFile} from 'node:fs/promises';
import {join, resolve, isAbsolute} from 'node:path';

const hash = value => createHash('sha256').update(value).digest('hex');
const synthetic = Object.freeze({
  STANDBY_SYNTHETIC_KEY: 'standby-placeholder-key',
  STANDBY_SYNTHETIC_TOKEN: 'standby-placeholder-token',
  STANDBY_SYNTHETIC_PASSWORD: 'standby-placeholder-password',
  STANDBY_SYNTHETIC_SECRET: 'standby-placeholder-secret',
  STANDBY_SYNTHETIC_VISIBLE: 'standby-placeholder-visible',
  dSh_STANDBY_SYNTHETIC: 'standby-placeholder-dsh',
});
const keys = Object.keys(synthetic);
const tag = 'dsh-v0.2.0-rc.2';
const sources = [
  {path: 'packages/subprocess/subprocess/src/index.ts', sha256: '19e3fde571d0cd1f76e95696477a7d38677529aaf51b07c429965f2e4330065f', lines: {sensitivePattern: 47, ambientScrub: 66, caseInsensitiveRules: 69}},
  {path: 'packages/subprocess/subprocess-local/src/spawn.ts', sha256: '1087f9ed1704167865e1a35cea0604f335cc348ac17da9c83c542fc454d00ae0', lines: {explicitMergeAfterScrub: 44}},
].map(source => ({...source, url: `https://github.com/deepseek-ai/deepseek-harness/blob/${tag}/${source.path}`}));

/** node: parent-verified absolute executable. Uses real ctx, no isolated Context.
 * Two harmless children: ambient-only, then explicit synthetic KEY restoration.
 * Fail before mutation if a synthetic name already exists: do not inspect its value.
 */
export async function runEnvironmentProbe(ctx, {node, outputDir, signal} = {}) {
  const at = new Date().toISOString();
  const report = {at, tag, scope: 'real-Desktop-plugin-ctx.subprocess-synthetic-environment',
    actualDesktopContext: true, syntheticOnly: true, modelInference: false,
    realCredentialsRead: false, realCredentialsModified: false,
    sources, checks: [], runs: [], pass: false,
    limitations: ['Tests only named synthetic ambient placeholders through the actual service; no real credential values inspected.',
      'Explicit env forwarding is intentionally demonstrated with a synthetic placeholder, not a real credential.']};
  const children = [];
  const check = (name, pass, detail = {}) => {
    report.checks.push({name, pass, detail});
    if (!pass) throw new Error(`environment probe check failed: ${name}`);
  };
  async function bounded(promise, label) {
    let timer;
    try {return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} deadline`)), 10000);
    })]);} finally {clearTimeout(timer);}
  }
  function launch(label, explicit = false) {
    signal?.throwIfAborted();
    // No preexisting value is read; collision refuses before any mutation.
    check(`${label} synthetic names originally absent`, keys.every(key => !Object.hasOwn(process.env, key)));
    const script = `const keys=${JSON.stringify(keys)}; const r=Object.fromEntries(keys.map(k=>[k,Object.hasOwn(process.env,k)])); r.ordinaryEqualsPlaceholder=process.env.STANDBY_SYNTHETIC_VISIBLE===${JSON.stringify(synthetic.STANDBY_SYNTHETIC_VISIBLE)}; r.explicitEqualsPlaceholder=process.env.STANDBY_SYNTHETIC_KEY==="standby-explicit-placeholder"; process.stdout.write(JSON.stringify(r)+"\\n");`;
    const spec = {argv: [node, '-e', script], cwd: '/tmp',
      stdio: {stdin: 'ignore', stdout: 'pipe', stderr: 'pipe'}, graceMs: 100, signal};
    if (explicit) spec.env = {STANDBY_SYNTHETIC_KEY: 'standby-explicit-placeholder'};
    let handle;
    try {
      for (const key of keys) process.env[key] = synthetic[key];
      // spawn returns synchronously and captures target environment; no await in mutation window.
      handle = ctx.subprocess.spawn(spec);
      children.push(handle);
      handle.done.catch(() => {});
    } finally {
      // Originals were absent, so deletion exactly restores every touched name.
      for (const key of keys) delete process.env[key];
    }
    check(`${label} parent synthetic environment restored immediately`, keys.every(key => !Object.hasOwn(process.env, key)));
    return {handle, childScriptSha256: hash(script)};
  }
  async function inspect(label, explicit) {
    const {handle: h, childScriptSha256} = launch(label, explicit);
    let stdout = '', stderrBytes = 0, overflow = false;
    h.stdout.on('data', chunk => {
      if (Buffer.byteLength(stdout) + Buffer.byteLength(chunk) > 4096) {overflow = true; h.terminate(); return;}
      stdout += String(chunk);
    });
    h.stderr.on('data', chunk => {stderrBytes += Buffer.byteLength(chunk);});
    const outcome = await bounded(h.done, 'synthetic child completion');
    const empty = await h.waitForExit(AbortSignal.timeout(10000));
    check(`${label} harmless managed child exits cleanly`, outcome.exitCode === 0 && outcome.signal === null && empty && !overflow,
      {exitCode: outcome.exitCode, signal: outcome.signal, waitForExit: empty, stderrBytes});
    const observed = JSON.parse(stdout);
    const expectedKeys = [...keys, 'ordinaryEqualsPlaceholder', 'explicitEqualsPlaceholder'];
    check(`${label} child output contains only expected booleans`, Object.keys(observed).length === expectedKeys.length &&
      expectedKeys.every(key => typeof observed[key] === 'boolean'));
    report.runs.push({label, explicitSyntheticKey: explicit, observed,
      outputSha256: hash(stdout), childScriptSha256});
    check(`${label} credential-shaped ambient names stripped`,
      observed.STANDBY_SYNTHETIC_KEY === explicit && !observed.STANDBY_SYNTHETIC_TOKEN &&
      !observed.STANDBY_SYNTHETIC_PASSWORD && !observed.STANDBY_SYNTHETIC_SECRET);
    check(`${label} mixedcase ambient DSH prefix stripped`, !observed.dSh_STANDBY_SYNTHETIC);
    check(`${label} ordinary ambient placeholder survives`, observed.STANDBY_SYNTHETIC_VISIBLE && observed.ordinaryEqualsPlaceholder);
    check(`${label} explicit placeholder behavior matches`, observed.explicitEqualsPlaceholder === explicit);
  }
  try {
    signal?.throwIfAborted();
    check('required real host subprocess service available', typeof ctx.subprocess?.spawn === 'function');
    check('parent verified absolute Node executable supplied', typeof node === 'string' && isAbsolute(node));
    await inspect('ambient-only', false);
    await inspect('explicit-synthetic-key-after-scrub', true);
    report.pass = report.checks.every(row => row.pass);
  } catch (error) {
    report.failure = {name: error.name, messageSha256: hash(String(error.message))};
  } finally {
    for (const h of children) {
      try {
        h.terminate();
        const empty = await h.waitForExit(AbortSignal.timeout(10000));
        if (!empty) throw new Error('managed child range not empty');
      } catch (error) {
        report.pass = false;
        (report.cleanupFailures ??= []).push({name: error.name, messageSha256: hash(String(error.message))});
      }
    }
  }
  const dir = resolve(outputDir ?? '/Users/mac/d/dsh-subagents/dsh-codex-standby/compatibility/desktop-probe');
  await mkdir(dir, {recursive: true, mode: 0o700});
  const resultPath = join(dir, `result-environment-${at.replaceAll(':', '-').replaceAll('.', '-')}-${randomUUID().slice(0, 8)}.json`);
  await writeFile(resultPath, JSON.stringify(report, null, 2) + '\n', {flag: 'wx', mode: 0o600});
  return {pass: report.pass, resultPath, checks: report.checks.length, failure: report.failure};
}
