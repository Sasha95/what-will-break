import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { readOptions } from '../src/options.mjs'
import { currentFiles } from '../src/project/project-files.mjs'
import { readPackages } from '../src/project/project.mjs'
import { prepareTrial, runTrial } from '../src/trial/trial.mjs'
import {
  createDependency,
  createFolder,
  createRepository,
  installFakeNpm,
  mockDownloads,
  published,
} from './helpers.mjs'

const git = (folder, ...args) => execFileSync('git', args, { cwd: folder, encoding: 'utf8' }).trim()
const SEARCH = 'https://registry.npmjs.org/-/v1/search?size=20&text='

// A project whose test fails when the code uses something that the installed version of react does not have. This is
// the test script: it knows what react 19 has removed.
const TEST_SCRIPT = `
const { readFileSync } = require('node:fs')
const { dependencies } = JSON.parse(readFileSync('package.json', 'utf8'))
const code = readFileSync('index.js', 'utf8')
const removed = dependencies.react === '^19.1.0' ? ['render', 'findDOMNode'] : []
const problems = removed.filter(name => code.includes(name + '('))
for (const name of problems) console.log(name + ' is not a function')
process.exitCode = problems.length
`
const PROJECT = {
  '.gitignore': 'node_modules',
  'package.json': { scripts: { test: 'node test.js' }, dependencies: { react: '^18.2.0' } },
  'package-lock.json': '{}',
  'index.js': '// The app\nrender(app)\nfindDOMNode(app)\n',
  'test.js': TEST_SCRIPT,
}

/**
 * Tries the upgrade of react to 19.1.0.
 * @param {import('node:test').TestContext} t
 * @param {object} setup
 * @param {string[]} [setup.args]  the options on the command line
 * @param {Record<string, string | object>} [setup.files]  files that are different in the project
 * @param {import('../src/upgrades/dependencies.mjs').Manifest} [setup.manifest]  the package.json of the new react
 * @param {Partial<import('../src/tools/claude.mjs').Place>[]} [setup.knownPlaces]
 * @param {import('../src/upgrades/requirements.mjs').MissingPeer[]} [setup.missingPeers]
 * @param {((folder: string) => Promise<object | void>)[]} setup.claude  what Claude does when it is asked for the first
 *   time, for the second time and so on
 */
async function tryUpgrade(t, { args = ['--try'], files = {}, manifest, knownPlaces = [], missingPeers = [], claude }) {
  await installFakeNpm(t)
  mockDownloads(t, {
    [`${SEARCH}popular`]: { objects: [{ package: { name: 'popular' }, downloads: { weekly: 50_000 } }] },
    'https://registry.npmjs.org/react': published('17.0.2', '18.2.0', '18.3.1', '19.0.0', '19.1.0'),
    'https://registry.npmjs.org/react/17.0.2': { version: '17.0.2' },
    'https://registry.npmjs.org/react/18.3.1': { version: '18.3.1' },
  })
  let progress = ''
  t.mock.method(console, 'error', text => (progress += `${text}\n`))
  const project = await createRepository(t, { ...PROJECT, ...files })
  const packages = await readPackages(currentFiles(project))
  const dependencies = [createDependency('react', '18.2.0', '19.1.0', manifest)]
  const trial = await prepareTrial(project, packages, dependencies, readOptions(args))
  t.after(trial.copy.remove)

  /** @type {string[]} */
  const prompts = []
  const fakeClaude = {
    cost: 0,
    async changeCode(prompt, folder) {
      prompts.push(prompt)
      const answer = await claude[prompts.length - 1]?.(folder)
      return { places: [], remarks: [], leftOut: [], olderVersions: [], memo: '', ...answer }
    },
  }
  const known = { places: knownPlaces.map(place => ({ ...PLACE, ...place })), remarks: [], leftOut: [] }
  const together = { conflicts: [], missingPeers, node: null, answer: known, notChecked: null }
  const result = await runTrial(trial, [], together, /** @type {any} */ (fakeClaude))
  return { project, copy: trial.copy, prompts, progress, result }
}

const PLACE = {
  package: 'react',
  file: 'index.js',
  line: 2,
  symbol: 'render',
  change: 'It is gone.',
  fix: 'createRoot',
}

