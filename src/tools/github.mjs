// What several steps need from GitHub: its API, and the files in a repository.

import { fetchJson } from './http.mjs'

/**
 * The repository of an npm package as "owner/name", or null when it is not on GitHub.
 * npm allows several spellings: "git+https://github.com/react/react.git", "git@github.com:user/repo.git",
 * "github:user/repo", "user/repo", or an object with one of them as its `url`.
 * @param {string | { url?: string } | undefined} repository
 * @returns {string | null}
 */
export function githubRepository(repository) {
  const address = typeof repository === 'string' ? repository : (repository?.url ?? '')
  const match =
    address.match(/github\.com[/:]([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[#/]|$)/) ??
    address.match(/^(?:github:)?([\w.-]+)\/([\w.-]+)$/)
  return match ? `${match[1]}/${match[2]}` : null
}

/**
 * The name that a package usually has in its repository, in tags and folders: "@vitejs/plugin-react" → "plugin-react"
 * @param {string} name
 */
export function withoutScope(name) {
  return name.replace(/^@[^/]+\//, '')
}

/**
 * GitHub's answer, or null when there is no such thing.
 * @param {string} path  the part of the address after api.github.com/repos/
 */
export async function askGithub(path) {
  const token = process.env.GITHUB_TOKEN
  const headers = { 'User-Agent': 'what-will-break', Accept: 'application/vnd.github+json' }
  if (token) headers.Authorization = `Bearer ${token}`
  try {
    return await fetchJson(`https://api.github.com/repos/${path}`, headers)
  } catch (error) {
    const mayBeRateLimit = /HTTP (403|429)$/.test(error.message)
    if (mayBeRateLimit && !token) error.message += '; set GITHUB_TOKEN for a higher limit'
    throw error
  }
}

/**
 * The paths of all files that a repository has now. GitHub leaves out a part of extremely large repositories.
 * @param {string} repository
 * @returns {Promise<string[]>}
 */
export async function listRepositoryFiles(repository) {
  const answer = await askGithub(`${repository}/git/trees/HEAD?recursive=1`)
  const files = (answer?.tree ?? []).filter(({ type }) => type === 'blob')
  return files.map(({ path }) => path)
}

/**
 * The address of a file's text. Unlike the API it has no limit of 60 requests an hour.
 * @param {string} repository
 * @param {string} path
 * @param {string} [ref]  "refs/tags/v4.1.12", or the newest state when it is left out
 */
export function repositoryFileAddress(repository, path, ref = 'HEAD') {
  const encoded = path.split('/').map(encodeURIComponent).join('/')
  return `https://raw.githubusercontent.com/${repository}/${ref}/${encoded}`
}
