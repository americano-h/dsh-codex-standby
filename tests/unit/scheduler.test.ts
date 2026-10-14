import assert from 'node:assert/strict'
import test from 'node:test'
import { StandbyScheduler } from '../../src/service/scheduler.ts'

function deferred() { let resolve!: () => void; const promise = new Promise<void>(yes => { resolve = yes }); return { promise, resolve } }

test('eligible FIFO uses message order, excludes canonical cwd and dispatches directories independently', async () => {
  const scheduler = new StandbyScheduler(2, error => { throw new Error(error) })
  await scheduler.acquire('owner', '/a')
  await scheduler.acquire('other', '/b')
  const starts: string[] = []
  const blocked = deferred()
  scheduler.schedule('later', '/a', async () => { starts.push('later') }, 30)
  scheduler.schedule('first', '/a', async () => { starts.push('first'); await blocked.promise }, 10)
  scheduler.schedule('independent', '/c', async () => { starts.push('independent') }, 20)
  assert.equal(scheduler.shouldYield('owner'), true)
  scheduler.release('owner')
  scheduler.release('other')
  await Promise.resolve(); await Promise.resolve()
  assert.deepEqual(starts, ['first', 'independent'])
  assert.equal(scheduler.processCount, 2)
  blocked.resolve()
  await scheduler.drain()
  scheduler.release('first')
  await scheduler.drain()
  assert.deepEqual(starts, ['first', 'independent', 'later'])
  scheduler.release('later'); scheduler.release('independent')
  await scheduler.dispose()
})

test('acquisition can complete inside dispatch without joining its own callback', async () => {
  const scheduler = new StandbyScheduler(1, () => {})
  let done = false
  scheduler.schedule('a', '/a', async () => { await scheduler.acquire('a', '/a'); done = true })
  await scheduler.drain()
  assert.equal(done, true)
  scheduler.release('a')
  await scheduler.dispose()
})

test('dispose rejects pending acquisitions; failed dispatch retains its process reservation', async () => {
  const errors: unknown[] = []
  const scheduler = new StandbyScheduler(1, (_id, error) => errors.push(error))
  scheduler.schedule('a', '/a', async () => { throw new Error('failure') })
  await scheduler.drain()
  assert.equal(errors.length, 1)
  assert.equal(scheduler.processCount, 1)
  const waiting = scheduler.acquire('b', '/b')
  const rejected = assert.rejects(waiting, /cancelled/)
  await scheduler.dispose(); await rejected
  assert.equal(scheduler.processCount, 1)
  scheduler.release('a')
})
