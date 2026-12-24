// Installs the packages of the copy.

import { runCommand } from './commands.mjs'

/** @typedef {import('../project/package-manager.mjs').PackageManager} PackageManager */

const MAX_SECONDS = 15 * 60

/**
 * Installs the versions that package.json asks for.
 * @param {PackageManager & { folder: string }} manager
 * @returns {Promise<import('./commands.mjs').CommandResult & { ignoredPeers: boolean }>} ignoredPeers: whether it
 *   only worked without looking at peer dependencies
 */
export async function installPackages(manager) {
  const result = await runCommand(manager.install, manager.folder, MAX_SECONDS)
  // npm refuses versions that do not fit together. The other package managers only print a warning.
  const ignoresPeers = !result.hasPassed && result.output.includes('ERESOLVE')
  if (!ignoresPeers) return { ...result, ignoredPeers: false }

  const secondTry = await runCommand([...manager.install, '--legacy-peer-deps'], manager.folder, MAX_SECONDS)
  return { ...secondTry, ignoredPeers: true }
}
