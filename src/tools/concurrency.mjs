// Does several things at the same time, but not too many.

/**
 * Makes a gate that lets at most `limit` tasks run at the same time. The others wait for their turn.
 * @param {number} limit
 * @returns {<Result>(task: () => Promise<Result>) => Promise<Result>}
 */
export function createGate(limit) {
  /** @type {(() => void)[]} */
  const waiting = []
  let running = 0
  return async task => {
    if (running < limit) running++
    else await new Promise(resolve => waiting.push(() => resolve(null))) // The task that ends hands over its place
    try {
      return await task()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else running--
    }
  }
}

/**
 * Like Promise.all(items.map(run)), but works on at most `limit` items at the same time.
 * @template Item, Result
 * @param {Item[]} items
 * @param {number} limit
 * @param {(item: Item) => Promise<Result>} run
 * @returns {Promise<Result[]>} results in the order of the items
 */
export function mapWithLimit(items, limit, run) {
  const gate = createGate(limit)
  return Promise.all(items.map(item => gate(() => run(item))))
}
