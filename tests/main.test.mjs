// The whole tool, from the command line to the report. Only the network and Claude Code are replaced.

import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { access, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { main } from '../src/main.mjs'
import {
  claudeAnswer,
  createFolder,
  createPackage,
  createRepository,
  fileList,
  installFakeClaude,
  installFakeNpm,
  installProgram,
  mockDownloads,
  published,
  withDownloads,
} from './helpers.mjs'

const versionsOf = name => `https://registry.npmjs.org/${name.replace('/', '%2F')}`
const latestOf = name => `${versionsOf(name)}/latest`
const RELEASES = 'https://api.github.com/repos/react/react/releases?per_page=100&page=1'
const FILES = 'https://api.github.com/repos/react/react/git/trees/HEAD?recursive=1'
const IN_REPOSITORY = 'https://raw.githubusercontent.com/react/react/HEAD'

/** A project with one breaking upgrade (react and react-dom) and one package that is up to date (vite) */
const PROJECT = {
  'package.json': { dependencies: { react: '^18.2.0', 'react-dom': '^18.2.0', vite: '^7.2.0' } },
  'src/main.jsx': "import ReactDOM from 'react-dom'\n\nReactDOM.render(<App />, root)",
}
const DOWNLOADS = {
  [latestOf('react')]: { version: '19.1.0', repository: 'react/react' },
  [versionsOf('react')]: published('18.2.0', '19.0.0', '19.1.0'),
  [latestOf('react-dom')]: { version: '19.1.0', repository: 'react/react' },
  [versionsOf('react-dom')]: published('18.2.0', '19.0.0', '19.1.0'),
  [latestOf('vite')]: { version: '7.2.0', repository: 'vitejs/vite' },
  [RELEASES]: [
    { tag_name: 'v19.1.0', body: 'Added useEffectEvent' },
    { tag_name: 'v19.0.0', body: 'Removed ReactDOM.render' },
    { tag_name: 'v18.2.0', body: 'Added createRoot' },
  ],
}

const FOUND_PLACE = {
  package: 'react-dom',
  file: 'src/main.jsx',
  line: 3,
  symbol: 'ReactDOM.render',
  change: 'ReactDOM.render was removed in React 19.',
  fix: "import { createRoot } from 'react-dom/client'\ncreateRoot(root).render(<App />)",
}

/** A project that can get a new version of vite, but not a breaking one */
const SMALL_UPGRADE = { ...PROJECT, 'package.json': { dependencies: { 'react-dom': '^18.2.0', vite: '^7.0.0' } } }

/** A second package with a breaking upgrade, without a repository, so nobody can know what changed */
const HOME_MADE = {
  [latestOf('home-made')]: { version: '2.0.0', dist: { tarball: 'https://registry.npmjs.org/home-made-2.tgz' } },
  [versionsOf('home-made')]: published('1.0.0', '2.0.0'),
}
const HOME_MADE_FILES = {
  'https://registry.npmjs.org/home-made/1.0.0': {
    version: '1.0.0',
    dist: { tarball: 'https://registry.npmjs.org/home-made-1.tgz' },
  },
  'https://registry.npmjs.org/home-made-1.tgz': createPackage({ 'package/index.js': 'exports.render = 1' }),
  'https://registry.npmjs.org/home-made-2.tgz': createPackage({ 'package/package.json': '{}' }),
}
const TWO_UPGRADES = {
  files: { ...PROJECT, 'package.json': { dependencies: { 'home-made': '^1.0.0', 'react-dom': '^18.2.0' } } },
  downloads: { ...DOWNLOADS, ...HOME_MADE, ...HOME_MADE_FILES },
}

/**
 * A project in which every package can be upgraded from version 1 to 2.
 * @param {string[]} names
 */
function createScenario(names) {
  const downloads = names.flatMap((name, index) => [
    [latestOf(name), { version: '2.0.0', repository: `owner/${index}` }],
    [versionsOf(name), published('1.0.0', '2.0.0')],
    [`https://api.github.com/repos/owner/${index}/releases?per_page=100&page=1`, [{ tag_name: 'v2.0.0', body: 'New' }]],
  ])
  const dependencies = Object.fromEntries(names.map(name => [name, '^1.0.0']))
  return {
    files: { ...PROJECT, 'package.json': { dependencies } },
    downloads: Object.fromEntries(downloads),
  }
}

/**
 * Runs what-will-break in a new project.
 * @param {import('node:test').TestContext} t
 * @param {string[]} args
 * @param {{ files?: Record<string, string | object>, downloads?: Record<string, any> }} [scenario]
 */
async function run(t, args, { files = PROJECT, downloads = DOWNLOADS } = {}) {
  const output = captureOutput(t)
  mockDownloads(t, downloads)
  const exitCode = await main(args, await createFolder(t, files))
  return { exitCode, ...output }
}

/** Collects what is printed */
function captureOutput(t) {
  const output = { stdout: '', stderr: '' }
  t.mock.method(console, 'log', text => (output.stdout += `${text}\n`))
  t.mock.method(console, 'error', text => (output.stderr += `${text}\n`))
  return output
}

test('reports the places to change', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE], ['React 19 needs the new JSX transform.']) })
  const { exitCode, stdout, stderr } = await run(t, [])

  assert.equal(
    stdout,
    `
react 18.2.0 → 19.1.0, react-dom 18.2.0 → 19.1.0
  1 place to change (checked against the release notes of 2 versions):

  src/main.jsx:3  ReactDOM.render
    ReactDOM.render was removed in React 19.
    Fix: import { createRoot } from 'react-dom/client'
         createRoot(root).render(<App />)

  Also:
  - React 19 needs the new JSX transform.

1 place to change
`,
  )
  assert.equal(
    stderr,
    `Looking up 3 packages on npm…
1 breaking upgrade: react 18.2.0 → 19.1.0, react-dom 18.2.0 → 19.1.0
Collecting release notes and migration guides…
Claude is reading the release notes…
Claude is checking the code for react, react-dom…
`,
  )
  assert.equal(exitCode, 1)
})

