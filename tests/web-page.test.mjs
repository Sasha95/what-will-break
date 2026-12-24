import assert from 'node:assert/strict'
import { test } from 'node:test'
import { htmlToText, readWebPage } from '../src/changes/web-page.mjs'
import { mockDownloads } from './helpers.mjs'

const PAGE = `<!doctype html>
<html>
<head><title>Guide</title><script>track()</script></head>
<body>
<nav><a href="/">Home</a></nav>
<main>
<h1 id="top">Upgrade Guide</h1>
<p>Use <code>&lt;App /&gt;</code> &amp; <b>createRoot</b> &#8594; done.</p>
<ul><li>First</li><li>Second</li></ul>
<table><tr><td>shadow-sm</td><td>shadow-xs</td></tr></table>
<pre><span>npm install</span>
<span>npm test</span></pre>
</main>
<footer>Imprint</footer>
</body>
</html>`

/** A server's answer that sends the reader to another address */
const redirectTo = address => new Response(null, { status: 302, headers: { Location: address } })

test('keeps the content of a page and leaves out the rest', () => {
  assert.equal(
    htmlToText(PAGE),
    `# Upgrade Guide

Use <App /> & createRoot → done.

- First

- Second

shadow-sm | shadow-xs |

npm install
npm test`,
  )
})

test('copes with a page that is broken', () => {
  const unfinished = '<p>1 < 2<br>Next<nav>Menu</nav> line<!-- a <b>note</b> --><p>End<script>track('
  assert.equal(htmlToText(unfinished), '1 < 2\nNext line\nEnd')

  const withoutEndTags = '<main><h2>Changes</h2><ul><li>\n  <p>One</p></li><li>Two</ul>'
  assert.equal(htmlToText(withoutEndTags), '## Changes\n\n- One\n\n- Two')
})

test('is quick with a large page that does not close its tags', () => {
  const start = performance.now()
  for (const tag of ['<main ', '<nav ', '<nav>', '<!--', '<script>', '<h1 ', '<li>', '</td>', '<', '\n', ' ']) {
    htmlToText(tag.repeat(100_000))
  }
  assert.ok(performance.now() - start < 5000)
})

test('reads HTML as text, and Markdown as it is', async t => {
  mockDownloads(t, { 'https://react.dev/guide': PAGE, 'https://react.dev/guide.md': '# <App> & more' })
  assert.match(await readWebPage('https://react.dev/guide'), /^# Upgrade Guide\n/)
  assert.equal(await readWebPage('https://react.dev/guide.md'), '# <App> & more')
})

test('follows redirects', async t => {
  mockDownloads(t, {
    'https://react.dev/old': redirectTo('/new'),
    'https://react.dev/new': redirectTo('https://docs.react.dev/new'),
    'https://docs.react.dev/new': 'Here it is.',
    'https://react.dev/circle': redirectTo('/circle'),
  })
  assert.equal(await readWebPage('https://react.dev/old'), 'Here it is.')
  assert.equal(await readWebPage('https://react.dev/circle'), null)
})

test('opens only public pages, also after a redirect', async t => {
  const requested = mockDownloads(t, {
    'https://example.com/guide': redirectTo('http://169.254.169.254/latest/meta-data'),
    'https://example.com/other': redirectTo('https://localhost/admin'),
  })
  const notPublic = [
    'http://example.com',
    'https://localhost/admin',
    'https://127.0.0.1/admin',
    'https://[::1]/admin',
    'https://example.com:8443/admin',
    'file:///etc/passwd',
    'not an address',
  ]
  for (const address of notPublic) assert.equal(await readWebPage(address), null, address)
  assert.deepEqual(requested, [])

  assert.equal(await readWebPage('https://example.com/guide'), null)
  assert.equal(await readWebPage('https://example.com/other'), null)
  assert.deepEqual(requested, ['https://example.com/guide', 'https://example.com/other'])
})

test('gives up on a page that cannot be read or is far too long', async t => {
  mockDownloads(t, {
    'https://example.com/down': new Error('no connection'),
    'https://example.com/broken': 500,
    'https://example.com/endless': 'x'.repeat(3_000_001),
  })
  for (const page of ['down', 'broken', 'endless', 'missing']) {
    assert.equal(await readWebPage(`https://example.com/${page}`), null, page)
  }
})
