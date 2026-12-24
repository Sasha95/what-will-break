import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readOptions } from '../src/options.mjs'

test('checks the latest version of everything by default', () => {
  assert.deepEqual(readOptions([]), {
    requests: new Map(),
    since: null,
    isDryRun: false,
    triesUpgrade: false,
    keepsResult: false,
    scripts: [],
    markdownFile: null,
    asksAgain: false,
    wantsHelp: false,
  })
})

test('reads packages and the versions to upgrade them to', () => {
  const { requests } = readOptions(['react', 'react-dom@18', '@babel/core', '@types/node@^22', 'next@'])
  assert.deepEqual(Object.fromEntries(requests), {
    react: 'latest',
    'react-dom': '18',
    '@babel/core': 'latest',
    '@types/node': '^22',
    next: 'latest',
  })
})

test('keeping the result means trying the upgrade first', () => {
  const { triesUpgrade, keepsResult, scripts } = readOptions(['--fix', '--scripts', 'test, lint,'])
  assert.deepEqual(
    { triesUpgrade, keepsResult, scripts },
    { triesUpgrade: true, keepsResult: true, scripts: ['test', 'lint'] },
  )
  assert.equal(readOptions(['--try']).keepsResult, false)
})

test('explains wrong usage', () => {
  const examples = {
    '--dryrun': /^Unknown option '--dryrun'/,
    '--since origin/main react': /^--since checks all upgrades/,
    '--since origin/main --try': /^--since is about upgrades that are made already/,
    '--dry-run --fix': /^--dry-run does not go together/,
    '--dry-run --markdown report.md': /^--dry-run makes no report/,
    '--scripts test': /^--scripts needs --try or --fix/,
  }
  for (const [args, message] of Object.entries(examples)) {
    assert.throws(
      () => readOptions(args.split(' ')),
      error => message.test(error.message) && /\n\nUsage: /.test(error.message),
      args,
    )
  }
})
