// The GitHub action, from the event to the comment. A small server plays GitHub.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { claudeAnswer, createFolder, createRepository, installFakeClaude, withDownloads } from './helpers.mjs'

const ACTION = fileURLToPath(new URL('../action/main.mjs', import.meta.url))
const DOWNLOADS = {
  'https://registry.npmjs.org/react/latest': { version: '19.1.0', repository: 'react/react' },
  'https://registry.npmjs.org/react/19.1.0': { version: '19.1.0', repository: 'react/react' },
  'https://registry.npmjs.org/react/18.3.1': { version: '18.3.1', repository: 'react/react' },
  'https://registry.npmjs.org/react/18.2.0': { version: '18.2.0' },
  'https://registry.npmjs.org/react': { versions: { '18.2.0': {}, '19.0.0': {}, '19.1.0': {} } },
  'https://api.github.com/repos/react/react/releases?per_page=100&page=1': [
    { tag_name: 'v19.0.0', body: 'Removed render' },
  ],
}
const PLACE = { package: 'react', file: 'index.js', line: 1, symbol: 'render', change: 'It is gone.', fix: 'start()' }
const WITH_REACT = version => JSON.stringify({ dependencies: { react: version } })

/**
 * A server that plays GitHub's list of comments.
 * @param {import('node:test').TestContext} t
 * @param {string[]} bodies  the comments that are there already
 * @param {number} [refusal]  the HTTP status for everything that changes something
 */
async function startGithub(t, bodies, refusal) {
  const requests = []
  const server = createServer(async (request, response) => {
    let text = ''
    for await (const chunk of request) text += chunk
    requests.push({ method: request.method, address: request.url, body: text && JSON.parse(text).body })
    const isRefused = refusal && request.method !== 'GET'
    const comments = bodies.map((body, index) => ({ body, url: `${api}/comments/${index}` }))
    response.statusCode = isRefused ? refusal : 200
    response.end(JSON.stringify(isRefused ? { message: 'Resource not accessible' } : comments))
  })
  await once(server.listen(0, '127.0.0.1'), 'listening')
  t.after(() => server.close())
  const api = `http://127.0.0.1:${/** @type {any} */ (server.address()).port}`
  return { api, requests }
}

/**
 * Runs the action for a pull request in the repository "owner/shop".
 * @param {import('node:test').TestContext} t
 * @param {object} setup
 * @param {string} setup.api
 * @param {string} [setup.newVersion]  of react, in the pull request. Before that it is "^18.2.0".
 * @param {boolean} [setup.isFork]
 * @param {Record<string, string>} [setup.variables]  more environment variables
 */
async function runAction(t, { api, newVersion = '^19.1.0', isFork = false, variables = {} }) {
  const origin = await createRepository(t, { 'package.json': WITH_REACT('^18.2.0'), 'index.js': 'render()' })
  const git = (...args) => execFileSync('git', args, { cwd: origin, encoding: 'utf8' }).trim()
  const base = git('rev-parse', 'HEAD')
  await writeFile(join(origin, 'package.json'), WITH_REACT(newVersion))
  git('commit', '--quiet', '--all', '--allow-empty', '--message', 'Upgrade react')
  const head = git('rev-parse', 'HEAD')
  git('config', 'uploadpack.allowAnySHA1InWant', 'true') // Like GitHub does

  // GitHub's checkout step gets only one commit
  const folder = await createFolder(t, { 'summary.md': '' })
  const project = join(folder, 'project')
  execFileSync('git', ['clone', '--quiet', '--depth=1', `file://${origin}`, project])
  const event = { pull_request: { number: 7, base: { sha: base }, head: { sha: head, repo: { fork: isFork } } } }
  await writeFile(join(folder, 'event.json'), JSON.stringify(event))

  const env = {
    ...process.env,
    GITHUB_ACTIONS: 'true',
    GITHUB_API_URL: api,
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_REPOSITORY: 'owner/shop',
    GITHUB_RUN_ID: '42',
    GITHUB_EVENT_PATH: join(folder, 'event.json'),
    GITHUB_STEP_SUMMARY: join(folder, 'summary.md'),
    CLAUDE_CODE_OAUTH_TOKEN: '',
    ANTHROPIC_API_KEY: 'secret',
    ...variables,
  }
  const child = spawn(process.execPath, [...withDownloads(DOWNLOADS), ACTION], { cwd: project, env })
  let log = ''
  child.stdout.on('data', text => (log += text))
  child.stderr.on('data', text => (log += text))
  const [exitCode] = await once(child, 'close')
  return { exitCode, log, head, summary: await readFile(join(folder, 'summary.md'), 'utf8') }
}

