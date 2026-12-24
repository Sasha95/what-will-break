import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chooseScripts } from '../src/trial/choose-scripts.mjs'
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
    'check-types',
    'format:check',
  ])
  assert.deepEqual(await namesOfChosen([createPackage({ test: 'echo "Error: no test specified" && exit 1' })]), [])
})

/** The names of the scripts that are chosen in a project that has only these */
async function choose(scripts, dependencies = {}) {
  return namesOfChosen([createPackage(scripts, '', dependencies)])
}

test('takes the parts of a script that does nothing but run them', async () => {
  const parts = { lint: 'xo', unit: 'ava', types: 'tsc' }
  assert.deepEqual(
    await choose({ test: 'npm run lint && npm run unit && npm run types', ...parts }),
    Object.keys(parts),
  )
  assert.deepEqual(
    await choose({ test: 'yarn check', check: 'run-s -l lint unit types', ...parts }),
    Object.keys(parts),
  )
  assert.deepEqual(await choose({ lint: 'run-p "lint:*"', 'lint:js': 'xo', 'lint:css': 'stylelint .' }), [
    'lint:js',
    'lint:css',
  ])
  // The scripts of a new Vue project
  const vue = { build: 'run-p type-check "build-only {@}" --', 'build-only': 'vite build', 'type-check': 'vue-tsc' }
  assert.deepEqual(await choose(vue), ['build-only', 'type-check'])

  assert.deepEqual(await choose({ test: 'npm run lint && node test.js', lint: 'xo' }), ['test', 'lint'])
  assert.deepEqual(await choose({ test: 'yarn mocha && yarn lint', lint: 'xo' }), ['test', 'lint'])
  assert.deepEqual(await choose({ check: 'npm run clean && npm run lint', clean: 'rm -r dist', lint: 'xo' }), [
    'check',
    'lint',
  ])
  assert.deepEqual(await choose({ lint: 'xo', 'lint:all': 'npm run lint -- --max-warnings=0' }), ['lint', 'lint:all'])
  assert.deepEqual(await choose({ test: 'pnpm --parallel test' }), ['test']) // Those of the other packages
  assert.deepEqual(await choose({ test: 'bun run unit', unit: 'bun test' }), ['unit'])
})

test('takes only the main test and the main build, and all checks of the types', async () => {
  const scripts = {
    build: 'vite build',
    'build:staging': 'vite build --mode staging',
    test: 'npm run test:unit && npm run test:api',
    'test:unit': 'vitest run --project unit',
    'test:api': 'vitest run --project api',
    'test:mysql': 'cross-env DB=mysql npm test',
    'test:types': 'tsd',
    lint: 'eslint .',
    'lint:css': 'stylelint .',
  }
  assert.deepEqual(await choose(scripts), ['build', 'test:unit', 'test:api', 'test:types', 'lint', 'lint:css'])
})

test('leaves out scripts that never end or need a browser', async () => {
  const scripts = { test: 'npm run test:unit && npm run test:pages', 'test:unit': 'vitest' }
  assert.deepEqual(await choose({ ...scripts, 'test:pages': 'playwright test' }), ['test:unit'])
  assert.deepEqual(await choose({ ...scripts, 'test:pages': 'vitest --dir pages' }), ['test:unit', 'test:pages'])
  assert.deepEqual(await choose({ test: 'react-scripts test --watchAll' }), [])
  assert.deepEqual(await choose({ test: 'react-scripts test --watchAll=false' }), ['test'])

  // Without Karma, Angular runs the tests with Vitest
  const angular = { test: 'ng test', 'test:ci': 'ng test --watch=false --browsers=ChromeHeadless' }
  assert.deepEqual(await choose(angular, { karma: '~6.4.0' }), ['test:ci'])
  assert.deepEqual(await choose(angular, { vitest: '^4.0.0' }), ['test'])
})

test('knows which script repairs what another one finds', async () => {
  const scripts = {
    lint: 'next lint',
    'lint:fix': 'eslint src --fix',
    prettier: 'prettier --check .',
    'prettier:fix': 'prettier --write .',
    stylelint: 'stylelint --fix .',
    test: 'jest',
  }
  const chosen = await chooseScripts([createPackage(scripts)], [], manager, '/no/such/folder')
  assert.deepEqual(
    chosen.map(({ name, fixer }) => [name, fixer?.join(' ')]),
    [
      ['lint', 'npm run lint:fix'],
      ['prettier', 'npm run prettier:fix'],
      ['stylelint', undefined], // It repairs the code itself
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
