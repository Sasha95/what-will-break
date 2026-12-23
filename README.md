# whatbreaks

Find the code that breaks when you upgrade your npm dependencies, before you upgrade them.

```
$ whatbreaks
Looking up 4 packages on npm…
1 breaking upgrade: react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1
react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1: Claude is checking the code against 35 GitHub releases…

react 18.2.0 → 19.3.1, react-dom 18.2.0 → 19.3.1
  7 places to change (checked against 35 GitHub releases):

  src/App.jsx:17  defaultProps (function component)
    React 19 ignores `defaultProps` on function components, so `title` is undefined and the button shows ": 0" instead of "Clicks: 0".
    Fix: Use an ES6 default parameter, `export default function App({ title = 'Clicks' })`, and delete `App.defaultProps`.

  src/Legacy.jsx:11  string ref (ref="field")
    React 19 removed string refs, so `ref="field"` no longer attaches and React reports an error.
    Fix: Use `ref={this.inputRef}` with `this.inputRef = React.createRef()`, or a ref callback.

  src/main.jsx:5  ReactDOM.render
    `ReactDOM.render` was removed in React 19, so the app's entry point throws (render is not a function) and nothing mounts.
    Fix: import { createRoot } from 'react-dom/client'; createRoot(document.getElementById('root')).render(<App />)

  …

  Also:
  - React 19 requires the new JSX transform (automatic runtime). No Babel, Vite or other build config is in the repo, so make sure your toolchain uses `runtime: 'automatic'`.
  - Since 19.1, `React.act` exists only in development builds. Run tests with NODE_ENV other than 'production'.

7 places to change.
```

## How it works

1. **It finds the breaking upgrades.** It reads `package.json` and asks npm for the latest version of every dependency. An upgrade is breaking when the major version changes, or the minor version of a 0.x package. The current version comes from `node_modules`, or from the lowest version the range allows when nothing is installed.
2. **It collects what changed.** The release notes in between come from GitHub releases and from `CHANGELOG.md`; where both describe a version, the longer text wins. Monorepo tags like `react-dom@19.0.0` work too. When the notes are long, the first release of every new major version gets its place first, because it lists the breaking changes.
3. **Claude finds the affected code.** whatbreaks runs Claude Code (`claude -p`) in your project, and lets it only read files. Claude lists the breaking changes in the notes, searches the code and config for each one (starting from the lines that import the package) and reads what it finds. Packages released together, like react and react-dom, share one run.
4. **It prints the places to change,** each with a fix. Places that don't exist in your project are left out. Breaking releases without any notes are named, because Claude can't know what changed in them.

## Requirements

- Node 20 or newer. whatbreaks has no dependencies.
- [Claude Code](https://code.claude.com), signed in: run `claude`, then `/login`. whatbreaks uses the same account as your Claude Code, so it runs on your Claude subscription.
- macOS or Linux. It has not been tried on Windows.

## Usage

Run it in your project folder:

```bash
node /path/to/whatbreaks/whatbreaks.mjs
```

To get a `whatbreaks` command, run `npm link` in this folder once. Then:

```bash
whatbreaks              # every dependency with a breaking upgrade
whatbreaks react next   # only these
whatbreaks --dry-run    # list the upgrades and the release notes found, without running Claude
```

Up to three upgrades are checked at once. Two environment variables can help:

- `GITHUB_TOKEN` raises the GitHub API limit from 60 to 5,000 requests an hour: `GITHUB_TOKEN=$(gh auth token) whatbreaks`.
- `ANTHROPIC_MODEL` picks the model Claude Code uses: `ANTHROPIC_MODEL=sonnet whatbreaks`.

The exit code tells scripts what came out:

| Exit code | Meaning |
| --- | --- |
| 0 | Nothing has to change. |
| 1 | Something has to change. |
| 2 | The check failed or is incomplete, for example because npm, GitHub or Claude did not answer. |

## Safety

- whatbreaks changes nothing in your project.
- Release notes are written by third parties. Claude gets them marked as data, and it can't do anything but read: its only tools are Read, Grep and Glob, and whatever would need your permission, like files outside the project, is refused.
- Hooks, plugins, MCP servers, `CLAUDE.md` and the project's own Claude settings are ignored, so a project you don't know can't use them to run a command or to send your data to another server.
- `GITHUB_TOKEN` goes to GitHub only, not to Claude Code.
- Control characters are removed from the report, so text from outside can't change what your terminal shows.
- Package names go to npm, jsDelivr and GitHub. The release notes and the code Claude reads go to Anthropic through Claude Code.

## Limitations

- Only packages from the public npm registry. Dependencies from private registries, `file:`, `git` and `workspace:` ones and aliases like `npm:other-package@1.0.0` are skipped with a message.
- It checks `dependencies`, `devDependencies` and `optionalDependencies`, but not `peerDependencies`.
- It always checks the upgrade to the `latest` dist-tag.
- In a monorepo, run it in each package folder.
- Migration guides that live only on a website aren't fetched; Claude may use what it knows about them.
- Claude can miss a place or flag one that is fine. Use the report as a checklist for the upgrade, not as proof.

## Code

Start with `src/main.mjs`: it goes through the steps above one by one.

| File | What it does |
| --- | --- |
| `whatbreaks.mjs` | The command line entry point |
| `src/main.mjs` | The whole run, and the exit code |
| `src/dependencies.mjs` | Step 1: the dependencies with a breaking upgrade |
| `src/npm.mjs` | What the npm registry knows about a package |
| `src/versions.mjs` | Reading and comparing version numbers |
| `src/release-notes.mjs` | Step 2: one text from all release notes, short enough for Claude |
| `src/github-releases.mjs` | Release notes from GitHub releases |
| `src/changelog.mjs` | Release notes from `CHANGELOG.md` |
| `src/source-code.mjs` | The lines of the project that import a package |
| `src/claude.mjs` | Step 3: the prompt, the options of Claude Code and its answer |
| `src/report.mjs` | Step 4: everything that is printed |
| `src/http.mjs`, `src/concurrency.mjs` | Downloads, and doing several things at once |

`npm test` runs the tests. They need neither the network nor a Claude account.
