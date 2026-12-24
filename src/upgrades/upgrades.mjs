// Which upgrades can break code, and which packages have to be upgraded together?

import { compareVersions, isBreakingUpgrade } from './versions.mjs'

/** @typedef {import('./dependencies.mjs').Dependency} Dependency */
/** @typedef {import('./versions.mjs').Version} Version */

/**
 * A breaking upgrade to check. Packages that are released together, like react and react-dom, form one upgrade, and so
 * do a package and its types, like react and @types/react.
 * @typedef {object} Upgrade
 * @property {Dependency[]} packages  the first one is the one that release notes are about
 * @property {Version} from  the oldest current version of the packages
 * @property {Version} to  the version that the first package gets
 * @property {string | null} repository
 */

/**
 * Picks the dependencies that get a breaking upgrade. The ones that belong together become one upgrade, so they share
 * the release notes.
 * @param {Dependency[]} dependencies
 * @returns {Upgrade[]}
 */
export function findBreakingUpgrades(dependencies) {
  /** @type {Upgrade[]} */
  const upgrades = []
  const isTypesPackage = ({ name }) => typedPackageOf(name) !== null
  const typesLast = [...dependencies.filter(d => !isTypesPackage(d)), ...dependencies.filter(isTypesPackage)]
  for (const dependency of typesLast) {
    const { current, target, repository } = dependency
    if (!isBreakingUpgrade(current, target)) continue

    const sameUpgrade = upgrades.find(
      upgrade => isReleasedWith(upgrade, dependency) || hasTypesPackage(upgrade, dependency),
    )
    if (sameUpgrade) {
      sameUpgrade.packages.push(dependency)
      if (compareVersions(current, sameUpgrade.from) < 0) sameUpgrade.from = current
    } else {
      upgrades.push({ packages: [dependency], from: current, to: target, repository })
    }
  }
  return upgrades
}

/**
 * Picks the dependencies that get a new version which should not break anything, as its number says.
 * @param {Dependency[]} dependencies
 */
export function findSmallUpgrades(dependencies) {
  return dependencies.filter(
    ({ current, target }) => compareVersions(current, target) !== 0 && !isBreakingUpgrade(current, target),
  )
}

/** Whether a package comes from the same repository, with the same version */
function isReleasedWith(upgrade, { target, repository }) {
  return repository !== null && upgrade.repository === repository && compareVersions(upgrade.to, target) === 0
}

/** Whether a package has the types for the upgrade: @types/react 19 for react 19. Such packages have no notes. */
function hasTypesPackage(upgrade, { name, target }) {
  return upgrade.to[0] === target[0] && upgrade.packages.some(dependency => dependency.name === typedPackageOf(name))
}

/**
 * The package that a types package is about: "@types/react" → "react", "@types/babel__core" → "@babel/core".
 * Null for all other packages.
 * @param {string} name
 */
export function typedPackageOf(name) {
  const [, typed] = name.match(/^@types\/(.+)$/) ?? []
  if (!typed) return null
  return typed.includes('__') ? `@${typed.replace('__', '/')}` : typed
}
