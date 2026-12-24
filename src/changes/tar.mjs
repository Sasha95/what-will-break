// Reads tar archives, the format in which npm stores packages.
//
// An archive is a row of blocks: a header with the path and the size of a file, then its content, then the next header.

const BLOCK_SIZE = 512

/**
 * The files in an archive. Folders, links and everything else are left out.
 * @param {Buffer} archive
 * @returns {Generator<{ path: string, content: Buffer }>}
 */
export function* readTar(archive) {
  let longPath = null // of the next file, when it does not fit into the header
  let position = 0
  while (position + BLOCK_SIZE <= archive.length) {
    const header = archive.subarray(position, position + BLOCK_SIZE)
    const size = readSize(header)
    const content = archive.subarray(position + BLOCK_SIZE, position + BLOCK_SIZE + size)
    position += BLOCK_SIZE + Math.ceil(size / BLOCK_SIZE) * BLOCK_SIZE

    const type = readField(header, 156, 1)
    if (type === 'x') {
      longPath = content.toString().match(/^\d+ path=(.*)$/m)?.[1] ?? null
    } else if (type === 'L') {
      longPath = readField(content, 0, size)
    } else {
      const path = longPath ?? readPath(header)
      const isFile = type === '0' || type === ''
      if (isFile && path !== '') yield { path, content }
      longPath = null
    }
  }
}

/** The size of a file is an octal number. In a damaged header it can be anything: then the file counts as empty. */
function readSize(header) {
  const size = parseInt(readField(header, 124, 12), 8)
  return size > 0 ? size : 0
}

/** The path in a header. The standard format has a second field for the folders in front of it. */
function readPath(header) {
  const isStandardFormat = readField(header, 257, 6) === 'ustar'
  const folders = isStandardFormat ? readField(header, 345, 155) : ''
  const name = readField(header, 0, 100)
  return folders ? `${folders}/${name}` : name
}

/** A text in a header ends at the first zero byte, or fills its whole field */
function readField(header, start, length) {
  const field = header.subarray(start, start + length)
  const end = field.indexOf(0)
  return field.toString('utf8', 0, end === -1 ? field.length : end)
}
