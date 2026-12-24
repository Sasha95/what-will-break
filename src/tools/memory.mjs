// Remembers Claude's answers for a day. When the check runs again on the same code, only new questions cost something.
// So --fix does not pay again for the check that the user has just read, and a check that was interrupted goes on where
// it stopped.
//
// Every answer is a file in the user's cache folder. Its name is the fingerprint of the question.

import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const ONE_DAY = 24 * 60 * 60 * 1000 // milliseconds

/**
 * A short text that stands for many long ones. Whatever is different in them, the fingerprint is different too.
 * @param {string[]} texts
 */
export function fingerprint(texts) {
  const hash = createHash('sha256')
  for (const text of texts) hash.update(`${text.length}:${text}`)
  return hash.digest('hex')
}

/**
 * @param {string} question  the fingerprint of everything that the answer depends on
 * @returns {Promise<any>} null when there is no answer from the last 24 hours
 */
export async function findAnswer(question) {
  const file = fileFor(question)
  try {
    return (await isTooOld(file)) ? null : JSON.parse(await readFile(file, 'utf8'))
  } catch {
    return null
  }
}

/**
 * @param {string} question
 * @param {any} answer
 */
export async function keepAnswer(question, answer) {
  try {
    await mkdir(cacheFolder(), { recursive: true, mode: 0o700 }) // Nobody else needs to know what is wrong in the code
    await writeFile(fileFor(question), JSON.stringify(answer))
  } catch {
    // Without a cache folder, the next run has to ask again
  }
}

export async function forgetOldAnswers() {
  const names = await readdir(cacheFolder()).catch(() => [])
  for (const file of names.map(name => join(cacheFolder(), name))) {
    const canGo = await isTooOld(file).catch(() => false) // Another run may just have deleted it
    if (canGo) await rm(file, { force: true })
  }
}

/** @param {string} question */
function fileFor(question) {
  return join(cacheFolder(), `${question}.json`)
}

function cacheFolder() {
  return join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'what-will-break')
}

/** @param {string} file */
async function isTooOld(file) {
  return Date.now() - (await stat(file)).mtimeMs > ONE_DAY
}