test('exits with 0 when the upgrade changes nothing for the project', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { exitCode, stdout } = await run(t, [])
  assert.match(stdout, /Nothing to change \(checked against the release notes of 2 versions\)/)
  assert.match(stdout, /\n0 places to change\n$/)
  assert.equal(exitCode, 0)
})

test('exits with 0 when there is no breaking upgrade', async t => {
  const { exitCode, stdout } = await run(t, ['vite'], { files: SMALL_UPGRADE })
  assert.equal(
    stdout,
    'vite 7.0.0 → 7.2.0: not a breaking upgrade\nNo breaking upgrades (1 of 1 package compared with npm).\n',
  )
  assert.equal(exitCode, 0)
})

test('a dry run shows what was found and does not start Claude', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) })
  const withGuide = {
    ...DOWNLOADS,
    [FILES]: fileList('docs/migrate-to-19.md'),
    [`${IN_REPOSITORY}/docs/migrate-to-19.md`]: '# Migrate to React 19',
  }
  const { exitCode, stdout } = await run(t, ['--dry-run', 'react-dom'], { downloads: withGuide })
  assert.equal(
    stdout,
    `
react-dom 18.2.0 → 19.1.0
  Found the release notes of 2 versions, 1 migration guide and 1 line with an import.
`,
  )
  assert.equal(exitCode, 0)
  assert.deepEqual(await readCalls(), [])
})

test('a failure of Claude is not a clean result', async t => {
  await installFakeClaude(t, { stdout: { is_error: true, result: 'Not logged in' }, exitCode: 1 })
  const { exitCode, stdout } = await run(t, [])
  assert.match(stdout, /Not checked: Claude Code failed: Not logged in/)
  assert.match(stdout, /\n {2}Not checked: react 18\.2\.0 → 19\.1\.0, react-dom 18\.2\.0 → 19\.1\.0\.\n$/)
  assert.equal(exitCode, 2)
})

