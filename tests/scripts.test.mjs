import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { chooseScripts, runScripts, runScriptsAgain } from '../src/trial/scripts.mjs'
import { createFolder } from './helpers.mjs'

const manager = { install: [], runScript: ['npm', 'run'], runProgram: ['npx', '--no-install'] }

/** A package of the project, for the parts of it that matter here */
function createPackage(scripts, folder = '', dependencies = {}) {
  return { folder, name: folder, dependencies, scripts }
}

async function namesOfChosen(packages, wanted = [], folder = '/no/such/folder') {
  return (await chooseScripts(packages, wanted, manager, folder)).map(({ name }) => name)
}

test('chooses the scripts that check something, and builds first', async () => {
  const scripts = {
    start: 'node index.js',
    test: 'jest',
    'test:watch': 'jest --watch',
    'test:unit': 'vitest --watch',
    'test:all': 'npm run test && npm run test:e2e:ci',
    lint: 'eslint . --fix',
    'lint:fix': 'eslint . --fix',
    'lint:strict': 'eslint --max-warnings=0 src',
    'check-types': 'tsc --noEmit',
    coverage: 'jest --coverage',
    format: 'prettier --write .',
    'format:check': 'prettier -c .',
    build: 'next build',
    'build:docker': 'docker build .',
    e2e: 'playwright test',
    deploy: 'npm publish',
  }
  assert.deepEqual(await namesOfChosen([createPackage(scripts)]), [
    'build',
    'test',
    'lint',
    'lint:strict',
    'check-types',
    'format:check',
  ])
  assert.deepEqual(await namesOfChosen([createPackage({ test: 'echo "Error: no test specified" && exit 1' })]), [])
})

test('leaves out a script that only runs others which are chosen too', async () => {
  const scripts = {
    test: 'npm run lint && npm run unit && npm run types',
    lint: 'xo',
    unit: 'ava',
    types: 'tsc',
    build: 'run-p check:types "build:only {@}" --',
    'build:only': 'vite build',
    'check:types': 'vue-tsc --build',
    check: 'npm run lint && node check.js',
    'check:all': 'yarn generate && yarn unit',
  }
  assert.deepEqual(await namesOfChosen([createPackage(scripts)]), [
    'build:only',
    'lint',
    'unit',
    'types',
    'check:types',
    'check',
    'check:all',
  ])
  assert.deepEqual(await namesOfChosen([createPackage(scripts)], ['test']), ['test'])
  assert.deepEqual(await namesOfChosen([createPackage({ test: 'pnpm run -r test', lint: 'xo' })]), ['test', 'lint'])
})

test('knows which script repairs what another one finds', async () => {
  const scripts = {
    lint: 'next lint',
    'lint:fix': 'eslint src --fix',
    prettier: 'prettier --check .',
    'prettier:fix': 'prettier --write .',
    test: 'jest',
  }
  const chosen = await chooseScripts([createPackage(scripts)], [], manager, '/no/such/folder')
  assert.deepEqual(
    chosen.map(({ name, fixer }) => [name, fixer?.join(' ')]),
    [
      ['lint', 'npm run lint:fix'],
      ['prettier', 'npm run prettier:fix'],
      ['test', undefined],
    ],
  )
})

test('takes the scripts that the user has named', async () => {
  const packages = [createPackage({ test: 'jest', e2e: 'playwright test' })]
  assert.deepEqual(await namesOfChosen(packages, ['e2e']), ['e2e'])
  await assert.rejects(namesOfChosen(packages, ['e2e', 'toString']), /no such script in package\.json: toString/)
})

test('takes the scripts of the packages when a monorepo has none in its top folder', async () => {
  const packages = [
    createPackage({ prepare: 'husky' }),
    createPackage({ test: 'jest' }, 'packages/api'),
    createPackage({ test: 'jest', build: 'vite build' }, 'packages/web'),
  ]
  assert.deepEqual(await namesOfChosen(packages), [
    'build (packages/web)',
    'test (packages/api)',
    'test (packages/web)',
  ])
  packages[0].scripts.test = 'turbo run test'
  assert.deepEqual(await namesOfChosen(packages), ['test'])
})

test('checks the types when the project does not do that itself', async t => {
  const folder = await createFolder(t, { 'tsconfig.json': '{}' })
  const typescript = { typescript: '^5.0.0' }
  assert.deepEqual(await namesOfChosen([createPackage({}, '', typescript)], [], folder), ['tsc --noEmit'])
  assert.deepEqual(await namesOfChosen([createPackage({ build: 'tsc' }, '', typescript)], [], folder), ['build'])
  assert.deepEqual(await namesOfChosen([createPackage({})], [], folder), [])
})

/** Runs a script before and after a change of the project */
async function runTwice(t, { files, command, fixer = null, change }) {
  const folder = await createFolder(t, files)
  const node = code => [process.execPath, '-e', `const { readFileSync, writeFileSync } = require('node:fs'); ${code}`]
  const script = { name: 'lint', command: node(command), fixer: fixer && node(fixer), folder: '' }
  const before = await runScripts([script], folder, () => {})
  for (const [file, text] of Object.entries(change)) await writeFile(join(folder, file), text)
  const [after] = await runScriptsAgain(before, folder, () => {})
  return { folder, before: before[0], after }
}

const printsProblems = `
  const problems = readFileSync('problems.txt', 'utf8')
  console.log(problems + 'Done in ' + process.hrtime.bigint() + ' ms')
  process.exitCode = problems === '' ? 0 : 1`

test('sees a new problem also in a script that failed before', async t => {
  const run = async (before, after) => {
    const project = { files: { 'problems.txt': before }, command: printsProblems, change: { 'problems.txt': after } }
    const result = await runTwice(t, project)
    const { hasPassed, failedBefore, hasNewProblem } = result.after
    return { hasPassed, failedBefore, hasNewProblem }
  }
  const passes = { hasPassed: true, hasNewProblem: false }
  const failsAsBefore = { hasPassed: false, failedBefore: true, hasNewProblem: false }
  assert.deepEqual(await run('', ''), { ...passes, failedBefore: false })
  assert.deepEqual(await run('1:1 no-undef\n', ''), { ...passes, failedBefore: true })
  assert.deepEqual(await run('1:1 no-undef\n', '7:3 no-undef\n'), failsAsBefore) // Only the line has moved
  assert.deepEqual(await run('1:1 no-undef\n', '1:1 no-undef\n1:1 no-var\n'), { ...failsAsBefore, hasNewProblem: true })
  assert.deepEqual(await run('', '1:1 no-undef\n'), { hasPassed: false, failedBefore: false, hasNewProblem: true })
})

test('lets the fixer of the project repair what it can', async t => {
  const project = {
    files: { 'problems.txt': '' },
    command: printsProblems,
    fixer: "writeFileSync('problems.txt', '')",
    change: { 'problems.txt': 'Replace " with \'\n' },
  }
  const { folder, after } = await runTwice(t, project)
  assert.deepEqual([after.hasPassed, after.hasUsedFixer], [true, true])
  assert.equal(await readFile(join(folder, 'problems.txt'), 'utf8'), '')

  // With problems before the upgrade, the fixer would change code that has nothing to do with it
  const withOldProblems = { ...project, files: { 'problems.txt': 'Unexpected var\n' } }
  const second = await runTwice(t, withOldProblems)
  assert.deepEqual([second.after.hasPassed, second.after.hasUsedFixer], [false, false])
})
