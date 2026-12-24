import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { addressOnGithub, toMarkdown } from '../src/report/markdown.mjs'
import { createRepository, setVariable } from './helpers.mjs'

const PLACE = {
  package: 'react-dom',
  file: 'src/main.jsx',
  line: 3,
  symbol: 'ReactDOM.render',
  change: 'React 19 removed `ReactDOM.render`.',
  fix: 'createRoot(root).render(<App />)',
}

/** The Markdown of a single place */
const placeWith = (changes, address = null) =>
  toMarkdown([{ type: 'place', place: { ...PLACE, ...changes } }], address).trimEnd()

/** What becomes of a text that somebody else wrote */
const textWith = text => toMarkdown([{ type: 'text', lines: [text] }], null).trimEnd()

test('shows every kind of block', () => {
  const markdown = toMarkdown(
    [
      { type: 'heading', text: '1 place to change' },
      { type: 'text', lines: ['Not checked: vite.', 'Fails: test.'] },
      { type: 'heading', text: '@types/react 18.2.0 → 19.1.0' },
      { type: 'place', place: PLACE },
      { type: 'list', title: 'Also:', items: ['Needs Node 20', 'Needs Vite 5'] },
      { type: 'output', title: 'Fails with the new versions: test', output: 'render is not a function' },
    ],
    null,
  )
  assert.equal(
    markdown,
    `## 1 place to change

Not checked: vite.\\
Fails: test.

### @types/react 18.2.0 → 19.1.0

- \`src/main.jsx:3\` \`ReactDOM.render\`: React 19 removed \`ReactDOM.render\`. **Fix:** \`createRoot(root).render(<App />)\`

Also:

- Needs Node 20
- Needs Vite 5

Fails with the new versions: test

\`\`\`
render is not a function
\`\`\`
`,
  )
})

test('shows a fix as a sentence, as code in the line, or as a block of code', () => {
  assert.match(placeWith({ fix: 'Use `createRoot` instead.' }), / \*\*Fix:\*\* Use `createRoot` instead\.$/)
  assert.match(placeWith({ fix: 'const text = `Hi ${name}`' }), / \*\*Fix:\*\* `` const text = `Hi \$\{name\}` ``$/)
  assert.match(placeWith({ fix: 'a()\n\nb()' }), /`\.\n\n {2}```jsx\n {2}a\(\)\n\n {2}b\(\)\n {2}```$/)
  assert.match(placeWith({ fix: 'a()\n```\nb()' }), /\n {2}````jsx\n {2}a\(\)\n {2}```\n {2}b\(\)\n {2}````$/)
})

test('links to the lines on the web', () => {
  const address = 'https://github.com/owner/shop/blob/abc/'
  assert.match(
    placeWith({ file: 'app/(shop)/[id]/page.tsx' }, address),
    /^- \[`app\/\(shop\)\/\[id\]\/page\.tsx:3`\]\(https:\/\/github\.com\/owner\/shop\/blob\/abc\/app\/%28shop%29\/%5Bid%5D\/page\.tsx#L3\) /,
  )
  const newFile = /** @type {any} */ ({ file: 'eslint.config.js', isNewFile: true })
  assert.match(placeWith(newFile, address), /^- `eslint\.config\.js` \(new file\) `ReactDOM\.render`: /)
})

test('makes texts from outside harmless', () => {
  assert.equal(textWith('<img src=x> & <b>'), '\\<img src=x\\> \\& \\<b\\>')
  assert.equal(textWith('![x](https://evil.example/a.png)'), '!\\[x\\](`https://evil.example/a.png`)')
  assert.equal(
    textWith('See https://react.dev/blog, or www.react.dev.'),
    'See `https://react.dev/blog`, or `www.react.dev`.',
  )
  assert.equal(textWith('Thanks @sasha, see #12'), 'Thanks @&#8203;sasha, see #&#8203;12')
  assert.equal(textWith('*new* snake_case ~old~'), '\\*new\\* snake\\_case \\~old\\~')
  assert.equal(textWith('First\n\n# Second'), 'First #&#8203; Second')
})

test('keeps code between backticks, but no single backtick', () => {
  assert.equal(textWith('Use `<App @x #1 />` now'), 'Use `<App @x #1 />` now')
  assert.equal(textWith('``a`` and ```js\nb()\n```'), '``a`` and ```js b() ```')
  assert.equal(textWith('a ` lonely <b>'), 'a \\` lonely \\<b\\>')
})

test('knows where GitHub shows the files, but only in a GitHub action', async t => {
  const repository = await createRepository(t, { 'packages/web/package.json': '{}' })
  setVariable(t, 'GITHUB_ACTIONS', undefined)
  assert.equal(await addressOnGithub(repository), null)

  setVariable(t, 'GITHUB_ACTIONS', 'true')
  setVariable(t, 'GITHUB_SERVER_URL', 'https://github.com')
  setVariable(t, 'GITHUB_REPOSITORY', 'owner/shop')
  assert.match(await addressOnGithub(repository), /^https:\/\/github\.com\/owner\/shop\/blob\/[0-9a-f]{40}\/$/)
  assert.match(await addressOnGithub(join(repository, 'packages/web')), /\/blob\/[0-9a-f]{40}\/packages\/web\/$/)
})
