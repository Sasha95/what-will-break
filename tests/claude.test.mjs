import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { findAffectedCode } from '../src/claude.mjs'
import { claudeAnswer, createFolder, installFakeClaude, setVariable } from './helpers.mjs'

/** Runs the check in a new project with one file of three lines, src/main.js */
async function check(t) {
  const folder = await createFolder(t, { 'src/main.js': 'one\ntwo\nthree' })
  return { folder, answer: findAffectedCode('What breaks?', folder) }
}

test('gives Claude the question in the project folder', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const { folder, answer } = await check(t)
  await answer

  const [call] = await readCalls()
  assert.equal(call.folder, folder)
  assert.equal(call.prompt, 'What breaks?')
  assert.ok(!call.args.includes('--add-dir'))
})

test('lets Claude read one more folder when it has to compare files', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await findAffectedCode('What breaks?', await createFolder(t, {}), '/tmp/both-versions')
  const [{ args }] = await readCalls()
  assert.deepEqual(args.slice(-2), ['--add-dir', '/tmp/both-versions'])
})

test('runs Claude read-only, without the settings of the project and without the GitHub token', async t => {
  setVariable(t, 'CLAUDECODE', '1')
  setVariable(t, 'GITHUB_TOKEN', 'a-token')
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await (
    await check(t)
  ).answer

  const [{ args, env }] = await readCalls()
  const valueOf = option => args[args.indexOf(option) + 1]
  assert.equal(valueOf('--tools'), 'Read,Grep,Glob')
  assert.equal(valueOf('--permission-mode'), 'dontAsk')
  assert.equal(valueOf('--setting-sources'), 'user')
  assert.ok(args.includes('--safe-mode'))
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(env.CLAUDECODE, undefined)
  assert.equal(env.GITHUB_TOKEN, undefined)
})

test('returns the places in order and leaves out the ones that do not exist', async t => {
  const outside = await createFolder(t, { 'secret.js': 'one line' })
  await installFakeClaude(t, {
    stdout: claudeAnswer(
      [
        { file: 'src/main.js', line: 3 },
        { file: './src/main.js', line: 1 },
        { file: 'src/main.js', line: 4 },
        { file: 'src/deleted.js', line: 1 },
        { file: join(outside, 'secret.js'), line: 1 },
      ],
      ['Needs Node 20'],
    ),
  })
  const { places, remarks, leftOut } = await (await check(t)).answer
  assert.deepEqual(
    places.map(({ file, line }) => `${file}:${line}`),
    ['src/main.js:1', 'src/main.js:3'],
  )
  assert.deepEqual(remarks, ['Needs Node 20'])
  assert.equal(leftOut, 3)
})

test('explains why Claude gave no answer', async t => {
  const failures = [
    {
      behavior: { stdout: { is_error: true, result: 'Not logged in · Please run /login' }, exitCode: 1 },
      message: 'Claude Code failed: Not logged in · Please run /login',
    },
    {
      behavior: { stdout: { is_error: true, errors: ['No valid answer after 5 attempts'] }, exitCode: 1 },
      message: 'Claude Code failed: No valid answer after 5 attempts',
    },
    {
      behavior: { stdout: { is_error: false, result: 'Nothing breaks.' } },
      message: 'Claude did not answer in the expected format',
    },
    {
      behavior: { stderr: "error: unknown option '--safe-mode'\n", exitCode: 1 },
      message: 'your Claude Code is too old: run "claude update"',
    },
    {
      behavior: { stderr: 'Segmentation fault\n', exitCode: 139 },
      message: 'Claude Code failed: Segmentation fault',
    },
    {
      behavior: { exitCode: 1 },
      message: 'Claude Code failed: it stopped without a message',
    },
  ]
  for (const { behavior, message } of failures) {
    await installFakeClaude(t, behavior)
    await assert.rejects((await check(t)).answer, { message })
  }
})

test('says so when Claude Code is not installed', async t => {
  setVariable(t, 'PATH', await createFolder(t, {}))
  await assert.rejects((await check(t)).answer, { message: /^Claude Code not found: install it/ })
})