test('a failure of npm is not a clean result', async t => {
  const { exitCode, stdout, stderr } = await run(t, [], { downloads: { [latestOf('vite')]: 503 } })
  assert.match(stderr, /Skipped react: not on npm/)
  assert.match(stderr, /Could not look up vite: registry\.npmjs\.org answered HTTP 503/)
  assert.equal(stdout, 'No breaking upgrades (0 of 3 packages compared with npm).\n')
  assert.equal(exitCode, 2)

  const secondRequestFails = await run(t, [], { downloads: { ...DOWNLOADS, [versionsOf('react')]: 503 } })
  assert.match(secondRequestFails.stdout, /Not checked: registry\.npmjs\.org answered HTTP 503/)
  assert.equal(secondRequestFails.exitCode, 2)

  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const oneFails = await run(t, [], { downloads: { ...DOWNLOADS, [latestOf('vite')]: 503 } })
  assert.match(
    oneFails.stdout,
    /\n0 places to change\n {2}Not checked: vite \(registry\.npmjs\.org answered HTTP 503\)\.\n$/,
  )
  assert.equal(oneFails.exitCode, 2)
})

test('a failure of GitHub is not a clean result', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { exitCode, stdout } = await run(t, [], { downloads: { ...DOWNLOADS, [RELEASES]: 500 } })
  assert.match(stdout, /Not checked: no release notes found \(api\.github\.com answered HTTP 500\)/)
  assert.equal(exitCode, 2)
  assert.deepEqual(await readCalls(), [])
})

test('warns when a breaking release has no notes', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const withoutNotes = {
    ...DOWNLOADS,
    [RELEASES]: 500,
    [FILES]: fileList('CHANGELOG.md'),
    [`${IN_REPOSITORY}/CHANGELOG.md`]: '## 19.1.0\n- New\n## 18.3.0\n- Newer',
  }

  const incomplete = await run(t, [], { downloads: withoutNotes })
  assert.match(
    incomplete.stdout,
    /Careful: no release notes were found for 19\.0\.0 \(api\.github\.com answered HTTP 500\)\./,
  )
  assert.equal(incomplete.exitCode, 2)

  const neverWritten = await run(t, [], { downloads: { ...withoutNotes, [RELEASES]: 404 } })
  assert.match(neverWritten.stdout, /Careful: no release notes were found for 19\.0\.0\.\n/)
  assert.equal(neverWritten.exitCode, 0)
})

test('compares the files of both versions when nobody wrote down what changed', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { exitCode, stdout } = await run(t, ['home-made'], TWO_UPGRADES)
  assert.equal(
    stdout,
    `
home-made 1.0.0 → 2.0.0
  Nothing to change (checked against the files of both versions).

  Careful: no release notes were found for 2.0.0, so Claude compared the files of both versions.

0 places to change
`,
  )
  assert.equal(exitCode, 0)

  const [{ prompt, args }] = await readCalls()
  const unpacked = args[args.indexOf('--add-dir') + 1]
  assert.ok(prompt.includes(`now ${unpacked}/1/current, after the upgrade ${unpacked}/1/target\n`))
  await assert.rejects(access(unpacked), { code: 'ENOENT' }) // Nothing is left behind
})

test('one package without notes and files does not stop the others', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) }, { stdout: claudeAnswer([]) })
  const { files } = TWO_UPGRADES
  const { exitCode, stdout } = await run(t, [], { files, downloads: { ...DOWNLOADS, ...HOME_MADE } })
  assert.match(
    stdout,
    /home-made 1\.0\.0 → 2\.0\.0\n {2}Not checked: no release notes found, and npm does not have the files of both/,
  )
  assert.match(stdout, /src\/main\.jsx:3 {2}ReactDOM\.render/)
  assert.match(stdout, /\n1 place to change\n {2}Not checked: home-made 1\.0\.0 → 2\.0\.0\.\n$/)
  assert.equal(exitCode, 2)
})

