import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectReleaseNotes, fitIntoPrompt } from '../src/release-notes.mjs'
import { formatVersion, parseVersion } from '../src/versions.mjs'
import { createUpgrade, mockDownloads, setVariable } from './helpers.mjs'

const RELEASES = 'https://api.github.com/repos/owner/repo/releases?per_page=100&page=1'
const changelogOf = version => `https://cdn.jsdelivr.net/npm/pkg@${version}/CHANGELOG.md`

/** A note of the given length, for example note('19.0.0', 'x', 5000) */
const note = (version, text, repeat = 1) => ({
  version: parseVersion(version) ?? [],
  text: `## ${version}\n\n${text.repeat(repeat)}`,
})

test('takes the longer text when GitHub and the changelog describe the same release', async t => {
  mockDownloads(t, {
    [RELEASES]: [
      { tag_name: 'v3.0.0', body: 'See CHANGELOG.md for the details.' },
      { tag_name: 'v2.0.0', body: 'Removed render. Use createRoot instead, it takes the container.' },
      { tag_name: 'v1.0.0', body: 'The first release.' },
    ],
    [changelogOf('3.0.0')]: '## 3.0.0\n- Removed findDOMNode, use refs instead\n## 2.0.0\n- Removed render\n## 1.0.0',
  })
  const { text, versions, missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '3.0.0'))

  assert.equal(
    text,
    '## v2.0.0\n\nRemoved render. Use createRoot instead, it takes the container.\n\n' +
      '## 3.0.0\n- Removed findDOMNode, use refs instead',
  )
  assert.deepEqual(versions.map(formatVersion), ['2.0.0', '3.0.0'])
  assert.deepEqual(missing, [])
  assert.equal(problem, null)
})

test('keeps the notes of all packages that are released together', async t => {
  mockDownloads(t, {
    [RELEASES]: [
      { tag_name: 'pkg@2.0.0', body: 'Dropped old servers.' },
      { tag_name: 'pkg-client@2.0.0', body: 'Dropped old browsers.' },
    ],
  })
  const { text } = await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0', ['pkg', 'pkg-client']))
  assert.equal(text, '## pkg@2.0.0\n\nDropped old servers.\n\n## pkg-client@2.0.0\n\nDropped old browsers.')
})

test('names the major releases that nobody wrote notes for', async t => {
  mockDownloads(t, {
    [RELEASES]: [
      { tag_name: 'v4.0.0', body: 'Notes' },
      { tag_name: 'v3.0.2', body: 'First stable 3' },
    ],
  })
  const { missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '4.0.0'))
  assert.deepEqual(missing.map(formatVersion), ['2.0.0'])
  assert.equal(problem, null)
})

test('says which download failed when notes are missing because of it', async t => {
  setVariable(t, 'GITHUB_TOKEN', 'a-token')
  mockDownloads(t, { [RELEASES]: 403 })
  assert.deepEqual(await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0')), {
    text: '',
    versions: [],
    missing: [[2, 0, 0]],
    problem: 'api.github.com answered HTTP 403',
  })
})

test('does not mind a failed download when the other source has everything', async t => {
  mockDownloads(t, { [RELEASES]: 403, [changelogOf('2.0.0')]: '## 2.0.0\n- Removed render' })
  const { missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0'))
  assert.deepEqual(missing, [])
  assert.equal(problem, null)
})

test('puts the oldest release first', () => {
  const { text } = fitIntoPrompt([note('2.0.1', 'fix'), note('2.0.0', 'big'), note('1.9.0', 'small')])
  assert.equal(text, '## 1.9.0\n\nsmall\n\n## 2.0.0\n\nbig\n\n## 2.0.1\n\nfix')
})

test('keeps a part of every major release, however long the notes are', () => {
  const majors = ['15.0.0', '16.0.0', '17.0.0', '18.0.0', '19.0.0']
  const longNotes = [...majors, '18.1.0', '18.2.0', '18.2.1'].map(version => note(version, 'A line.\n', 10_000))
  const { text, versions } = fitIntoPrompt(longNotes)

  assert.ok(text.length < 61_000, `${text.length} characters`)
  assert.equal(text.match(/The rest of these notes was left out/g)?.length, versions.length)
  assert.deepEqual(versions.map(formatVersion), ['15.0.0', '16.0.0', '17.0.0', '18.0.0', '18.1.0', '19.0.0'])
})

test('uses the room that is left for shorter notes', () => {
  const minors = ['1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0', '1.7.0'].map(version =>
    note(version, 'x', 9_000),
  )
  const { versions } = fitIntoPrompt([...minors, note('1.7.1', 'A short fix')])
  assert.deepEqual(versions.map(formatVersion), ['1.1.0', '1.2.0', '1.3.0', '1.4.0', '1.5.0', '1.6.0', '1.7.1'])
})

test('leaves out where GitHub links lead to, and keeps the other links', () => {
  const change = '- Fix [#12](https://github.com/owner/repo/pull/12), see the [guide](https://example.com/guide)'
  const { text } = fitIntoPrompt([note('2.0.0', change)])
  assert.equal(text, '## 2.0.0\n\n- Fix #12, see the [guide](https://example.com/guide)')
})
