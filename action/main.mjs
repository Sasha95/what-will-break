// The GitHub action: checks the upgrades that a pull request makes, and writes the report as a comment on it.
// action.yml in the top folder starts this file.

import { appendFile, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { main } from '../src/main.mjs'
import { git } from '../src/tools/git.mjs'
import { createTemporaryFolder } from '../src/tools/temporary-folder.mjs'
import { updateComment } from './comment.mjs'

const EXIT_SOMETHING_TO_CHANGE = 1

/**
 * The parts of a pull request that matter here, as GitHub describes it.
 * @typedef {object} PullRequest
 * @property {number} number
 * @property {{ sha: string }} base  the commit that it wants to change
 * @property {{ sha: string, repo: { fork: boolean } | null }} head  its last commit; there is no repo when it was deleted
 */

/**
 * @param {string} projectDir
 * @returns {Promise<number>} the exit code
 */
async function checkPullRequest(projectDir) {
  const pullRequest = await readPullRequest()
  if (!hasLogin()) {
    if (!pullRequest.head.repo?.fork) throw new Error(explainMissingLogin())
    console.log('::notice::what-will-break did not run, because GitHub gives no secrets to pull requests from forks')
    return 0
  }

  await fetchCommit(pullRequest.base.sha, projectDir)
  const temporary = await createTemporaryFolder()
  const reportFile = join(temporary.path, 'report.md')
  const exitCode = await main(['--since', pullRequest.base.sha, '--markdown', reportFile], projectDir)

  const report = await readFile(reportFile, 'utf8').catch(() => null) // There is none when the check could not even start
  if (report !== null) {
    await appendFile(process.env.GITHUB_STEP_SUMMARY, report)
    const folder = (await git(projectDir, 'rev-parse', '--show-prefix')).trim()
    await updateComment(pullRequest, report, folder)
  }
  await temporary.remove()

  const isOnlyInformation = process.env.FAIL_WHEN_SOMETHING_BREAKS !== 'true'
  return exitCode === EXIT_SOMETHING_TO_CHANGE && isOnlyInformation ? 0 : exitCode
}

/** @returns {Promise<PullRequest>} */
async function readPullRequest() {
  const event = JSON.parse(await readFile(process.env.GITHUB_EVENT_PATH, 'utf8'))
  if (event.pull_request) return event.pull_request
  throw new Error('there is no pull request here, so begin the workflow with "on: pull_request"')
}

/** GitHub sets the variables also when there is no such secret. They are empty then. */
function hasLogin() {
  const names = ['CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_API_KEY']
  for (const name of names) {
    if (process.env[name] === '') delete process.env[name]
  }
  return names.some(name => process.env[name])
}

function explainMissingLogin() {
  const secret = 'claude_code_oauth_token and anthropic_api_key are empty, so add one of them as a secret'
  const isFromDependabot = process.env.GITHUB_ACTOR === 'dependabot[bot]'
  return isFromDependabot ? `${secret} for Dependabot. It does not see the secrets for other workflows.` : secret
}

/**
 * GitHub's own checkout step gets only the newest commit.
 * @param {string} commit
 * @param {string} projectDir
 */
async function fetchCommit(commit, projectDir) {
  try {
    await git(projectDir, 'cat-file', '-e', `${commit}^{commit}`)
  } catch {
    await git(projectDir, 'fetch', '--quiet', '--no-tags', '--depth=1', 'origin', commit)
  }
}

try {
  process.exitCode = await checkPullRequest(process.cwd())
} catch (error) {
  console.log(`::error::what-will-break: ${error.message.replaceAll('\n', '%0A')}`)
  process.exitCode = 2
}