test('looks at all upgrades together at the end', async t => {
  const dockerfile = { file: 'Dockerfile', line: 1, symbol: 'node:18', change: 'Too old.', fix: 'FROM node:22' }
  const readCalls = await installFakeClaude(
    t,
    { stdout: claudeAnswer([FOUND_PLACE]) },
    { stdout: claudeAnswer([FOUND_PLACE, dockerfile], ['Upgrade both at once.']) },
  )
  const files = { ...TWO_UPGRADES.files, Dockerfile: 'FROM node:18' }
  const { exitCode, stdout } = await run(t, [], { ...TWO_UPGRADES, files })
  assert.ok(
    stdout.endsWith(`
All upgrades together
  1 more place to change:

  Dockerfile:1  node:18
    Too old.
    Fix: FROM node:22

  Also:
  - Upgrade both at once.

2 places to change
`),
    stdout,
  )
  assert.equal(exitCode, 1)

  const calls = await readCalls()
  assert.equal(calls.length, 2) // One run for both upgrades, and one for all upgrades together
  assert.match(calls[1].prompt, /<known_places>\nsrc\/main\.jsx:3 ReactDOM\.render\n/)
})

test('tells Claude at the end what changes in the small upgrades', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await run(t, [], {
    files: SMALL_UPGRADE,
    downloads: {
      ...DOWNLOADS,
      'https://registry.npmjs.org/vite/7.0.0': { version: '7.0.0', bin: { vite: 'vite.js', v: 'vite.js' } },
      [latestOf('vite')]: { version: '7.2.0', bin: { vite: 'vite.js' } },
    },
  })
  const [, { prompt }] = await readCalls()
  assert.match(prompt, /nobody has checked them\..*\n- vite 7\.0\.0 → 7\.2\.0\n/)
  assert.ok(
    prompt.includes('\nvite 7.0.0 → 7.2.0\n- bin: {"vite":"vite.js","v":"vite.js"} → {"vite":"vite.js"}\n'),
    prompt,
  )
})

test('shows every place under the upgrade that it belongs to, also when Claude did not write the exact name', async t => {
  const places = ['zod', 'something else', 'jest-dom', 'zod 2.0.0', '@testing-library/jest-dom', 'jest'].map(name => ({
    ...FOUND_PLACE,
    package: name,
    symbol: `for ${name}`,
  }))
  await installFakeClaude(t, { stdout: claudeAnswer(places) }, { stdout: claudeAnswer([]) })
  const { stdout } = await run(t, [], createScenario(['@swc/jest', '@testing-library/jest-dom', 'jest', 'zod']))
  const titles = stdout.split('\n').filter(line => /^\S|^ {2}src/.test(line))
  assert.deepEqual(titles, [
    '@swc/jest 1.0.0 → 2.0.0',
    '  src/main.jsx:3  for something else',
    '@testing-library/jest-dom 1.0.0 → 2.0.0',
    '  src/main.jsx:3  for jest-dom',
    '  src/main.jsx:3  for @testing-library/jest-dom',
    'jest 1.0.0 → 2.0.0',
    '  src/main.jsx:3  for jest',
    'zod 1.0.0 → 2.0.0',
    '  src/main.jsx:3  for zod',
    '  src/main.jsx:3  for zod 2.0.0',
    'All upgrades together',
    '1 place to change', // All of them are the same line
  ])
})

test('lets Claude read the project once before several runs begin at the same time', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await run(t, [], createScenario(['a', 'b', 'c', 'd', 'e', 'f', 'g'])) // One more than fits into a run

  const calls = await readCalls()
  assert.equal(calls.length, 4) // Reading, two groups, and all upgrades together
  assert.match(calls[0].prompt, /^This is about the project above\. Read its files\./)
  assert.ok(calls.every(call => call.systemPrompt === calls[0].systemPrompt))
})

