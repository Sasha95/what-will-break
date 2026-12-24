// What has to be done when the program ends, whatever the reason is, also after Ctrl+C: other programs are stopped, and
// temporary folders are deleted.

/** @type {Set<() => void>} */
const tasks = new Set()

// What was added last comes first, so a program is stopped before the folder where it runs is deleted
process.on('exit', () => [...tasks].reverse().forEach(task => task()))

/**
 * @param {() => void} task
 * @returns {() => void} cancels the task, for the case that it was done earlier
 */
export function onExit(task) {
  tasks.add(task)
  return () => tasks.delete(task)
}
