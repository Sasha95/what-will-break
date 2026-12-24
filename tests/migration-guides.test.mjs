import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findMigrationGuides } from '../src/changes/migration-guides.mjs'
import { createUpgrade, mockDownloads, v } from './helpers.mjs'

const inRepository = (path, ref = 'HEAD') => `https://raw.githubusercontent.com/owner/repo/${ref}/${path}`

/**
 * Finds the guides for an upgrade of "pkg" from 1.0.0 to 2.0.0.
 * @param {import('node:test').TestContext} t
 * @param {object} scenario
 * @param {Record<string, any>} scenario.downloads  the addresses that exist
 * @param {string[]} [scenario.files]  what the repository has now
 * @param {string} [scenario.notes]  the release notes of every breaking release
 * @param {import('../src/upgrades/dependencies.mjs').Upgrade} [scenario.upgrade]
 * @param {string[]} [scenario.breaking]
 * @param {string[]} [scenario.published]
 */
function findGuides(t, scenario) {
  const { downloads, files = [], notes = '', upgrade = createUpgrade('1.0.0', '2.0.0') } = scenario
  const { breaking = ['2.0.0'], published = ['1.0.0', '2.0.0'] } = scenario
  mockDownloads(t, downloads)
  return findMigrationGuides(upgrade, {
    breaking: breaking.map(v),
    published: published.map(v),
    notes: breaking.map(version => ({ version: v(version), text: notes })),
    repositoryFiles: files,
  })
}

test('reads the file that is named after the release', async t => {
  const guides = await findGuides(t, {
    files: ['README.md', 'docs/migrating_to_2.md', 'docs/migrating_to_3.md', 'docs/migrating_to_2.png'],
    downloads: { [inRepository('docs/migrating_to_2.md')]: '# Migrating to 2' },
  })
  assert.deepEqual(guides, [
    { release: [2, 0, 0], address: inRepository('docs/migrating_to_2.md'), text: '# Migrating to 2' },
  ])
})

test('knows from the title whether a file is named after the old or the new version', async t => {
  const files = ['upgrading/v1.md', 'upgrading/v2.md']
  const namedAfterTheOldVersion = {
    [inRepository('upgrading/v1.md')]: '# Upgrading from v1',
    [inRepository('upgrading/v2.md')]: '# Upgrading from v2',
  }
  const [fromOld] = await findGuides(t, { files, downloads: namedAfterTheOldVersion })
  assert.equal(fromOld.text, '# Upgrading from v1')

  const namedAfterTheNewVersion = {
    [inRepository('upgrading/v1.md')]: '# Upgrading to v1',
    [inRepository('upgrading/v2.md')]: '# Upgrading from v1 to v2',
  }
  const [toNew] = await findGuides(t, { files, downloads: namedAfterTheNewVersion })
  assert.equal(toNew.text, '# Upgrading from v1 to v2')
})

test('reads a file without a version in its name as it was for every release', async t => {
  const guides = await findGuides(t, {
    upgrade: createUpgrade('1.0.0', '3.1.0'),
    breaking: ['2.0.0', '3.0.0'],
    published: ['1.0.0', '2.0.0', '2.4.1', '3.0.0', '3.1.0'],
    files: ['docs/guide/migration/index.md'],
    downloads: {
      [inRepository('docs/guide/migration.md', 'refs/tags/v2.4.1')]: '# Migrating to Pkg 2.0', // Not a folder yet
      [inRepository('docs/guide/migration/index.md', 'refs/tags/v3.1.0')]: '# Migrating to Pkg 3.0',
      [inRepository('docs/guide/migration/index.md')]: '# Migrating to Pkg 4.0', // Not released yet
    },
  })
  assert.deepEqual(
    guides.map(({ release, text }) => ({ release, text })),
    [
      { release: [2, 0, 0], text: '# Migrating to Pkg 2.0' },
      { release: [3, 0, 0], text: '# Migrating to Pkg 3.0' },
    ],
  )
})

