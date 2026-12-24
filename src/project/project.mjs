// The package.json files of the project. A monorepo has one in its root folder and one for each of its packages.

import { readYaml } from './yaml.mjs'

/** @typedef {import('./project-files.mjs').ProjectFiles} ProjectFiles */
/** @typedef {import('./yaml.mjs').YamlMap} YamlMap */

/**
 * A package of the project: one package.json.
 * @typedef {object} ProjectPackage
 * @property {string} folder  relative to the project folder, '' for the project folder itself
 * @property {string | undefined} name
 * @property {Record<string, string>} dependencies  all three kinds of them, with their version ranges
 * @property {Record<string, string>} scripts
 */

/**
 * Reads the package.json in the project folder, and the ones of its workspaces.
 * @param {ProjectFiles} files
 * @returns {Promise<ProjectPackage[]>} the one in the project folder comes first
 */
export async function readPackages(files) {
  const root = await readPackageJson(files, '')
  if (!root) throw new Error('no package.json here: run what-will-break in your project folder')

  const pnpmSettings = readYaml((await files.read('pnpm-workspace.yaml')) ?? '')
  const yarnSettings = readYaml((await files.read('.yarnrc.yml')) ?? '')
  const catalogs = joinCatalogs([pnpmSettings, yarnSettings, root, root.workspaces])

  const packages = [toPackage('', root, catalogs)]
  const patterns = [pnpmSettings.packages ?? root.workspaces?.packages ?? root.workspaces ?? []].flat()
  for (const folder of await findWorkspaces(files, patterns)) {
    packages.push(toPackage(folder, await readPackageJson(files, folder), catalogs))
  }
  return packages
}

/**
 * @param {ProjectFiles} files
 * @param {string} folder
 * @returns {Promise<any>} null when there is none
 */
async function readPackageJson(files, folder) {
  const path = folder === '' ? 'package.json' : `${folder}/package.json`
  const text = await files.read(path)
  if (text === null) return null
  try {
    return JSON.parse(text)
  } catch (error) {
    throw new Error(`${path} is not valid JSON: ${error.message}`)
  }
}

function toPackage(folder, packageJson, catalogs) {
  const { name, scripts = {}, optionalDependencies, devDependencies, dependencies } = packageJson
  const ranges = { ...optionalDependencies, ...devDependencies, ...dependencies }
  const withCatalogs = Object.entries(ranges).map(([name, range]) => [name, findInCatalog(catalogs, name, range)])
  return { folder, name, dependencies: Object.fromEntries(withCatalogs), scripts }
}

// ---- Workspaces: the folders of the other packages ----

/**
 * The folders with a package.json that fit the patterns: "packages/*", "apps/**", "!apps/old".
 * @param {ProjectFiles} files
 * @param {string[]} patterns
 * @returns {Promise<string[]>}
 */
async function findWorkspaces(files, patterns) {
  if (patterns.length === 0) return []

  const included = patterns.filter(pattern => !pattern.startsWith('!')).map(toRegExp)
  const excluded = patterns.filter(pattern => pattern.startsWith('!')).map(pattern => toRegExp(pattern.slice(1)))
  const isWorkspace = folder =>
    included.some(pattern => pattern.test(folder)) && !excluded.some(pattern => pattern.test(folder))

  const paths = await files.list()
  const folders = paths.filter(path => path.endsWith('/package.json')).map(path => path.replace(/\/package\.json$/, ''))
  return folders.filter(isWorkspace).sort()
}

const IN_REGEXP = {
  '/**': '(/.*)?',
  '**/': '(.*/)?',
  '**': '.*',
  '*': '[^/]*',
  '?': '[^/]',
  '{': '(',
  '}': ')',
  ',': '|',
}

/**
 * "packages/*" → /^packages\/[^/]*$/, "apps/**" → /^apps(\/.*)?$/, "{apps,packages}/*" → /^(apps|packages)\/[^/]*$/
 * @param {string} pattern
 */
function toRegExp(pattern) {
  const source = pattern
    .replace(/^\.\/|\/$/g, '')
    .replace(/\/\*\*|\*\*\/|\*\*|[*?{},]|[.+^$()|[\]\\]/g, part => IN_REGEXP[part] ?? `\\${part}`)
  return new RegExp(`^${source}$`)
}

// ---- Catalogs: version ranges that the packages of a monorepo share ----

/**
 * The catalogs by their names. The usual one, which is just called "catalog", has the name ''.
 * @typedef {Record<string, Record<string, string>>} Catalogs
 */

/**
 * pnpm and Yarn keep the catalogs in their settings, Bun keeps them in package.json.
 * @param {any[]} sources
 * @returns {Catalogs}
 */
function joinCatalogs(sources) {
  const named = Object.assign({}, ...sources.map(source => source?.catalogs))
  const usual = Object.assign({}, named.default, ...sources.map(source => source?.catalog))
  return { ...named, '': usual, default: usual }
}

/**
 * The range that a package.json means with "catalog:" or "catalog:react17". Other ranges stay as they are.
 * @param {Catalogs} catalogs
 * @param {string} name
 * @param {string} range
 */
function findInCatalog(catalogs, name, range) {
  const [, catalog] = range.match(/^catalog:(.*)$/) ?? []
  return catalogs[catalog]?.[name] ?? range
}
