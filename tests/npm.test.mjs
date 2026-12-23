import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchLatestManifest, fetchPublishedVersions } from '../src/npm.mjs'
import { mockDownloads, published } from './helpers.mjs'

test('finds packages with a scope', async t => {
  mockDownloads(t, { 'https://registry.npmjs.org/@scope%2Fpkg/latest': { version: '2.0.0' } })
  assert.deepEqual(await fetchLatestManifest('@scope/pkg'), { version: '2.0.0' })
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
  assert.equal(await fetchLatestManifest('home-made'), null)
  assert.deepEqual(await fetchPublishedVersions('home-made'), [])
})
