import assert from 'node:assert/strict'
import { test } from 'node:test'
import { describeTrial } from '../src/report/report.mjs'

const EMPTY_TRIAL = {
  after: [],
  places: [],
  remarks: [],
  setBack: [],
  silencedChecks: [],
  changedFiles: [],
  changedByScripts: [],
  branch: null,
  problem: null,
}

/** How a script ended, for the parts of it that matter here */
function ended(name, facts) {
  const output = `Output of ${name}`
  return { script: { name }, hasPassed: false, failedBefore: false, hasNewProblem: false, output, ...facts }
}

test('tells new problems of the scripts from old ones', () => {
  const after = [
    ended('build', { hasPassed: true }),
    ended('types', { hasPassed: true, failedBefore: true }),
    ended('lint', { failedBefore: true }),
    ended('test', { failedBefore: true, hasNewProblem: true }),
    ended('unit', { hasNewProblem: true }),
  ]
  const [, ...blocks] = describeTrial({ ...EMPTY_TRIAL, after })
  assert.deepEqual(blocks, [
    {
      type: 'text',
      lines: ['Passes with the new versions: build and types.', 'Fails in the same way as before the upgrade: lint.'],
    },
    { type: 'output', title: 'Fails in another way than before the upgrade: test', output: 'Output of test' },
    { type: 'output', title: 'Fails with the new versions: unit', output: 'Output of unit' },
  ])
})

test('names what the scripts have changed themselves, and new snapshots', () => {
  const changedByScripts = Array.from({ length: 12 }, (_, index) => `src/${index}.js`)
  const changedFiles = [...changedByScripts, 'package.json', 'src/app.test.js.snap']
  const [, ...blocks] = describeTrial({ ...EMPTY_TRIAL, changedFiles, changedByScripts })
  const names = 'src/0.js, src/1.js, src/2.js, src/3.js, src/4.js, src/5.js, src/6.js, src/7.js, src/8.js, src/9.js'
  assert.deepEqual(blocks, [
    {
      type: 'text',
      lines: [
        '14 files changed.',
        `The scripts of the project changed 12 of them, like a linter that repairs code: ${names} and 2 more.`,
        'Nothing has checked the result, because no script of the project could.',
      ],
    },
    {
      type: 'list',
      title: 'Look at these snapshots, because the tests compare with them from now on:',
      items: ['src/app.test.js.snap'],
    },
  ])
})
