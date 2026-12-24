// npm, pnpm, Yarn or Bun: which one does the project use, and how does it install packages and run scripts?

import { resolve } from 'node:path'
import { readTextInside } from '../tools/files.mjs'
import { git } from '../tools/git.mjs'

/**
 * @typedef {object} PackageManager
 * @property {string[]} install  installs what package.json asks for, and updates the lock file
 * @property {string[]} runScript  comes before the name of a script
 * @property {string[]} runProgram  comes before a program that a package brings, like tsc
 * @property {boolean} addsPeers  whether it installs what packages need as peers, even when package.json lacks it
 */

/** @type {Record<string, PackageManager>} */
const MANAGERS = {
  npm: {
    install: ['npm', 'install', '--no-audit', '--no-fund'],
    runScript: ['npm', 'run'],
    runProgram: ['npx', '--no-install'],
    addsPeers: true,
  },
  pnpm: {
    // Since version 11 it fails when nobody has decided yet whether a package may run its install script. Now it warns.
    install: ['pnpm', 'install', '--no-frozen-lockfile', '--config.strictDepBuilds=false'],
    runScript: ['pnpm', 'run'],
    runProgram: ['pnpm', 'exec'],
    addsPeers: true,
  },
  yarn1: {
    // Without the last option it refuses packages that want a newer Node version. The others only print a warning.
    install: ['yarn', 'install', '--non-interactive', '--ignore-engines'],
    runScript: ['yarn', 'run'],
    runProgram: ['yarn', 'run'],
    addsPeers: false,
  },
  yarn: {
    install: ['yarn', 'install', '--no-immutable'],
    runScript: ['yarn', 'run'],
    runProgram: ['yarn', 'run'],
    addsPeers: false,
  },
  bun: {
    install: ['bun', 'install'],
    runScript: ['bun', 'run'],
    runProgram: ['bun', 'run'],
    addsPeers: true,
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

/**
 * Finds the package manager of a project, and the folder where it installs. That is the project folder or, inside a
 * monorepo, a folder above it.
 * @param {string} projectFolder
 * @returns {Promise<PackageManager & { folder: string }>}
 */
export async function findPackageManager(projectFolder) {
  // "../../" leads to the top folder of the repository. In the top folder itself it is empty.
  const wayToTop = await git(projectFolder, 'rev-parse', '--show-cdup').catch(() => '')
  const levels = wayToTop.split('../').length - 1
  for (let level = 0; level <= levels; level++) {
    const folder = resolve(projectFolder, '../'.repeat(level))
    const name = await managerIn(folder)
    if (name) return { ...MANAGERS[name], folder }
  }
  return { ...MANAGERS.npm, folder: projectFolder }
}

/**
 * The name of the package manager that a folder belongs to, null when nothing in it tells.
 * @param {string} folder
 */
async function managerIn(folder) {
  const packageJson = (await readTextInside(folder, 'package.json')) ?? ''
  const [, name, major] = packageJson.match(/"packageManager":\s*"(\w+)@(\d+)/) ?? [] // "pnpm@9.1.0"
  if (name in MANAGERS) return name === 'yarn' && major === '1' ? 'yarn1' : name

  for (const [file, manager] of Object.entries(LOCK_FILES)) {
    const text = await readTextInside(folder, file)
    if (text !== null) return text.includes('# yarn lockfile v1') ? 'yarn1' : manager
  }
  return null
}
