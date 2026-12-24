import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findConflicts, findMissingPeers, neededNodeVersion } from '../src/upgrades/requirements.mjs'
import { createDependency, mockDownloads, published } from './helpers.mjs'

const addressOf = name => `https://registry.npmjs.org/${name}`

const typescript = createDependency('typescript', '5.4.5', '7.1.2')
const parser = createDependency('parser', '7.0.0', '8.0.0', { peerDependencies: { typescript: '>=4.8.4 <6.1.0' } })
const plugin = createDependency('plugin', '7.0.0', '8.0.0', { peerDependencies: { typescript: '>=5', react: '>=18' } })

test('finds a new version that another package does not support', async t => {
  mockDownloads(t, { [addressOf('typescript')]: published('5.4.5', '6.0.3', '6.1.0', '7.1.2') })
  assert.deepEqual(await findConflicts([typescript, parser, plugin]), [
    {
      dependency: typescript,
      needs: [{ by: parser, dependency: typescript, range: '>=4.8.4 <6.1.0' }],
      newestFitting: [6, 0, 3],
    },
  ])
})

test('says less when npm does not list the versions', async t => {
  mockDownloads(t, { [addressOf('typescript')]: 503 })
  const [{ newestFitting }] = await findConflicts([typescript, parser])
  assert.equal(newestFitting, null)
})

test('does not mention a conflict that the project has already', async t => {
  mockDownloads(t, {})
  const upToDate = { ...typescript, current: typescript.target }
  assert.equal((await findConflicts([upToDate, parser])).length, 1)
  assert.deepEqual(await findConflicts([upToDate, { ...parser, current: parser.target }]), [])
})

test('finds the Node version that all packages need, and who needs it', () => {
  const needing = (name, node) => createDependency(name, '1.0.0', '2.0.0', { engines: { node } })
  const [a, b, c] = [needing('a', '>=18'), needing('b', '^20.19.0 || >=22.12.0'), needing('c', '>=20')]
  assert.deepEqual(neededNodeVersion([a, b, c, typescript]), { version: [20, 19, 0], neededBy: [b] })
  assert.equal(neededNodeVersion([typescript]), null)
  assert.equal(neededNodeVersion([needing('a', '^18.0.0'), needing('b', '^20.0.0')]), null)
})

test('finds packages that a new version needs, and the old one did not need', async t => {
  const vitest = createDependency('vitest', '3.0.0', '5.1.2', {
    peerDependencies: { vite: '^8.0.0', jsdom: '*', '@types/node': '*', happy: '*' },
    peerDependenciesMeta: { jsdom: { optional: true } },
  })
  const same = createDependency('same', '1.0.0', '1.0.0', { peerDependencies: { other: '*' } })
  mockDownloads(t, { [addressOf('vitest/3.0.0')]: { peerDependencies: { '@types/node': '*' } } })
  assert.deepEqual(await findMissingPeers([vitest, same], new Set(['vitest', 'same', 'happy'])), [
    { by: vitest, name: 'vite', range: '^8.0.0' },
  ])
})
