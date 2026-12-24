// Gives packages an older version again. The authors of a package often allow versions of others that do not exist yet,
// like "typescript >=5". Then npm does not know that something does not fit, and only the scripts show it.

import { fetchManifestFor } from '../tools/npm.mjs'
import { compareVersions, parseVersion } from '../upgrades/versions.mjs'
import { cutMiddle } from './commands.mjs'
import { installPackages } from './install.mjs'
import { writeNewVersions } from './new-versions.mjs'

/** @typedef {import('../tools/claude.mjs').OlderVersion} OlderVersion */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/versions.mjs').Version} Version */
/** @typedef {import('./trial.mjs').Trial} Trial */

/**
 * A package that has got an older version than planned.
 * @typedef {object} SetBack
 * @property {Dependency} dependency  with the older version
 * @property {Version} latest
 * @property {string} reason
 */

const MAX_OUTPUT_IN_NOTE = 1_000 // characters

/**
 * Installs the older versions that Claude has asked for. When that fails, the newer ones come back.
 * @param {Trial} trial
 * @param {Dependency[]} installed  the upgraded packages, with the versions that they have in the copy now
 * @param {OlderVersion[]} wanted
 * @returns {Promise<{ setBack: SetBack[], notes: string[] }>} notes: what was not possible, in whole sentences
 */
export async function installOlderVersions(trial, installed, wanted) {
  const setBack = []
  const notes = []
  for (const { package: name, version, reason } of wanted) {
    const dependency = await findOlderVersion(installed, name, version)
    const planned = trial.upgraded.find(other => other.name === name)
    if (dependency) setBack.push({ dependency, latest: planned.target, reason })
    else notes.push(`${name} cannot get the version ${version} instead of the new one.`)
  }
  if (setBack.length === 0) return { setBack, notes }

  const { hasPassed, output } = await install(
    trial,
    setBack.map(({ dependency }) => dependency),
  )
  if (hasPassed) return { setBack, notes }
  await install(trial, installed)
  const names = setBack.map(({ dependency }) => dependency.name).join(', ')
  return {
    setBack: [],
    notes: [...notes, `The older versions of ${names} cannot be installed: ${cutMiddle(output, MAX_OUTPUT_IN_NOTE)}`],
  }
}

/**
 * @param {Dependency[]} installed
 * @param {string} name
 * @param {string} wanted  a version or a range
 * @returns {Promise<Dependency | null>} null when npm has no such version between the one of the project and the new one
 */
async function findOlderVersion(installed, name, wanted) {
  const dependency = installed.find(other => other.name === name)
  const manifest = dependency && (await fetchManifestFor(name, wanted).catch(() => null))
  const version = parseVersion(manifest?.version)
  if (!version || compareVersions(version, dependency.current) < 0) return null
  return compareVersions(version, dependency.target) < 0 ? { ...dependency, target: version, manifest } : null
}

/**
 * @param {Trial} trial
 * @param {Dependency[]} dependencies  with the versions that they should have
 */
async function install({ copy, manager, packages }, dependencies) {
  const folders = packages.map(({ folder }) => folder)
  await writeNewVersions(copy.folder, folders, dependencies)
  return installPackages(manager)
}