/** Replaces a part of a file, like Claude does with its tool for that */
async function edit(folder, file, before, after) {
  const path = join(folder, file)
  const text = await readFile(path, 'utf8')
  assert.ok(text.includes(before), `${file} has no "${before}"`)
  await writeFile(path, text.replace(before, after))
}

const outcomeOf = ({ after }) =>
  after.map(({ script, hasPassed }) => `${script.name} ${hasPassed ? 'passes' : 'fails'}`)

test('changes the known places, then what the tests show, and puts it into a branch', async t => {
  const { project, prompts, result } = await tryUpgrade(t, {
    args: ['--fix'],
    files: { 'old.config.js': 'module.exports = {}' },
    knownPlaces: [{}],
    missingPeers: [{ by: createDependency('react', '18.2.0', '19.1.0'), name: 'scheduler', range: '^1.0.0' }],
    claude: [
      async folder => {
        await edit(folder, 'index.js', 'render(app)', 'const root = createRoot(app)\nroot.start()')
        const remarks = [{ package: 'react', text: 'findDOMNode is still there.' }]
        return { places: [PLACE], remarks, memo: 'app is a ref.' }
      },
      async folder => {
        await edit(folder, 'index.js', 'findDOMNode(app)', 'app.current')
        await writeFile(join(folder, 'new.config.js'), 'export default {}')
        await writeFile(join(folder, 'old.config.js'), '') // Claude cannot delete it
        return {
          places: [
            { ...PLACE, line: 4, symbol: 'findDOMNode' },
            { ...PLACE, file: 'new.config.js', line: 1, symbol: 'config' },
            { ...PLACE, file: 'old.config.js', line: 1, symbol: 'config' },
          ],
          remarks: [{ package: 'react', text: 'Look at the app in a browser.' }],
        }
      },
    ],
  })

  assert.equal(prompts.length, 2)
  assert.match(prompts[0], /- react 18\.2\.0 → 19\.1\.0/)
  assert.match(
    prompts[0],
    /<known_places>\nindex\.js:2 render\nPackage: react\nWhat is different: It is gone\.\nFix: createRoot\n/,
  )
  assert.match(prompts[0], /<known_remarks>\n- react needs scheduler \^1\.0\.0, which is not in package\.json\.\n/)
  assert.match(prompts[0], /runs these scripts of the project, and shows you what fails: test\./)
  assert.match(prompts[1], /these scripts of the project fail with Node [\d.]+: test\./)
  assert.match(prompts[1], /Before the upgrade, test passed on this computer/)
  assert.match(prompts[1], /<output>\n\$ npm run test\nfindDOMNode is not a function\n<\/output>/)
  assert.match(prompts[1], /<known_places>\nindex\.js:2 render\n<\/known_places>/)
  assert.match(prompts[1], /<your_remarks>\n- findDOMNode is still there\.\n<\/your_remarks>/)
  assert.match(prompts[1], /<your_memo>\napp is a ref\.\n<\/your_memo>/)

  assert.deepEqual(outcomeOf(result), ['test passes'])
  assert.deepEqual(
    result.places.map(({ file, line, symbol, isNewFile }) => [file, line, symbol, isNewFile]),
    [
      ['index.js', 3, 'findDOMNode', false], // The line of the user's file, not of the changed one
      ['new.config.js', 1, 'config', true],
      ['old.config.js', 1, 'config', false],
    ],
  )
  assert.deepEqual(result.remarks, [{ package: 'react', text: 'Look at the app in a browser.' }]) // Only what still holds
  const changedFiles = ['index.js', 'new.config.js', 'old.config.js', 'package-lock.json', 'package.json']
  assert.deepEqual(result.changedFiles, changedFiles)
  assert.deepEqual([result.problem, result.silencedChecks], [null, []])

  assert.equal(result.branch, 'upgrade-dependencies')
  const changes = git(project, 'log', '--format=%s', '--name-status', '--no-renames', 'main..upgrade-dependencies')
  assert.equal(
    changes.replaceAll('\n\n', '\n').replaceAll('\t', ' '),
    `Adapt the code to the new versions
M index.js
A new.config.js
D old.config.js
Upgrade 1 package
M package-lock.json
M package.json`,
  )
  assert.equal(git(project, 'show', 'upgrade-dependencies:index.js').split('\n')[1], 'const root = createRoot(app)')
  assert.equal(git(project, 'status', '--porcelain'), '')
  assert.equal(await readFile(join(project, 'index.js'), 'utf8'), PROJECT['index.js'])
})

