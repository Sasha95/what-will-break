import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allows, lowestAllowedVersion, lowestVersionForAll } from '../src/upgrades/version-ranges.mjs'
import { formatVersion } from '../src/upgrades/versions.mjs'
import { v } from './helpers.mjs'

test('knows which versions a range allows', () => {
  // range: [versions inside, versions outside]
  const examples = {
    '^1.2.3': [['1.2.3', '1.9.0'], ['1.2.2', '2.0.0']],
    '^0.2.3': [['0.2.3', '0.2.9'], ['0.3.0']],
    '^0.0.3': [['0.0.3'], ['0.0.4']],
    '~1.2.3': [['1.2.9'], ['1.3.0']],
    '~1': [['1.9.9'], ['2.0.0']],
    '1.x': [['1.0.0', '1.9.9'], ['0.9.9', '2.0.0']],
    '1.2': [['1.2.7'], ['1.3.0']],
    '1.2.3': [['1.2.3'], ['1.2.4']],
    '>1.2': [['1.3.0'], ['1.2.9']],
    '<=2.1': [['2.1.9'], ['2.2.0']],
    '>=4.8.4 <6.1.0': [['4.8.4', '6.0.3'], ['4.8.3', '6.1.0', '7.0.0']],
    '1.2.3 - 2.3': [['1.2.3', '2.3.9'], ['1.2.2', '2.4.0']],
    '^8.57.0 || ^9.0.0': [['8.57.1', '9.4.0'], ['8.56.0', '10.0.0']],
    '^19.0.0-rc.1': [['19.0.0'], ['20.0.0']],
    '*': [['0.0.1', '99.0.0'], []],
  }
  for (const [range, [inside, outside]] of Object.entries(examples)) {
    for (const version of inside) assert.equal(allows(range, v(version)), true, `${version} is in ${range}`)
    for (const version of outside) assert.equal(allows(range, v(version)), false, `${version} is not in ${range}`)
  }
})

test('never complains about a range that it cannot read', () => {
  for (const range of ['latest', 'workspace:*', 'npm:other@^1.0.0']) {
    assert.equal(allows(range, v('1.0.0')), true, range)
  }
})

test('finds the lowest version for several ranges', () => {
  const lowest = ranges => formatVersion(lowestVersionForAll(ranges) ?? [])
  assert.equal(lowest(['>=18', '^20.19.0 || >=22.12.0', '>=20']), '20.19.0')
  assert.equal(lowest(['>=22.22.1', '^20.19.0 || ^22.13.0 || >=24']), '22.22.1')
  assert.equal(lowest(['^20.0.0', '^22.0.0']), '')
  assert.equal(lowest([]), '')
})

test('reads the lowest version that a range allows', () => {
  const lowestVersions = {
    '^18.2.0': '18.2.0',
    '18.x': '18.0.0',
    '~1.2': '1.2.0',
    v1: '1.0.0',
    '1.2.3-beta.1': '1.2.3',
    '1.2.3 - 2.3.4': '1.2.3',
    '>=16 <19': '16.0.0',
    '<19 >=16': '16.0.0',
    '^19.0.0 || ^18.1.0': '18.1.0',
  }
  for (const [range, lowest] of Object.entries(lowestVersions)) {
    assert.equal(formatVersion(lowestAllowedVersion(range) ?? []), lowest, range)
  }
})

test('does not guess a version when the range has no lower bound', () => {
  for (const range of ['latest', 'next-14', '*', '', '<19', 'workspace:^1.0.0']) {
    assert.equal(lowestAllowedVersion(range), null, range)
  }
})
