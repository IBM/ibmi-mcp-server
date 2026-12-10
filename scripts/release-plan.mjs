#!/usr/bin/env node

/**
 * Decides which packages the Release workflow publishes.
 *
 * Each package releases on its own version and its own tag:
 *
 *   @ibm/ibmi-mcp-server  packages/server  tag v<version>
 *   @ibm/ibmi-cli         packages/cli     tag cli-v<version>
 *
 * A package is released when its tag does not exist yet on origin, or when the
 * tag already points at the commit being built (a re-run of that release). A
 * tag on another commit means that version was released before, so the package
 * is skipped. Started on a tag (workflow_dispatch), only that tag's package is
 * considered.
 *
 * Three guards protect the CLI, which exact-pins the server:
 *   - The CLI's pin must equal the server's version in the repo. Otherwise npm
 *     installs the server from the registry instead of linking the workspace,
 *     and the CLI is built and tested against a different server.
 *   - A CLI release without a server release must not depend on unreleased
 *     server code: packages/server/src must be unchanged since the server's
 *     tag. Otherwise the published CLI would run against an older server than
 *     the one it was tested with.
 *   - A stable CLI release must not pin a server pre-release.
 *
 * Reads GITHUB_REF, GITHUB_SHA and GITHUB_OUTPUT. Run from the repo root with
 * the full git history (checkout fetch-depth 0).
 */

import { readFileSync, appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const PACKAGES = [
  { key: "server", dir: "packages/server", tagPrefix: "v" },
  { key: "cli", dir: "packages/cli", tagPrefix: "cli-v" },
];

const SERVER_NAME = "@ibm/ibmi-mcp-server";

// The last CLI version released before the split, under the shared tag
// v0.7.0-alpha.0. It has no cli-v tag of its own.
const CLI_VERSION_BEFORE_SPLIT = "0.7.0-alpha.0";

function git(...args) {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function readPackage(dir) {
  return JSON.parse(readFileSync(`${dir}/package.json`, "utf8"));
}

/** The commit a tag on origin points at, or "" when there is no such tag. */
function remoteTagCommit(tag) {
  const out = git("ls-remote", "origin", `refs/tags/${tag}`, `refs/tags/${tag}^{}`);
  const lines = out ? out.split("\n").map((l) => l.split("\t")) : [];
  const peeled = lines.find(([, ref]) => ref.endsWith("^{}"));
  return (peeled ?? lines[0] ?? [""])[0];
}

/** The package a tag name belongs to. Longest prefix first: "cli-v" before "v". */
function packageForTag(tag) {
  return [...PACKAGES]
    .sort((a, b) => b.tagPrefix.length - a.tagPrefix.length)
    .find((p) => tag.startsWith(p.tagPrefix));
}

function fail(message) {
  console.error(`::error::${message}`);
  process.exit(1);
}

const ref = process.env.GITHUB_REF ?? "";
const sha = process.env.GITHUB_SHA ?? "";
if (!sha) fail("GITHUB_SHA is not set.");

let onlyKey = null;
if (ref.startsWith("refs/tags/")) {
  const tag = ref.slice("refs/tags/".length);
  const pkg = packageForTag(tag);
  if (!pkg) fail(`Tag ${tag} does not name a package (expected v<version> or cli-v<version>).`);
  const version = readPackage(pkg.dir).version;
  if (tag !== `${pkg.tagPrefix}${version}`) {
    fail(`Tag ${tag} does not match ${pkg.dir}/package.json version ${version}.`);
  }
  onlyKey = pkg.key;
} else if (ref !== "refs/heads/main") {
  fail(`Run this workflow from main or from a release tag (got ${ref}).`);
}

const plan = {};
for (const pkg of PACKAGES) {
  const version = readPackage(pkg.dir).version;
  const tag = `${pkg.tagPrefix}${version}`;
  const tagCommit =
    pkg.key === "cli" && version === CLI_VERSION_BEFORE_SPLIT
      ? remoteTagCommit(`v${version}`)
      : remoteTagCommit(tag);
  let release = false;
  if (onlyKey && onlyKey !== pkg.key) {
    console.log(`${tag}: not this run's tag. Skipping.`);
  } else if (!tagCommit) {
    console.log(`${tag}: new version. Releasing.`);
    release = true;
  } else if (tagCommit === sha) {
    console.log(`${tag}: tag is on this commit. Releasing again to finish it.`);
    release = true;
  } else {
    console.log(`${tag}: already released from ${tagCommit.slice(0, 7)}. Skipping.`);
  }
  plan[pkg.key] = {
    release,
    version,
    tag,
    tagCommit,
    prerelease: version.includes("-"),
  };
}

const serverVersion = plan.server.version;
const cliPin = readPackage("packages/cli").dependencies?.[SERVER_NAME];
if (cliPin !== serverVersion) {
  fail(
    `packages/cli pins ${SERVER_NAME} at ${cliPin}, but packages/server is ${serverVersion}. ` +
      `They must match; scripts/release-prepare.sh keeps them in step.`,
  );
}

if (plan.cli.release && !plan.cli.prerelease && plan.server.prerelease) {
  fail(`A stable CLI release cannot pin the server pre-release ${serverVersion}. Release a stable server version too.`);
}

if (plan.cli.release && !plan.server.release) {
  if (!plan.server.tagCommit) {
    fail(`The CLI pins ${SERVER_NAME}@${serverVersion}, which has no tag ${plan.server.tag}. Release the server too.`);
  }
  const changed = git("diff", "--name-only", plan.server.tagCommit, sha, "--", "packages/server/src");
  if (changed) {
    fail(
      `packages/server/src changed since ${plan.server.tag}, so the CLI was tested against unreleased server code. ` +
        `Release the server in the same release PR. Changed files:\n${changed}`,
    );
  }
}

const outputs = { release: String(plan.server.release || plan.cli.release) };
for (const [key, p] of Object.entries(plan)) {
  outputs[`${key}_release`] = String(p.release);
  outputs[`${key}_version`] = p.version;
  outputs[`${key}_tag`] = p.tag;
  outputs[`${key}_prerelease`] = String(p.prerelease);
}

const lines = Object.entries(outputs).map(([k, v]) => `${k}=${v}`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, lines.join("\n") + "\n");
console.log(lines.join("\n"));
