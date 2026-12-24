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
    if (page === null) return null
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
  return response.ok ? readText(response) : null
}

/** The text of an answer, or null when it is far too long for a guide */
async function readText(response) {
  let text = ''
  for await (const part of response.body.pipeThrough(new TextDecoderStream())) {
    text += part
    if (text.length > MAX_PAGE_LENGTH) return null
  }
  return text
}

/** Whether it is a page on the internet, and not a server in the user's own network like "localhost" or "10.0.0.1" */
function isPublicPage(address) {
  const { protocol, hostname, port } = new URL(address)
  return protocol === 'https:' && port === '' && /^([\w-]+\.)+[a-z]{2,}$/i.test(hostname)
}

// The parts of a page that are not its content
const LEFT_OUT = new Set(['head', 'nav', 'footer', 'aside', 'svg', 'button', 'noscript', 'template'])

// A page is a row of comments, scripts, tags and texts. Every page is read in one go: a pattern that looks for the end
// of something again and again would need minutes for a large page that forgets to close its tags.
const COMMENT_OR_SCRIPT = '<!--[^]*?(?:-->|$)|<![^>]*(?:>|$)|<(?:script|style)\\b[^]*?(?:</(?:script|style)>|$)'
const TAG_OR_TEXT = '<(?<tag>/?[a-z][\\w-]*)[^>]*(?:>|$)|(?<text>[^<]+|<)'
const PAGE_PART = new RegExp(`${COMMENT_OR_SCRIPT}|${TAG_OR_TEXT}`, 'gi')

/**
 * The content of a page without its menus and scripts.
 * @param {string} html
 */
export function htmlToText(html) {
  let content = ''
  let leftOut = null // the tag of the part that is being left out
  for (const { groups } of mainPart(html).matchAll(PAGE_PART)) {
    const tag = groups.tag?.toLowerCase()
    if (leftOut) {
      if (tag === `/${leftOut}`) leftOut = null
    } else if (LEFT_OUT.has(tag)) {
      leftOut = tag
    } else {
      content += tag ? markFor(tag) : (groups.text ?? '')
    }
  }
  return tidy(decodeEntities(content))
}

/** Leaves out needless spaces and empty lines, and puts the text of a list item right behind its mark */
function tidy(text) {
  const lines = text.split('\n').map(line => line.trimEnd())
  return lines
    .join('\n')
    .replace(/^( *-)\n\s*/gm, '$1 ')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/** What stands for a tag in the text: headings, lists and tables get their Markdown marks back */
function markFor(tag) {
  const headingLevel = tag.match(/^h([1-6])$/)?.[1]
  if (headingLevel) return `\n\n${'#'.repeat(Number(headingLevel))} `
  if (tag === 'li') return '\n- '
  if (tag === '/td' || tag === '/th') return ' | '
  const isNewLine = /^(br|\/?(p|div|tr|pre)|\/(h[1-6]|li))$/.test(tag)
  return isNewLine ? '\n' : ''
}

/** What is in <main> or in <article>. A page without them is taken as a whole. */
function mainPart(html) {
  for (const tag of ['main', 'article']) {
    const start = html.search(new RegExp(`<${tag}[\\s>]`, 'i'))
    const end = html.lastIndexOf(`</${tag}>`)
    if (start !== -1) return html.slice(start, end > start ? end : undefined)
  }
  return html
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
