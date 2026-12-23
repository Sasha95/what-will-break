import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchManifestFor, fetchPublishedVersions } from '../src/npm.mjs'
import { mockDownloads, published } from './helpers.mjs'

test('finds packages with a scope', async t => {
  mockDownloads(t, { 'https://registry.npmjs.org/@scope%2Fpkg/latest': { version: '2.0.0' } })
  assert.deepEqual(await fetchManifestFor('@scope/pkg', 'latest'), { version: '2.0.0' })
})

test('finds the version that npm would install for a tag, a version or a range', async t => {
  const manifest = version => [`https://registry.npmjs.org/pkg/${version}`, { version }]
  mockDownloads(t, {
    'https://registry.npmjs.org/pkg': published('1.0.0', '2.0.0', '2.3.0', '3.0.0-beta.1', '3.0.0'),
    ...Object.fromEntries(['next', '2.0.0', '2.3.0', '3.0.0-beta.1'].map(manifest)),
  })
  const versionFor = async wanted => (await fetchManifestFor('pkg', wanted))?.version
  assert.equal(await versionFor('next'), 'next')
  assert.equal(await versionFor('2.0.0'), '2.0.0')
  assert.equal(await versionFor('3.0.0-beta.1'), '3.0.0-beta.1')
  assert.equal(await versionFor('2'), '2.3.0')
  assert.equal(await versionFor('^2.0.0'), '2.3.0')
  assert.equal(await versionFor('>=2 <3'), '2.3.0')
  assert.equal(await versionFor('4'), undefined)
  assert.equal(await versionFor('canary'), undefined)
})

test('lists the published versions without the pre-releases', async t => {
  mockDownloads(t, {
    'https://registry.npmjs.org/@scope%2Fpkg': published('1.0.0', '2.0.0-beta.1', '2.0.0-rc.0', '2.0.1'),
  })
  assert.deepEqual(await fetchPublishedVersions('@scope/pkg'), [
    [1, 0, 0],
    [2, 0, 1],
  ])
})

test('has no answer for a package that npm does not know', async t => {
  mockDownloads(t, {})
  assert.equal(await fetchManifestFor('home-made', 'latest'), null)
  assert.deepEqual(await fetchPublishedVersions('home-made'), [])
})
