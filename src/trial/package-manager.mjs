// npm, pnpm, Yarn or Bun: which one does the project use, and how does it install packages and run scripts?

import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runCommand } from './commands.mjs'

/**
 * @typedef {object} PackageManager
 * @property {string[]} install  installs what package.json asks for, and updates the lock file
 * @property {string[]} runScript  comes before the name of a script
 * @property {string[]} runProgram  comes before a program that a package brings, like tsc
 */

/** @type {Record<string, PackageManager>} */
const MANAGERS = {
  npm: {
    install: ['npm', 'install', '--no-audit', '--no-fund'],
    runScript: ['npm', 'run'],
    runProgram: ['npx', '--no-install'],
  },
  pnpm: {
    // Since version 11 it fails when nobody has decided yet whether a package may run its install script. Now it warns.
    install: ['pnpm', 'install', '--no-frozen-lockfile', '--config.strictDepBuilds=false'],
    runScript: ['pnpm', 'run'],
    runProgram: ['pnpm', 'exec'],
  },
  yarn1: {
    install: ['yarn', 'install', '--non-interactive'],
    runScript: ['yarn', 'run'],
    runProgram: ['yarn', 'run'],
  },
  yarn: {
    install: ['yarn', 'install', '--no-immutable'],
    runScript: ['yarn', 'run'],
    runProgram: ['yarn', 'run'],
  },
  bun: {
    install: ['bun', 'install'],
    runScript: ['bun', 'run'],
    runProgram: ['bun', 'run'],
  },
}

const LOCK_FILES = {
  'pnpm-lock.yaml': 'pnpm',
  'yarn.lock': 'yarn',
  'bun.lock': 'bun',
  'bun.lockb': 'bun',
  'package-lock.json': 'npm',
  'npm-shrinkwrap.json': 'npm',
}

const MAX_INSTALL_SECONDS = 15 * 60

/**
 * Finds the package manager of a project, and the folder where it installs. That is the project folder or, inside a
 * monorepo, a folder above it.
 * @param {string} projectFolder
 * @param {string} topFolder  where the search ends
 * @returns {Promise<PackageManager & { folder: string }>}
 */
export async function findPackageManager(projectFolder, topFolder) {
  let folder = projectFolder
  while (true) {
    const name = await managerIn(folder)
    if (name) return { ...MANAGERS[name], folder }
    if (folder === topFolder) return { ...MANAGERS.npm, folder: projectFolder }
    folder = dirname(folder)
  }
}

/**
 * The name of the package manager that a folder belongs to, null when nothing in it tells.
 * @param {string} folder
 */
async function managerIn(folder) {
  const read = file => readFile(join(folder, file), 'utf8').catch(() => null)

  const { packageManager } = JSON.parse((await read('package.json')) ?? '{}') // "pnpm@9.1.0"
  const [, name, major] = packageManager?.match(/^(\w+)@(\d+)/) ?? []
  if (name in MANAGERS) return name === 'yarn' && major === '1' ? 'yarn1' : name

  for (const [file, manager] of Object.entries(LOCK_FILES)) {
    const text = await read(file)
    if (text !== null) return text.includes('# yarn lockfile v1') ? 'yarn1' : manager
  }
  return null
}

/**
 * Installs the versions that package.json asks for.
 * @param {PackageManager & { folder: string }} manager
 * @returns {Promise<import('./commands.mjs').CommandResult & { ignoredPeers: boolean }>} ignoredPeers: whether it
 *   only worked without looking at peer dependencies
 */
export async function installPackages(manager) {
  const result = await runCommand(manager.install, manager.folder, MAX_INSTALL_SECONDS)
  // npm refuses versions that do not fit together. The other package managers only print a warning.
  const ignoresPeers = !result.hasPassed && result.output.includes('ERESOLVE')
  if (!ignoresPeers) return { ...result, ignoredPeers: false }

  const secondTry = await runCommand([...manager.install, '--legacy-peer-deps'], manager.folder, MAX_INSTALL_SECONDS)
  return { ...secondTry, ignoredPeers: true }
}
