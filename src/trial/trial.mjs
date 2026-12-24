// Step 4: tries the upgrade in a copy of the project. The new versions are installed there, Claude changes the code,
// and the scripts of the project run before and after.

import { join } from 'node:path'
import { findPackageManager } from '../project/package-manager.mjs'
import { count } from '../report/report.mjs'
import { printProgress, printScript } from '../report/terminal.mjs'
import { installedVersion } from '../upgrades/dependencies.mjs'
import { findConflicts, neededNodeVersion } from '../upgrades/requirements.mjs'
import { compareVersions, formatVersion, parseVersion } from '../upgrades/versions.mjs'
import { chooseScripts } from './choose-scripts.mjs'
import { cutMiddle } from './commands.mjs'
import { writeNewVersions } from './new-versions.mjs'
import { installPackages } from './install.mjs'
import * as projectCopy from './project-copy.mjs'
import { repair } from './repair.mjs'
import { runScripts } from './scripts.mjs'
import { findSilencedChecks } from './silenced-checks.mjs'

/** @typedef {import('../check/check.mjs').Result} Result */
/** @typedef {import('../check/check.mjs').TogetherResult} TogetherResult */
/** @typedef {import('../options.mjs').Options} Options */
/** @typedef {import('../project/package-manager.mjs').PackageManager} PackageManager */
/** @typedef {import('../project/project.mjs').ProjectPackage} ProjectPackage */
/** @typedef {import('../tools/claude.mjs').ClaudeCode} ClaudeCode */
/** @typedef {import('../tools/claude.mjs').Remark} Remark */
/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./repair.mjs').RepairResult} RepairResult */
/** @typedef {import('./scripts.mjs').ScriptResult} ScriptResult */

/**
 * A copy of the project that is ready for the upgrade.
 * @typedef {object} Trial
 * @property {import('./project-copy.mjs').ProjectCopy} copy
 * @property {PackageManager & { folder: string }} manager
 * @property {ProjectPackage[]} packages
 * @property {Dependency[]} upgraded  the dependencies that get a new version
 * @property {ScriptResult[]} before  how the scripts ended before the upgrade
 * @property {boolean} ignoresPeers  whether npm needs --legacy-peer-deps even before the upgrade
 * @property {boolean} keepsResult  whether the result becomes a new branch of the project
 */

/**
 * What came out of a trial.
 * @typedef {RepairResult & ChangedProject} TrialResult
 *
 * @typedef {object} ChangedProject
 * @property {string[]} silencedChecks  where Claude has switched off a check instead of repairing the code
 * @property {string[]} changedFiles
 * @property {string[]} changedByScripts  the ones of them that the scripts of the project have changed themselves
 * @property {string | null} branch  the new branch with the result, null when it is not kept
 */

const BRANCH_NAME = 'upgrade-dependencies'
const ABOUT_PEERS =
  'npm installs the new versions only with --legacy-peer-deps, because some packages do not accept others.'
const MAX_OUTPUT_IN_ERROR = 3_000 // characters

/**
 * Copies the project, and runs its scripts there before anything is upgraded. Later that shows which problems are new.
 * @param {string} projectDir
 * @param {ProjectPackage[]} packages
 * @param {Dependency[]} dependencies  all of the project, with the versions that they should get
 * @param {Options} options
 * @returns {Promise<Trial>}
 */
export async function prepareTrial(projectDir, packages, dependencies, { requests, scripts: names, keepsResult }) {
  if (process.platform === 'win32') throw new Error('--try and --fix work on Windows only inside of WSL')
  refuseCatalogsAbove(packages)
  if (requests.size > 0) await refuseConflicts(dependencies)
  warnAboutNode(dependencies)

  printProgress('Copying the project…')
  const copy = await projectCopy.copyProject(projectDir, !keepsResult)
  try {
    const manager = await findPackageManager(copy.folder)
    const scripts = await chooseScripts(packages, names, manager, copy.folder)
    printProgress('Installing its packages in the copy…')
    const { ignoredPeers } = await install(manager, 'the project cannot be installed as it is now')
    await warnAboutLockFile(copy)

    printProgress('Running its scripts before the upgrade…')
    const before = await runScripts(scripts, copy.folder, printScript)
    if (!before.some(({ hasPassed }) => hasPassed) && !keepsResult) throw new Error(explainMissingScripts(before))
    await projectCopy.ignoreNewFiles(copy)
    await projectCopy.undoAllChanges(copy)

    const upgraded = dependencies.filter(({ current, target }) => compareVersions(current, target) !== 0)
    const usable = before.filter(({ wasStopped }) => !wasStopped)
    return { copy, manager, packages, upgraded, before: usable, ignoresPeers: ignoredPeers, keepsResult }
  } catch (error) {
    await copy.remove()
    throw error
  }
}

/**
 * "catalog:" means that the version is in the settings of a monorepo. Only a run in the top folder can change it there.
 * @param {ProjectPackage[]} packages
 */
function refuseCatalogsAbove(packages) {
  const ranges = packages.flatMap(({ dependencies }) => Object.values(dependencies))
  if (!ranges.some(range => range.startsWith('catalog:'))) return
  throw new Error('some versions here are "catalog:", so run --try and --fix in the top folder of the monorepo')
}

