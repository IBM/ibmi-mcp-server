#!/usr/bin/env bash

# release-finalize.sh
# Commits the release prepared by release-prepare.sh on a release branch,
# pushes it, and opens the release pull request. Merging that pull request
# starts .github/workflows/release.yml, which tags, publishes and creates a
# GitHub Release for each package whose version changed.

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
# shellcheck source=release-common.sh
source "$SCRIPT_DIR/release-common.sh"

echo -e "${BLUE}═══════════════════════════════════════════════════════════${NC}"
echo -e "${BLUE}  IBM i MCP Server monorepo - Open Release PR${NC}"
echo -e "${BLUE}═══════════════════════════════════════════════════════════${NC}"
echo ""

cd "$REPO_ROOT"

if [[ "$(git log -1 --pretty=%B)" =~ ^chore\(release\): ]]; then
    echo -e "${RED}Error: Release already committed${NC}"
    echo "To undo, run: ./scripts/release-undo.sh"
    exit 1
fi

BUMPED=$(bumped_packages HEAD)
if [ -z "$BUMPED" ]; then
    echo -e "${RED}Error: No package version changed${NC}"
    echo "Run ./scripts/release-prepare.sh first to prepare a release"
    exit 1
fi

TAGS=()
NOTES=()
TITLE_PARTS=()
for pkg in $BUMPED; do
    V=$(pkg_version "$pkg")
    TAG="$(tag_prefix "$pkg")$V"
    NOTE=".github/release-notes/$TAG.md"
    if [ ! -s "$NOTE" ]; then
        echo -e "${RED}Error: $NOTE is missing or empty${NC}"
        echo "Write the release notes first (the /release skill does this)."
        exit 1
    fi
    TAGS+=("$TAG")
    NOTES+=("$NOTE")
    TITLE_PARTS+=("$pkg $V")
done

JOINED=""
for part in "${TITLE_PARTS[@]}"; do JOINED="${JOINED:+$JOINED, }$part"; done
TITLE="chore(release): $JOINED"
BRANCH="release/$(IFS=+; echo "${TAGS[*]}")"

echo "Releasing: ${TAGS[*]}"
echo ""
echo -e "${YELLOW}This will:${NC}"
echo "  • Create branch $BRANCH"
echo "  • Commit ${RELEASE_FILES[*]} ${NOTES[*]}"
echo "    as: $TITLE"
echo "  • Push the branch and open a pull request against main"
echo ""
echo "Nothing is published until the pull request is merged and the"
echo "Release environment is approved."
echo ""

read -p "Open the release PR? (y/N) " -n 1 -r
echo
if [[ ! $REPLY =~ ^[Yy]$ ]]; then
    echo "Cancelled. Run ./scripts/release-undo.sh to reset changes."
    exit 0
fi

git switch -c "$BRANCH"
git add "${RELEASE_FILES[@]}" "${NOTES[@]}"
git commit -s -m "$TITLE"
echo -e "${GREEN}✓ Committed $TITLE on $BRANCH${NC}"

git push -u origin "$BRANCH"

BODY=$(mktemp)
{
    echo "Merging this pull request releases:"
    echo ""
    for pkg in $BUMPED; do
        NAME=$(node -p "require('./packages/$pkg/package.json').name")
        echo "- \`$NAME@$(pkg_version "$pkg")\` (tag \`$(tag_prefix "$pkg")$(pkg_version "$pkg")\`)"
    done
    echo ""
    echo "After the merge, the [Release workflow](https://github.com/$REPO/actions/workflows/release.yml) runs the checks and waits for approval of the \`Release\` environment. Then it tags each package, publishes it to npm (and, for the server, the image to ghcr.io), and creates its GitHub Release from the notes file."
    echo ""
    echo "The release notes below are the GitHub Release bodies. Edit them under \`.github/release-notes/\` on this branch to change them."
    for NOTE in "${NOTES[@]}"; do
        echo ""
        echo "---"
        echo ""
        cat "$NOTE"
    done
} > "$BODY"

PR_URL=$(gh pr create --repo "$REPO" --base main --head "$BRANCH" \
    --title "$TITLE" --body-file "$BODY")
rm -f "$BODY"

echo ""
echo -e "${GREEN}✓ Release PR opened: $PR_URL${NC}"
echo ""
echo -e "${BLUE}Next steps:${NC}"
echo "  1. Review and merge the PR"
echo "  2. Approve the Release environment:"
echo -e "     ${GREEN}https://github.com/$REPO/actions/workflows/release.yml${NC}"
