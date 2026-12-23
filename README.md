# what-will-break

Find the code that breaks when you upgrade your npm dependencies, before you upgrade them.

```
$ what-will-break
Looking up 39 packages on npm…
25 breaking upgrades: …; @vitest/coverage-v8 1.6.0 → 5.1.2, vitest 1.6.0 → 5.1.2; …; zod 3.23.8 → 4.6.7; …

@vitest/coverage-v8 1.6.0 → 5.1.2, vitest 1.6.0 → 5.1.2
  2 places to change (checked against the release notes of 10 versions and 4 migration guides):

  vite.config.mts:5  test (default test.exclude)
    From Vitest 4 on, the default exclude only skips node_modules and .git, not dist; `tsup` with entry `./src` writes the compiled test files to dist/**/__tests__/*.test.js, so after `npm run build` the `vitest run` command also collects those compiled copies, and they break because their `vi.mock('@/...')` calls point at modules that are already bundled.
    Fix: Inside `test`, add `exclude: [...configDefaults.exclude, '**/dist/**']`, with `configDefaults` imported from 'vitest/config'. Alternatively, set `dir: 'src'`.
  …

zod 3.23.8 → 4.6.7
  1 place to change (checked against the release notes of 19 versions):

  src/common/utils/httpHandlers.ts:16  ZodError.errors
    Zod 4 removed the `.errors` alias from `ZodError`. This line no longer type-checks, and at runtime `err.errors` is undefined, so `.map` throws inside the catch block. Invalid requests then fail with an unhandled 500 error instead of a 400 'Invalid input' response.
    Fix: const errorMessage = `Invalid input: ${(err as ZodError).issues.map((e) => e.message).join(', ')}`;
  …

All upgrades together
  The new versions need Node 26.13.0 or newer (@semantic-release/changelog 8.0.0, …).

  typescript 7.1.2 does not fit the others:
  - @typescript-eslint/eslint-plugin 8.77.0 needs >=4.8.4 <6.1.0
  - @typescript-eslint/parser 8.77.0 needs >=4.8.4 <6.1.0
    The newest version that fits is 6.0.3.
  …

26 places to change.
Cannot be upgraded to the latest version yet: typescript.
```

