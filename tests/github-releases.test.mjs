import assert from 'node:assert/strict'
import { test } from 'node:test'
import { githubReleaseNotes, githubRepository, parseTag } from '../src/github-releases.mjs'
import { formatVersion } from '../src/versions.mjs'
import { createUpgrade, mockDownloads, setVariable, v } from './helpers.mjs'

const RELEASES = 'https://api.github.com/repos/owner/repo/releases'
const page = number => `${RELEASES}?per_page=100&page=${number}`
const byTag = tag => `${RELEASES}/tags/${encodeURIComponent(tag)}`

/** A release as GitHub sends it */
const release = (tag, more = {}) => ({
  tag_name: tag,
  body: `Notes of ${tag}`,
  draft: false,
  prerelease: false,
  ...more,
})

/** The versions that an upgrade gets notes for, in the order of GitHub's list */
async function versionsWithNotes(upgrade, breaking) {
  const notes = await githubReleaseNotes(upgrade, breaking.map(v))
  return notes.map(note => formatVersion(note.version))
}

test('understands how npm packages name their GitHub repository', () => {
  assert.equal(githubRepository('git+https://github.com/react/react.git'), 'react/react')
  assert.equal(githubRepository('git@github.com:user/socket.io.git'), 'user/socket.io')
  assert.equal(githubRepository('https://github.com/user/repo/tree/main/packages/x'), 'user/repo')
  assert.equal(githubRepository('github:user/repo'), 'user/repo')
  assert.equal(githubRepository('user/repo'), 'user/repo')
  assert.equal(githubRepository({ url: 'https://github.com/user/repo' }), 'user/repo')
  assert.equal(githubRepository({ url: 'https://gitlab.com/user/repo' }), null)
  assert.equal(githubRepository(undefined), null)
})

test('takes release tags apart', () => {
  assert.deepEqual(parseTag('v19.0.0'), { packageName: '', version: [19, 0, 0] })
  assert.deepEqual(parseTag('19.0.0'), { packageName: '', version: [19, 0, 0] })
  assert.deepEqual(parseTag('react-dom@19.0.0'), { packageName: 'react-dom', version: [19, 0, 0] })
  assert.deepEqual(parseTag('@scope/pkg@1.2.0'), { packageName: '@scope/pkg', version: [1, 2, 0] })
  assert.deepEqual(parseTag('pkg-v1.2.0'), { packageName: 'pkg', version: [1, 2, 0] })
  assert.equal(parseTag('v19.0.0-rc.1'), null)
  assert.equal(parseTag('nightly'), null)
})

test('takes the releases after the current version, up to the latest one', async t => {
  mockDownloads(t, { [page(1)]: ['v3.0.0', 'v2.1.0', 'v2.0.0', 'v1.5.0', 'v1.4.0'].map(tag => release(tag)) })
  const notes = await githubReleaseNotes(createUpgrade('1.5.0', '2.1.0'), [v('2.0.0')])
  assert.deepEqual(notes, [
    { version: [2, 1, 0], text: '## v2.1.0\n\nNotes of v2.1.0' },
    { version: [2, 0, 0], text: '## v2.0.0\n\nNotes of v2.0.0' },
  ])
})

test('leaves out drafts, pre-releases and releases without a text', async t => {
  mockDownloads(t, {
    [page(1)]: [
      release('v2.3.0', { draft: true }),
      release('v2.2.0', { prerelease: true }),
      release('v2.1.0', { body: null }),
      release('v2.0.0'),
      release('v1.0.0'),
    ],
  })
  assert.deepEqual(await versionsWithNotes(createUpgrade('1.0.0', '2.3.0'), ['2.0.0']), ['2.0.0'])
})

test('leaves out the releases of other packages in the same repository', async t => {
  const tags = ['@scope/pkg@2.1.0', 'other@2.2.0', 'v2.2.0', 'pkg@1.9.0', '@scope/pkg@1.0.0', 'v1.0.0']
  mockDownloads(t, { [page(1)]: tags.map(tag => release(tag)), [byTag('v2.0.0')]: release('v2.0.0') })
  const upgrade = createUpgrade('1.0.0', '2.5.0', ['@scope/pkg'])
  assert.deepEqual(await versionsWithNotes(upgrade, ['2.0.0']), ['2.1.0', '1.9.0'])
})

test('knows its own releases from the time before the repository had several packages', async t => {
  const tags = ['pkg@4.8.0', 'pkg-client@4.8.0', '4.7.0', '4.0.0', '3.1.0']
  mockDownloads(t, { [page(1)]: tags.map(tag => release(tag)) })
  assert.deepEqual(await versionsWithNotes(createUpgrade('3.1.0', '4.8.0'), ['4.0.0']), ['4.8.0', '4.7.0', '4.0.0'])
})

test('reads on until it has the breaking release, even after a late fix for an old version', async t => {
  const canaries = Array(98).fill(release('v15.1.0-canary.1', { prerelease: true }))
  const requested = mockDownloads(t, {
    [page(1)]: [release('v15.1.0'), release('v14.2.30'), ...canaries],
    [page(2)]: [release('v15.0.0'), release('v14.2.0')],
  })
  assert.deepEqual(await versionsWithNotes(createUpgrade('14.2.30', '15.1.0'), ['15.0.0']), ['15.1.0', '15.0.0'])
  assert.deepEqual(requested, [page(1), page(2)])
})

test('asks for a breaking release by its tag when the list does not have it', async t => {
  const list = [release('pkg@7.1.0'), release('pkg@5.0.0')]
  const upgrade = createUpgrade('5.0.0', '7.1.0')

  // The repository got a second package after version 6, so the older tags have no name
  mockDownloads(t, {
    [page(1)]: list,
    [byTag('pkg@7.0.0')]: release('pkg@7.0.0'),
    [byTag('v6.0.0')]: release('v6.0.0'),
  })
  assert.deepEqual(await versionsWithNotes(upgrade, ['6.0.0', '7.0.0']), ['7.1.0', '7.0.0', '6.0.0'])

  mockDownloads(t, { [page(1)]: list })
  assert.deepEqual(await versionsWithNotes(upgrade, ['6.0.0', '7.0.0']), ['7.1.0'])

  mockDownloads(t, { [page(1)]: list, [byTag('pkg@7.0.0')]: 500 })
  await assert.rejects(versionsWithNotes(upgrade, ['7.0.0']), { message: 'api.github.com answered HTTP 500' })
})

test('has no notes when the repository does not exist', async t => {
  mockDownloads(t, {})
  assert.deepEqual(await versionsWithNotes(createUpgrade('1.0.0', '2.0.0'), ['2.0.0']), [])
})

test('suggests a token when GitHub refuses to answer without one', async t => {
  mockDownloads(t, { [page(1)]: 403 })
  const upgrade = createUpgrade('1.0.0', '2.0.0')

  setVariable(t, 'GITHUB_TOKEN', undefined)
  const withoutToken = 'api.github.com answered HTTP 403; set GITHUB_TOKEN for a higher limit'
  await assert.rejects(versionsWithNotes(upgrade, ['2.0.0']), { message: withoutToken })

  setVariable(t, 'GITHUB_TOKEN', 'a-token')
  await assert.rejects(versionsWithNotes(upgrade, ['2.0.0']), { message: 'api.github.com answered HTTP 403' })
})