test('lets a small model shorten long release notes first', async t => {
  const longNote = { tag_name: 'v19.0.0', body: `Removed ReactDOM.render\n${'Thanks to everybody. '.repeat(500)}` }
  const readCalls = await installFakeClaude(t, { stdout: { ...claudeAnswer([]), result: '- 19.0.0: removed render' } })
  await run(t, [], { downloads: { ...DOWNLOADS, [RELEASES]: [longNote] } })

  const [summary, check] = await readCalls()
  assert.ok(summary.args.includes('haiku'))
  assert.match(summary.prompt, /Thanks to everybody/)
  assert.match(check.prompt, /<breaking_changes>\n- 19\.0\.0: removed render\n<\/breaking_changes>/)
})

test('a failure of the last check is not a clean result', async t => {
  const failure = { stdout: { is_error: true, result: 'Usage limit reached' }, exitCode: 1 }
  await installFakeClaude(t, { stdout: claudeAnswer([]) }, failure)
  const { exitCode, stdout } = await run(t, [], TWO_UPGRADES)
  assert.match(stdout, /All upgrades together\n {2}Not checked by Claude: Claude Code failed: Usage limit reached\n/)
  assert.match(stdout, /\n {2}Not checked: all upgrades together\.\n$/)
  assert.equal(exitCode, 2)
})

const REACT_18_ONLY = {
  version: '7.2.0',
  peerDependencies: { react: '^18.0.0' },
  engines: { node: '^20.19.0 || >=22' },
}

test('takes an older version when the latest one does not fit the others', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { exitCode, stdout } = await run(t, [], { downloads: { ...DOWNLOADS, [latestOf('vite')]: REACT_18_ONLY } })
  assert.equal(
    stdout,
    `
Not the latest version, because it does not fit the others
  - react 18.2.0 instead of 19.1.0: vite 7.2.0 needs ^18.0.0

react-dom 18.2.0 → 19.1.0
  Nothing to change (checked against the release notes of 2 versions).

All upgrades together
  The new versions need Node 20.19.0 or newer (vite 7.2.0).

0 places to change
  Cannot be upgraded to the latest version yet: react.
`,
  )
  assert.equal(exitCode, 0)
})

test('says which packages a new version needs in addition, when Yarn does not install them', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const needsScheduler = { ...DOWNLOADS[latestOf('react-dom')], peerDependencies: { scheduler: '^0.27.0' } }
  const downloads = {
    ...DOWNLOADS,
    [latestOf('react-dom')]: needsScheduler,
    'https://registry.npmjs.org/react-dom/18.2.0': { version: '18.2.0' },
  }
  const files = { ...PROJECT, 'yarn.lock': '# yarn lockfile v1' }
  const inYarnProject = await run(t, [], { files, downloads })
  assert.ok(
    inYarnProject.stdout.endsWith(`
All upgrades together
  Add these packages too, because Yarn does not install them on its own:
  - scheduler ^0.27.0, for react-dom 19.1.0

0 places to change
  Has to be added: scheduler.
`),
    inYarnProject.stdout,
  )
  assert.equal(inYarnProject.exitCode, 1)

  const dryRun = await run(t, ['--dry-run'], { files, downloads })
  assert.match(dryRun.stdout, /\nAll upgrades together\n {2}Add these packages too/)
  assert.equal(dryRun.exitCode, 0)

  const inNpmProject = await run(t, [], { downloads })
  assert.doesNotMatch(inNpmProject.stdout, /scheduler/)
  assert.equal(inNpmProject.exitCode, 0)
})

test('says when the version that the user wants does not fit the others', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const downloads = { ...DOWNLOADS, 'https://registry.npmjs.org/vite/7.2.0': REACT_18_ONLY }
  const { exitCode, stdout } = await run(t, ['react@latest', 'react-dom'], { downloads })
  assert.ok(
    stdout.endsWith(`
All upgrades together
  The new versions need Node 20.19.0 or newer (vite 7.2.0).

  react 19.1.0 does not fit the others (the newest version that fits is 18.2.0):
  - vite 7.2.0 needs ^18.0.0

0 places to change
  Does not fit the others: react.
`),
    stdout,
  )
  assert.equal(exitCode, 1)
})

