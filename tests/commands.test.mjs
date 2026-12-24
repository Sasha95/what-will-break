import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as wait } from 'node:timers/promises'
import { cutMiddle, leaveOutRepetitions, runCommand } from '../src/trial/commands.mjs'
import { createFolder, setVariable } from './helpers.mjs'

const runNode = (code, maxSeconds = 20) => runCommand([process.execPath, '-e', code], process.cwd(), maxSeconds)

test('tells whether a command has passed, and what it printed', async () => {
  const passed = await runNode('console.log("\\x1b[32mfine\\x1b[0m"); console.error("a warning")')
  assert.equal(passed.hasPassed, true)
  assert.deepEqual(passed.output.split('\n').sort(), ['a warning', 'fine'])

  const failed = await runNode('console.log("wrong"); process.exitCode = 3')
  assert.deepEqual([failed.hasPassed, failed.wasStopped, failed.output], [false, false, 'wrong'])

  const missing = await runCommand(['no-such-program'], process.cwd(), 5)
  assert.deepEqual([missing.hasPassed, missing.output], [false, 'no-such-program is not installed'])
})

test('stops a command that takes too long, together with everything that it has started', async t => {
  const file = join(await createFolder(t, { 'signs-of-life.txt': '' }), 'signs-of-life.txt')
  const keepsWriting = `setInterval(() => require('node:fs').appendFileSync(${JSON.stringify(file)}, '.'), 10)`
  const startsAnother = `
    require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(keepsWriting)}], { stdio: 'inherit' })
    setInterval(() => {}, 1000)`
  const { hasPassed, wasStopped, output, seconds } = await runNode(startsAnother, 1)
  assert.deepEqual([hasPassed, wasStopped], [false, true])
  assert.match(output, /did not end in 1 seconds/)
  assert.ok(seconds < 10)

  const written = (await readFile(file, 'utf8')).length
  await wait(200)
  assert.ok(written > 0)
  assert.equal((await readFile(file, 'utf8')).length, written)
})

test('does not wait for what a command has left running', async () => {
  const leavesOne = `
    require('node:child_process').spawn('sleep', ['60'], { stdio: 'inherit' }).unref()
    console.log('done')`
  const { hasPassed, output, seconds } = await runNode(leavesOne)
  assert.deepEqual([hasPassed, output], [true, 'done'])
  assert.ok(seconds < 10)
})

test('gives no tokens to the commands, and tells them that nobody is watching', async t => {
  setVariable(t, 'GITHUB_TOKEN', 'secret')
  setVariable(t, 'ANTHROPIC_API_KEY', 'secret')
  setVariable(t, 'CLAUDECODE', '1')
  const { output } = await runNode(
    'const { env } = process; console.log(env.CI, env.GITHUB_TOKEN, env.ANTHROPIC_API_KEY, env.CLAUDECODE)',
  )
  assert.equal(output, 'true undefined undefined undefined')
})

test('does not lead the commands back to the original project, where npx or a git hook has started this tool', async t => {
  const original = process.cwd()
  const npxPath = [join(original, 'node_modules', '.bin'), '/node_modules/.bin', '/other/node_modules/.bin']
  setVariable(t, 'PATH', [...npxPath, '/usr/bin'].join(delimiter))
  const leadBack = ['INIT_CWD', 'npm_config_local_prefix', 'npm_config_package', 'npm_package_json', 'GIT_DIR']
  leadBack.forEach(name => setVariable(t, name, original))

  const folder = await createFolder(t, {})
  const { output } = await runCommand([process.execPath, '-p', 'JSON.stringify(process.env)'], folder, 20)
  const env = JSON.parse(output)
  assert.equal(env.PATH, `/other/node_modules/.bin${delimiter}/usr/bin`)
  assert.equal(env.PWD, folder)
  for (const name of leadBack) assert.equal(env[name], undefined)
})

test('leaves out what was printed already', () => {
  const failure = 'TypeError: render is not a function\n    at a.js:3'
  const output = ['● first test', failure, 'Cause:', '● second test', failure, 'Cause:', '2 failed'].join('\n\n')
  assert.equal(
    leaveOutRepetitions(output),
    ['● first test', failure, 'Cause:', '● second test', '[…]', '2 failed'].join('\n\n'),
  )
})

test('leaves out the middle of a long text', () => {
  assert.equal(cutMiddle('short', 10), 'short')
  assert.equal(cutMiddle('beginning, middle, end', 6), 'beg\n[…]\nend')
})
