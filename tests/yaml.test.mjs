import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readYaml } from '../src/project/yaml.mjs'

test('reads the settings of pnpm', () => {
  const settings = readYaml(`---
# Where the packages are
packages:
  - 'packages/*'
  - "apps/**" # with all folders inside
  - '!**/test/**'

catalog:
  react: ^18.3.1
  '@types/react': "^18.3.0"

catalogs:
    react17:
        react: ^17.0.2

saveExact: true
`)
  assert.deepEqual(settings, {
    packages: ['packages/*', 'apps/**', '!**/test/**'],
    catalog: { react: '^18.3.1', '@types/react': '^18.3.0' },
    catalogs: { react17: { react: '^17.0.2' } },
    saveExact: 'true',
  })
})

test('reads lists in other spellings', () => {
  assert.deepEqual(readYaml('packages:\n- apps/*\n- tools\nother: 1'), { packages: ['apps/*', 'tools'], other: '1' })
  assert.deepEqual(readYaml(`packages: ['apps/*', "tools"]`), { packages: ['apps/*', 'tools'] })
  assert.deepEqual(readYaml('packages: []'), { packages: [] })
})

test('leaves out what it does not know', () => {
  assert.deepEqual(readYaml(''), {})
  assert.deepEqual(readYaml('just a text\npackages:\nname: x'), { packages: '', name: 'x' })
})
