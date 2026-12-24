// A folder for files that are needed for a short time only. It is gone when the program ends, whatever the reason is.

import { rmSync } from 'node:fs'
import { mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onExit } from './on-exit.mjs'

/**
 * @typedef {object} TemporaryFolder
 * @property {string} path
 * @property {() => Promise<void>} remove
 */

// Programs that were just stopped may write a last file while the folder is being deleted
const REMOVE_ALL = { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }

/** @returns {Promise<TemporaryFolder>} */
export async function createTemporaryFolder() {
  const path = await realpath(await mkdtemp(join(tmpdir(), 'what-will-break-')))
  const cancel = onExit(() => rmSync(path, REMOVE_ALL))
  return {
    path,
    remove: async () => {
      cancel()
      await rm(path, REMOVE_ALL)
    },
  }
}
