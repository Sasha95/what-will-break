import assert from 'node:assert/strict'
import { test } from 'node:test'
import { summarize } from '../src/check/briefing.mjs'
import { createUpgrade } from './helpers.mjs'

const UPGRADE = createUpgrade('1.0.0', '3.0.0')

/**
 * Lets a stand-in for the small model shorten texts. It answers with the headings that it has read.
 * @param {string[]} texts
 */
async function shorten(texts) {
  /** @type {string[]} */
  const parts = []
  const claude = {
    async shorten(prompt) {
      const [, part] = prompt.match(/<notes>\n([^]*)\n<\/notes>/)
      parts.push(part)
      return (part.match(/^#.*$/gm) ?? []).join('\n')
    },
  }
  return { summary: await summarize(UPGRADE, texts, claude), parts }
}

test('leaves short notes as they are', async () => {
  const { summary, parts } = await shorten(['## 2.0.0\n\nRemoved render', '## 3.0.0\n\nRemoved findDOMNode'])
  assert.equal(summary, '## 2.0.0\n\nRemoved render\n\n## 3.0.0\n\nRemoved findDOMNode')
  assert.equal(parts.length, 0)
})

test('puts notes together until a part is long enough', async () => {
  const texts = ['1.1.0', '1.2.0', '2.0.0', '3.0.0'].map(version => `## ${version}\n\n${'A line.\n'.repeat(2_000)}`)
  const { summary, parts } = await shorten(texts)
  assert.deepEqual(parts, [texts.slice(0, 2).join('\n\n'), texts.slice(2).join('\n\n')])
  assert.equal(summary, '## 1.1.0\n## 1.2.0\n## 2.0.0\n## 3.0.0')
})

test('splits a long text in front of a heading, and repeats its title', async () => {
  const chapters = ['Removed', 'Changed', 'Renamed'].map(name => `### ${name}\n\n${'- A change.\n'.repeat(2_000)}`)
  const { summary, parts } = await shorten([`## 2.0.0\n\n${chapters.join('\n')}`, '## 3.0.0\n\nThe end'])
  assert.ok(parts.every(part => part.length <= 40_000))
  assert.equal(
    summary,
    '## 2.0.0\n### Removed\n## 2.0.0 (continued)\n### Changed\n## 2.0.0 (continued)\n### Renamed\n## 3.0.0',
  )
})

test('splits a text without headings or lines too', async () => {
  const { parts } = await shorten(['x'.repeat(100_000)])
  assert.equal(parts.length, 3)
  assert.ok(parts.every(part => part.length <= 40_000))
})
