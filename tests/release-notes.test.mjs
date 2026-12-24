import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectReleaseNotes, keepImportantNotes } from '../src/changes/release-notes.mjs'
import { formatVersion } from '../src/upgrades/versions.mjs'
import { createUpgrade, fileList, mockDownloads, published, setVariable, v } from './helpers.mjs'

const VERSIONS = 'https://registry.npmjs.org/pkg'
const RELEASES = 'https://api.github.com/repos/owner/repo/releases?per_page=100&page=1'
const FILES = 'https://api.github.com/repos/owner/repo/git/trees/HEAD?recursive=1'
const RAW = 'https://raw.githubusercontent.com/owner/repo/HEAD'
const changelogOf = version => `https://cdn.jsdelivr.net/npm/pkg@${version}/CHANGELOG.md`

/** A note whose text is repeated, for example note('19.0.0', 'x', 5000) */
const note = (version, text, times = 1) => ({ version: v(version), text: `## ${version}\n\n${text.repeat(times)}` })
const versionsOf = notes => notes.map(({ version }) => formatVersion(version))

test('takes the longer text when GitHub and the changelog describe the same release', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0', '3.0.0'),
    [RELEASES]: [
      { tag_name: 'v3.0.0', body: 'See CHANGELOG.md for the details.' },
      { tag_name: 'v2.0.0', body: 'Removed render. Use createRoot instead, it takes the container.' },
      { tag_name: 'v1.0.0', body: 'The first release.' },
    ],
    [changelogOf('3.0.0')]: '## 3.0.0\n- Removed findDOMNode, use refs instead\n## 2.0.0\n- Removed render\n## 1.0.0',
  })
  const { texts, versions, missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '3.0.0'))

  assert.deepEqual(texts, [
    '## v2.0.0\n\nRemoved render. Use createRoot instead, it takes the container.',
    '## 3.0.0\n- Removed findDOMNode, use refs instead',
  ])
  assert.deepEqual(versions.map(formatVersion), ['2.0.0', '3.0.0'])
  assert.deepEqual(missing, [])
  assert.equal(problem, null)
})

test('keeps the notes of all packages that are released together', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0'),
    [RELEASES]: [
      { tag_name: 'pkg@2.0.0', body: 'Dropped old servers.' },
      { tag_name: 'pkg-client@2.0.0', body: 'Dropped old browsers.' },
    ],
  })
  const { texts } = await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0', ['pkg', 'pkg-client']))
  assert.deepEqual(texts, ['## pkg@2.0.0\n\nDropped old servers.\n\n## pkg-client@2.0.0\n\nDropped old browsers.'])
})

test('names the breaking releases that have no notes', async t => {
  mockDownloads(t, {
    // There is no version 3, and 4.0.0 had to be published again as 4.0.1
    [VERSIONS]: published('1.0.0', '2.0.0', '4.0.1', '5.0.0'),
    [RELEASES]: [
      { tag_name: 'v5.0.0', body: 'Notes' },
      { tag_name: 'v4.0.0', body: 'Notes' },
    ],
  })
  const { missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '5.0.0'))
  assert.deepEqual(missing.map(formatVersion), ['2.0.0'])
  assert.equal(problem, null)
})

test('says which download failed when notes are missing because of it', async t => {
  setVariable(t, 'GITHUB_TOKEN', 'a-token')
  mockDownloads(t, { [VERSIONS]: published('1.0.0', '2.0.0'), [RELEASES]: 403 })
  assert.deepEqual(await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0')), {
    texts: [],
    versions: [],
    guides: [],
    missing: [[2, 0, 0]],
    problem: 'api.github.com answered HTTP 403',
  })
})

test('does not mind a failed download when the other source has everything', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0'),
    [RELEASES]: 403,
    [changelogOf('2.0.0')]: '## 2.0.0\n- Removed render',
  })
  const { missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0'))
  assert.deepEqual(missing, [])
  assert.equal(problem, null)
})

