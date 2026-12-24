import assert from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { ClaudeCode } from '../src/tools/claude.mjs'
import { claudeAnswer, createFolder, installFakeClaude, setVariable } from './helpers.mjs'

/** Creates a project with one file of three lines, src/main.js, and a system prompt */
async function createProject(t) {
  const folder = await createFolder(t, { 'src/main.js': 'one\ntwo\nthree', 'system.txt': 'You review upgrades.' })
  return { folder, systemPromptFile: join(folder, 'system.txt'), state: 'as it is now' }
}

/** Lets a new Claude check a new project */
async function check(t) {
  return new ClaudeCode().findAffectedCode('What breaks?', await createProject(t))
}

const valueOf = (args, option) => args[args.indexOf(option) + 1]

test('gives Claude the question in the project folder', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  const project = await createProject(t)
  await new ClaudeCode().findAffectedCode('What breaks?', project)

  const [call] = await readCalls()
  assert.equal(call.folder, project.folder)
  assert.equal(call.prompt, 'What breaks?')
  assert.equal(call.systemPrompt, 'You review upgrades.')
  assert.ok(!call.args.includes('--add-dir'))
})

test('lets Claude read more folders when it has to compare files', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await new ClaudeCode().findAffectedCode('What breaks?', await createProject(t), ['/tmp/one', '/tmp/two'])
  const [{ args }] = await readCalls()
  assert.deepEqual(args.slice(-3), ['--add-dir', '/tmp/one', '/tmp/two'])
})

test('runs Claude read-only, and keeps the settings of the project, tokens and passwords from it', async t => {
  setVariable(t, 'CLAUDECODE', '1')
  setVariable(t, 'GITHUB_TOKEN', 'a-token')
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([]) })
  await check(t)

  const [{ args, env }] = await readCalls()
  assert.equal(valueOf(args, '--tools'), 'Read,Grep,Glob')
  assert.equal(valueOf(args, '--permission-mode'), 'dontAsk')
  assert.equal(valueOf(args, '--setting-sources'), 'user')
  assert.ok(args.includes('--safe-mode'))
  assert.ok(args.includes('--strict-mcp-config'))
  assert.equal(valueOf(args, '--disallowedTools'), 'Read(**/.env*),Read(**/.npmrc*),Read(**/.yarnrc*)')
  assert.equal(env.CLAUDECODE, undefined)
  assert.equal(env.GITHUB_TOKEN, undefined)
})

test('lets Claude change files, but never run a command', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([{ file: 'src/main.js', line: 2 }]) })
  const { folder } = await createProject(t)
  const { places } = await new ClaudeCode().changeCode('Fix it.', folder, 'You fix code.')
  assert.equal(places.length, 1)

  const [{ args }] = await readCalls()
  assert.equal(valueOf(args, '--tools'), 'Read,Grep,Glob,Edit,Write')
  assert.equal(valueOf(args, '--permission-mode'), 'acceptEdits')
  assert.equal(valueOf(args, '--system-prompt'), 'You fix code.')
})

test('lets a small model shorten a text, without any tools', async t => {
  const readCalls = await installFakeClaude(t, { stdout: { is_error: false, result: '- removed render' } })
  assert.equal(await new ClaudeCode().shorten('A long text'), '- removed render')
  const [{ args }] = await readCalls()
  assert.equal(valueOf(args, '--tools'), '')
  assert.equal(valueOf(args, '--model'), 'haiku')
  assert.ok(!args.includes('--json-schema'))
})

test('adds up what the runs cost, also when one fails', async t => {
  const project = await createProject(t)
  const claude = new ClaudeCode()
  await installFakeClaude(t, { stdout: { ...claudeAnswer([]), total_cost_usd: 0.25 } })
  await claude.findAffectedCode('What breaks?', project)
  await installFakeClaude(t, { stdout: { is_error: true, result: 'Overloaded', total_cost_usd: 0.5 }, exitCode: 1 })
  await assert.rejects(claude.findAffectedCode('What breaks?', project))
  assert.equal(claude.cost, 0.75)
})

test('does not ask the same question about the same code again', async t => {
  const readCalls = await installFakeClaude(t, { stdout: claudeAnswer([{ file: 'src/main.js', line: 2 }]) })
  const project = await createProject(t)
  const ask = async ({ asksAgain = false, state = project.state, folder = '/tmp/one' } = {}) => {
    const claude = new ClaudeCode(asksAgain)
    const { places } = await claude.findAffectedCode(`Compare ${folder}.`, { ...project, state }, [folder])
    assert.equal(places.length, 1)
    return claude.knownAnswers
  }
  assert.equal(await ask(), 0)
  assert.equal(await ask(), 1)
  assert.equal(await ask({ folder: '/tmp/two' }), 1) // Temporary folders have another name every time
  assert.equal((await readCalls()).length, 1)

  assert.equal(await ask({ state: 'changed' }), 0)
  assert.equal(await ask({ asksAgain: true }), 0)
  setVariable(t, 'ANTHROPIC_MODEL', 'sonnet')
  assert.equal(await ask(), 0)
  assert.equal((await readCalls()).length, 4)
})

test('asks again after a failure', async t => {
  const project = await createProject(t)
  await installFakeClaude(t, { stdout: { is_error: true, result: 'Overloaded' }, exitCode: 1 })
  await assert.rejects(new ClaudeCode().findAffectedCode('What breaks?', project))
  const { XDG_CACHE_HOME } = process.env
  await installFakeClaude(t, { stdout: claudeAnswer([{ file: 'src/main.js' }]) })
  setVariable(t, 'XDG_CACHE_HOME', XDG_CACHE_HOME)
  const { places } = await new ClaudeCode().findAffectedCode('What breaks?', project)
  assert.equal(places.length, 1)
})

test('returns the places in order and separates the ones that do not exist', async t => {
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
  const { places, remarks, leftOut } = await check(t)
  assert.deepEqual(
    places.map(({ file, line }) => `${file}:${line}`),
    ['src/main.js:1', 'src/main.js:3'],
  )
  assert.deepEqual(remarks, [{ package: 'react', text: 'Needs Node 20' }])
  assert.equal(leftOut.length, 3)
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
    await assert.rejects(check(t), { message })
  }
})

test('says so when Claude Code is not installed', async t => {
  setVariable(t, 'PATH', await createFolder(t, {}))
  await assert.rejects(check(t), { message: /^Claude Code not found: install it/ })
})
