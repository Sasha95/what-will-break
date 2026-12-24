import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changelogNotes, splitChangelog } from '../src/changes/changelog.mjs'
import { formatVersion } from '../src/upgrades/versions.mjs'
import { createUpgrade, mockDownloads } from './helpers.mjs'

const IN_PACKAGE = 'https://cdn.jsdelivr.net/npm/pkg@2.0.0/CHANGELOG.md'
const IN_FOLDER = 'https://raw.githubusercontent.com/owner/repo/HEAD/packages/pkg/CHANGELOG.md'
const IN_ROOT = 'https://raw.githubusercontent.com/owner/repo/HEAD/CHANGELOG.md'

const CHANGELOG = `# Changelog

## Unreleased
- Work in progress

## [2.0.0](https://github.com/owner/repo/compare/v1.5.0...v2.0.0) (2024-12-05)
- Removed render

## 1.5.0
- Added createRoot`

const versionsIn = changelog => splitChangelog(changelog).map(note => formatVersion(note.version))

test('splits a changelog into one note per release', () => {
  assert.deepEqual(splitChangelog('# Changelog\n\n## 2.0.0\n- Removed render\n\n## 1.5.0\n- Added createRoot'), [
    { version: [2, 0, 0], text: '## 2.0.0\n- Removed render\n' },
    { version: [1, 5, 0], text: '## 1.5.0\n- Added createRoot' },
  ])
})

test('knows the headings that release tools write', () => {
  const headings = [
    '## [2.6.0](https://github.com/owner/repo/compare/v2.5.0...v2.6.0) (2024-12-05)',
    '# v2.5.0',
    '## [2.4.0] - 2024-11-01',
    '## <small>2.3.1 (2024-10-28)</small>',
    '## pkg@2.3.0',
    '### Version 2.2.0',
    '## March 1, 2024: 2.1.0',
  ]
  const versions = ['2.6.0', '2.5.0', '2.4.0', '2.3.1', '2.3.0', '2.2.0', '2.1.0']
  assert.deepEqual(versionsIn(headings.join('\n- A change\n')), versions)
})

test('knows underlined headings', () => {
  assert.deepEqual(splitChangelog('5.0.0 / 2024-09-10\n==========\n* remove: app.del\n\n4.0.0\n-----\n* add: x'), [
    { version: [5, 0, 0], text: '# 5.0.0 / 2024-09-10\n* remove: app.del\n' },
    { version: [4, 0, 0], text: '## 4.0.0\n* add: x' },
  ])
})

test('does not take a version inside the notes for a new release', () => {
  const changelog = '## 2.0.0\n### Requires Node 20.0.0\n- Read this\n#### Works with React 19.0.0 too\n## 1.0.0'
  assert.deepEqual(versionsIn(changelog), ['2.0.0', '1.0.0'])
})

test('takes the notes of the upgrade from the changelog in the published package', async t => {
  mockDownloads(t, { [IN_PACKAGE]: CHANGELOG })
  const notes = await changelogNotes(createUpgrade('1.5.0', '2.0.0'), [])
  assert.deepEqual(
    notes.map(note => formatVersion(note.version)),
    ['2.0.0'],
  )
  assert.match(notes[0].text, /Removed render/)
})

test('looks for the changelog on GitHub when the package has none', async t => {
  const upgrade = createUpgrade('1.5.0', '2.0.0')
  upgrade.packages[0].directory = 'packages/pkg'
  const requested = mockDownloads(t, { [IN_ROOT]: CHANGELOG })
  const files = ['CHANGELOG.md', 'packages/other/CHANGELOG.md', 'packages/pkg/CHANGELOG.md', 'docs/changelog.html']
  assert.equal((await changelogNotes(upgrade, files)).length, 1)
  assert.deepEqual(requested, [IN_PACKAGE, IN_FOLDER, IN_ROOT])
})

test('knows the folder of a package by its name, and the changelog by its other usual names', async t => {
  const requested = mockDownloads(t, {})
  const upgrade = createUpgrade('1.5.0', '2.0.0', ['@scope/pkg'])
  await changelogNotes(upgrade, ['History.md', 'packages/pkg/CHANGES.md', 'packages/other/CHANGELOG.md'])
  const inRepository = path => `https://raw.githubusercontent.com/owner/repo/HEAD/${path}`
  assert.deepEqual(requested.slice(1), [inRepository('packages/pkg/CHANGES.md'), inRepository('History.md')])
})

test('tries the usual places when the files of the repository are not known', async t => {
  const requested = mockDownloads(t, {})
  await changelogNotes(createUpgrade('1.5.0', '2.0.0'), null)
  assert.deepEqual(requested, [IN_PACKAGE, IN_ROOT])
})

test('finds the major release in a changelog sorted by date', async t => {
  // 1.5.1 is a late fix for the current version, published after 2.0.0
  mockDownloads(t, { [IN_PACKAGE]: '## 1.5.1\n- Fix\n## 2.0.0\n- Removed render\n## 1.5.0\n- Added createRoot' })
  const notes = await changelogNotes(createUpgrade('1.5.1', '2.0.0'), [])
  assert.deepEqual(notes, [{ version: [2, 0, 0], text: '## 2.0.0\n- Removed render' }])
})

test('reports a failed download only when no other address has the changelog', async t => {
  const upgrade = createUpgrade('1.5.0', '2.0.0')
  mockDownloads(t, { [IN_PACKAGE]: 503, [IN_ROOT]: CHANGELOG })
  assert.equal((await changelogNotes(upgrade, ['CHANGELOG.md'])).length, 1)

  mockDownloads(t, { [IN_PACKAGE]: 503 })
  await assert.rejects(changelogNotes(upgrade, []), { message: 'cdn.jsdelivr.net answered HTTP 503' })
})
