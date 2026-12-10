# Releasing

This repo ships two npm packages, and each one releases on its own version and its own git tag:

| Package | Directory | Tag | Also publishes |
|---------|-----------|-----|----------------|
| [`@ibm/ibmi-mcp-server`](https://www.npmjs.com/package/@ibm/ibmi-mcp-server) | `packages/server` | `v<version>` | the multi-arch image (`amd64`, `arm64`, `ppc64le`) at `ghcr.io/ibm/ibmi-mcp-server` |
| [`@ibm/ibmi-cli`](https://www.npmjs.com/package/@ibm/ibmi-cli) | `packages/cli` | `cli-v<version>` | nothing else |

Each released package also gets a GitHub Release with its own notes and changelog (`packages/<pkg>/CHANGELOG.md`). Its title is `v<version>` for the server and `v<version> CLI` for the CLI. Releases before 1.0.0 are marked as pre-releases on GitHub; from 1.0.0 on, the server's release is the one GitHub marks as latest. Up to `v0.7.0-alpha.0`, one tag released both packages at the same version: the root `CHANGELOG.md` records those releases up to `v0.6.2`, and `.github/release-notes/v0.7.0-alpha.0.md` has the notes of the last one.

## How the CLI depends on the server

The CLI calls the server's tool logic through the `@ibm/ibmi-mcp-server/{tools,services,context,formatting}` exports, and it pins the server at an exact version. That pin has two consequences for releases.

First, the pin must always equal the server's version in the repo. When they differ, npm installs the server from the registry instead of linking `packages/server`, so the CLI would be built and tested against a different server. `release-prepare.sh` moves the pin whenever it bumps the server, and the Release workflow refuses to run if the two disagree. A server-only release therefore changes `packages/cli/package.json` without releasing the CLI.

Second, people who install the CLI get exactly the server version it was released with. A server fix reaches CLI users only after the CLI is released again. If a server change matters to CLI users, release both packages in the same PR.

The workflow also refuses two CLI releases that would ship something other than what was tested. A CLI-only release is refused when `packages/server/src` has changed since the server's last tag, because the CLI was tested against server code that is not on npm and the published CLI would run against the older server. A stable CLI release is refused while the server is on a pre-release version, because the CLI would pin that pre-release. In both cases, release the server in the same PR.

## How a release works

A release is a pull request, and merging it publishes the packages whose version it changed.

1. **Open the release PR.** Run `/release` in Claude Code from the repo root on an up-to-date `main`, and say which package or packages to release and how to bump each, for example `/release cli patch` or `/release server minor cli patch`. The skill bumps the versions, writes each package's changelog section and release notes, and opens a PR named like `chore(release): server 0.8.0, cli 0.7.1`.
2. **Review and merge the PR.** The PR body shows the release notes. Edit the files in `.github/release-notes/` on the PR branch to change them.
3. **Approve the release.** Merging starts the [Release workflow](https://github.com/IBM/ibmi-mcp-server/actions/workflows/release.yml). After the checks pass, it waits for one approval of the `Release` environment.

After the approval, the workflow does the rest:

| Job | What it does |
|-----|--------------|
| `plan` | Runs `scripts/release-plan.mjs`, which picks each package whose tag does not exist yet and checks the CLI's pin. A package whose tag already exists on an earlier commit is skipped. |
| `verify` | `npm ci`, build, typecheck, lint, test. |
| `approve` | Waits for approval of the `Release` environment. |
| `tag` | Creates the tag of each planned package on the merged commit. |
| `npm` | Publishes the planned packages through npm trusted publishing (with provenance), the server first. |
| `docker` | Builds the three platform images. Server releases only. |
| `manifest` | Creates the `v<version>` multi-arch manifest and moves `latest`. Server releases only, and only if `npm` succeeded. |
| `github` | Creates a GitHub Release for each planned package from `.github/release-notes/<tag>.md`. |

The workflow runs on any push to `main` that changes `packages/server/package.json` or `packages/cli/package.json`. When neither version is new, for example after a dependency bump, the plan finds nothing to release and the run stops there.

## Opening the release PR

`/release` runs these steps. You can also run them yourself.

```bash
npm run release:prepare -- cli=patch
npm run release:prepare -- server=minor cli=patch
```

Each argument names a package and its bump, which can be any `npm version` keyword (`patch`, `minor`, `major`, `prepatch`, `preminor`, `premajor`, `prerelease`) or an exact version. `release:prepare` runs tests and typecheck, then bumps each named package with `npm version`, moves the CLI's pin if the server was bumped, and refreshes `package-lock.json`. In each bumped package's `CHANGELOG.md`, it turns the `## Unreleased` heading into the new version's heading, or adds an empty section when there is none. It also prints the commits that touched each package since its last tag. Nothing is committed.

Then:

1. Write or finish each new changelog section. Entries collect under `## Unreleased` between releases.
2. Write the release notes for each bumped package: `.github/release-notes/v<version>.md` for the server, `.github/release-notes/cli-v<version>.md` for the CLI. Each file becomes that GitHub Release's body. The `/release` skill defines the format.
3. Open the PR:

   ```bash
   npm run release:finalize
   ```

   This creates a branch named after the tags (such as `release/v0.8.0+cli-v0.7.1`), commits the release files and notes (DCO-signed), pushes the branch, and opens the PR.

To start over before the PR is merged, run `npm run release:undo`. It resets the prepared files, or closes the PR and deletes the release branch.

## When a release fails

Every publish step skips work that is already done, so it is safe to run again.

- **A job failed after approval.** Fix the cause, then use **Re-run failed jobs** on the workflow run.
- **The run can't be re-run** (for example, it is too old). Once the package's tag exists, start the Release workflow by hand on that tag, for example `gh workflow run release.yml --repo IBM/ibmi-mcp-server --ref cli-v0.7.1`. It builds the tagged commit, finishes that one package, and skips what is already published.
- **The fix needs code changes.** Release a new patch version of that package.
- **A broken version reached npm.** npm versions cannot be reused. Release a new patch version of that package.

## Pre-releases

Use a `pre*` bump with a pre-release identifier:

```bash
npm run release:prepare -- server=preminor --preid alpha   # 0.8.0-alpha.0
npm run release:prepare -- server=prerelease               # 0.8.0-alpha.1
```

A version that contains `-` publishes to the npm dist-tag `next`, does not move the `latest` image, and becomes a GitHub pre-release. Install one with `npm install @ibm/ibmi-mcp-server@next`. A server pre-release moves the CLI's pin like any server bump, so the CLI on `main` builds against the pre-release until the server's final version is out.

## One-time setup

### npm trusted publishing

The workflow publishes with OpenID Connect (OIDC), not an npm token. On npmjs.com, open **Settings → Trusted publishing** for each package (`@ibm/ibmi-mcp-server` and `@ibm/ibmi-cli`) and add a GitHub Actions publisher:

| Field | Value |
|-------|-------|
| Organization or user | `IBM` |
| Repository | `ibmi-mcp-server` |
| Workflow filename | `release.yml` |
| Environment name | leave empty |
| Allowed actions | `npm publish` |

Leave the environment name empty. The `npm` job does not use the `Release` environment, because each job that uses it needs its own approval.

After the first release publishes through trusted publishing, harden each package: set **Settings → Publishing access** to **Require two-factor authentication and disallow tokens**, then delete the `NPM_TOKEN` repository secret.

### Release environment

**Settings → Environments → Release** holds the approval gate. Add the maintainers who approve releases as required reviewers. The environment needs no secrets.

## Version bumps

Choose each bump from the commits that touched the package since its last tag:

| Commit | Bump |
|--------|------|
| `fix(scope): ...` | patch |
| `feat(scope): ...` | minor |
| `feat(scope)!: ...` or a `BREAKING CHANGE:` footer | major (minor while the version is below 1.0.0) |
| `docs`, `chore`, `ci`, `test`, `refactor` | none |
