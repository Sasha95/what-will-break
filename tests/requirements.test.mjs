import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findConflicts, findFittingVersions, neededNodeVersion } from '../src/upgrades/requirements.mjs'
import { formatVersion } from '../src/upgrades/versions.mjs'
import { createDependency, mockDownloads, published } from './helpers.mjs'

const addressOf = name => `https://registry.npmjs.org/${name}`

const typescript = createDependency('typescript', '5.4.5', '7.1.2')
const parser = createDependency('parser', '7.0.0', '8.0.0', { peerDependencies: { typescript: '>=4.8.4 <6.1.0' } })
const plugin = createDependency('plugin', '7.0.0', '8.0.0', { peerDependencies: { typescript: '>=5', react: '>=18' } })

/** npm's answer with several versions of a package, each with the peer dependencies that it needs */
function publishedWith(peersByVersion) {
  const manifests = Object.entries(peersByVersion).map(([version, peerDependencies]) => [
    version,
    { version, peerDependencies },
  ])
  return { versions: Object.fromEntries(manifests) }
}

/** Finds the fitting versions and shows them as texts */
async function fit(dependencies) {
  const { fitting, heldBack } = await findFittingVersions(dependencies)
  return {
    versions: fitting.map(({ name, target }) => `${name} ${formatVersion(target)}`),
    reasons: heldBack.flatMap(({ dependency, latest, reasons }) =>
      reasons.map(
        need =>
          `${dependency.name} not ${formatVersion(latest)}: ${need.by.name} needs ${need.dependency.name} ${need.range}`,
      ),
    ),
  }
}

test('keeps the latest versions when they fit together', async t => {
  const requested = mockDownloads(t, {})
  assert.deepEqual(await fit([typescript, plugin]), { versions: ['typescript 7.1.2', 'plugin 8.0.0'], reasons: [] })
  assert.deepEqual(requested, [])
})

test('takes an older version of a package that the others do not support yet', async t => {
  const manifest = { version: '6.0.3', engines: { node: '>=14' } }
  mockDownloads(t, {
    [addressOf('typescript')]: published('5.4.5', '6.0.2', '6.0.3', '6.1.0', '7.1.2'),
    [addressOf('typescript/6.0.3')]: manifest,
  })
  assert.deepEqual(await fit([typescript, parser, plugin]), {
    versions: ['typescript 6.0.3', 'parser 8.0.0', 'plugin 8.0.0'],
    reasons: ['typescript not 7.1.2: parser needs typescript >=4.8.4 <6.1.0'],
  })
  const { fitting } = await findFittingVersions([typescript, parser])
  assert.deepEqual(fitting[0].manifest, manifest)
})

test('holds back what needs a newer version than the others allow', async t => {
  const react = createDependency('react', '18.2.0', '19.2.0')
  const reactDom = createDependency('react-dom', '18.2.0', '19.2.0', { peerDependencies: { react: '^19.2.0' } })
  const types = createDependency('@types/react', '18.2.0', '19.2.7', { version: '19.2.7' })
  const oldPlugin = createDependency('old-plugin', '13.1.1', '13.1.1', { peerDependencies: { react: '^17 || ^18' } })
  mockDownloads(t, {
    [addressOf('react')]: published('18.2.0', '18.3.1', '19.2.0'),
    [addressOf('react-dom')]: publishedWith({
      '18.2.0': {},
      '18.3.1': { react: '^18.3.1' },
      '19.2.0': { react: '^19.2.0' },
    }),
    [addressOf('@types%2Freact')]: publishedWith({ '18.2.0': {}, '18.3.24': {}, '19.2.7': {} }),
  })
  assert.deepEqual(await fit([react, reactDom, types, oldPlugin]), {
    versions: ['react 18.3.1', 'react-dom 18.3.1', '@types/react 18.3.24', 'old-plugin 13.1.1'],
    reasons: [
      'react not 19.2.0: old-plugin needs react ^17 || ^18',
      'react-dom not 19.2.0: react-dom needs react ^19.2.0',
      '@types/react not 19.2.7: @types/react needs react >=19',
    ],
  })
})

test('does not believe that an older version needs less, only because nobody wrote it down', async t => {
  const eslint = createDependency('eslint', '8.57.0', '9.39.5')
  const rules = createDependency('@eslint/js', '8.57.0', '10.0.1', { peerDependencies: { eslint: '^10.0.0' } })
  mockDownloads(t, {
    [addressOf('@eslint%2Fjs')]: publishedWith({ '9.39.5': {}, '10.0.0': {}, '10.0.1': { eslint: '^10.0.0' } }),
  })
  assert.deepEqual((await fit([eslint, rules])).versions, ['eslint 9.39.5', '@eslint/js 9.39.5'])
})

test('does not name a package that accepts neither the latest version nor the chosen one', async t => {
  const abandoned = createDependency('abandoned', '1.0.0', '1.0.0', { peerDependencies: { typescript: '^3' } })
  mockDownloads(t, { [addressOf('typescript')]: published('5.4.5', '6.0.3', '7.1.2') })
  assert.deepEqual((await fit([typescript, abandoned, parser])).reasons, [
    'typescript not 7.1.2: parser needs typescript >=4.8.4 <6.1.0',
  ])
})

test('takes no version that is older than the one of today', async t => {
  const upToDate = createDependency('typescript', '7.1.2', '7.1.2')
  mockDownloads(t, {
    [addressOf('typescript')]: published('6.0.3', '7.1.2'),
    [addressOf('parser')]: publishedWith({
      '6.9.0': {},
      '7.0.0': { typescript: '<6' },
      '8.0.0': { typescript: '<6.1.0' },
    }),
  })
  assert.deepEqual(await fit([upToDate, parser]), { versions: ['typescript 7.1.2', 'parser 8.0.0'], reasons: [] })
})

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
  assert.deepEqual((await fit([typescript, parser])).versions, ['typescript 7.1.2', 'parser 8.0.0'])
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
