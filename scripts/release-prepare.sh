#!/usr/bin/env bash

# release-prepare.sh
# Bumps the version of one or both packages and opens a changelog section for
# each, without committing. Each package releases on its own version:
#
#   ./scripts/release-prepare.sh server=minor
#   ./scripts/release-prepare.sh cli=patch
#   ./scripts/release-prepare.sh server=minor cli=patch
#   ./scripts/release-prepare.sh server=preminor --preid alpha
#
# The bump is any `npm version` keyword (patch, minor, major, prepatch,
# preminor, premajor, prerelease) or an exact version. A server bump also moves
# the CLI's exact pin to the new server version, because npm links the
# workspace server only when the pin matches it.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

usage() {
    echo "Usage: $0 <server|cli>=<bump> [<server|cli>=<bump>] [--preid <id>]"
    echo "  bump: patch, minor, major, prepatch, preminor, premajor, prerelease, or X.Y.Z"
    exit 1
}

SERVER_BUMP=""
CLI_BUMP=""
PREID=()
while [ $# -gt 0 ]; do
    case "$1" in
        --preid) [ -n "$2" ] || usage; PREID=(--preid "$2"); shift 2 ;;
        server=?*) SERVER_BUMP=${1#*=}; shift ;;
        cli=?*) CLI_BUMP=${1#*=}; shift ;;
        *) usage ;;
    esac
done
[ -n "$SERVER_BUMP$CLI_BUMP" ] || usage

bump_for() {
    case "$1" in
        server) echo "$SERVER_BUMP" ;;
        cli) echo "$CLI_BUMP" ;;
    esac
}

echo -e "${BLUE}═══════════════════════════════════════════════════════════${NC}"
echo -e "${BLUE}  IBM i MCP Server monorepo - Release Preparation${NC}"
echo -e "${BLUE}═══════════════════════════════════════════════════════════${NC}"
echo ""

cd "$REPO_ROOT"

if ! git diff-index --quiet HEAD --; then
    echo -e "${RED}Error: Working directory has uncommitted changes${NC}"
    echo "Please commit or stash your changes before preparing a release"
    exit 1
fi

CURRENT_BRANCH=$(git rev-parse --abbrev-ref HEAD)
if [ "$CURRENT_BRANCH" != "main" ]; then
    echo -e "${YELLOW}Warning: You're on branch '$CURRENT_BRANCH', not 'main'${NC}"
    read -p "Continue anyway? (y/N) " -n 1 -r
    echo
    if [[ ! $REPLY =~ ^[Yy]$ ]]; then
        exit 1
    fi
fi

echo -e "${BLUE}Step 1: Running prerelease checks across workspaces${NC}"
echo ""

echo "Running tests..."
if ! npm test --workspaces --if-present; then
    echo ""
    echo -e "${RED}Error: Tests failed${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Tests passed${NC}"
echo ""

echo "Running typecheck..."
if ! npm run typecheck --workspaces --if-present; then
    echo ""
    echo -e "${RED}Error: Type checking failed${NC}"
    exit 1
fi
echo -e "${GREEN}✓ Typecheck passed${NC}"
echo ""

echo -e "${BLUE}Step 2: Bumping versions${NC}"
echo ""

TODAY=$(date +%Y-%m-%d)
for pkg in "${PACKAGES[@]}"; do
    BUMP=$(bump_for "$pkg")
    [ -n "$BUMP" ] || continue

    PREFIX=$(tag_prefix "$pkg")
    OLD=$(pkg_version "$pkg")
    npm version "$BUMP" "${PREID[@]}" --workspace "packages/$pkg" \
        --no-git-tag-version --no-workspaces-update >/dev/null
    NEW=$(pkg_version "$pkg")
    echo -e "${GREEN}✓ $pkg: $OLD -> $NEW (tag $PREFIX$NEW)${NC}"

    if [ "$pkg" = "server" ]; then
        node -e '
          const fs = require("fs"), f = "packages/cli/package.json";
          const p = JSON.parse(fs.readFileSync(f, "utf8"));
          p.dependencies["@ibm/ibmi-mcp-server"] = process.argv[1];
          fs.writeFileSync(f, JSON.stringify(p, null, 2) + "\n");
        ' "$NEW"
        echo -e "${GREEN}✓ cli: pin on @ibm/ibmi-mcp-server -> $NEW${NC}"
    fi

    # The compare link starts at the package's previous tag. Before the
    # packages split, both shared the server's v<version> tags.
    PREV_TAG="$PREFIX$OLD"
    remote_tag_exists "$PREV_TAG" || PREV_TAG="v$OLD"

    # Turn the "## Unreleased" heading into the new version's heading, or add
    # an empty section under the file header when there is none.
    CHANGELOG="packages/$pkg/CHANGELOG.md"
    HEADING="## [$NEW](https://github.com/$REPO/compare/$PREV_TAG...$PREFIX$NEW) ($TODAY)"
    node -e '
      const fs = require("fs"), [f, heading] = process.argv.slice(1);
      let s = fs.readFileSync(f, "utf8");
      if (/^## Unreleased[ \t]*$/m.test(s)) {
        s = s.replace(/^## Unreleased[ \t]*$/m, heading);
      } else {
        const i = s.search(/^## /m);
        s = i < 0 ? s.trimEnd() + "\n\n" + heading + "\n" : s.slice(0, i) + heading + "\n\n" + s.slice(i);
      }
      fs.writeFileSync(f, s);
    ' "$CHANGELOG" "$HEADING"
    echo -e "${GREEN}✓ $CHANGELOG: section for $NEW${NC}"

    echo ""
    echo "Commits that touched packages/$pkg since $PREV_TAG:"
    if PREV_SHA=$(remote_tag_commit "$PREV_TAG"); then
        git log --oneline "$PREV_SHA..HEAD" -- "packages/$pkg"
    else
        echo "  (could not read $PREV_TAG from origin)"
    fi
    echo ""
done

echo "Refreshing package-lock.json..."
npm install --package-lock-only --ignore-scripts >/dev/null
echo -e "${GREEN}✓ package-lock.json refreshed${NC}"
echo ""

echo -e "${YELLOW}═══════════════════════════════════════════════════════════${NC}"
echo -e "${YELLOW}  REVIEW REQUIRED${NC}"
echo -e "${YELLOW}═══════════════════════════════════════════════════════════${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo "  1. Review changes: ${GREEN}git diff${NC}"
echo "  2. Write each new changelog section (packages/<pkg>/CHANGELOG.md)"
for pkg in "${PACKAGES[@]}"; do
    [ -n "$(bump_for "$pkg")" ] || continue
    echo "  3. Write release notes: ${GREEN}.github/release-notes/$(tag_prefix "$pkg")$(pkg_version "$pkg").md${NC}"
done
echo "  4. Open the release PR: ${GREEN}./scripts/release-finalize.sh${NC}"
echo "  5. To undo, run: ${GREEN}./scripts/release-undo.sh${NC}"
echo ""
echo -e "${YELLOW}═══════════════════════════════════════════════════════════${NC}"
