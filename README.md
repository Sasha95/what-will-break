# what-will-break

Find the code that breaks when you upgrade your npm dependencies, before you upgrade them. If you like, what-will-break also repairs it, and gives you the finished upgrade as a git branch.

```
$ what-will-break
Looking up 39 packages on npm…
25 breaking upgrades: …; @vitest/coverage-v8 1.6.0 → 5.1.2, vitest 1.6.0 → 5.1.2; …; zod 3.23.8 → 4.6.7; …

Not the latest version, because it does not fit the others
  - typescript 6.0.3 instead of 7.1.2: @typescript-eslint/eslint-plugin 8.77.0 needs >=4.8.4 <6.1.0 and @typescript-eslint/parser 8.77.0 needs >=4.8.4 <6.1.0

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
  …
```

This is shortened from real runs in a [public template for Express APIs](https://github.com/edwinhern/express-typescript).

## Quick start

You need Node 20 or newer, and [Claude Code](https://code.claude.com), signed in (run `claude`, then `/login`). what-will-break uses the same account, so it runs on your Claude subscription.

Run this in your project folder:

```bash
npx --allow-git=root github:Sasha95/what-will-break
```

`--allow-git=root` allows npx to run a package from GitHub, which npm 12 does not do on its own.

With many upgrades, GitHub's limit of 60 requests an hour is too low. A token raises it to 5,000. If you have the [GitHub CLI](https://cli.github.com), put `GITHUB_TOKEN=$(gh auth token)` in front of the command.

## What it can do

The examples say `what-will-break`. To have this command, clone this repository and run `npm link` in it once.

```bash
what-will-break                      # check every dependency
what-will-break react react-dom      # check only these
what-will-break react@18 "eslint@^9" # check the upgrade to another version than the latest
what-will-break --since origin/main  # check the upgrades that were made since a commit
what-will-break --try                # also upgrade a copy of the project, and run its tests there
what-will-break --fix                # the same, and keep the repaired project in a new branch
```

### Try the upgrade

Reading the code is not enough to find everything. Some problems only show when the tests or the linter run. That is what `--try` is for:

1. It copies the project into a temporary folder, installs its packages there, and runs its scripts: the builds, type checks, linters and tests from `package.json`. What fails now is not the fault of the upgrade.
2. It installs the new versions, and lets Claude change the places that the check has found.
3. It runs the scripts again. Claude sees what fails, repairs it, and the scripts run again, up to five times. When the output does not show the cause, for example because a test only hangs, Claude can make the code print more until it knows. When a snapshot is out of date, the test runner writes a new one, and the report names it. When a package does not work with the new version of another one yet, like a tool that cannot load TypeScript 7, the other one gets the newest version that works, and the report says why.

`--fix` does the same, and puts the result into a new branch of your repository, `upgrade-dependencies`: one commit with the new versions, one with the code. Your files and your current branch stay as they are, so you can look at everything first: `git show upgrade-dependencies`.

This is shortened from a real run in a [public Vue app](https://github.com/mutoe/vue3-realworld-example-app):

```
$ what-will-break --fix
…
Upgrading 24 packages in the copy…
Claude is changing the code (19 places)…
Running the scripts of the project…
  build passes (2 seconds)
  type-check fails (2 seconds)
  lint fails (2 seconds)
  test:unit fails (4 seconds)
Claude is looking at what fails: type-check, lint, test:unit…
Running the scripts of the project…
  build passes (1 second)
  type-check passes (2 seconds)
  lint fails (8 seconds)
  test:unit passes (4 seconds)
Claude is looking at what fails: lint…
Running the scripts of the project…
  build passes (1 second)
  type-check passes (2 seconds)
  lint passes (6 seconds)
  test:unit passes (4 seconds)

The upgrade in a copy of the project
  …
  Not the latest version, because the project does not work with it yet:
  - typescript 5.9.3 instead of 7.1.2: TypeScript 7 no longer exports the JavaScript compiler API that vue-tsc, typescript-eslint (peer >=4.8.4 <6.1.0) and Cypress need, …

  18 more places had to change:

  src/utils/test/test.utils.ts:39  RenderOptions
    `RenderOptions` is now generic, `RenderOptions<C>`, and its props and slots are typed from the component, so the bare type no longer compiles.
    Fix: The `renderOptions` overloads now return `RenderOptions<any>`. This matches the untyped props and slots of the old type and stays assignable to every component's `render()`.
  …
```

what-will-break picks the scripts by their names. It leaves out the ones that never end, or that need a browser or Docker, and next to `test` also variants like `test:mysql`. You can name the scripts yourself: `--scripts test,lint`.

### Other options

| Option | What it does |
| --- | --- |
| `--dry-run` | Lists the upgrades and what is known about them, without running Claude. |
| `--markdown <file>` | Also writes the report to a file, as Markdown. |
| `--ask-again` | Asks Claude again, although the code is the same as in the last run. Otherwise its answers are kept for a day, so `--fix` does not pay again for the check that you have just read. |

what-will-break uses the model that you have set in Claude Code, at medium effort. `ANTHROPIC_MODEL=sonnet CLAUDE_CODE_EFFORT_LEVEL=high what-will-break` changes both.

The exit code tells scripts what came out:

| Exit code | Meaning |
| --- | --- |
| 0 | Nothing has to change, or `--fix` has changed it in the new branch. |
| 1 | Something has to change. |
| 2 | The check failed or is incomplete, for example because npm, GitHub or Claude did not answer. |

### Monorepos

Run it once, in the top folder. It knows the workspaces of npm, pnpm, Yarn and Bun, and the catalogs of pnpm, Yarn and Bun. When the packages use different versions of a dependency, the upgrade begins at the oldest one.

## On GitHub

As a GitHub action, what-will-break writes its report as a comment on every pull request that upgrades something, also on the ones from Dependabot and Renovate. Save this as `.github/workflows/what-will-break.yml`:

```yaml
name: What will break?
on:
  pull_request:
    paths: ['**/package.json', pnpm-workspace.yaml, .yarnrc.yml]
permissions:
  contents: read
  pull-requests: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: Sasha95/what-will-break@main
        with:
          claude_code_oauth_token: ${{ secrets.CLAUDE_CODE_OAUTH_TOKEN }}
```

- Make the token with `claude setup-token`, and add it to the repository under Settings → Secrets and variables → Actions. An API key works too: `anthropic_api_key`.
- Dependabot has secrets of its own. For its pull requests, add the token under Settings → Secrets and variables → Dependabot as well.
- It reads the code of the pull request, but does not run it.
- The check is only information: it stays green when something has to change. With `fail_when_something_breaks: true` it fails then.
- `working_directory` names the folder of the project, when it is not the top folder.
- When a pull request is changed, the check runs again and updates its comment.
- GitHub gives no secrets to pull requests from forks, so the check does not run there.

## How well it works

It was tested on four public projects. First every dependency was really upgraded by hand, and everything that then stopped working or behaved differently was written down. Then `--fix` had to find the same things and repair them:

| Project | Breakages | Found | Time | Price |
| --- | --- | --- | --- | --- |
| [Express API in JavaScript](https://github.com/hagopj13/node-express-boilerplate) | 14 | 14 | 11 minutes | $2.90 |
| [Express API in TypeScript](https://github.com/edwinhern/express-typescript) | 8 | 8 | 7 minutes | $1.55 |
| [Next.js starter with Tailwind](https://github.com/theodorusclarence/ts-nextjs-tailwind-starter) | 24 | 23 | 13 minutes | $3.01 |
| [Vue app](https://github.com/mutoe/vue3-realworld-example-app) | 18 | 15 | 17 minutes | $5.43 |

In the new branches, all builds, type checks, linters and tests of these projects passed. Only one linter did not, and it had failed before the upgrade too.

The first three projects also helped to improve the tool. The Vue app did not, and this was the first run on it, so it shows best what to expect from an unknown project. The tool has learned from it since then: a second run also named a command that a small upgrade had removed, and the files that the linter had repaired by itself.

The prices are what the runs of Claude Code cost with an API key. A subscription covers them. The check alone, without `--fix`, cost $1.21 to $2.04.

## How it works

1. **It finds the upgrades.** It reads `package.json` and asks npm for the latest version of every dependency. When these do not fit together, for example because a plugin does not support the newest version of its tool yet, it takes the newest ones that do. Versions that are younger than a day do not count, because broken or malicious releases are usually found within hours. An upgrade is breaking when the major version changes, or the minor version of a 0.x package.
2. **It collects what changed.**
   - The release notes in between, from GitHub releases and from the changelog. Where both describe a version, the longer text wins.
   - The migration guide of every breaking release: a file in the package's repository, or else the page that the release notes link to.
   - The differences between the two `package.json` files: how the package can be loaded, and what it needs.
   - The files of both versions, when nobody wrote down what changed in a breaking release.
3. **Claude finds the affected code.** First a small model picks out what can break something, because most of the notes are about new features and fixed bugs. Then what-will-break runs Claude Code (`claude -p`) with these lists and the code of your project. One run checks up to six upgrades, and it can only read files. Claude goes through the breaking changes, looks for the code and config that each one affects, and names the places with a fix. Places that do not exist in your project are left out.

   One last run looks at all upgrades together, and finds what no single check can see: a database in `docker-compose.yml` that is too old for the new client, for example, or a command in your scripts that a small upgrade has removed. What npm knows is in the report too: which Node version the new versions need, which of them do not fit together, and which packages a Yarn project has to add.
4. **It tries the upgrade,** if you want that: [see above](#try-the-upgrade).

## Safety

- what-will-break changes nothing in your project. Only `--fix` adds a branch.
- **`--try` and `--fix` run code:** the install scripts of the new versions, and the scripts of the project. They run in a copy, but with your rights, just as when you upgrade by hand. So use them only for projects whose tests you would run anyway. Your `.env` files are copied too, because tests can need them, and everything is deleted at the end.
- Claude never runs a command. In your project it can only read files. In the copy it can also change them. Everything outside is refused, unless your own Claude Code settings allow it.
- A package that Claude adds in the copy is installed only when many others use it. Claude cannot choose the versions of the upgraded packages freely either: it can only ask for an older one, but not for one that is older than yours, and the report names it.
- Release notes and guides are written by third parties, so Claude gets them marked as data. When Claude switches off a test or a lint rule nevertheless, the report shows it.
- Of the pages that release notes link to, only public ones (`https`, no addresses in your own network) are opened, one per breaking release.
- When what-will-break compares the files of two versions, it unpacks them into a temporary folder that Claude may read, and deletes it afterwards. Nothing in them is run.
- Hooks, plugins, MCP servers, `CLAUDE.md` and the project's own Claude settings are ignored, and so are links that lead out of the project. So a project that you do not know cannot use them to run a command, or to get at your other files.
- `GITHUB_TOKEN` goes to GitHub only. Neither Claude Code nor the scripts of the project get to see it.
- Text from outside can do nothing in the report: control characters are removed for the terminal, and the Markdown has no HTML, pictures or mentions from it.
- Package names go to npm, jsDelivr and GitHub. The code and the settings of your project go to Anthropic through Claude Code, together with the texts about the upgrades. With `--try` and `--fix`, so does what the scripts print when they fail. Claude cannot open `.env`, `.npmrc` and `.yarnrc` files.
- Claude's answers are kept for a day in `~/.cache/what-will-break`.

## Limitations

- Only packages from the public npm registry. Dependencies from private registries, `file:`, `git` and `workspace:` ones and aliases like `npm:other-package@1.0.0` are skipped with a message.
- It checks `dependencies`, `devDependencies` and `optionalDependencies`, but not `peerDependencies`.
- Small upgrades, like 1.2 → 1.3, are not checked one by one. Claude only sees what changed in their `package.json`. With `--try` and `--fix`, the scripts run with them too.
- About 150,000 characters of code fit into a question. In a larger project, Claude gets the settings and the files that import the packages, and looks for the rest itself.
- A migration guide that is spread over several web pages is read only in part: one page per breaking release, without the pages it links to.
- Release notes come from the repository that the latest version names. When a project has moved to another one, the notes of older versions can be missing, and the report names those versions.
- `--try` and `--fix` need git. They run on macOS, on Linux and in WSL. The rest has not been tried on Windows.
- `--try` and `--fix` know only what the scripts can tell. A test that needs a database fails before the upgrade too, unless the database runs.
- Claude can miss a place or flag one that is fine. Use the report as a checklist for the upgrade, not as proof.

## Code

Start with `src/main.mjs`: it goes through the steps above one by one. Every file begins with a comment that says what it is for.

| Folder | What is in it |
| --- | --- |
| `src/project/` | Reads the project: its files, its `package.json` files, its package manager |
| `src/upgrades/` | Step 1: the dependencies, version numbers and ranges, and the newest versions that fit together |
| `src/changes/` | Step 2: release notes, changelogs, migration guides, and the files of the packages |
| `src/check/` | Step 3: what Claude is asked, and what it answers |
| `src/trial/` | Step 4: the copy of the project, its scripts, and Claude's repairs |
| `src/report/` | What the report says, and how it looks in the terminal and as Markdown |
| `src/tools/` | What several steps need: Claude Code, npm, GitHub, git, downloads |
| `action/` | The GitHub action, which `action.yml` describes |

`npm test` runs the tests. They need neither the network nor a Claude account.

## License

[MIT](LICENSE)
