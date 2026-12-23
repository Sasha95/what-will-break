// Downloads from npm, GitHub and jsDelivr, with errors that make sense to the person who reads them.

const TIMEOUT_SECONDS = 20

/**
 * Downloads a text. Null when the address does not exist (HTTP 404).
 * Throws when the server cannot be reached or answers with any other error.
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<string | null>}
 */
export async function fetchText(url, headers) {
  const { host } = new URL(url)
  let response
  let body
  try {
    response = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000) })
    body = await response.text()
  } catch (error) {
    const tookTooLong = error.name === 'TimeoutError'
    throw new Error(tookTooLong ? `${host} did not answer in ${TIMEOUT_SECONDS} seconds` : `could not reach ${host}`)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${host} answered HTTP ${response.status}`)
  return body
}

/**
 * Like fetchText, for JSON.
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<any>}
 */
export async function fetchJson(url, headers) {
  const body = await fetchText(url, headers)
  if (body === null) return null
  try {
    return JSON.parse(body)
  } catch {
    throw new Error(`${new URL(url).host} sent an answer that is not JSON`)
  }
}