/**
 * When the user names the packages to upgrade, the others stay as they are, and may not work with the new versions.
 * @param {Dependency[]} dependencies
 */
async function refuseConflicts(dependencies) {
  const needs = (await findConflicts(dependencies)).flatMap(conflict => conflict.needs)
  if (needs.length === 0) return
  const reasons = needs.map(({ by, dependency, range }) => `${by.name} needs ${dependency.name} ${range}`)
  throw new Error(`these versions do not fit together: ${reasons.join('; ')}. Name all packages that belong together.`)
}

/** @param {Dependency[]} dependencies */
function warnAboutNode(dependencies) {
  const needed = neededNodeVersion(dependencies)
  if (!needed || compareVersions(parseVersion(process.version), needed.version) >= 0) return
  printProgress(
    `Careful: the new versions need Node ${formatVersion(needed.version)}, and this is ${process.versions.node}. Scripts can fail just because of that.`,
  )
}

/**
 * Tells when the new branch will have more changes in the lock file than the upgrade needs.
 * @param {import('./project-copy.mjs').ProjectCopy} copy  right after the packages were installed
 */
async function warnAboutLockFile(copy) {
  const changed = await projectCopy.listChangedFiles({ ...copy, folder: copy.topFolder })
  if (changed.length === 0) return
  printProgress(
    `Careful: installing changes ${changed.join(', ')} even without the upgrade. Another version of the package manager may have written it.`,
  )
}

/** @param {ScriptResult[]} before */
function explainMissingScripts(before) {
  const names = before.map(({ script }) => script.name).join(', ')
  const reason = names
    ? `these fail already without the upgrade: ${names}`
    : 'package.json has none for tests or checks'
  return `--try needs a script that passes now, but ${reason}. You can name others with --scripts.`
}

/**
 * Upgrades the copy, and lets Claude change its code until the scripts pass again.
 * @param {Trial} trial
 * @param {Result[]} results  what the check has found
 * @param {TogetherResult} together
 * @param {ClaudeCode} claude
 * @returns {Promise<TrialResult>}
 */
export async function runTrial(trial, results, together, claude) {
  const { copy, manager, packages, upgraded, ignoresPeers, keepsResult } = trial
  const answers = [...results, together].flatMap(({ answer }) => answer ?? [])
  const missing = together.missingPeers.map(({ by, name, range }) => ({
    package: by.name,
    text: `${by.name} needs ${name} ${range}, which is not in package.json.`,
  }))
  const known = {
    places: answers.flatMap(({ places }) => places),
    remarks: [...missing, ...answers.flatMap(({ remarks }) => remarks)],
  }
  /** @type {TrialResult} */
  const result = {
    after: [],
    places: [],
    remarks: [],
    setBack: [],
    silencedChecks: [],
    changedFiles: [],
    changedByScripts: [],
    branch: null,
    problem: null,
  }

  const upgradedCount = count(upgraded.length, 'package')
  printProgress(`Upgrading ${upgradedCount} in the copy…`)
  await writeNewVersions(
    copy.folder,
    packages.map(({ folder }) => folder),
    upgraded,
  )
  let installed
  try {
    installed = await install(manager, 'the new versions cannot be installed')
  } catch (error) {
    return { ...result, problem: error.message }
  }
  await projectCopy.acceptChanges(copy)
  await projectCopy.commitChanges(copy, `Upgrade ${upgradedCount}`)
  const oldVersions = await findOldVersions(copy.folder, upgraded)

  Object.assign(result, await repair(trial, known, claude))
  if (installed.ignoredPeers && !ignoresPeers) result.remarks.unshift({ package: '', text: ABOUT_PEERS })
  result.remarks.unshift(...oldVersions)
  await projectCopy.commitChanges(
    copy,
    'Adapt the code to the new versions\n\nMade by what-will-break with Claude Code.',
  )
  result.silencedChecks = await findSilencedChecks(copy)
  result.changedFiles = await projectCopy.listChangedFiles(copy)
  result.changedByScripts = result.changedFiles.filter(file => copy.changedByScripts.has(file))
  if (keepsResult) result.branch = await projectCopy.createBranch(copy, BRANCH_NAME)
  return result
}

/**
 * Something in the project can keep a package at its old version, although package.json has the new one: an override of
 * an unusual kind, for example. Then the scripts say nothing about the new version, and the user has to know that.
 * @param {string} folder
 * @param {Dependency[]} upgraded
 * @returns {Promise<Remark[]>}
 */
async function findOldVersions(folder, upgraded) {
  const remarks = await Promise.all(
    upgraded.map(async ({ name, usedIn, target }) => {
      const versions = await Promise.all(usedIn.map(user => installedVersion(name, join(folder, user))))
      const old = versions.find(version => version !== null && compareVersions(version, target) < 0)
      if (!old) return []
      const consequence = `so nothing has tested ${formatVersion(target)}. Look for overrides.`
      return { package: name, text: `${name} was still installed as ${formatVersion(old)}, ${consequence}` }
    }),
  )
  return remarks.flat()
}

/**
 * @param {PackageManager & { folder: string }} manager
 * @param {string} explanation  for the case that it fails
 */
async function install(manager, explanation) {
  const result = await installPackages(manager)
  if (!result.hasPassed) throw new Error(`${explanation}: ${cutMiddle(result.output, MAX_OUTPUT_IN_ERROR)}`)
  return result
}
