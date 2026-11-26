import type { Context } from '@deepseek-ai/cordis'
import { fail } from '../host/seams.js'
import type { CodexLaunchOptions } from './adapter.js'

type Subprocess = Pick<Context['subprocess'], 'resolveExecutable' | 'spawn'>
export interface RuntimeTimeouts { queryMs: number; updateMs: number }
const defaultTimeouts: RuntimeTimeouts = { queryMs: 30_000, updateMs: 120_000 }
const defaultUpdateCommand = ['npm', 'install', '--global', '@openai/codex@latest'] as const
const installHint = '未找到可用的本地 Codex。请先运行 npm install -g @openai/codex，再运行 codex login，配置可用订阅或原生 API。'

/** One factory owns this cache. The first caller owns shared work; cancelled followers only leave the wait.
 * Successes and failures remain cached by trusted launch configuration, so a failed update is never replayed.
 * All preflights in this factory serialize; disabled updating performs executable lookup only.
 */
export function createRuntimeResolver(subprocess: Subprocess, timeouts: RuntimeTimeouts = defaultTimeouts): (options: CodexLaunchOptions) => Promise<readonly string[]> {
  const checked = new Map<string, Promise<readonly string[]>>()
  let serial = Promise.resolve()
  return async options => {
    ensureActive(options.signal)
    if (options.codexWrapper !== undefined) {
      if (options.autoUpdateCodex) fail('RUNTIME_UNAVAILABLE', '兼容 codexWrapper 模式不支持自动更新；请更新实际 wrapper，或改用 codexExecutable。', 'runtime.update')
      const node = await resolve(options.nodeExecutable ?? process.execPath, options, 'runtime.resolve', false)
      ensureActive(options.signal)
      return [node, options.codexWrapper]
    }
    if (!options.autoUpdateCodex) return [await resolve(options.codexExecutable ?? 'codex', options, 'runtime.resolve', true)]
    const updateCommand = [...(options.codexUpdateCommand ?? defaultUpdateCommand)]
    if (updateCommand.length === 0 || updateCommand.some(arg => typeof arg !== 'string' || arg.length === 0 || arg.includes('\0'))) {
      fail('RUNTIME_UNAVAILABLE', 'Codex 更新命令必须是非空的受信 argv 数组。', 'runtime.update')
    }
    const key = JSON.stringify([options.codexExecutable ?? 'codex', options.cwd, updateCommand])
    const existing = checked.get(key)
    if (existing) {
      try { return await waitWithSignal(existing, options.signal) } catch (error) {
        ensureActive(options.signal)
        throw error
      }
    }
    const pending = serial.then(() => checkAndUpdate(options, updateCommand))
    checked.set(key, pending)
    serial = pending.then(() => {}, () => {})
    return pending
  }

  async function resolve(command: string, options: CodexLaunchOptions, stage: string, missingCodex: boolean): Promise<string> {
    return deadline(options, stage, timeouts.queryMs, async signal => {
      try { return await waitWithSignal(subprocess.resolveExecutable(command, undefined, signal), signal) } catch {
        throw new Error('Executable lookup failed')
      }
    }, missingCodex ? installHint : '无法解析 Codex 启动或更新所需的可执行程序。')
  }

  async function checkAndUpdate(options: CodexLaunchOptions, updateCommand: string[]): Promise<readonly string[]> {
    ensureActive(options.signal)
    const executable = await resolve(options.codexExecutable ?? 'codex', options, 'runtime.resolve', true)
    const current = parseVersion(await run([executable, '--version'], options, 'runtime.version', timeouts.queryMs, true), true)
    const npm = await resolve('npm', options, 'runtime.latest', false)
    const latest = parseVersion(await run([npm, 'view', '@openai/codex', 'version'], options, 'runtime.latest', timeouts.queryMs, true), false)
    if (compareVersion(current, latest) >= 0) return [executable]
    const updater = await resolve(updateCommand[0]!, options, 'runtime.update', false)
    await run([updater, ...updateCommand.slice(1)], options, 'runtime.update', timeouts.updateMs, false)
    // npm may replace a symlink's canonical target. Re-resolve the same configured command, never a bundled fallback.
    const updatedExecutable = await resolve(options.codexExecutable ?? 'codex', options, 'runtime.verify', true)
    const updated = parseVersion(await run([updatedExecutable, '--version'], options, 'runtime.verify', timeouts.queryMs, true), true)
    if (compareVersion(updated, current) <= 0 || compareVersion(updated, latest) < 0) {
      fail('RUNTIME_UNAVAILABLE', 'Codex 更新后，配置的可执行程序版本未达到最新版本；已阻止本次启动，请检查更新命令与安装位置。', 'runtime.verify')
    }
    return [updatedExecutable]
  }

  async function run(argv: readonly string[], options: CodexLaunchOptions, stage: string, timeoutMs: number, collectVersion: boolean): Promise<string> {
    return deadline(options, stage, timeoutMs, async signal => {
      const handle = subprocess.spawn({
        argv, cwd: options.cwd, graceMs: options.graceMs, signal,
        stdio: { stdin: 'ignore', stdout: collectVersion ? { maxBytes: 4096 } : 'pipe', stderr: 'pipe' },
      })
      // Own the outcome immediately, including a provider rejection after cancellation.
      const outcome = handle.done.then(value => ({ value }), () => ({ value: undefined }))
      let streamFailed = false
      const streamError = (): void => { streamFailed = true }
      handle.stderr?.on('error', streamError)
      handle.stderr?.resume()
      handle.stdout?.on('error', streamError)
      handle.stdout?.resume()
      let text = ''
      try {
        const result = await waitWithSignal(outcome, signal)
        if (!result.value || result.value.exitCode !== 0 || result.value.signal !== null || streamFailed) throw new Error('Preflight command failed')
        if (collectVersion) {
          const output = handle.collected.stdout?.readFrom(0)
          if (!output || output.lossy) throw new Error('Version output unavailable')
          text = output.text
        }
      } finally {
        let cleanupFailed = false
        try { handle.terminate() } catch { cleanupFailed = true }
        const [range, settled] = await Promise.allSettled([Promise.resolve().then(() => handle.waitForExit()), outcome])
        handle.stderr?.off('error', streamError)
        handle.stdout?.off('error', streamError)
        if (cleanupFailed || range.status !== 'fulfilled' || !range.value || settled.status !== 'fulfilled' || !settled.value.value) {
          throw new Error('Managed preflight cleanup failed')
        }
      }
      if (signal.aborted || streamFailed) throw new Error('Preflight expired')
      return text
    }, stage === 'runtime.update' ? 'Codex 更新失败，已阻止本次启动；请检查更新命令与安装位置后明确重试。' : 'Codex 版本检查失败，已阻止本次启动；请检查本地安装与 npm registry。')
  }
}

