import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { acceptChanges, ignoreNewFiles, listChangedFiles } from '../src/trial/project-copy.mjs'
import { runScripts, runScriptsAgain } from '../src/trial/scripts.mjs'
import { asCopy, createRepository } from './helpers.mjs'

/** Runs a script before and after a change of the project */
async function runTwice(t, { files, command, fixer = null, change }) {
  const folder = await createRepository(t, files)
  const copy = asCopy(folder)
  const node = code => [process.execPath, '-e', `const { readFileSync, writeFileSync } = require('node:fs'); ${code}`]
  const script = { name: 'lint', command: node(command), fixer: fixer && node(fixer), folder: '' }
  const before = await runScripts([script], folder, () => {})
  await ignoreNewFiles(copy)
  for (const [file, text] of Object.entries(change)) {
    if (text === null) await rm(join(folder, file))
    else await writeFile(join(folder, file), text)
  }
  await acceptChanges(copy)
  const [after] = await runScriptsAgain(before, copy, () => {})
  return { folder, copy, before: before[0], after }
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

test('leaves out how much the tests have covered', async t => {
  const table = `
----------|---------|----------|---------|---------|-------------------
File      | % Stmts | % Branch | % Funcs | % Lines | Uncovered Line #s
----------|---------|----------|---------|---------|-------------------
All files |   22.58 |      100 |       0 |   22.58 |
 index.js |   22.58 |      100 |       0 |   22.58 | 7-30
----------|---------|----------|---------|---------|-------------------
`
  const output = `  12 | render(app)\n     | ^ TypeError: render is not a function${table}1 test failed`
  const command = `console.log(${JSON.stringify(output)})`
  const { before, after } = await runTwice(t, { files: {}, command, change: {} })
  assert.equal(before.output, '  12 | render(app)\n     | ^ TypeError: render is not a function\n1 test failed'.trim())
  assert.equal(after.output, before.output)
})

test('names the files as they are in the project, not in its copy', async t => {
  const command = "console.log('Checking ' + process.cwd() + ': error in ' + process.cwd() + '/src/app.js:3')"
  const { before, after } = await runTwice(t, { files: {}, command, change: {} })
  assert.equal(before.output, 'Checking .: error in src/app.js:3')
  assert.equal(after.output, before.output)
})

test('lets the fixer of the project repair what it can', async t => {
  const project = {
    files: { 'problems.txt': '' },
    command: printsProblems,
    fixer: "writeFileSync('problems.txt', '')",
    change: { 'problems.txt': 'Replace " with \'\n' },
  }
  const { folder, copy, after } = await runTwice(t, project)
  assert.deepEqual([after.hasPassed, after.hasUsedFixer], [true, true])
  assert.deepEqual([...copy.changedByScripts], ['problems.txt'])
  assert.equal(await readFile(join(folder, 'problems.txt'), 'utf8'), '')

  // With problems before the upgrade, the fixer would change code that has nothing to do with it
  const withOldProblems = { ...project, files: { 'problems.txt': 'Unexpected var\n' } }
  const second = await runTwice(t, withOldProblems)
  assert.deepEqual([second.after.hasPassed, second.after.hasUsedFixer], [false, false])
})

// Like Jest and Vitest: writes a snapshot that is missing, but not in CI, and never changes an old one
const comparesWithSnapshot = `
  const text = readFileSync('app.txt', 'utf8')
  let snapshot = null
  try { snapshot = readFileSync('app.snap', 'utf8') } catch {}
  if (snapshot === null && !process.env.CI) writeFileSync('app.snap', text)
  else if (snapshot !== text) {
    console.log('Snapshot mismatched')
    process.exitCode = 1
  }
  writeFileSync('report.txt', 'Done')`

test('lets the test runner write the snapshots that were removed', async t => {
  const project = { files: { 'app.txt': 'old', 'app.snap': 'old' }, command: comparesWithSnapshot }
  const { folder, copy, after } = await runTwice(t, { ...project, change: { 'app.txt': 'new', 'app.snap': null } })
  assert.equal(after.hasPassed, true)
  assert.equal(await readFile(join(folder, 'app.snap'), 'utf8'), 'new')
  assert.deepEqual(await listChangedFiles(copy), ['app.snap', 'app.txt']) // But not the report

  // Whether another output is right, only Claude or a person can tell
  const second = await runTwice(t, { ...project, change: { 'app.txt': 'new' } })
  assert.equal(second.after.hasPassed, false)
  assert.equal(await readFile(join(second.folder, 'app.snap'), 'utf8'), 'old')
})