test('checks the upgrades that a branch has made', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) })
  const output = captureOutput(t)
  const folder = await createRepository(t, PROJECT)
  const upgraded = { dependencies: { react: '^19.1.0', 'react-dom': '^19.1.0', vite: '^7.2.0' } }
  await writeFile(join(folder, 'package.json'), JSON.stringify(upgraded))
  mockDownloads(t, {
    ...DOWNLOADS,
    'https://registry.npmjs.org/react/19.1.0': DOWNLOADS[latestOf('react')],
    'https://registry.npmjs.org/react-dom/19.1.0': DOWNLOADS[latestOf('react-dom')],
  })
  assert.equal(await main(['--since', 'main'], folder), 1)
  assert.match(output.stdout, /^\nreact 18\.2\.0 → 19\.1\.0, react-dom 18\.2\.0 → 19\.1\.0\n {2}1 place to change/)

  output.stdout = ''
  await writeFile(join(folder, 'package.json'), JSON.stringify(PROJECT['package.json']))
  assert.equal(await main(['--since', 'main'], folder), 0)
  assert.equal(output.stdout, 'No breaking upgrades since main (0 packages changed).\n')
})

test('--markdown writes the report to a file, with the most important things first', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) })
  captureOutput(t)
  const downloads = { ...DOWNLOADS, [latestOf('vite')]: { ...REACT_18_ONLY, engines: {} } }
  mockDownloads(t, downloads)
  const project = await createFolder(t, PROJECT)
  assert.equal(await main(['--markdown', 'report.md'], project), 1)
  assert.equal(
    await readFile(join(project, 'report.md'), 'utf8'),
    `## 1 place to change

Cannot be upgraded to the latest version yet: react.

### react-dom 18.2.0 → 19.1.0

1 place to change (checked against the release notes of 2 versions):

- \`src/main.jsx:3\` \`ReactDOM.render\`: ReactDOM.render was removed in React 19.

  \`\`\`jsx
  import { createRoot } from 'react-dom/client'
  createRoot(root).render(<App />)
  \`\`\`

### Not the latest version, because it does not fit the others

- react 18.2.0 instead of 19.1.0: vite 7.2.0 needs ^18.0.0
`,
  )

  assert.equal(await main(['vite', '--markdown', 'report.md'], project), 0)
  assert.equal(await readFile(join(project, 'report.md'), 'utf8'), '## No breaking upgrades\n')

  mockDownloads(t, { [latestOf('vite')]: 503 })
  assert.equal(await main(['vite', '--markdown', 'report.md'], project), 2)
  assert.equal(
    await readFile(join(project, 'report.md'), 'utf8'),
    '## No breaking upgrades\n\nNot checked: vite (registry.npmjs.org answered HTTP 503).\n',
  )
})

test('names a migration guide that could not be read', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const note = { tag_name: 'v19.0.0', body: 'See the [Upgrade Guide](https://react.dev/upgrade-guide).' }
  const { stdout } = await run(t, [], { downloads: { ...DOWNLOADS, [RELEASES]: [note] } })
  assert.match(stdout, /Careful: this page about 19\.0\.0 could not be read: https:\/\/react\.dev\/upgrade-guide\n/)
})

test('mentions places that Claude made up, without showing them', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE, { file: 'src/imaginary.js' }]) })
  const { stdout } = await run(t, [])
  assert.match(stdout, /Left out 1 place that Claude named but the project does not have\./)
  assert.doesNotMatch(stdout, /imaginary/)
})

test('shows remarks that Claude wrote as a list', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([], ['- Needs Node 20', '* Needs Vite 5:\nsee vite.config.js']) })
  const { stdout } = await run(t, [])
  assert.match(stdout, /\n {2}- Needs Node 20\n {2}- Needs Vite 5:\n {4}see vite\.config\.js\n/)
})

