// Has Claude switched off a check instead of repairing the code? It is told not to, but people should see it when it did.

import { isCode } from '../project/source-files.mjs'
import { diffOf, listChangedFiles } from './project-copy.mjs'

const TEST_FILE = /(^|\/)(__tests__|tests?)\/|\.(test|spec)\.\w+$/
const SILENCER =
  /\b(eslint|stylelint|oxlint)-disable|biome-ignore|@ts-(ignore|expect-error|nocheck)|\bas any\b|\b(it|test|describe)\.(skip|todo|failing)\b|\bx(it|test|describe)\(/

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
    const removed = new Set(linesWith('-'))
    const added = linesWith('+').filter(line => !removed.has(line)) // The others have only moved
    found.push(...added.filter(line => SILENCER.test(line)).map(line => `${file}: ${line}`))
  }
  return found
}
