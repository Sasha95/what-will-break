// Reads files of a project that the user may not know well. A link in it can lead to any place, for example to the
// user's private keys. What such a link leads to must not get into a question for Claude, or into the report.

import { readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, sep } from 'node:path'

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