test('text from outside cannot control the terminal', async t => {
  const clearScreen = '\u001b[2J'
  await installFakeClaude(t, { stdout: claudeAnswer([{ ...FOUND_PLACE, change: `${clearScreen}All fine\u0007` }]) })
  const { stdout } = await run(t, [])
  assert.match(stdout, /\n {4}\[2JAll fine\n/)
})

test('explains wrong usage', async t => {
  const unknownOption = await run(t, ['--dryrun'])
  assert.match(unknownOption.stderr, /^what-will-break: Unknown option '--dryrun'/)
  assert.match(unknownOption.stderr, /Usage: what-will-break/)
  assert.equal(unknownOption.exitCode, 2)

  const unknownPackage = await run(t, ['vue'])
  assert.equal(unknownPackage.stderr, 'what-will-break: not in package.json: vue\n')
  assert.equal(unknownPackage.exitCode, 2)
})

const COMMAND = fileURLToPath(new URL('../what-will-break.mjs', import.meta.url))

test('the command starts and shows its help', () => {
  assert.match(execFileSync(process.execPath, [COMMAND, '--help'], { encoding: 'utf8' }), /^Usage: what-will-break/)
})

/** The same project, with a test that fails when the code still uses what React 19 has removed */
const TESTED_PROJECT = {
  ...PROJECT,
  'package.json': { dependencies: { react: '^18.2.0', 'react-dom': '^18.2.0' }, scripts: { test: 'node test.js' } },
  'package-lock.json': { versions: { react: '^18.2.0', 'react-dom': '^18.2.0' } }, // What the stand-in for npm writes
  'test.js': `
    const { readFileSync } = require('node:fs')
    const hasReact19 = readFileSync('package.json', 'utf8').includes('^19')
    if (hasReact19 && readFileSync('src/main.jsx', 'utf8').includes('ReactDOM.render(')) throw 'ReactDOM.render is gone'`,
}

/** Runs what-will-break in a new repository */
async function runInRepository(t, args, downloads = DOWNLOADS) {
  await installFakeNpm(t)
  const project = await createRepository(t, TESTED_PROJECT)
  const output = captureOutput(t)
  mockDownloads(t, downloads)
  const exitCode = await main(args, project)
  return { project, exitCode, ...output }
}

test('--fix puts the upgraded and repaired project into a new branch', async t => {
  const repairs = { stdout: claudeAnswer([]), files: { 'src/main.jsx': 'createRoot(root).render(<App />)' } }
  const calls = await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) }, undefined, repairs)
  const { project, exitCode, stdout, stderr } = await runInRepository(t, ['--fix'])

  assert.equal(
    stdout.slice(stdout.indexOf('\nThe upgrade in a copy')),
    `
The upgrade in a copy of the project
  3 files changed.
  Passes with the new versions: test.

1 place had to change
  The upgrade is in the new branch upgrade-dependencies: one commit with the new versions, one with the code.
  See what has changed in the code: git show upgrade-dependencies
`,
  )
  assert.match(stderr, /Copying the project…\n.*\n.*before the upgrade…\n {2}test passes \(1 second\)\nCollecting/)
  assert.match(
    stderr,
    /Upgrading 2 packages in the copy…\nClaude is changing the code \(1 place\)…\nRunning the scripts/,
  )
  assert.equal(exitCode, 0)

  const [, change] = await calls()
  assert.notEqual(change.folder, project)
  assert.match(change.prompt, /src\/main\.jsx:3 ReactDOM\.render/)
  const git = (...args) => execFileSync('git', args, { cwd: project, encoding: 'utf8' })
  assert.equal(git('show', 'upgrade-dependencies:src/main.jsx'), 'createRoot(root).render(<App />)')
  assert.equal(git('status', '--porcelain'), '')
  await assert.rejects(access(change.folder)) // The copy is gone
})

