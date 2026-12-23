/**
 * Like Promise.all(items.map(run)), but works on at most `limit` items at the same time.
 * @template Item, Result
 * @param {Item[]} items
 * @param {number} limit
 * @param {(item: Item) => Promise<Result>} run
 * @returns {Promise<Result[]>} results in the order of the items
 */
export async function mapWithLimit(items, limit, run) {
  const results = new Array(items.length)
  let next = 0

  // Each worker takes the next free item until none are left
  async function worker() {
    while (next < items.length) {
      const index = next++
      results[index] = await run(items[index])
    }
  }

  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
