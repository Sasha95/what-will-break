import assert from 'node:assert/strict'
import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { describeManifestChanges, unpackBothVersions } from '../src/changes/package-files.mjs'
import { createDependency, createPackage, mockDownloads } from './helpers.mjs'

const CURRENT = 'https://registry.npmjs.org/pkg/1.0.0'
const tarballOf = version => `https://registry.npmjs.org/pkg/-/pkg-${version}.tgz`
const manifestOf = (version, more = {}) => ({ version, dist: { tarball: tarballOf(version) }, ...more })

test('describes what changed in package.json', async t => {
  mockDownloads(t, {
    [CURRENT]: manifestOf('1.0.0', {
      main: 'index.js',
      engines: { node: '>=14' },
      dependencies: { mongodb: '^5.9.0', ms: '^2.0.0', debug: '^4.0.0' },
    }),
  })
  const pkg = createDependency('pkg', '1.0.0', '2.0.0', {
    main: 'index.js',
    type: 'module',
    engines: { node: '>=20' },
    peerDependencies: {},
    dependencies: { mongodb: '~7.0.0', ms: '^2.1.0', kareem: '^3.0.0' },
  })
  assert.equal(
    await describeManifestChanges([pkg]),
    `pkg 1.0.0 → 2.0.0
- type: (none) → "module"
- engines: {"node":">=14"} → {"node":">=20"}
- depends on mongodb: ^5.9.0 → ~7.0.0`,
  )
})

test('has nothing to describe when the old version is unknown or the same', async t => {
  const pkg = createDependency('pkg', '1.0.0', '2.0.0', { main: 'index.js' })
  mockDownloads(t, {})
  assert.equal(await describeManifestChanges([pkg]), '')
  mockDownloads(t, { [CURRENT]: 503 })
  assert.equal(await describeManifestChanges([pkg]), '')
  mockDownloads(t, { [CURRENT]: manifestOf('1.0.0', { main: 'index.js' }) })
  assert.equal(await describeManifestChanges([pkg]), '')
})

test('unpacks both versions and removes them again', async t => {
  mockDownloads(t, {
    [CURRENT]: manifestOf('1.0.0'),
    [tarballOf('1.0.0')]: createPackage({
      'package/package.json': '{ "main": "lib/index.js" }',
      'package/lib/index.js': 'exports.render = 1',
    }),
    [tarballOf('2.0.0')]: createPackage({ 'package/package.json': '{}' }),
  })
  const { root, folders, remove } = await unpackBothVersions([
    createDependency('pkg', '1.0.0', '2.0.0', manifestOf('2.0.0')),
  ])
  const [{ name, current, target }] = folders
  assert.equal(name, 'pkg')
  assert.ok(current.startsWith(root) && target.startsWith(root))
  assert.equal(await readFile(join(current, 'lib/index.js'), 'utf8'), 'exports.render = 1')
  assert.deepEqual(await readdir(target), ['package.json'])

  await remove()
  await assert.rejects(access(root), { code: 'ENOENT' })
})

test('writes nothing outside the folder, and only files that can be read as text', async t => {
  mockDownloads(t, {
    [CURRENT]: manifestOf('1.0.0'),
    [tarballOf('1.0.0')]: createPackage({}),
    [tarballOf('2.0.0')]: createPackage({
      'package/../../outside.js': 'bad',
      'package/..\\outside.js': 'bad',
      'package/.claude/settings.json': 'bad',
      'package/program.exe': 'bad',
      'package.js': 'bad',
      '/package/index.d.ts': 'good',
    }),
  })
  const { root, folders, remove } = await unpackBothVersions([
    createDependency('pkg', '1.0.0', '2.0.0', manifestOf('2.0.0')),
  ])
  t.after(remove)
  const paths = await readdir(root, { recursive: true })
  const files = paths.filter(path => path.includes('.')) // The names of the folders have no dot
  assert.deepEqual(
    files.map(file => join(root, file)),
    [join(folders[0].target, 'package/index.d.ts')],
  )
})

test('explains why there is nothing to compare', async t => {
  const pkg = createDependency('pkg', '1.0.0', '2.0.0', manifestOf('2.0.0'))
  mockDownloads(t, {})
  await assert.rejects(unpackBothVersions([pkg]), { message: 'npm does not have the files of both versions' })

  mockDownloads(t, { [CURRENT]: manifestOf('1.0.0'), [tarballOf('1.0.0')]: 'not an archive' })
  await assert.rejects(unpackBothVersions([pkg]), { message: 'the files of the package are damaged or too large' })
})
