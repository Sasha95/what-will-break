import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { test } from 'node:test'
import { findImportLines, readSourceFiles } from '../src/source-code.mjs'
import { createFolder } from './helpers.mjs'

/** The paths of the code files that were found, in alphabetical order */
async function codeFilesIn(folder) {
  const files = await readSourceFiles(folder)
  return files.map(file => file.path).sort()
}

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

test('takes a package name literally', () => {
  const lines = ["import 'socket.io'", "import 'socketXio'"]
  assert.deepEqual(findImportLines([{ path: 'a.js', lines }], ['socket.io']), ["a.js:1: import 'socket.io'"])
})

test('reads the code files of a folder, without packages, build output and hidden folders', async t => {
  const folder = await createFolder(t, {
    'src/App.tsx': 'line 1\nline 2',
    'vite.config.mjs': '',
    'src/Page.vue': '',
    'README.md': '',
    'node_modules/react/index.js': '',
    'packages/web/dist/bundle.js': '',
    '.cache/old.js': '',
  })
  assert.deepEqual(await codeFilesIn(folder), ['src/App.tsx', 'src/Page.vue', 'vite.config.mjs'])

  const app = (await readSourceFiles(folder)).find(file => file.path === 'src/App.tsx')
  assert.deepEqual(app?.lines, ['line 1', 'line 2'])
})

test('leaves out what git ignores', async t => {
  const folder = await createFolder(t, {
    '.gitignore': 'generated/',
    'src/new.js': '',
    'generated/client.js': '',
    'dist/bundle.js': '',
  })
  execFileSync('git', ['init', '--quiet'], { cwd: folder })
  assert.deepEqual(await codeFilesIn(folder), ['src/new.js'])
})
