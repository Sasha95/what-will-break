import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { forgetVersions, updatePackageJson, updateSettings, writeNewVersions } from '../src/trial/new-versions.mjs'
import { createDependency, createFolder } from './helpers.mjs'

const versions = new Map([
  ['react', '19.1.0'],
  ['@types/react', '19.0.2'],
])

test('keeps the style of the versions in package.json, and everything else', () => {
  const ranges = {
    '^18.2.0': '^19.1.0',
    '~18.2.0': '~19.1.0',
    '18.2.0': '19.1.0',
    '18.x': '^19.1.0',
    '>=17': '^19.1.0',
  }
  for (const [before, after] of Object.entries(ranges)) {
    const text = `{\n    "name": "app",\n    "dependencies": {\n        "react": "${before}",\n        "vue": "^3.0.0"\n    }\n}\n`
    assert.equal(updatePackageJson(text, versions), text.replace(before, after))
  }
  for (const range of ['file:../react', 'npm:preact@^10.0.0', 'workspace:*', 'catalog:']) {
    const text = `{"dependencies":{"react":"${range}"}}`
    assert.equal(updatePackageJson(text, versions), text)
  }
})

test('changes a version everywhere where package.json names it', () => {
  const packageJson = {
    devDependencies: { '@types/react': '^18.0.0' },
    peerDependencies: { react: '>=17' },
    overrides: { '@types/react': '18.0.0', react: '$react', foo: { react: '17.0.0' } },
    resolutions: { '@types/react': '18.0.0' },
    pnpm: { overrides: { '@types/react': '18.0.0' } },
    workspaces: { packages: ['packages/*'], catalog: { react: '^18.0.0' }, catalogs: { old: { react: '^17.0.0' } } },
  }
  assert.deepEqual(JSON.parse(updatePackageJson(JSON.stringify(packageJson), versions)), {
    devDependencies: { '@types/react': '^19.0.2' },
    peerDependencies: { react: '>=17' }, // What the package supports is a decision of its authors
    overrides: { '@types/react': '19.0.2', react: '$react', foo: { react: '17.0.0' } },
    resolutions: { '@types/react': '19.0.2' },
    pnpm: { overrides: { '@types/react': '19.0.2' } },
    workspaces: { packages: ['packages/*'], catalog: { react: '^19.1.0' }, catalogs: { old: { react: '^19.1.0' } } },
  })
})

test('changes the catalogs and overrides of pnpm and Yarn, but no other lines', () => {
  const settings = `packages:
  - packages/*
catalog:
  # React and its types
  react: ^18.2.0 # the same everywhere
  '@types/react': "~18.0.0"
  react-dom: ^18.2.0
catalogs:
  old:
    react: 17.0.2
overrides:
  react: '>=18 <19'
onlyBuiltDependencies:
  react: true
`
  assert.equal(
    updateSettings(settings, versions),
    settings
      .replace('react: ^18.2.0 #', 'react: ^19.1.0 #')
      .replace('"~18.0.0"', '"~19.0.2"')
      .replace('17.0.2', '19.1.0')
      .replace("'>=18 <19'", "'^19.1.0'"),
  )
})

test("removes the old versions from npm's lock file", () => {
  const lock = {
    packages: {
      '': { dependencies: { react: '^18.0.0' } },
      'node_modules/@types/react': { version: '18.0.0' },
      'node_modules/@types/react/node_modules/csstype': {},
      'node_modules/react': {},
      'node_modules/react-dom': {},
      'node_modules/react-dom/node_modules/react': {},
      'packages/web/node_modules/react': {},
    },
    dependencies: { react: {}, 'react-dom': {} },
  }
  const { packages, dependencies } = JSON.parse(forgetVersions(JSON.stringify(lock), versions))
  assert.deepEqual(Object.keys(packages), ['', 'node_modules/react-dom', 'node_modules/react-dom/node_modules/react'])
  assert.deepEqual(Object.keys(dependencies), ['react-dom'])
})

const readIn = (folder, file) => readFile(join(folder, file), 'utf8')

test('writes the versions into all packages of a monorepo', async t => {
  const folder = await createFolder(t, {
    'package.json': { devDependencies: { react: '^18.0.0' } },
    'packages/web/package.json': { dependencies: { react: 'catalog:' } },
    'pnpm-workspace.yaml': 'catalog:\n  react: ^18.0.0\n',
  })
  await writeNewVersions(folder, ['', 'packages/web'], [createDependency('react', '18.0.0', '19.1.0')])
  assert.equal(await readIn(folder, 'package.json'), '{"devDependencies":{"react":"^19.1.0"}}')
  assert.equal(await readIn(folder, 'packages/web/package.json'), '{"dependencies":{"react":"catalog:"}}')
  assert.equal(await readIn(folder, 'pnpm-workspace.yaml'), 'catalog:\n  react: ^19.1.0\n')
})

test('writes the label of a pre-release, because the version does not exist without it', async t => {
  const folder = await createFolder(t, { 'package.json': { dependencies: { pkg: '^2.4.5' } } })
  await writeNewVersions(folder, [''], [createDependency('pkg', '2.4.5', '7.6.1', { version: '7.6.1-5' })])
  assert.equal(await readIn(folder, 'package.json'), '{"dependencies":{"pkg":"^7.6.1-5"}}')
})
