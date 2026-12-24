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
