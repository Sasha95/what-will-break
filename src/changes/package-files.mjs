// What npm installs for a package. It shows what changed even when nobody wrote it down.
//
// Claude gets the differences between the package.json files as text. When a release has no notes, it also gets both
// versions, unpacked in a temporary folder, to compare them. Nothing from a package is ever run.

import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { mapWithLimit } from '../tools/concurrency.mjs'
import { fetchBytes } from '../tools/http.mjs'
import { fetchManifest } from '../tools/npm.mjs'
import { createTemporaryFolder } from '../tools/temporary-folder.mjs'
import { lowestAllowedVersion } from '../upgrades/version-ranges.mjs'
import { formatVersion, isBreakingUpgrade } from '../upgrades/versions.mjs'
import { readTar } from './tar.mjs'

/** @typedef {import('../upgrades/dependencies.mjs').Dependency} Dependency */
/** @typedef {import('../upgrades/dependencies.mjs').Manifest} Manifest */

// The parts of package.json that decide how a package can be loaded and where it works
const IMPORTANT_FIELDS = ['type', 'main', 'exports', 'types', 'bin', 'engines', 'peerDependencies']
const MAX_FIELD_LENGTH = 1_500
const LOOKUPS_AT_ONCE = 8

/**
 * What changed in the package.json files, as a text for Claude. '' when nothing important did.
 * @param {Dependency[]} packages
 * @returns {Promise<string>}
 */
export async function describeManifestChanges(packages) {
  const texts = await mapWithLimit(packages, LOOKUPS_AT_ONCE, async ({ name, current, target, manifest }) => {
    const before = await fetchManifest(name, current).catch(() => null) // The check is possible without it
    const changes = before ? listManifestChanges(before, manifest) : []
    if (changes.length === 0) return ''
    return [`${name} ${formatVersion(current)} → ${formatVersion(target)}`, ...changes].join('\n')
  })
  return texts.filter(text => text !== '').join('\n\n')
}

/**
 * @param {Manifest} before
 * @param {Manifest} after
 * @returns {string[]} for example '- type: (none) → "module"'
 */
function listManifestChanges(before, after) {
  const show = value => {
    const text = JSON.stringify(value) ?? '{}'
    return text === '{}' ? '(none)' : text.slice(0, MAX_FIELD_LENGTH)
  }
  const fields = IMPORTANT_FIELDS.filter(field => show(before[field]) !== show(after[field])).map(
    field => `- ${field}: ${show(before[field])} → ${show(after[field])}`,
  )
  // Other dependencies are the package's own business, but a new major version of one can shine through
  const dependencies = Object.entries(after.dependencies ?? {}).flatMap(([name, range]) => {
    const oldRange = before.dependencies?.[name] ?? ''
    const [oldVersion, newVersion] = [lowestAllowedVersion(oldRange), lowestAllowedVersion(range)]
    const isBreaking = oldVersion && newVersion && isBreakingUpgrade(oldVersion, newVersion)
    return isBreaking ? [`- depends on ${name}: ${oldRange} → ${range}`] : []
  })
  return [...fields, ...dependencies]
}

/**
 * Both versions of some packages in a temporary folder.
 * @typedef {object} UnpackedPackages
 * @property {string} root  the temporary folder
 * @property {{ name: string, current: string, target: string }[]} folders  where the two versions of a package are
 * @property {() => Promise<void>} remove  deletes the temporary folder
 */

const MAX_PACKAGE_SIZE = 150_000_000 // bytes, unpacked

/**
 * Downloads and unpacks packages in the version that the project has, and in the one that it gets.
 * @param {Dependency[]} packages
 * @returns {Promise<UnpackedPackages>}
 */
export async function unpackBothVersions(packages) {
  const { path: root, remove } = await createTemporaryFolder()
  const unpackInto = async (folderName, manifest) => {
    const folder = join(root, folderName)
    await unpack(await downloadPackage(manifest), folder)
    return folder
  }
  try {
    const folders = await Promise.all(
      packages.map(async ({ name, current, manifest }, index) => ({
        name,
        current: await unpackInto(join(`${index + 1}`, 'current'), await fetchManifest(name, current)),
        target: await unpackInto(join(`${index + 1}`, 'target'), manifest),
      })),
    )
    return { root, folders, remove }
  } catch (error) {
    await remove()
    throw error
  }
}

/**
 * @param {Manifest | null} manifest
 * @returns {Promise<Buffer>} a tar archive
 */
async function downloadPackage(manifest) {
  const compressed = manifest?.dist ? await fetchBytes(manifest.dist.tarball) : null
  if (!compressed) throw new Error('npm does not have the files of both versions')
  try {
    return gunzipSync(compressed, { maxOutputLength: MAX_PACKAGE_SIZE })
  } catch {
    throw new Error('the files of the package are damaged or too large')
  }
}

const READABLE_FILE = /\.([cm]?[jt]sx?|json|md|css|scss|less|vue|svelte|astro)$/i

/**
 * Writes the files of a package into a folder. The archive comes from a stranger: files that lead out of the folder,
 * hidden files, and all that are no text stay out.
 * @param {Buffer} archive
 * @param {string} folder
 */
async function unpack(archive, folder) {
  await mkdir(folder, { recursive: true })
  for (const { path, content } of readTar(archive)) {
    const [, ...parts] = path.split('/') // Everything is in one folder, which is usually called "package"
    const isSafe = parts.length > 0 && parts.every(part => part !== '' && !part.startsWith('.') && !part.includes('\\'))
    if (!isSafe || !READABLE_FILE.test(path)) continue

    const file = join(folder, ...parts)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, content)
  }
}
