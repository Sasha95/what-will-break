import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { findBreakingUpgrades, lookUp, readDependencies } from '../src/dependencies.mjs'
import { createDependency, createFolder, mockDownloads } from './helpers.mjs'

const latestOf = name => `https://registry.npmjs.org/${name}/latest`

test('reads all kinds of dependencies, or just the ones asked for', async t => {
  const folder = await createFolder(t, {
    'package.json': {
      dependencies: { react: '^18.2.0' },
      devDependencies: { vite: '^5.0.0' },
      optionalDependencies: { fsevents: '^2.0.0' },
    },
  })
  const all = await readDependencies(folder, [])
  assert.deepEqual(all.map(({ name }) => name).sort(), ['fsevents', 'react', 'vite'])
  assert.deepEqual(await readDependencies(folder, ['vite']), [{ name: 'vite', range: '^5.0.0' }])
  await assert.rejects(readDependencies(folder, ['vite', 'vue', 'next']), { message: 'not in package.json: vue, next' })
})

test('says what is wrong with package.json', async t => {
  const empty = await createFolder(t, {})
  await assert.rejects(readDependencies(empty, []), { message: /^no package\.json here/ })

  const broken = await createFolder(t, { 'package.json': '{ "dependencies": ' })
  await assert.rejects(readDependencies(broken, []), { message: /^package\.json is not valid JSON/ })
})

test('compares the installed version with the latest one on npm', async t => {
  const folder = await createFolder(t, { 'node_modules/@scope/pkg/package.json': { version: '1.4.2' } })
  const repository = { url: 'git+https://github.com/owner/repo.git', directory: 'packages/pkg' }
  const manifest = { version: '2.0.0', repository, engines: { node: '>=20' } }
  mockDownloads(t, { [latestOf('@scope%2Fpkg')]: manifest })
  assert.deepEqual(await lookUp({ name: '@scope/pkg', range: '^1.0.0' }, folder), {
    name: '@scope/pkg',
    found: {
      name: '@scope/pkg',
      current: [1, 4, 2],
      latest: [2, 0, 0],
      repository: 'owner/repo',
      directory: 'packages/pkg',
      manifest,
    },
  })
})

test('finds packages that a workspace keeps in its root folder', async t => {
  const root = await createFolder(t, {
    'node_modules/pkg/package.json': { version: '1.4.2' },
    'packages/web/package.json': {},
  })
  mockDownloads(t, { [latestOf('pkg')]: { version: '2.0.0' } })
  const { found } = await lookUp({ name: 'pkg', range: '^1.0.0' }, join(root, 'packages/web'))
  assert.deepEqual(found?.current, [1, 4, 2])
})

test('takes the lowest version of the range when the package is not installed', async t => {
  const folder = await createFolder(t, {})
  mockDownloads(t, { [latestOf('pkg')]: { version: '2.0.0' } })
  const { found } = await lookUp({ name: 'pkg', range: '^1.2.0' }, folder)
  assert.deepEqual(found?.current, [1, 2, 0])

  const { skipped } = await lookUp({ name: 'pkg', range: 'latest' }, folder)
  assert.equal(skipped, 'not installed, and "latest" does not say which version you use')
})

test('skips dependencies that are not the npm package with that name', async t => {
  const folder = await createFolder(t, { 'node_modules/pkg/package.json': { version: '1.0.0' } })
  const requested = mockDownloads(t, { [latestOf('pkg')]: { version: '9.0.0' } })
  const ranges = [
    'workspace:*',
    'file:../pkg',
    'link:../pkg',
    '../pkg',
    '~/pkg',
    'npm:other-package@^1.0.0',
    'owner/repo',
    'github:owner/repo#main',
    'git+ssh://git@github.com/owner/repo.git',
    'https://example.com/pkg.tgz',
  ]
  for (const range of ranges) {
    const { skipped } = await lookUp({ name: 'pkg', range }, folder)
    assert.equal(skipped, `"${range}" does not come from the npm registry`)
  }
  assert.deepEqual(requested, [])
})

test('knows the version of a pnpm catalog or a Yarn patch from node_modules', async t => {
  const folder = await createFolder(t, { 'node_modules/pkg/package.json': { version: '1.0.0' } })
  mockDownloads(t, { [latestOf('pkg')]: { version: '2.0.0' } })
  for (const range of ['catalog:', 'patch:pkg@npm%3A1.0.0#~/.yarn/patches/pkg.patch']) {
    const { found } = await lookUp({ name: 'pkg', range }, folder)
    assert.deepEqual(found?.current, [1, 0, 0], range)
  }
})

test('does not mistake a failed download for a package that is not on npm', async t => {
  const folder = await createFolder(t, {})
  const dependency = { name: 'pkg', range: '^1.0.0' }

  mockDownloads(t, {})
  assert.deepEqual(await lookUp(dependency, folder), { name: 'pkg', skipped: 'not on npm' })

  mockDownloads(t, { [latestOf('pkg')]: 503 })
  assert.deepEqual(await lookUp(dependency, folder), {
    name: 'pkg',
    failed: 'registry.npmjs.org answered HTTP 503',
  })

  mockDownloads(t, { [latestOf('pkg')]: new TypeError('fetch failed') })
  assert.deepEqual(await lookUp(dependency, folder), { name: 'pkg', failed: 'could not reach registry.npmjs.org' })
})

test('joins packages that are released together into one upgrade', () => {
  const react = createDependency('react', '18.2.0', '19.1.0')
  const reactDom = createDependency('react-dom', '17.0.2', '19.1.0')
  const plugin = createDependency('eslint-plugin-react-hooks', '4.6.0', '7.0.0')
  const homeMade = { ...createDependency('home-made', '1.0.0', '2.0.0'), repository: null }
  const alsoHomeMade = { ...createDependency('also-home-made', '1.0.0', '2.0.0'), repository: null }
  const upToDate = createDependency('vite', '7.0.0', '7.2.0')

  const upgrades = findBreakingUpgrades([react, plugin, homeMade, reactDom, alsoHomeMade, upToDate])
  assert.deepEqual(
    upgrades.map(({ packages, from }) => ({ packages, from })),
    [
      { packages: [react, reactDom], from: [17, 0, 2] },
      { packages: [plugin], from: [4, 6, 0] },
      { packages: [homeMade], from: [1, 0, 0] },
      { packages: [alsoHomeMade], from: [1, 0, 0] },
    ],
  )
})

test('adds the types of a package to its upgrade', () => {
  const types = createDependency('@types/react', '18.2.0', '19.3.0')
  const react = createDependency('react', '18.2.0', '19.1.0')
  const typesOfOldVersion = createDependency('@types/babel__core', '6.0.0', '7.0.0')
  const babel = createDependency('@babel/core', '6.0.0', '8.0.0')

  const upgrades = findBreakingUpgrades([types, react, typesOfOldVersion, babel])
  assert.deepEqual(
    upgrades.map(({ packages, to }) => ({ packages, to })),
    [
      { packages: [react, types], to: [19, 1, 0] },
      { packages: [babel], to: [8, 0, 0] },
      { packages: [typesOfOldVersion], to: [7, 0, 0] },
    ],
  )
})
