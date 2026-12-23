// Reads a web page as plain text, for the migration guides that are not in a repository.
//
// The address comes from release notes, which are written by strangers. So only ordinary public pages are opened, and
// nothing about the project is sent along.

const TIMEOUT_SECONDS = 20
const MAX_REDIRECTS = 5
const MAX_PAGE_LENGTH = 3_000_000 // characters

/**
 * The text of a page, or null when it cannot be read.
 * @param {string} address
 * @returns {Promise<string | null>}
 */
export async function readWebPage(address) {
  try {
    const page = await download(address, MAX_REDIRECTS)
    if (page === null || page.length > MAX_PAGE_LENGTH) return null
    const isHtml = /<html[\s>]/i.test(page.slice(0, 2000))
    return isHtml ? htmlToText(page) : page
  } catch {
    return null // Not worth stopping for: the report names the page, so the user can open it
  }
}

async function download(address, redirectsLeft) {
  if (!isPublicPage(address)) return null
  const response = await fetch(address, {
    headers: { Accept: 'text/markdown, text/html;q=0.9' }, // Many documentation sites can answer in Markdown
    redirect: 'manual', // so that every address is checked, not just the first one
    signal: AbortSignal.timeout(TIMEOUT_SECONDS * 1000),
  })
  const target = response.headers.get('location')
  if (target && redirectsLeft > 0) return download(new URL(target, address).href, redirectsLeft - 1)
  return response.ok ? response.text() : null
}

/** Whether it is a page on the internet, and not a server in the user's own network like "localhost" or "10.0.0.1" */
function isPublicPage(address) {
  const { protocol, hostname, port } = new URL(address)
  return protocol === 'https:' && port === '' && /^([\w-]+\.)+[a-z]{2,}$/i.test(hostname)
}

/**
 * The content of a page without its menus and scripts. Headings and lists get their Markdown marks back.
 * @param {string} html
 */
export function htmlToText(html) {
  const text = mainPart(html)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|nav|footer|aside|svg|button|noscript|template)\b[\s\S]*?<\/\1>/gi, '')
    .replace(/<h([1-6])\b[^>]*>/gi, (_, level) => `\n\n${'#'.repeat(level)} `)
    .replace(/<li\b[^>]*>/gi, '\n- ')
    .replace(/<\/t[dh]>/gi, ' | ')
    .replace(/<(br|\/p|\/div|\/h[1-6]|\/li|\/tr|\/pre)\b[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '')
  return decodeEntities(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function mainPart(html) {
  const main = html.match(/<main\b[\s\S]*<\/main>/i) ?? html.match(/<article\b[\s\S]*<\/article>/i)
  return main?.[0] ?? html.replace(/<head\b[\s\S]*?<\/head>/i, '')
}

const NAMED_ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' }

/** "&lt;App&gt; &#8594; &#x2192;" → "<App> → →" */
function decodeEntities(text) {
  return text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|(\w+));/gi, (entity, hex, decimal, name) => {
    if (name) return NAMED_ENTITIES[name.toLowerCase()] ?? entity
    const code = hex ? parseInt(hex, 16) : Number(decimal)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })
}
