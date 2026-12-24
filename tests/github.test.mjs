import assert from 'node:assert/strict'
import { test } from 'node:test'
import { githubRepository, listRepositoryFiles, repositoryFileAddress } from '../src/tools/github.mjs'
import { mockDownloads } from './helpers.mjs'

test('understands how npm packages name their GitHub repository', () => {
  assert.equal(githubRepository('git+https://github.com/react/react.git'), 'react/react')
  assert.equal(githubRepository('git@github.com:user/socket.io.git'), 'user/socket.io')
  assert.equal(githubRepository('https://github.com/user/repo/tree/main/packages/x'), 'user/repo')
  assert.equal(githubRepository('github:user/repo'), 'user/repo')
  assert.equal(githubRepository('user/repo'), 'user/repo')
  assert.equal(githubRepository({ url: 'https://github.com/user/repo' }), 'user/repo')
  assert.equal(githubRepository({ url: 'https://gitlab.com/user/repo' }), null)
  assert.equal(githubRepository(undefined), null)
})

test('lists the files of a repository, without its folders', async t => {
  mockDownloads(t, {
    'https://api.github.com/repos/owner/repo/git/trees/HEAD?recursive=1': {
      tree: [
        { type: 'tree', path: 'docs' },
        { type: 'blob', path: 'docs/migration.md' },
      ],
    },
  })
  assert.deepEqual(await listRepositoryFiles('owner/repo'), ['docs/migration.md'])
  assert.deepEqual(await listRepositoryFiles('owner/deleted'), [])
})

test('writes the addresses of files so that every character survives', () => {
  assert.equal(
    repositoryFileAddress('owner/repo', 'docs/C# guide.md', 'refs/tags/v1.0.0'),
    'https://raw.githubusercontent.com/owner/repo/refs/tags/v1.0.0/docs/C%23%20guide.md',
  )
})
