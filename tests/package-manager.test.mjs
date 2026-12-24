import assert from 'node:assert/strict'
import { chmod } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { findPackageManager, installPackages } from '../src/trial/package-manager.mjs'
import { createFolder, setVariable } from './helpers.mjs'

test('finds the package manager by its lock file', async t => {
  const cases = {
    'package-lock.json': ['{}', 'npm install --no-audit --no-fund'],
    'pnpm-lock.yaml': ['', 'pnpm install --no-frozen-lockfile --config.strictDepBuilds=false'],
    'bun.lock': ['{}', 'bun install'],
    'yarn.lock': ['# yarn lockfile v1\n', 'yarn install --non-interactive'],
  }
  for (const [file, [text, command]] of Object.entries(cases)) {
    const folder = await createFolder(t, { 'package.json': '{}', [file]: text })
    const manager = await findPackageManager(folder, folder)
    assert.equal(manager.install.join(' '), command)
    assert.equal(manager.folder, folder)
  }
  const newYarn = await createFolder(t, { 'yarn.lock': '__metadata:\n  version: 8\n' })
  assert.equal((await findPackageManager(newYarn, newYarn)).install.join(' '), 'yarn install --no-immutable')
})

test('believes package.json more than a lock file', async t => {
  const files = { 'package.json': { packageManager: 'pnpm@9.1.0+sha256.abc' }, 'package-lock.json': '{}' }
  const folder = await createFolder(t, files)
  assert.equal((await findPackageManager(folder, folder)).install[0], 'pnpm')

  const oldYarn = await createFolder(t, { 'package.json': { packageManager: 'yarn@1.22.22' } })
  assert.equal((await findPackageManager(oldYarn, oldYarn)).install.at(-1), '--non-interactive')
})

test('looks above the project folder, and takes npm when nothing tells', async t => {
  const top = await createFolder(t, { 'pnpm-lock.yaml': '', 'packages/web/package.json': '{}' })
  const inMonorepo = await findPackageManager(join(top, 'packages/web'), top)
  assert.deepEqual([inMonorepo.install[0], inMonorepo.folder], ['pnpm', top])

  const alone = await createFolder(t, { 'web/package.json': '{}' })
  const unknown = await findPackageManager(join(alone, 'web'), alone)
  assert.deepEqual([unknown.install[0], unknown.folder], ['npm', join(alone, 'web')])
})

test('installs without a look at peer dependencies when npm refuses them', async t => {
  const project = await createFolder(t, { 'package.json': '{}' })
  const programs = await createFolder(t, {
    npm: '#!/bin/sh\n[ "$4" = --legacy-peer-deps ] || { echo "npm error code ERESOLVE"; exit 1; }\necho installed',
  })
  await chmod(join(programs, 'npm'), 0o755)
  setVariable(t, 'PATH', programs + delimiter + process.env.PATH)

  const result = await installPackages(await findPackageManager(project, project))
  assert.deepEqual([result.hasPassed, result.ignoredPeers, result.output], [true, true, 'installed'])
})
