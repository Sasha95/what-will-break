import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentFiles } from '../src/project/project-files.mjs'
import { readPackages } from '../src/project/project.mjs'
import { createFolder } from './helpers.mjs'

/** Reads the packages of a new project */
async function read(t, files) {
  return readPackages(currentFiles(await createFolder(t, files)))
}

/** The folders of the packages that belong to a monorepo with these patterns */
async function workspacesFor(t, patterns, folders) {
  const packageJsons = Object.fromEntries(folders.map(folder => [`${folder}/package.json`, {}]))
  const packages = await read(t, { 'package.json': { workspaces: patterns }, ...packageJsons })
  return packages.slice(1).map(({ folder }) => folder)
}

test('reads all three kinds of dependencies', async t => {
  const packageJson = {
    name: 'app',
    scripts: { test: 'jest' },
    dependencies: { react: '^18.2.0' },
    devDependencies: { vite: '^5.0.0' },
    optionalDependencies: { fsevents: '^2.0.0' },
    peerDependencies: { vue: '^3.0.0' },
  }
  assert.deepEqual(await read(t, { 'package.json': packageJson }), [
    {
      folder: '',
      name: 'app',
      scripts: { test: 'jest' },
      dependencies: { react: '^18.2.0', vite: '^5.0.0', fsevents: '^2.0.0' },
    },
  ])
})

test('says what is wrong with package.json', async t => {
  await assert.rejects(read(t, {}), { message: /^no package\.json here/ })
  await assert.rejects(read(t, { 'package.json': '{ "dependencies": ' }), {
    message: /^package\.json is not valid JSON/,
  })

  const monorepo = { 'package.json': { workspaces: ['apps/*'] }, 'apps/web/package.json': '{' }
  await assert.rejects(read(t, monorepo), { message: /^apps\/web\/package\.json is not valid JSON/ })
})

test('finds the packages of a monorepo', async t => {
  const folders = ['apps/web', 'apps/web/fixtures/old', 'packages/ui', 'packages/test/tool', 'website']
  assert.deepEqual(await workspacesFor(t, ['apps/*', './website/'], folders), ['apps/web', 'website'])
  assert.deepEqual(await workspacesFor(t, ['packages/**', '!**/test/**'], folders), ['packages/ui'])
  assert.deepEqual(await workspacesFor(t, { packages: ['{apps,packages}/*'] }, folders), ['apps/web', 'packages/ui'])
  assert.deepEqual(await workspacesFor(t, ['app?/w*'], folders), ['apps/web'])
  assert.deepEqual(await workspacesFor(t, [], folders), [])
})

test('reads the settings of pnpm, with the versions that all packages share', async t => {
  const packages = await read(t, {
    'package.json': { devDependencies: { typescript: 'catalog:' } },
    'pnpm-workspace.yaml': `
packages:
  - 'apps/*'
catalog:
  typescript: ^5.4.0
  react: ^18.3.0
catalogs:
  legacy:
    react: ^17.0.2
`,
    'apps/new/package.json': { dependencies: { react: 'catalog:', vue: 'catalog:' } },
    'apps/old/package.json': { dependencies: { react: 'catalog:legacy' } },
  })
  assert.deepEqual(
    packages.map(({ folder, dependencies }) => [folder, dependencies]),
    [
      ['', { typescript: '^5.4.0' }],
      ['apps/new', { react: '^18.3.0', vue: 'catalog:' }],
      ['apps/old', { react: '^17.0.2' }],
    ],
  )
})

test('knows where Yarn and Bun keep shared versions', async t => {
  const dependencies = { react: 'catalog:', vite: 'catalog:default' }
  const [yarn] = await read(t, {
    'package.json': { dependencies },
    '.yarnrc.yml': 'catalog:\n  react: ^18.0.0\n  vite: ^5.0.0',
  })
  assert.deepEqual(yarn.dependencies, { react: '^18.0.0', vite: '^5.0.0' })

  const [bun] = await read(t, {
    'package.json': {
      dependencies,
      workspaces: { packages: [], catalog: { react: '^18.1.0' } },
      catalog: { vite: '^6.0.0' },
    },
  })
  assert.deepEqual(bun.dependencies, { react: '^18.1.0', vite: '^6.0.0' })
})
