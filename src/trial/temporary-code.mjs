// Code that Claude adds only to see what happens in a script. It stays until the script has run.

import { rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { readTextInside } from '../tools/files.mjs'
import { listChangedFiles } from './project-copy.mjs'

// The comments around it
export const BEGIN = 'what-will-break: begin'
export const END = 'what-will-break: end'
const TEMPORARY_CODE = new RegExp(`^.*${BEGIN}.*\\n[^]*?^.*${END}.*(\\n|$)`, 'gm')

/** @param {import('./project-copy.mjs').ProjectCopy} copy */
export async function removeTemporaryCode(copy) {
  for (const file of await listChangedFiles(copy)) {
    const text = await readTextInside(copy.folder, file)
    if (!text?.includes(BEGIN)) continue
    const path = join(copy.folder, file)
    const rest = text.replace(TEMPORARY_CODE, '')
    if (rest.trim() === '') await rm(path)
    else await writeFile(path, rest)
  }
}