test('takes only the section about a release from a long guide', async t => {
  const guide = `# Migration

## Migrating from 2.x to 3.x
Three

## Migrating from 1.x to 2.x
Two
\`\`\`sh
# install version 2
\`\`\`
### Options
More

## 1.0.0
One`
  const [{ text }] = await findGuides(t, {
    files: ['MIGRATION.md'],
    downloads: { [inRepository('MIGRATION.md', 'refs/tags/2.0.0')]: guide },
  })
  assert.equal(text, guide.slice(guide.indexOf('## Migrating from 1.x'), guide.indexOf('## 1.0.0')).trimEnd() + '\n')
})

test('does not take a guide that is about something else', async t => {
  const guides = await findGuides(t, {
    files: ['MIGRATION.md'],
    downloads: { [inRepository('MIGRATION.md')]: '# Migrating from Other\n\nStep 2: use Node 2, or version 2.1.' },
  })
  assert.deepEqual(guides, [])
})

test('takes the guide for the package, not one for its neighbors, a single topic or in another language', async t => {
  const files = [
    'docs/vue/migrate-to-v2.md',
    'docs/react/migrate-to-v2.md',
    'docs/react/ja/migrate-to-v2.md',
    'docs/react/migrate-images-to-v2.md',
    'packages/react/tests/migrate-to-v2.md',
  ]
  const [guide] = await findGuides(t, {
    upgrade: createUpgrade('1.0.0', '2.0.0', ['@scope/react']),
    files,
    downloads: Object.fromEntries(files.map(path => [inRepository(path), 'A guide'])),
  })
  assert.equal(guide.address, inRepository('docs/react/migrate-to-v2.md'))
})

test('opens the page that the release notes recommend', async t => {
  const notes = `See the [announcement](https://pkg.dev/blog/v2), and read https://pkg.dev/upgrade before you start.
Fixed [the upgrade of images](https://github.com/owner/repo/pull/7).`
  const post = { 'https://pkg.dev/blog/v2': 'Pkg 2 is here' }
  const guide = { 'https://pkg.dev/upgrade': '<html><main><h1>Upgrade to v2</h1></main></html>' }

  const [best] = await findGuides(t, { notes, downloads: { ...post, ...guide } })
  assert.deepEqual(best, { release: [2, 0, 0], address: 'https://pkg.dev/upgrade', text: '# Upgrade to v2' })

  const [unreadable] = await findGuides(t, { notes, downloads: post })
  assert.deepEqual(unreadable, { release: [2, 0, 0], address: 'https://pkg.dev/upgrade', text: null })

  const [announcement] = await findGuides(t, { notes: '[Our blog](https://pkg.dev/blog/v2#top)', downloads: post })
  assert.equal(announcement.text, 'Pkg 2 is here')

  const aboutAnotherRelease = { 'https://pkg.dev/upgrade': 'Upgrade to v3' }
  assert.deepEqual(await findGuides(t, { notes, downloads: aboutAnotherRelease }), [])
})

test('reads a file on GitHub as text, not as the page that shows it', async t => {
  const [guide] = await findGuides(t, {
    notes: '[Migration guide](https://github.com/owner/wiki/blob/main/v2.md#install)',
    downloads: { 'https://raw.githubusercontent.com/owner/wiki/main/v2.md': 'For version 2.0' },
  })
  assert.equal(guide.text, 'For version 2.0')
})

test('gives a page that several releases link to only once', async t => {
  const guides = await findGuides(t, {
    upgrade: createUpgrade('1.0.0', '3.0.0'),
    breaking: ['2.0.0', '3.0.0'],
    notes: '[How to upgrade](https://pkg.dev/upgrade)',
    downloads: { 'https://pkg.dev/upgrade': 'About v2 and v3' },
  })
  assert.deepEqual(guides, [{ release: [3, 0, 0], address: 'https://pkg.dev/upgrade', text: 'About v2 and v3' }])
})