test('writes a comment with the places to change', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([PLACE]) })
  const { api, requests } = await startGithub(t, ['LGTM'])
  const { exitCode, log, head, summary } = await runAction(t, { api })

  assert.equal(exitCode, 0, log)
  assert.deepEqual(
    requests.map(({ method, address }) => `${method} ${address}`),
    ['GET /repos/owner/shop/issues/7/comments?per_page=100&page=1', 'POST /repos/owner/shop/issues/7/comments'],
  )
  const { body } = requests[1]
  assert.ok(
    body.startsWith(`<!-- what-will-break -->
## 1 place to change

### react 18.2.0 → 19.1.0

1 place to change (checked against the release notes of 1 version):

- [\`index.js:1\`](https://github.com/owner/shop/blob/${head}/index.js#L1) \`render\`: It is gone. **Fix:** \`start()\`
`),
    body,
  )
  assert.match(body, new RegExp(`\\n\\n---\\n<sub>Written by .* for ${head}\\. .*</sub>$`))
  assert.ok(body.includes(summary))
})

test('changes its comment in the next run', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { api, requests } = await startGithub(t, ['LGTM', '<!-- what-will-break -->\nOld report'])
  const { log } = await runAction(t, { api })
  assert.deepEqual([requests.length, requests[1]?.method, requests[1]?.address], [2, 'PATCH', '/comments/1'], log)
  assert.match(requests[1].body, /## 0 places to change\n/)
})

test('says nothing when there is no breaking upgrade, unless it has said something before', async t => {
  const quiet = await startGithub(t, ['LGTM'])
  const { exitCode, log } = await runAction(t, { api: quiet.api, newVersion: '^18.3.1' })
  assert.equal(exitCode, 0, log)
  assert.deepEqual(
    quiet.requests.map(({ method }) => method),
    ['GET'],
  )

  const corrected = await startGithub(t, ['<!-- what-will-break -->\nOld report'])
  await runAction(t, { api: corrected.api, newVersion: '^18.3.1' })
  assert.match(corrected.requests[1].body, /## No breaking upgrades\n/)
})

test('says what it could not check', async t => {
  const { api, requests } = await startGithub(t, [])
  const { exitCode } = await runAction(t, { api, newVersion: '^20.0.0' })
  assert.equal(exitCode, 2)
  assert.match(
    requests[1].body,
    /## No breaking upgrades\n\nNot checked: react \(npm does not have react@&#8203;20\.0\.0\)\.\n/,
  )
})

test('fails when something breaks, but only when the user wants that', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([PLACE]) })
  const { api } = await startGithub(t, [])
  const { exitCode } = await runAction(t, { api, variables: { FAIL_WHEN_SOMETHING_BREAKS: 'true' } })
  assert.equal(exitCode, 1)
})

test('explains what is missing', async t => {
  const { api, requests } = await startGithub(t, [])
  const fromFork = await runAction(t, { api, isFork: true, variables: { ANTHROPIC_API_KEY: '' } })
  assert.equal(fromFork.exitCode, 0)
  assert.match(fromFork.log, /^::notice::.*GitHub gives no secrets to pull requests from forks/)

  const withoutKey = await runAction(t, { api, variables: { ANTHROPIC_API_KEY: '', GITHUB_ACTOR: 'dependabot[bot]' } })
  assert.equal(withoutKey.exitCode, 2)
  assert.match(withoutKey.log, /^::error::.*add one of them as a secret for Dependabot/)
  assert.deepEqual(requests, [])

  await installFakeClaude(t, { stdout: claudeAnswer([PLACE]) })
  const refusing = await startGithub(t, [], 403)
  const withoutPermission = await runAction(t, { api: refusing.api })
  assert.equal(withoutPermission.exitCode, 2)
  assert.match(withoutPermission.log, /::error::.*HTTP 403: Resource not accessible\. The workflow needs "permissions/)
  assert.match(withoutPermission.summary, /1 place to change/) // The report is not lost
})

test('shortens a report that is too long for a comment', async t => {
  const places = Array.from({ length: 700 }, () => ({ ...PLACE, change: 'long '.repeat(20) }))
  await installFakeClaude(t, { stdout: claudeAnswer(places) })
  const { api, requests } = await startGithub(t, [])
  const { summary } = await runAction(t, { api })
  const { body } = requests[1]
  assert.ok(summary.length > 65_536)
  assert.ok(body.length < 65_536)
  assert.match(body, /^## 1 place to change$/m)
  assert.match(
    body,
    /on \[the page of this run\]\(https:\/\/github\.com\/owner\/shop\/actions\/runs\/42\)\.\*\*\n\n---\n/,
  )
})
