// Downloads from npm, GitHub and jsDelivr, with errors that make sense to the person who reads them.

const TIMEOUT_SECONDS = 20

/**
 * Downloads a text. Null when the address does not exist (HTTP 404).
 * Throws when the server cannot be reached or answers with any other error.
 * @param {string} url
 * @param {Record<string, string>} [headers]
 * @returns {Promise<string | null>}
 */
export function fetchText(url, headers) {
  return download(url, { headers }, response => response.text())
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

/**
 * Like fetchText, for a file that is not a text.
 * @param {string} url
 * @returns {Promise<Buffer | null>}
 */
export function fetchBytes(url) {
  return download(url, {}, async response => Buffer.from(await response.arrayBuffer()))
}

/**
 * When a file was put on a server, without downloading it. Null when the server does not say.
 * @param {string} url
 * @returns {Promise<Date | null>}
 */
export async function fetchDate(url) {
  const date = await download(url, { method: 'HEAD' }, async response => response.headers.get('last-modified'))
  return date ? new Date(date) : null
}

/**
 * @template Result
 * @param {string} url
 * @param {RequestInit} request
 * @param {(response: Response) => Promise<Result>} read
 * @returns {Promise<Result | null>}
 */
async function download(url, request, read) {
  const { host } = new URL(url)
  let response
  let result
  try {
    response = await fetch(url, { ...request, signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000) })
    result = await read(response)
  } catch (error) {
    const tookTooLong = error.name === 'TimeoutError'
    throw new Error(tookTooLong ? `${host} did not answer in ${TIMEOUT_SECONDS} seconds` : `could not reach ${host}`)
  }
  if (response.status === 404) return null
  if (!response.ok) throw new Error(`${host} answered HTTP ${response.status}`)
  return result
}
