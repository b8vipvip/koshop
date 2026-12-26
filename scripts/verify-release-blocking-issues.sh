#!/usr/bin/env bash
set -euo pipefail

: "${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
repo="$GITHUB_REPOSITORY"
# Keep this list intentionally explicit. A blocker is removed only after
# production acceptance evidence has been reviewed and the issue is closed.
blocking_issues=(614)

for number in "${blocking_issues[@]}"; do
  gh api "repos/$repo/issues/$number" \
    | node scripts/verify-release-blocking-issues.mjs verify "$number"
done
