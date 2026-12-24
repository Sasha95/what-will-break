// The comment on the pull request. There is only one: later runs change it instead of writing another one.

import { NOTHING_TO_CHECK } from '../src/report/report.mjs'

/** @typedef {import('./main.mjs').PullRequest} PullRequest */

const MAX_LENGTH = 65_000 // characters. GitHub refuses comments with more than 65,536.
const COMMENTS_PER_PAGE = 100

/**
 * @param {PullRequest} pullRequest
 * @param {string} report  as Markdown
 * @param {string} folder  of the project in the repository. Each one gets its own comment.
 */
export async function updateComment({ number, head }, report, folder) {
  const { GITHUB_API_URL, GITHUB_REPOSITORY } = process.env
  const comments = `${GITHUB_API_URL}/repos/${GITHUB_REPOSITORY}/issues/${number}/comments`
  const marker = `<!-- ${`what-will-break ${folder}`.trim()} -->` // Nobody sees it, and it tells which comment is ours

  const existing = await findComment(comments, marker)
  const hasNothingToSay = report.startsWith(`## ${NOTHING_TO_CHECK.text}`)
  if (hasNothingToSay && !existing) return

  const body = [marker, shorten(report), describeOrigin(head.sha)].join('\n')
  if (existing) await callGithub('PATCH', existing.url, { body })
  else await callGithub('POST', comments, { body })
}

/**
 * @param {string} comments  the address of all comments
 * @param {string} marker
 * @returns {Promise<{ url: string, body: string } | null>}
 */
async function findComment(comments, marker) {
  for (let page = 1; ; page++) {
    const answers = await callGithub('GET', `${comments}?per_page=${COMMENTS_PER_PAGE}&page=${page}`)
    const existing = answers.find(({ body }) => body?.startsWith(marker))
    if (existing || answers.length < COMMENTS_PER_PAGE) return existing ?? null
  }
}

/**
 * Leaves out the last sections when the report is too long for a comment.
 * @param {string} report
 */
function shorten(report) {
  if (report.length <= MAX_LENGTH) return report

  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID } = process.env
  const page = `${GITHUB_SERVER_URL}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}`
  let shortened = ''
  for (const section of report.split(/^(?=### )/m)) {
    if (shortened.length + section.length > MAX_LENGTH) break
    shortened += section
  }
  return `${shortened}\n**The report is too long for a comment. You can find all of it on [the page of this run](${page}).**\n`
}

/** @param {string} commit */
function describeOrigin(commit) {
  return `---
<sub>Written by [what-will-break](https://github.com/Sasha95/what-will-break) for ${commit}. Claude has compared the code with what the authors of the packages wrote about the new versions. It can miss something, so run the tests too.</sub>`
}

/**
 * @param {string} method
 * @param {string} address
 * @param {object} [content]
 * @returns {Promise<any>}
 */
async function callGithub(method, address, content) {
  const headers = { Authorization: `Bearer ${process.env.GITHUB_TOKEN}`, Accept: 'application/vnd.github+json' }
  const response = await fetch(address, { method, headers, body: content && JSON.stringify(content) })
  if (response.ok) return response.json()

  const { message } = await response.json().catch(() => ({ message: 'no message' }))
  const advice = response.status === 403 ? ' The workflow needs "permissions: { pull-requests: write }".' : ''
  throw new Error(`could not write the comment. GitHub answered HTTP ${response.status}: ${message}.${advice}`)
}