/** Deadlines abort the provider-owned procedure; cleanup stays awaited inside the operation. */
async function deadline<T>(options: CodexLaunchOptions, stage: string, timeoutMs: number, operation: (signal: AbortSignal) => Promise<T>, message: string): Promise<T> {
  ensureActive(options.signal)
  const lifetime = new AbortController()
  const cancel = (): void => lifetime.abort()
  options.signal.addEventListener('abort', cancel, { once: true })
  const timer = setTimeout(cancel, timeoutMs)
  try {
    const result = await operation(lifetime.signal)
    ensureActive(options.signal)
    if (lifetime.signal.aborted) throw new Error('Runtime deadline exceeded')
    return result
  } catch {
    ensureActive(options.signal)
    fail('RUNTIME_UNAVAILABLE', message, stage)
  } finally {
    clearTimeout(timer)
    options.signal.removeEventListener('abort', cancel)
  }
}

function ensureActive(signal: AbortSignal): void {
  if (signal.aborted) fail('PROCESS_EXITED', 'Codex 启动已取消。', 'runtime.cancel', false)
}

/** Observe late settlement without keeping abort listeners on completed work. */
function waitWithSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const cancel = (): void => reject(new Error('Runtime cancelled'))
    signal.addEventListener('abort', cancel, { once: true })
    promise.then(value => { signal.removeEventListener('abort', cancel); resolve(value) }, error => { signal.removeEventListener('abort', cancel); reject(error) })
    if (signal.aborted) cancel()
  })
}

interface Version { core: bigint[]; prerelease: string[] }
function parseVersion(output: string, cli: boolean): Version {
  const trimmed = output.trim()
  const text = cli ? trimmed.replace(/^codex(?:-cli)?\s+/, '') : trimmed
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/.exec(text)
  const prerelease = match?.[4]?.split('.') ?? []
  if (!match || prerelease.some(part => /^0\d+$/.test(part))) fail('RUNTIME_UNAVAILABLE', 'Codex 版本输出无效，已阻止本次启动。', cli ? 'runtime.version' : 'runtime.latest')
  return { core: [BigInt(match[1]!), BigInt(match[2]!), BigInt(match[3]!)], prerelease }
}
function compareVersion(left: Version, right: Version): number {
  for (let index = 0; index < 3; index++) {
    if (left.core[index]! !== right.core[index]!) return left.core[index]! < right.core[index]! ? -1 : 1
  }
  if (left.prerelease.length === 0 || right.prerelease.length === 0) return left.prerelease.length === right.prerelease.length ? 0 : left.prerelease.length === 0 ? 1 : -1
  for (let index = 0; index < Math.max(left.prerelease.length, right.prerelease.length); index++) {
    const a = left.prerelease[index], b = right.prerelease[index]
    if (a === b) continue
    if (a === undefined || b === undefined) return a === undefined ? -1 : 1
    const aNumeric = /^\d+$/.test(a), bNumeric = /^\d+$/.test(b)
    if (aNumeric && bNumeric) return BigInt(a) < BigInt(b) ? -1 : 1
    if (aNumeric !== bNumeric) return aNumeric ? -1 : 1
    return a < b ? -1 : 1
  }
  return 0
}
