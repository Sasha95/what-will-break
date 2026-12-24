import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findBreakingUpgrades, findSmallUpgrades, typedPackageOf } from '../src/upgrades/upgrades.mjs'
import { createDependency } from './helpers.mjs'

test('joins packages that are released together into one upgrade', () => {
  const react = createDependency('react', '18.2.0', '19.1.0')
  const reactDom = createDependency('react-dom', '17.0.2', '19.1.0')
  const plugin = createDependency('eslint-plugin-react-hooks', '4.6.0', '7.0.0')
  const homeMade = { ...createDependency('home-made', '1.0.0', '2.0.0'), repository: null }
  const alsoHomeMade = { ...createDependency('also-home-made', '1.0.0', '2.0.0'), repository: null }
  const upToDate = createDependency('vite', '7.0.0', '7.2.0')

  const upgrades = findBreakingUpgrades([react, plugin, homeMade, reactDom, alsoHomeMade, upToDate])
  assert.deepEqual(
    upgrades.map(({ packages, from }) => ({ packages, from })),
    [
      { packages: [react, reactDom], from: [17, 0, 2] },
      { packages: [plugin], from: [4, 6, 0] },
      { packages: [homeMade], from: [1, 0, 0] },
      { packages: [alsoHomeMade], from: [1, 0, 0] },
    ],
  )
})

test('adds the types of a package to its upgrade', () => {
  const types = createDependency('@types/react', '18.2.0', '19.3.0')
  const react = createDependency('react', '18.2.0', '19.1.0')
  const typesOfOldVersion = createDependency('@types/babel__core', '6.0.0', '7.0.0')
  const babel = createDependency('@babel/core', '6.0.0', '8.0.0')

  const upgrades = findBreakingUpgrades([types, react, typesOfOldVersion, babel])
  assert.deepEqual(
    upgrades.map(({ packages, to }) => ({ packages, to })),
    [
      { packages: [react, types], to: [19, 1, 0] },
      { packages: [babel], to: [8, 0, 0] },
      { packages: [typesOfOldVersion], to: [7, 0, 0] },
    ],
  )
})

test('knows which upgrades should not break anything', () => {
  const breaking = createDependency('react', '18.2.0', '19.1.0')
  const small = createDependency('vite', '7.0.0', '7.2.0')
  const upToDate = createDependency('eslint', '10.0.0', '10.0.0')
  assert.deepEqual(findSmallUpgrades([breaking, small, upToDate]), [small])
})

test('knows which package a types package is about', () => {
  assert.equal(typedPackageOf('@types/react'), 'react')
  assert.equal(typedPackageOf('@types/babel__core'), '@babel/core')
  assert.equal(typedPackageOf('react'), null)
})
