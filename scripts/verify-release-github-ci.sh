#!/usr/bin/env bash
set -euo pipefail

sha="${GITHUB_SHA:?GITHUB_SHA is required}"
if [[ "$(git rev-parse HEAD)" != "$sha" ]]; then
  echo "Release checkout does not match the tagged commit." >&2
  exit 1
fi
if ! git merge-base --is-ancestor "$sha" refs/remotes/origin/main; then
  echo "Tagged commit is not reachable from the verified main branch." >&2
  exit 1
fi

# In-progress reruns and PR-only results are not usable release evidence.
run_id="$(gh run list --workflow ci.yml --commit "$sha" --branch main --event push --limit 100 \
  --json databaseId,headSha,headBranch,event,status,conclusion,createdAt \
  | node scripts/verify-release-ci.mjs select "$sha")"

# Re-read the selected run including each required job. A rerun may have
# started since listing; fail closed unless this exact attempt is green.
gh run view "$run_id" --json databaseId,headSha,headBranch,event,status,conclusion,jobs \
  | node scripts/verify-release-ci.mjs verify "$sha" "$run_id"
