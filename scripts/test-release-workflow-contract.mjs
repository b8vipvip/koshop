import assert from 'node:assert/strict';
import fs from 'node:fs';

const read = (path) => fs.readFileSync(path, 'utf8');
const version = read('VERSION').trim();
const releaseWorkflow = read('.github/workflows/release.yml');
const ciWorkflow = read('.github/workflows/ci.yml');
const goMod = read('third_party/dujiao-next/api/go.mod');
const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php');

assert.match(version, /^\d+\.\d+\.\d+$/, 'VERSION must be a semantic product version');
assert.match(releaseWorkflow, /koshop-v\*/, 'release workflow must be tag-triggered');
assert.match(releaseWorkflow, /contents:\s*write[\s\S]*actions:\s*read/, 'release workflow needs release and Actions read permissions');
assert.match(releaseWorkflow, /gh run list --workflow ci\.yml --commit "\$GITHUB_SHA"/, 'release must require CI for the exact tagged commit');
assert.match(releaseWorkflow, /product_version="\$\(tr -d '\\r\\n' < \.\.\/\.\.\/\.\.\/VERSION\)"/, 'Go build must read the root product VERSION from the API working directory');
assert.match(releaseWorkflow, /-X github\.com\/dujiao-next\/internal\/version\.Version=v\$\{product_version\}/, 'Go API binary must embed the coordinated product version');

const moduleName = goMod.match(/^module\s+(\S+)/m)?.[1];
const dbVersion = Number(updater.match(/const DB_VERSION\s*=\s*(\d+)/)?.[1]);
const lhcRelease = Number(updater.match(/const LHC_RELEASE\s*=\s*(\d+)/)?.[1]);
assert.ok(moduleName, 'Go module name must be discoverable for the release manifest');
assert.ok(Number.isInteger(dbVersion) && dbVersion >= 358, 'LHC DB_VERSION must be present and current');
assert.ok(Number.isInteger(lhcRelease) && lhcRelease > 0, 'LHC_RELEASE must be present and numeric');

assert.ok(releaseWorkflow.includes('match(/const DB_VERSION = (\\\\d+)/)'), 'manifest DB_VERSION parser must use the correct regex escape');
assert.ok(releaseWorkflow.includes('match(/const LHC_RELEASE = (\\\\d+)/)'), 'manifest LHC_RELEASE parser must use the correct regex escape');
for (const asset of ['assets/buyer', 'assets/admin', 'assets/admin-fullstack', 'assets/seller', 'dujiao-api-linux-$arch', 'RELEASE-MANIFEST.json']) {
  assert.ok(releaseWorkflow.includes(asset), 'release bundle is missing expected asset: ' + asset);
}
assert.match(releaseWorkflow, /sha256sum/, 'release bundle must publish SHA-256 checksums');
assert.match(releaseWorkflow, /fail_on_unmatched_files:\s*true/, 'release must fail if a declared asset is missing');
assert.match(ciWorkflow, /test-release-workflow-contract\.mjs/, 'main CI must execute this release contract test');

console.log(JSON.stringify({ version, moduleName, dbVersion, lhcRelease, result: 'release workflow contract passed' }));
