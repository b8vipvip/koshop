#!/usr/bin/env bash
set -euo pipefail

repo="${GITHUB_REPOSITORY:?GITHUB_REPOSITORY is required}"
# Keep this list intentionally explicit. A blocking issue is removed only
# after its production acceptance evidence has been reviewed and the issue
# has been closed by an authorized maintainer.
blocking_issues=(614)

for number in "${blocking_issues[@]}"; do
  gh api "repos/${repo}/issues/${number}" \
    | node scripts/verify-release-blocking-issues.mjs verify "${number}"
done