test('does not ask Claude when nothing breaks', async t => {
  const { project, prompts, result } = await tryUpgrade(t, { files: { 'index.js': 'createRoot(app)' }, claude: [] })
  assert.equal(prompts.length, 0)
  assert.deepEqual(outcomeOf(result), ['test passes'])
  assert.equal(result.branch, null)
  assert.equal(git(project, 'branch', '--format=%(refname:short)'), 'main')
})

test('stops when Claude changes nothing, and shows what still fails', async t => {
  const { prompts, result } = await tryUpgrade(t, { claude: [] })
  assert.equal(prompts.length, 1)
  assert.deepEqual(outcomeOf(result), ['test fails'])
  assert.equal(result.after[0].output, 'render is not a function\nfindDOMNode is not a function')
})

test('gives up after some rounds', async t => {
  let round = 0
  const changesSomething = folder => writeFile(join(folder, 'attempt.txt'), String(++round))
  const { prompts, result } = await tryUpgrade(t, { claude: Array(20).fill(changesSomething) })
  assert.equal(prompts.length, 5)
  assert.match(prompts[0], /you are asked again, up to 4 more times\./)
  assert.match(prompts[4], /The scripts run one last time after your changes\./)
  assert.deepEqual(outcomeOf(result), ['test fails'])
})

// This test prints more when Claude adds the code for it
const TALKING_TEST = `${TEST_SCRIPT}\nif (code.includes('listen(')) console.log('The app says: use createRoot')`
const temporary = code => `/* what-will-break: begin */\n${code}\n/* what-will-break: end */\n`

test('lets Claude print something in the scripts that fail, and takes that out again', async t => {
  const scripts = { lint: 'node lint.js', test: 'node test.js' }
  const { copy, progress, prompts, result } = await tryUpgrade(t, {
    files: {
      'package.json': { ...PROJECT['package.json'], scripts },
      'lint.js': "process.exitCode = require('node:fs').readFileSync('index.js', 'utf8').includes('listen(') ? 1 : 0",
      'test.js': TALKING_TEST,
    },
    claude: [
      async folder => {
        await edit(folder, 'index.js', 'render(app)', `${temporary('listen(app)')}render(app)`)
        await writeFile(join(folder, 'probe.js'), temporary('ask(app)'))
      },
      async folder => {
        assert.equal(await readFile(join(folder, 'index.js'), 'utf8'), PROJECT['index.js'])
        await writeFile(join(folder, 'index.js'), 'createRoot(app)')
      },
    ],
  })
  assert.match(progress, /Running test with code that prints more…\n {2}test fails/)
  assert.match(prompts[1], /these scripts of the project fail with Node [\d.]+: test\./) // The linter has not seen it
  assert.match(prompts[1], /The app says: use createRoot/)
  assert.deepEqual(outcomeOf(result), ['lint passes', 'test passes'])
  assert.deepEqual(result.changedFiles, ['index.js', 'package-lock.json', 'package.json'])
  assert.equal(existsSync(join(copy.folder, 'probe.js')), false)
})

test('reports how the scripts end without the code that only prints something', async t => {
  const { prompts, result } = await tryUpgrade(t, {
    files: { 'test.js': TALKING_TEST },
    claude: [folder => edit(folder, 'index.js', 'render(app)', `${temporary('listen(app)')}render(app)`)],
  })
  assert.equal(prompts.length, 2)
  assert.equal(result.after[0].output, 'render is not a function\nfindDOMNode is not a function')
})