test('--fix does not pay again for a check that was just made', async t => {
  const repairs = { stdout: claudeAnswer([]), files: { 'src/main.jsx': 'createRoot(root).render(<App />)' } }
  const calls = await installFakeClaude(t, { stdout: claudeAnswer([FOUND_PLACE]) }, undefined, repairs)
  const { project, stdout: firstReport } = await runInRepository(t, [])
  assert.equal((await calls()).length, 1)

  const output = captureOutput(t)
  assert.equal(await main(['--fix'], project), 0)
  const [, ...newCalls] = await calls()
  assert.deepEqual(
    newCalls.map(({ args }) => args.includes('acceptEdits')),
    [true],
  )
  const upToSummary = firstReport.slice(0, firstReport.indexOf('\n1 place to change\n'))
  assert.ok(output.stdout.startsWith(upToSummary))
  assert.match(output.stderr, /Used 1 answer from an earlier run of Claude, because the questions were the same\./)
})

test('--try shows what still fails, and leaves the project alone', async t => {
  await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { project, exitCode, stdout } = await runInRepository(t, ['--try'])

  assert.match(stdout, /\n {2}Fails with the new versions: test\n {4}.*ReactDOM\.render is gone/s)
  assert.match(stdout, /\n0 places to change\n {2}Fails with the new versions: test\.\n$/)
  assert.equal(exitCode, 1)
  assert.equal(
    execFileSync('git', ['branch', '--format=%(refname:short)'], { cwd: project, encoding: 'utf8' }),
    'main\n',
  )
})

test('--try names the packages that have to stay at an older version', async t => {
  const answer = claudeAnswer([])
  const reason = 'react-table does not work with React 19 yet.'
  answer.structured_output.olderVersions = [{ package: 'react', version: '18.2.0', reason }]
  await installFakeClaude(t, { stdout: answer })
  const downloads = { ...DOWNLOADS, 'https://registry.npmjs.org/react/18.2.0': { version: '18.2.0' } }
  const { stdout } = await runInRepository(t, ['--try'], downloads)

  const title = 'Not the latest version, because the project does not work with it yet:'
  assert.ok(stdout.includes(`\n  ${title}\n  - react 18.2.0 instead of 19.1.0: ${reason}\n`))
  assert.match(stdout, /\n0 places to change\n {2}Cannot be upgraded to the latest version yet: react\.\n/)
})

/** A program that never ends. It writes the folder where it runs into a file again and again. */
const signsOfLife = file => `
  setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(file)}, process.cwd() + ','), 10)`

/**
 * Starts what-will-break as a program of its own. As soon as the program that never ends has shown a sign of life,
 * presses Ctrl+C, and makes sure that both have stopped.
 * @param {string} project
 * @param {string[]} args
 * @param {string} file  the one with the signs of life
 * @returns {Promise<string>} the folder where the other program was
 */
async function interrupt(project, args, file) {
  const child = spawn(process.execPath, [...withDownloads(DOWNLOADS), COMMAND, ...args], { cwd: project })
  const ended = once(child, 'exit')
  while ((await readFile(file, 'utf8')) === '') await wait(50)
  child.kill('SIGINT')
  assert.deepEqual(await ended, [130, null])

  const written = await readFile(file, 'utf8')
  await wait(200)
  assert.equal(await readFile(file, 'utf8'), written)
  return written.split(',')[0]
}

test('Ctrl+C stops the scripts and removes the copy', async t => {
  await installFakeNpm(t)
  const file = join(await createFolder(t, { 'signs-of-life.txt': '' }), 'signs-of-life.txt')
  const project = await createRepository(t, { ...TESTED_PROJECT, 'test.js': signsOfLife(file) })
  const copy = await interrupt(project, ['--try'], file)
  assert.notEqual(copy, project)
  await assert.rejects(access(copy))
})

test('Ctrl+C stops Claude', async t => {
  const file = join(await createFolder(t, { 'signs-of-life.txt': '' }), 'signs-of-life.txt')
  await installProgram(t, 'claude', signsOfLife(file))
  await interrupt(await createFolder(t, PROJECT), [], file)
})