test('adds the migration guides, and does not miss the notes of a release that has one', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0', '3.0.0'),
    [RELEASES]: [{ tag_name: 'v3.0.0', body: 'Notes' }],
    [FILES]: fileList('docs/migrate-to-2.md'),
    [`${RAW}/docs/migrate-to-2.md`]: '# Migrate to 2\n\nUse createRoot.',
  })
  const { texts, guides, missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '3.0.0'))
  assert.deepEqual(texts, [
    `# Migration guide for 2.0.0, from ${RAW}/docs/migrate-to-2.md\n\n# Migrate to 2\n\nUse createRoot.`,
    '## v3.0.0\n\nNotes',
  ])
  assert.equal(guides.length, 1)
  assert.deepEqual(missing, [])
  assert.equal(problem, null)
})

test('says so when it could not look for guides', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0'),
    [FILES]: 500,
    [changelogOf('2.0.0')]: '## 2.0.0\n- Removed render',
  })
  const { missing, problem } = await collectReleaseNotes(createUpgrade('1.0.0', '2.0.0'))
  assert.deepEqual(missing, [])
  assert.equal(problem, 'api.github.com answered HTTP 500')
})

test('gives long guides an equal share and leaves short ones as they are', async t => {
  mockDownloads(t, {
    [VERSIONS]: published('1.0.0', '2.0.0', '3.0.0', '4.0.0'),
    [FILES]: fileList('docs/migrate-to-2.md', 'docs/migrate-to-3.md', 'docs/migrate-to-4.md'),
    [`${RAW}/docs/migrate-to-2.md`]: 'A short guide.',
    [`${RAW}/docs/migrate-to-3.md`]: 'A line for 3\n'.repeat(15_000),
    [`${RAW}/docs/migrate-to-4.md`]: 'A line for 4\n'.repeat(15_000),
  })
  const guides = (await collectReleaseNotes(createUpgrade('1.0.0', '4.0.0'))).texts.join('\n\n')
  const count = text => guides.split(text).length - 1
  assert.ok(guides.length > 149_000 && guides.length < 151_000, `${guides.length} characters`)
  assert.equal(count('A short guide.'), 1)
  assert.equal(count('A line for 3'), count('A line for 4'))
  assert.equal(count('The rest of this text was left out'), 2)
})

test('puts the oldest release first', () => {
  const notes = [note('2.0.1', 'fix'), note('2.0.0', 'big'), note('1.9.0', 'small')]
  assert.deepEqual(keepImportantNotes(notes, [v('2.0.0')]), notes.toReversed())
})

test('keeps a part of every breaking release, however long the notes are', () => {
  const breaking = ['15.0.0', '16.0.0', '17.0.0', '18.0.0', '19.0.1']
  const longNotes = [...breaking, '18.1.0', '18.2.0', '18.2.1'].map(version => note(version, 'A line.\n', 10_000))
  const kept = keepImportantNotes(longNotes, breaking.map(v))

  const length = kept.reduce((sum, { text }) => sum + text.length, 0)
  assert.ok(length < 131_000, `${length} characters`)
  assert.ok(kept.every(({ text }) => text.endsWith('(The rest of this text was left out.)')))
  assert.deepEqual(versionsOf(kept), ['15.0.0', '16.0.0', '17.0.0', '18.0.0', '18.1.0', '19.0.1'])
})

test('uses the room that is left for shorter notes', () => {
  const names = Array.from({ length: 10 }, (_, index) => `1.${index}.0`)
  const minors = names.map(version => note(version, 'x', 14_000)) // The last one does not fit any more
  const kept = keepImportantNotes([...minors, note('1.9.1', 'A short fix')], [])
  assert.deepEqual(versionsOf(kept), [...names.slice(0, 9), '1.9.1'])
})

test('leaves out where GitHub links lead to, and keeps the other links', () => {
  const change = '- Fix [#12](https://github.com/owner/repo/pull/12), see the [guide](https://example.com/guide)'
  const [{ text }] = keepImportantNotes([note('2.0.0', change)], [v('2.0.0')])
  assert.equal(text, '## 2.0.0\n\n- Fix #12, see the [guide](https://example.com/guide)')
})
