import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { runScripts, runScriptsAgain } from '../src/trial/scripts.mjs'
import { createFolder } from './helpers.mjs'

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
