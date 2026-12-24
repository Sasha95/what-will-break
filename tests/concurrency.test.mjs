import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createGate, mapWithLimit } from '../src/tools/concurrency.mjs'

test('works on a few items at the same time, and keeps their order', async () => {
  let running = 0
  let most = 0
  const results = await mapWithLimit([1, 2, 3, 4, 5, 6, 7], 3, async number => {
    most = Math.max(most, ++running)
    for (let step = 0; step < number % 3; step++) await setImmediate()
    running--
    return number * 10
  })
  assert.deepEqual(results, [10, 20, 30, 40, 50, 60, 70])
  assert.equal(most, 3)
})

test('goes on after a task that has failed', async () => {
  const gate = createGate(1)
  const failed = gate(async () => {
    throw new Error('No')
  })
  const next = gate(async () => 'Yes')
  await assert.rejects(failed, /No/)
  assert.equal(await next, 'Yes')
})
