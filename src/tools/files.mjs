// Reads files of a project, and keeps secrets out of the questions for Claude and out of the report. The user may not
// know the project well: a link in it can lead to any place, for example to the user's private keys.

import { readFile, realpath } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

/** How the names of files begin that can hold passwords and tokens */
export const SECRET_FILES = ['.env', '.npmrc', '.yarnrc']

/** @param {string} path */
export function mayHoldSecrets(path) {
  return SECRET_FILES.some(beginning => basename(path).startsWith(beginning))
}

/**
 * The text of a file in a folder. Null when it does not exist, or when it is a link that leads out of the folder.
 * @param {string} folder
 * @param {string} path  relative to the folder
 * @returns {Promise<string | null>}
 */
export async function readTextInside(folder, path) {
  try {
    const file = await realpath(join(folder, path))
    const isInside = leadsInside(relative(await realpath(folder), file))
    return isInside ? await readFile(file, 'utf8') : null
  } catch {
    return null
  }
}

/** @param {string} way  from a folder to a file */
function leadsInside(way) {
  return way.split(sep)[0] !== '..' && !isAbsolute(way) // On Windows it is absolute when the drives are different
}
