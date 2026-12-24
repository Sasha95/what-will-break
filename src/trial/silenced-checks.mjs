// Has Claude switched off a check instead of repairing the code? It is told not to, but people should see it if it did.

import { isCode } from '../project/source-files.mjs'
import { diffOf, listChangedFiles } from './project-copy.mjs'

const TEST_FILE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.\w+$/
const SILENCER =
  /\b(eslint|stylelint|oxlint)-disable[\w-]*|biome-ignore|@ts-(ignore|expect-error|nocheck)|\bas any\b|\b(it|test|describe)\.(skip|todo|failing)\b|\bx(it|test|describe)\(/

/**
 * Finds deleted tests, and new lines that switch off a check of a linter, of the compiler or of a test.
 * @param {import('./project-copy.mjs').ProjectCopy} copy
 * @returns {Promise<string[]>} "src/api.test.js was deleted", "src/api.js: // eslint-disable-next-line no-undef"
 */
export async function findSilencedChecks(copy) {
  const found = []
  for (const file of (await listChangedFiles(copy)).filter(isCode)) {
    const diff = await diffOf(copy, file)
    if (/^deleted file mode/m.test(diff)) {
      if (TEST_FILE.test(file)) found.push(`${file} was deleted`)
      continue
    }
    const linesWith = sign => [...diff.matchAll(new RegExp(`^\\${sign}(.*)$`, 'gm'))].map(([, line]) => line.trim())
    const removed = linesWith('-').map(kindOfSilencer)
    for (const line of linesWith('+')) {
      const kind = kindOfSilencer(line)
      if (kind === null) continue
      const old = removed.indexOf(kind) // The line has only moved, or a rule in it has got a new name
      if (old === -1) found.push(`${file}: ${line}`)
      else removed.splice(old, 1)
    }
  }
  return found
}

/**
 * What a line switches off, and for how many rules: "eslint-disable-next-line 1". null when it switches off nothing.
 * @param {string} line
 */
function kindOfSilencer(line) {
  const [silencer] = line.match(SILENCER) ?? []
  return silencer ? `${silencer} ${line.split(',').length}` : null
}
