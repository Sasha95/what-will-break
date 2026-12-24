import assert from 'node:assert/strict'
import { test } from 'node:test'
import { currentFiles } from '../src/project/project-files.mjs'
import { describeFiles, findImportLines, readSourceFiles } from '../src/project/source-files.mjs'
import { createFolder } from './helpers.mjs'

test('finds every way to import a package', () => {
  const lines = [
    "import React from 'react'",
    'import { Link } from "react-router"',
    "const { createRoot } = require('react-dom/client')",
    '  const react = await import(`react`)',
    "export * from 'react-dom'",
    'const reactive = true',
  ]
  assert.deepEqual(findImportLines([{ path: 'src/app.js', lines }], ['react', 'react-dom']), [
    "src/app.js:1: import React from 'react'",
    "src/app.js:3: const { createRoot } = require('react-dom/client')",
    'src/app.js:4: const react = await import(`react`)',
    "src/app.js:5: export * from 'react-dom'",
  ])
})

test('takes a package name literally, and looks only in code', () => {
  const lines = ["import 'socket.io'", "import 'socketXio'"]
  const files = [
    { path: 'a.js', lines },
    { path: 'package.json', lines: ['"socket.io": "^4.0.0"'] },
  ]
  assert.deepEqual(findImportLines(files, ['socket.io']), ["a.js:1: import 'socket.io'"])
})

test('reads code and settings, but nothing generated and nothing that may hold a secret', async t => {
  const folder = await createFolder(t, {
    'src/App.tsx': 'line 1\nline 2',
    'src/Page.vue': '',
    'src/styles.css': '',
    'src/lib.min.js': '',
    'vite.config.mjs': '',
    'package.json': '',
    'package-lock.json': '',
    'pnpm-lock.yaml': '',
    Dockerfile: '',
    'README.md': '',
    'logo.svg': '',
  })
  const files = await readSourceFiles({
    ...currentFiles(folder),
    // Hidden files are only listed in a git repository
    list: async () => [...(await currentFiles(folder).list()), '.eslintrc', '.envrc', '.npmrc', '.husky/pre-commit'],
    read: async path => (path === 'src/App.tsx' ? 'line 1\nline 2' : ''),
  })
  assert.deepEqual(files.map(({ path }) => path).sort(), [
    '.eslintrc',
    '.husky/pre-commit',
    'Dockerfile',
    'package.json',
    'src/App.tsx',
    'src/Page.vue',
    'src/styles.css',
    'vite.config.mjs',
  ])
  assert.deepEqual(files.find(({ path }) => path === 'src/App.tsx')?.lines, ['line 1', 'line 2'])
})

test('shows the files to Claude with line numbers', () => {
  const files = [
    { path: 'package.json', lines: ['{', '}'] },
    { path: 'src/app.js', lines: ["import 'react'"] },
  ]
  assert.deepEqual(describeFiles(files, ['react']), {
    text: `<file path="package.json">
1\t{
2\t}
</file>
<file path="src/app.js">
1\timport 'react'
</file>`,
    leftOut: [],
  })
})

test('takes settings first and then the files that import a package when there is too much', () => {
  const fileWith = (path, firstLine) => ({ path, lines: [firstLine, 'x'.repeat(25_000)] })
  const files = [
    ...['a', 'b', 'c', 'd', 'e', 'f'].map(name => fileWith(`src/${name}.js`, '')),
    fileWith('src/uses-react.js', "import 'react'"),
    { path: 'too-long.js', lines: ["import 'react'", 'x'.repeat(40_000)] },
    { path: 'vite.config.js', lines: [''] },
  ]
  const { text, leftOut } = describeFiles(files, ['react'])
  assert.deepEqual(leftOut, ['src/e.js', 'src/f.js', 'too-long.js'])
  assert.match(text, /<file path="src\/uses-react\.js">/)
  assert.match(text, /<file path="vite\.config\.js">/)
})
