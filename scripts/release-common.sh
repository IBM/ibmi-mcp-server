#!/usr/bin/env bash

# release-common.sh
# Shared by release-prepare.sh, release-finalize.sh and release-undo.sh.
#
# Each package releases on its own version and tag:
#   server  packages/server  @ibm/ibmi-mcp-server  tag v<version>
#   cli     packages/cli     @ibm/ibmi-cli         tag cli-v<version>
# scripts/release-plan.mjs, which the Release workflow runs, uses the same tags.

REPO="IBM/ibmi-mcp-server"
PACKAGES=(server cli)

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

# Files a release may change. Only the bumped packages' changelogs change, but
# a server bump also rewrites the CLI's pin, so both package.json files are here.
RELEASE_FILES=(
    package-lock.json
    packages/server/package.json
    packages/cli/package.json
    packages/server/CHANGELOG.md
    packages/cli/CHANGELOG.md
)

tag_prefix() {
    case "$1" in
        server) echo "v" ;;
        cli) echo "cli-v" ;;
    esac
}

# Version of a package in the working tree, or at a git revision when given.
pkg_version() {
    local pkg=$1 rev=${2:-}
    if [ -n "$rev" ]; then
        git show "$rev:packages/$pkg/package.json" | node -p 'JSON.parse(require("fs").readFileSync(0)).version'
    else
        node -p "require('./packages/$pkg/package.json').version"
    fi
}

# Packages whose version differs between two revisions ("" = working tree).
bumped_packages() {
    local from=$1 to=${2:-} pkg
    for pkg in "${PACKAGES[@]}"; do
        if [ "$(pkg_version "$pkg" "$from")" != "$(pkg_version "$pkg" "$to")" ]; then
            echo "$pkg"
        fi
    done
}

remote_tag_exists() {
    git ls-remote --exit-code --tags origin "refs/tags/$1" >/dev/null 2>&1
}

# The commit a tag on origin points at, fetched so git log can read it. Local
# tags are not trusted: clones can hold unrelated upstream template tags with
# the same names.
remote_tag_commit() {
    local sha
    sha=$(git ls-remote origin "refs/tags/$1^{}" | cut -f1)
    [ -n "$sha" ] || sha=$(git ls-remote origin "refs/tags/$1" | cut -f1)
    [ -n "$sha" ] || return 1
    git fetch -q origin "refs/tags/$1" 2>/dev/null || return 1
    echo "$sha"
}