test('keeps what Claude has changed before it failed', async t => {
  const { project, result } = await tryUpgrade(t, {
    args: ['--fix'],
    knownPlaces: [{}],
    claude: [
      async folder => {
        await edit(folder, 'index.js', 'render(app)', `${temporary('listen(app)')}createRoot(app)`)
        throw new Error('Claude Code failed: usage limit reached')
      },
    ],
  })
  assert.equal(result.problem, 'Claude Code failed: usage limit reached')
  assert.deepEqual(result.changedByScripts, []) // It was not a script that took the temporary code out
  assert.equal(result.after[0].output, 'findDOMNode is not a function')
  assert.equal(git(project, 'show', `${result.branch}:index.js`), '// The app\ncreateRoot(app)\nfindDOMNode(app)')
})

test('shows Claude what failed before the upgrade too', async t => {
  const failsAlways = `console.log('no database'); process.exitCode = 1;\n${TEST_SCRIPT}`
  const files = {
    'package.json': { ...PROJECT['package.json'], scripts: { build: 'true', test: 'node test.js' } },
    'test.js': failsAlways.replace('process.exitCode = problems.length', ''),
  }
  const { prompts, result } = await tryUpgrade(t, {
    files,
    claude: [
      async folder => {
        await edit(folder, 'index.js', 'render(app)', 'createRoot(app)')
        await edit(folder, 'index.js', 'findDOMNode(app)', 'app')
      },
    ],
  })
  assert.equal(prompts.length, 1)
  assert.match(prompts[0], /there were problems already in test\./)
  assert.match(prompts[0], /<output_before>\n\$ npm run test\nno database\n<\/output_before>/)
  assert.deepEqual(
    result.after.map(({ hasPassed, hasNewProblem }) => [hasPassed, hasNewProblem]),
    [
      [true, false],
      [false, false],
    ],
  )
})

test('needs a script that passes, unless the result is wanted anyway', async t => {
  const files = { 'test.js': 'process.exitCode = 1' }
  await assert.rejects(
    tryUpgrade(t, { files, claude: [] }),
    /these fail already without the upgrade: test\. You can name/,
  )
  const withoutScripts = { 'package.json': { dependencies: { react: '^18.2.0' } } }
  await assert.rejects(
    tryUpgrade(t, { files: withoutScripts, claude: [] }),
    /package\.json has none for tests or checks/,
  )

  const { result } = await tryUpgrade(t, { args: ['--fix'], files: withoutScripts, claude: [] })
  assert.deepEqual([result.after, result.branch], [[], 'upgrade-dependencies'])
})

test('says it when the project or the new versions cannot be installed', async t => {
  const broken = { dependencies: { react: '^18.2.0', 'not-installable': '1.0.0' }, scripts: { test: 'node test.js' } }
  await assert.rejects(tryUpgrade(t, { files: { 'package.json': broken }, claude: [] }), {
    message: 'the project cannot be installed as it is now: npm error code E404',
  })
})

test('warns when Node is too old, or when the lock file changes even without the upgrade', async t => {
  const unlucky = await tryUpgrade(t, { manifest: { engines: { node: '>=99' } }, claude: [] })
  assert.match(unlucky.progress, /Careful: the new versions need Node 99\.0\.0, and this is [\d.]+\./)
  assert.match(unlucky.progress, /Careful: installing changes package-lock\.json even without the upgrade\./)

  const upToDate = JSON.stringify({ versions: { react: '^18.2.0' } }) // What the stand-in for npm writes
  const files = { 'package-lock.json': upToDate }
  const lucky = await tryUpgrade(t, { files, manifest: { engines: { node: '>=18' } }, claude: [] })
  assert.doesNotMatch(lucky.progress, /Careful/)
})

test('says it when a package has kept its old version', async t => {
  const packageJson = { ...PROJECT['package.json'], overrides: { react: { '.': '18.2.0' } } }
  const { result } = await tryUpgrade(t, { files: { 'package.json': packageJson }, claude: [] })
  assert.deepEqual(result.remarks, [
    {
      package: 'react',
      text: 'react was still installed as 18.2.0, so nothing has tested 19.1.0. Look for overrides.',
    },
  ])
})

test('wants to run in the folder that has the versions', async t => {
  const packageJson = { ...PROJECT['package.json'], dependencies: { react: 'catalog:' } }
  await assert.rejects(tryUpgrade(t, { files: { 'package.json': packageJson }, claude: [] }), {
    message: 'some versions here are "catalog:", so run --try and --fix in the top folder of the monorepo',
  })
})

