import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  breakingReleases,
  formatVersion,
  isBreakingUpgrade,
  lowestAllowedVersion,
  parseVersion,
} from '../src/versions.mjs'
import { v } from './helpers.mjs'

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

test('finds the releases of an upgrade that may break code', () => {
  const find = (from, to, published) => breakingReleases(published.map(v), v(from), v(to)).map(formatVersion)

  const react = ['19.1.0', '19.0.0', '18.3.1', '18.0.0', '17.0.2', '16.0.0', '20.0.0']
  assert.deepEqual(find('17.0.2', '19.1.0', react), ['18.0.0', '19.0.0'])

  const beforeOne = ['0.3.1', '0.4.0', '0.4.1', '0.5.0', '1.0.0', '1.1.0']
  assert.deepEqual(find('0.3.1', '1.1.0', beforeOne), ['0.4.0', '0.5.0', '1.0.0'])
})

test('knows that x.0.0 is not always the first release, and that numbers can be left out', () => {
  const published = ['4.9.5', '5.0.2', '5.0.3', '5.1.3', '7.0.1', '7.1.0'].map(v)
  assert.deepEqual(breakingReleases(published, v('4.9.5'), v('7.1.0')).map(formatVersion), ['5.0.2', '7.0.1'])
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
