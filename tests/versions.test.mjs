import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  formatVersion,
  isBreakingUpgrade,
  lowestAllowedVersion,
  majorReleasesBetween,
  parseVersion,
  releaseType,
} from '../src/versions.mjs'

/** Shorter to write than an array: v('1.2.3') */
const v = text => parseVersion(text) ?? []

test('finds the first version in a text', () => {
  assert.deepEqual(parseVersion('v18.2.0 (June 14, 2022)'), [18, 2, 0])
  assert.deepEqual(parseVersion('19.0.0-rc.1'), [19, 0, 0])
  assert.equal(parseVersion('Unreleased'), null)
  assert.equal(parseVersion(undefined), null)
})

test('a new major version is a breaking upgrade', () => {
  assert.equal(isBreakingUpgrade(v('18.3.1'), v('19.0.0')), true)
  assert.equal(isBreakingUpgrade(v('18.2.0'), v('18.3.1')), false)
  assert.equal(isBreakingUpgrade(v('19.1.0'), v('18.3.1')), false)
})

test('before 1.0 a new minor version is a breaking upgrade, before 0.1 every new version is', () => {
  assert.equal(isBreakingUpgrade(v('0.3.1'), v('0.4.0')), true)
  assert.equal(isBreakingUpgrade(v('0.3.1'), v('1.0.0')), true)
  assert.equal(isBreakingUpgrade(v('0.3.1'), v('0.3.9')), false)
  assert.equal(isBreakingUpgrade(v('0.0.3'), v('0.0.4')), true)
})

test('lists the major releases of an upgrade', () => {
  const list = (from, to) => majorReleasesBetween(v(from), v(to)).map(formatVersion)
  assert.deepEqual(list('17.0.2', '19.1.0'), ['18.0.0', '19.0.0'])
  assert.deepEqual(list('0.3.1', '0.5.2'), ['0.4.0', '0.5.0'])
  assert.deepEqual(list('0.3.1', '2.0.0'), ['1.0.0', '2.0.0'])
})

test('tells major, minor and patch releases apart', () => {
  assert.equal(releaseType(v('19.0.0')), 'major')
  assert.equal(releaseType(v('0.4.0')), 'major')
  assert.equal(releaseType(v('19.1.0')), 'minor')
  assert.equal(releaseType(v('19.1.2')), 'patch')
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
