import assert from 'node:assert/strict'
import { test } from 'node:test'
import { listChangedDependencies, listDependencies, lookUp } from '../src/upgrades/dependencies.mjs'
import { createFolder, mockDownloads, published } from './helpers.mjs'

const manifestOf = (name, version) => `https://registry.npmjs.org/${name}/${version}`

/** A package of a project, as readPackages returns it */
const packageWith = (dependencies, folder = '', name = undefined) => ({ folder, name, dependencies, scripts: {} })

/** What is found out about one dependency with the name "pkg", without asking npm */
async function describe(folder, range) {
  const [candidate] = await listDependencies([packageWith({ pkg: range })], new Map(), folder)
  return candidate
}

test('upgrades everything, or just what the user names', async t => {
  const folder = await createFolder(t, {})
  const packages = [packageWith({ react: '^18.2.0', vite: '^5.0.0' })]
  const wantedVersions = async requests => {
    const candidates = await listDependencies(packages, new Map(requests), folder)
    return Object.fromEntries(candidates.map(({ name, wanted }) => [name, wanted]))
  }
  assert.deepEqual(await wantedVersions([]), { react: 'latest', vite: 'latest' })
  assert.deepEqual(await wantedVersions([['react', '18']]), { react: '18', vite: null })
  await assert.rejects(
    wantedVersions([
      ['vue', 'latest'],
      ['react', 'latest'],
      ['next', '15'],
    ]),
    {
      message: 'not in package.json: vue, next',
    },
  )
})

test('takes the installed version, or else the lowest one that the range allows', async t => {
  const folder = await createFolder(t, { 'node_modules/pkg/package.json': { version: '1.4.2' } })
  assert.deepEqual((await describe(folder, '^1.0.0')).current, [1, 4, 2])
  // Somebody changed package.json, but did not install the new version yet
  assert.deepEqual((await describe(folder, '^2.1.0')).current, [2, 1, 0])

  const empty = await createFolder(t, {})
  assert.deepEqual((await describe(empty, '^1.2.0')).current, [1, 2, 0])
  assert.equal(
    (await describe(empty, 'latest')).skipped,
    'not installed, and "latest" does not say which version you use',
  )
})

test('skips dependencies that are not the npm package with that name', async t => {
  const folder = await createFolder(t, { 'node_modules/pkg/package.json': { version: '1.0.0' } })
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
    const { skipped } = await describe(folder, range)
    assert.equal(skipped, `"${range}" does not come from the npm registry`)
  }
})

test('knows the version of a missing catalog entry or a Yarn patch from node_modules', async t => {
  const folder = await createFolder(t, { 'node_modules/pkg/package.json': { version: '1.0.0' } })
  for (const range of ['catalog:', 'patch:pkg@npm%3A1.0.0#~/.yarn/patches/pkg.patch']) {
    assert.deepEqual((await describe(folder, range)).current, [1, 0, 0], range)
  }
})

test('checks a package once for the whole monorepo, from the oldest version on', async t => {
  const folder = await createFolder(t, {
    'node_modules/react/package.json': { version: '18.3.1' },
    'apps/old/node_modules/react/package.json': { version: '17.0.2' },
  })
  const packages = [
    packageWith({}, '', 'monorepo'),
    packageWith({ react: '^18.2.0', ui: '^1.0.0' }, 'apps/new', 'new'),
    packageWith({ react: '^17.0.0' }, 'apps/old', 'old'),
    packageWith({ react: 'file:../react' }, 'packages/ui', 'ui'),
  ]
  assert.deepEqual(await listDependencies(packages, new Map(), folder), [
    { name: 'react', wanted: 'latest', usedIn: ['apps/new', 'apps/old'], current: [17, 0, 2] },
  ])
})

test('finds the upgrades that were made since an earlier state', async t => {
  const folder = await createFolder(t, { 'node_modules/react/package.json': { version: '19.1.0' } })
  const before = [packageWith({ react: '^18.2.0', vite: '^5.0.0', eslint: '*', old: '^1.0.0' })]
  const now = [packageWith({ react: '^19.0.0', vite: '^5.0.0', eslint: '^9.0.0', added: '^1.0.0' })]
  assert.deepEqual(await listChangedDependencies(before, now, folder), [
    { name: 'react', wanted: '19.1.0', usedIn: [''], current: [18, 2, 0], skipped: undefined },
    { name: 'vite', wanted: null, usedIn: [''], current: [5, 0, 0] },
    { name: 'eslint', wanted: '9.0.0', usedIn: [''], current: null, skipped: '"*" does not say which version it was' },
    { name: 'added', wanted: null, usedIn: [''], current: [1, 0, 0] },
  ])
})

const PKG = { name: 'pkg', usedIn: [''], current: [1, 4, 2], wanted: 'latest' }

test('asks npm for the latest version', async t => {
  const repository = { url: 'git+https://github.com/owner/repo.git', directory: 'packages/pkg' }
  const manifest = { version: '2.0.0', repository, engines: { node: '>=20' } }
  mockDownloads(t, { [manifestOf('@scope%2Fpkg', 'latest')]: manifest })
  assert.deepEqual(await lookUp({ ...PKG, name: '@scope/pkg' }), {
    name: '@scope/pkg',
    found: {
      name: '@scope/pkg',
      usedIn: [''],
      current: [1, 4, 2],
      target: [2, 0, 0],
      repository: 'owner/repo',
      directory: 'packages/pkg',
      manifest,
    },
  })
})

test('asks npm for the version that the user wants, or for the one that stays', async t => {
  mockDownloads(t, {
    'https://registry.npmjs.org/pkg': published('1.4.2', '2.0.0', '2.3.0', '3.0.0'),
    [manifestOf('pkg', '1.4.2')]: { version: '1.4.2' },
    [manifestOf('pkg', '2.3.0')]: { version: '2.3.0' },
    [manifestOf('pkg', 'latest')]: { version: '3.0.0' },
    [manifestOf('pkg', 'next')]: { version: '4.0.0-rc.1' },
  })
  assert.deepEqual((await lookUp({ ...PKG, wanted: '2' })).found?.target, [2, 3, 0])
  assert.deepEqual((await lookUp({ ...PKG, wanted: null })).found?.target, [1, 4, 2])
  assert.equal((await lookUp({ ...PKG, wanted: '7' })).failed, 'npm does not have pkg@7')
  assert.match((await lookUp({ ...PKG, wanted: 'next' })).failed ?? '', /^4\.0\.0-rc\.1 is a pre-release/)
  assert.deepEqual(await lookUp({ ...PKG, name: 'private', wanted: '2.0.0' }), {
    name: 'private',
    skipped: 'not on npm',
  })
})

test('does not mistake a failed download for a package that is not on npm', async t => {
  mockDownloads(t, {})
  assert.deepEqual(await lookUp(PKG), { name: 'pkg', skipped: 'not on npm' })

  mockDownloads(t, { [manifestOf('pkg', 'latest')]: 503 })
  assert.deepEqual(await lookUp(PKG), { name: 'pkg', failed: 'registry.npmjs.org answered HTTP 503' })

  mockDownloads(t, { [manifestOf('pkg', 'latest')]: new TypeError('fetch failed') })
  assert.deepEqual(await lookUp(PKG), { name: 'pkg', failed: 'could not reach registry.npmjs.org' })
})
