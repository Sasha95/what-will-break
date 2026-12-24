import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readTar } from '../src/changes/tar.mjs'
import { paddedToBlock, tarHeader } from './helpers.mjs'

/** The files in an archive that consists of these blocks, as "path: content" */
function filesIn(...blocks) {
  return [...readTar(Buffer.concat(blocks))].map(({ path, content }) => `${path}: ${content}`)
}

test('reads the files of an archive', () => {
  const longText = 'x'.repeat(1000) // More than one block
  assert.deepEqual(
    filesIn(
      tarHeader('package/index.js', 5),
      paddedToBlock('first'),
      tarHeader('package/empty.js', 0),
      tarHeader('package/long.js', 1000),
      paddedToBlock(longText),
      Buffer.alloc(1024),
    ),
    ['package/index.js: first', 'package/empty.js: ', `package/long.js: ${longText}`],
  )
})

test('leaves out folders and links', () => {
  assert.deepEqual(filesIn(tarHeader('package/lib', 0, '5'), tarHeader('package/link', 0, '2')), [])
})

test('knows the three ways to store a long path', () => {
  const longPath = `package/${'folder/'.repeat(20)}index.js`
  const inTwoFields = tarHeader('index.js', 1)
  inTwoFields.write('package/lib', 345)
  const extraEntry = `${longPath.length + 10} path=${longPath}\n`

  assert.deepEqual(
    filesIn(
      inTwoFields,
      paddedToBlock('1'),
      tarHeader('PaxHeader/index.js', extraEntry.length, 'x'),
      paddedToBlock(extraEntry),
      tarHeader('package/folder/index.js', 1),
      paddedToBlock('2'),
      tarHeader('././@LongLink', longPath.length + 1, 'L'),
      paddedToBlock(`${longPath}\0`),
      tarHeader('package/folder/index.js', 1),
      paddedToBlock('3'),
    ),
    ['package/lib/index.js: 1', `${longPath}: 2`, `${longPath}: 3`],
  )
})

test('stops at the end of an incomplete archive', () => {
  assert.deepEqual(filesIn(tarHeader('package/index.js', 5000), paddedToBlock('cut')).length, 1)
  assert.deepEqual(filesIn(Buffer.from('not an archive')), [])
})

test('goes on after a damaged size', () => {
  const damaged = ['-0000001000', 'no number', ''].map(size => {
    const header = tarHeader('package/damaged.js', 0)
    header.fill(0, 124, 136).write(size, 124)
    return header
  })
  assert.deepEqual(filesIn(...damaged, tarHeader('package/index.js', 4), paddedToBlock('last')), [
    'package/damaged.js: ',
    'package/damaged.js: ',
    'package/damaged.js: ',
    'package/index.js: last',
  ])
})
