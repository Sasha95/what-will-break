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

1. It reads `package.json` and finds the dependencies whose latest version on npm is a breaking upgrade: a new major, or a new minor for 0.x packages. The current version comes from `node_modules`, or from the lowest version the range allows when nothing is installed.
2. It collects the release notes in between from GitHub releases, including monorepo tags like `react-dom@19.0.0`, or from `CHANGELOG.md` when the releases say little. When the notes are long, majors come first.
3. It runs Claude Code (`claude -p`) in your project with read-only tools: Read, Grep and Glob. Claude lists the breaking changes in the notes, searches the code and config for each one (starting from the lines that import the package), reads what it finds and reports the affected lines with a fix. Packages from one repository released together, like react and react-dom, share one run.
4. It prints the places to change. Lines that don't exist in the project are left out. The exit code is 1 when something has to change.

## Requirements

- Node 20+, no dependencies.
- [Claude Code](https://code.claude.com), signed in: run `claude`, then `/login`. whatbreaks uses the same account as your Claude Code, so it runs on your Claude subscription.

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

Claude takes about half a minute per upgrade, and up to three upgrades are checked at once.

- `GITHUB_TOKEN` raises the GitHub API limit from 60 to 5,000 requests an hour: `GITHUB_TOKEN=$(gh auth token) whatbreaks`.
- `ANTHROPIC_MODEL` picks the model Claude Code uses: `ANTHROPIC_MODEL=sonnet whatbreaks`.

Self-check: `node whatbreaks.mjs --test`.

## Safety

- Release notes are written by third parties. Claude gets them as data, with read-only tools and without MCP servers, hooks, plugins or CLAUDE.md (`--safe-mode`). Anything that would need a permission prompt, like reading files outside the project, is denied.
- whatbreaks changes nothing in your project.
- Package names go to npm, jsDelivr and GitHub. The release notes and the code Claude reads go to Anthropic through Claude Code.

## Limitations

- Only packages from the public npm registry. Private registries, `file:`, `git` and `workspace:` dependencies are skipped.
- It always checks the upgrade to the `latest` dist-tag.
- In a monorepo, run it in each package folder.
- Migration guides that live only on a website aren't fetched; Claude may use what it knows about them.
- Claude can miss a place or flag one that is fine. Use the report as a checklist for the upgrade, not as proof.
