// Reads the simple kind of YAML that package managers use for their settings: maps, lists and plain values.
//
// This is not a complete YAML parser. What it does not know, like texts over several lines, it leaves out.

/** @typedef {string | string[] | YamlMap} YamlValue */
/** @typedef {{ [key: string]: YamlValue }} YamlMap */

/**
 * @typedef {object} Line
 * @property {number} indent  the number of spaces in front of the text
 * @property {string} text  without comment
 */

// "react: ^18.2.0", "'@types/react': ^18.2.0", "catalog:"
const ENTRY = /^("[^"]*"|'[^']*'|[^\s'"-][^:]*?)\s*:(?:\s+(.*))?$/
const COMMENT = /(^|\s)#.*$/

/**
 * @param {string} text
 * @returns {YamlMap}
 */
export function readYaml(text) {
  const lines = text.split('\n').map(line => ({
    indent: line.search(/\S|$/),
    text: line.replace(COMMENT, '').trim(),
  }))
  return readMap(lines.filter(line => line.text !== '' && line.text !== '---'))
}

/**
 * @param {Line[]} lines
 * @returns {YamlMap}
 */
function readMap(lines) {
  /** @type {YamlMap} */
  const map = {}
  lines.forEach((line, index) => {
    const entry = line.indent === lines[0].indent && line.text.match(ENTRY)
    if (!entry) return
    const [, key, value] = entry
    map[withoutQuotes(key)] = value ? readInlineValue(value) : readBlock(linesBelow(lines, index))
  })
  return map
}

/**
 * The lines that belong to an entry: the ones with a larger indent. A list may also start right below its key.
 * @param {Line[]} lines
 * @param {number} index  where the entry is
 */
function linesBelow(lines, index) {
  const { indent } = lines[index]
  const below = lines.slice(index + 1)
  const end = below.findIndex(line => line.indent < indent || (line.indent === indent && !isListItem(line)))
  return end === -1 ? below : below.slice(0, end)
}

/** @param {Line[]} lines */
function readBlock(lines) {
  if (lines.length === 0) return ''
  if (!isListItem(lines[0])) return readMap(lines)
  return lines.filter(isListItem).map(line => withoutQuotes(line.text.slice(1).trim()))
}

/** @param {Line} line */
function isListItem(line) {
  return line.text.startsWith('- ')
}

/** @param {string} value  "^18.2.0", "'packages/*'" or "['apps/*', 'packages/*']" */
function readInlineValue(value) {
  const list = value.match(/^\[(.*)\]$/)
  if (!list) return withoutQuotes(value)
  return list[1]
    .split(',')
    .map(item => withoutQuotes(item.trim()))
    .filter(item => item !== '')
}

/** @param {string} text */
function withoutQuotes(text) {
  return text.replace(/^(['"])(.*)\1$/, '$2')
}