test('refuses wanted versions that do not fit the others', async t => {
  mockDownloads(t, {})
  const reactDom = createDependency('react-dom', '18.2.0', '18.2.0', { peerDependencies: { react: '^18.2.0' } })
  const dependencies = [createDependency('react', '18.2.0', '19.1.0'), reactDom]
  await assert.rejects(prepareTrial('/no/such/folder', [], dependencies, readOptions(['react', '--try'])), {
    message:
      'these versions do not fit together: react-dom needs react ^18.2.0. Name all packages that belong together.',
  })
})

test('takes an older version when the project does not work with the new one yet', async t => {
  const stayAt = version => ({
    olderVersions: [{ package: 'react', version, reason: 'The router needs findDOMNode.' }],
  })
  const { copy, prompts, result } = await tryUpgrade(t, {
    knownPlaces: [{}],
    claude: [async () => stayAt('17.0.2'), async () => stayAt('^18.0.0')],
  })
  assert.equal(prompts.length, 2)
  assert.deepEqual(result.remarks, [
    { package: '', text: 'react cannot get the version 17.0.2 instead of the new one.' }, // The project has a newer one
  ])
  assert.deepEqual(
    result.setBack.map(({ dependency, latest, reason }) => [dependency.name, dependency.target, latest, reason]),
    [['react', [18, 3, 1], [19, 1, 0], 'The router needs findDOMNode.']],
  )
  const { dependencies } = JSON.parse(await readFile(join(copy.folder, 'package.json'), 'utf8'))
  assert.deepEqual(dependencies, { react: '^18.3.1' })
  assert.deepEqual(outcomeOf(result), ['test passes'])
})

test('checks the packages that Claude adds', async t => {
  const addPackages = added => async folder => {
    const path = join(folder, 'package.json')
    const packageJson = JSON.parse(await readFile(path, 'utf8'))
    Object.assign(packageJson.dependencies, added)
    await writeFile(path, JSON.stringify(packageJson))
  }
  const { copy, prompts, result } = await tryUpgrade(t, {
    claude: [
      addPackages({ react: '^18.2.0', popular: '^2.0.0', 'made-up': '^1.0.0' }),
      addPackages({ popular: '^2.0.0', 'not-installable': '1.0.0' }),
    ],
  })
  const { dependencies } = JSON.parse(await readFile(join(copy.folder, 'package.json'), 'utf8'))
  assert.deepEqual(dependencies, { react: '^19.1.0', popular: '^2.0.0' })
  assert.match(result.remarks[0].text, /^made-up was not added to package\.json, because hardly anybody uses/)
  assert.match(prompts[1], /<known_remarks>\n- made-up was not added/)
  assert.match(result.remarks[1].text, /^not-installable was not added/)
})

test('names the checks that Claude has switched off', async t => {
  const files = {
    'index.js': '// eslint-disable-next-line old-name\nrender(app)\nfindDOMNode(app)\n',
    'a.test.js': '1',
  }
  const { result } = await tryUpgrade(t, {
    files,
    claude: [
      async folder => {
        await writeFile(
          join(folder, 'index.js'),
          'createRoot(app)\n// eslint-disable-next-line new-name\n// @ts-ignore\napp\n',
        )
        await rm(join(folder, 'a.test.js'))
      },
    ],
  })
  assert.deepEqual(result.silencedChecks, ['a.test.js was deleted', 'index.js: // @ts-ignore'])
})

test('removes the copy when it cannot be used', async t => {
  const notes = await createFolder(t, {})
  const writesDown = `require('node:fs').writeFileSync(${JSON.stringify(join(notes, 'copy.txt'))}, __dirname)`
  const files = { 'test.js': `${writesDown}; process.exitCode = 1` }
  await assert.rejects(tryUpgrade(t, { files, claude: [] }))
  const copy = await readFile(join(notes, 'copy.txt'), 'utf8')
  assert.match(copy, /what-will-break-/)
  assert.equal(existsSync(copy), false)
})