This is a real run, shortened, in a [public template for Express APIs](https://github.com/edwinhern/express-typescript).

## How well it works

It was tested on three public projects: an Express API [in JavaScript](https://github.com/hagopj13/node-express-boilerplate), one [in TypeScript](https://github.com/edwinhern/express-typescript), and a [Next.js starter with Tailwind](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter). First every dependency was really upgraded, and everything that then stopped working or behaved differently was written down: 46 breakages. what-will-break only reads the code, and it named 43 of them.

The first two projects helped to improve the tool. The third one did not, and there it named 22 of 24. The three missed breakages only show when the tests or the linter run, so run yours after the upgrade too.

## How it works

1. **It finds the breaking upgrades.** It reads `package.json` and asks npm for the latest version of every dependency. An upgrade is breaking when the major version changes, or the minor version of a 0.x package. The current version comes from `node_modules`, or from the lowest version the range allows when nothing is installed.
2. **It collects what changed.**
   - The release notes in between, from GitHub releases and from the changelog. Where both describe a version, the longer text wins. When the notes are long, the first release of every new major version gets its place first, because it lists the breaking changes.
   - The migration guide of every breaking release: a file in the package's repository, or else the page that the release notes link to.
   - The differences between the two `package.json` files: how the package can be loaded, and what it needs.
   - The files of both versions, when nobody wrote down what changed in a breaking release.
3. **Claude finds the affected code.** what-will-break runs Claude Code (`claude -p`) in your project, and lets it only read files. Claude lists the breaking changes, searches the code and config for each one (starting from the lines that import the package) and reads what it finds. It knows which other packages are upgraded at the same time. Packages that belong together, like react, react-dom and @types/react, share one run.
4. **It looks at all upgrades together.** npm's data shows which new versions don't fit together yet and which Node version they need. Then one last run of Claude looks for what no single check can see, like a database in `docker-compose.yml` that is too old for the new client.
5. **It prints the places to change,** each with a fix. Places that don't exist in your project are left out. Breaking releases without any notes are named, and so are guides that could not be read.

## Requirements

- Node 20 or newer. what-will-break has no dependencies.
- [Claude Code](https://code.claude.com), signed in: run `claude`, then `/login`. what-will-break uses the same account as your Claude Code, so it runs on your Claude subscription.
- macOS or Linux. It has not been tried on Windows.

## Usage

Run it in your project folder:

```bash
node /path/to/what-will-break/what-will-break.mjs
```

To get a `what-will-break` command, run `npm link` in this folder once. Then:

```bash
what-will-break              # every dependency with a breaking upgrade
what-will-break react next   # only these
what-will-break --dry-run    # list the upgrades and what is known about them, without running Claude
```

Every upgrade is one run of Claude, and all of them together one more. Three run at once, so the projects above, with 23 to 27 upgrades each, took four to six minutes. At API prices that was $5 to $8 per project. With a subscription, the runs count against your plan's limits.

Two environment variables can help:

- `GITHUB_TOKEN` raises the GitHub API limit from 60 to 5,000 requests an hour: `GITHUB_TOKEN=$(gh auth token) what-will-break`. A project with many upgrades needs it.
- `ANTHROPIC_MODEL` picks the model Claude Code uses: `ANTHROPIC_MODEL=sonnet what-will-break`.

The exit code tells scripts what came out:

| Exit code | Meaning |
| --- | --- |
| 0 | Nothing has to change. |
| 1 | Something has to change. |
| 2 | The check failed or is incomplete, for example because npm, GitHub or Claude did not answer. |

## Safety

- what-will-break changes nothing in your project.
- Release notes and guides are written by third parties. Claude gets them marked as data, and it can't do anything but read: its only tools are Read, Grep and Glob. Files outside the project are refused, unless your own Claude Code settings allow them.
- Of the pages that release notes link to, only public ones (`https`, no addresses in your own network) are opened, one per breaking release.
- When what-will-break compares the files of two versions, it unpacks them into a temporary folder that Claude may read, and deletes it afterwards. Nothing in a package is ever run.
- Hooks, plugins, MCP servers, `CLAUDE.md` and the project's own Claude settings are ignored, so a project you don't know can't use them to run a command or to send your data to another server.
- `GITHUB_TOKEN` goes to GitHub only, not to Claude Code.
- Control characters are removed from the report, so text from outside can't change what your terminal shows.
- Package names go to npm, jsDelivr and GitHub. The texts about the upgrades and the code Claude reads go to Anthropic through Claude Code.

## Limitations

- Only packages from the public npm registry. Dependencies from private registries, `file:`, `git` and `workspace:` ones and aliases like `npm:other-package@1.0.0` are skipped with a message.
- It checks `dependencies`, `devDependencies` and `optionalDependencies`, but not `peerDependencies`.
- It always checks the upgrade to the `latest` dist-tag.
- In a monorepo, run it in each package folder.
- A migration guide that is spread over several web pages is read only in part: one page per breaking release, without the pages it links to.
- Release notes come from the repository that the latest version names. When a project has moved to another one, the notes of older versions can be missing, and the report names those versions.
- Claude can miss a place or flag one that is fine. Use the report as a checklist for the upgrade, not as proof.

## Code

Start with `src/main.mjs`: it goes through the steps above one by one.

| File | What it does |
| --- | --- |
| `what-will-break.mjs` | The command line entry point |
| `src/main.mjs` | The whole run, and the exit code |
| `src/dependencies.mjs` | Step 1: the dependencies with a breaking upgrade |
| `src/release-notes.mjs` | Step 2: everything the authors wrote about an upgrade, short enough for Claude |
| `src/github-releases.mjs` | Release notes from GitHub releases |
| `src/changelog.mjs` | Release notes from the changelog |
| `src/migration-guides.mjs` | Migration guides from the repository or from a web page |
| `src/package-files.mjs` | What npm installs: the changes in `package.json`, and the files of both versions |
| `src/source-code.mjs` | The lines of the project that import a package |
| `src/prompts.mjs` | Step 3: what Claude is asked |
| `src/claude.mjs` | Running Claude Code and checking its answer |
| `src/requirements.mjs` | Step 4: which new versions don't fit together, and which Node version they need |
| `src/report.mjs` | Step 5: everything that is printed |
| `src/versions.mjs`, `src/version-ranges.mjs` | Version numbers, and ranges like `^18.2.0` |
| `src/npm.mjs`, `src/github.mjs`, `src/web-page.mjs` | What npm, GitHub and other websites know |
| `src/http.mjs`, `src/tar.mjs`, `src/concurrency.mjs` | Downloads, archives, and doing several things at once |

`npm test` runs the tests. They need neither the network nor a Claude account.

## License

[MIT](LICENSE)
