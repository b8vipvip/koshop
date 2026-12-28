import assert from 'node:assert/strict';
import fs from 'node:fs';
import {spawnSync} from 'node:child_process';
import os from 'node:os';
import path from 'node:path';

const read = (path) => fs.readFileSync(path, 'utf8');
const version = read('VERSION').trim();
const releaseWorkflow = read('.github/workflows/release.yml');
const ciWorkflow = read('.github/workflows/ci.yml');
const goMod = read('third_party/dujiao-next/api/go.mod');
const updater = read('third_party/live-helper-chat/lhc_web/lib/core/lhcore/lhupdate.php');
const gate = read('scripts/verify-release-github-ci.sh');

assert.match(version, /^\d+\.\d+\.\d+$/, 'VERSION must be a semantic product version');
assert.match(releaseWorkflow, /koshop-v\*/, 'release workflow must be tag-triggered');
assert.match(releaseWorkflow, /contents:\s*write[\s\S]*actions:\s*read/, 'release workflow needs release and Actions read permissions');
assert.match(gate, /gh run list --workflow ci\.yml --commit "\$sha" --branch main --event push/, 'release requires main-push CI for the exact tagged commit');
assert.match(gate, /git merge-base --is-ancestor "\$sha" refs\/remotes\/origin\/main/, 'release commit must be reachable from main');
assert.equal((releaseWorkflow.match(/bash scripts\/verify-release-github-ci\.sh/g)||[]).length, 2, 'release checks both before build and before publish');
const blockingIssueGate = read('scripts/verify-release-blocking-issues.sh');
const blockingIssueVerifier = read('scripts/verify-release-blocking-issues.mjs');
assert.match(releaseWorkflow, /issues:\s*read/, 'release workflow needs read-only issue state permission');
assert.equal((releaseWorkflow.match(/bash scripts\/verify-release-blocking-issues\.sh/g)||[]).length, 2, 'blocking P0 issue state must be checked before build and before publication');
assert.match(blockingIssueGate, /gh api "repos\/\$repo\/issues\/\$number"/, 'release gate must query the exact repository issue');
assert.match(blockingIssueVerifier, /state !== 'closed'/, 'an open P0 issue must block release');
assert.match(gate, /gh run view "\$run_id" --json databaseId,headSha,headBranch,event,status,conclusion,jobs/, 'release checks exact run and required job evidence');
assert.match(releaseWorkflow, /product_version="\$\(tr -d '\\r\\n' < \.\.\/\.\.\/\.\.\/VERSION\)"/, 'Go build must read the root product VERSION from the API working directory');
assert.match(releaseWorkflow, /-X github\.com\/dujiao-next\/internal\/version\.Version=v\$\{product_version\}/, 'Go API binary must embed the coordinated product version');

assert.match(read('docs/deploy/AFFILIATE_WITHDRAW_IDENTITY.md'), /AFFILIATE_WITHDRAW_SCHEMA_CHECK\.sql/, 'withdrawal deployment guide must link the read-only schema evidence');
const withdrawalSchemaCheck = read('docs/deploy/AFFILIATE_WITHDRAW_SCHEMA_CHECK.sql');
assert.equal((withdrawalSchemaCheck.match(/CHARACTER_MAXIMUM_LENGTH = 64/g)||[]).length, 2, 'both withdrawal identity columns must retain exact 64-character widths');
assert.equal((withdrawalSchemaCheck.match(/IS_NULLABLE = 'YES'/g)||[]).length, 2, 'both withdrawal identity columns must preserve nullable legacy compatibility');
assert.match(withdrawalSchemaCheck, /information_schema\.COLUMNS/i, 'withdrawal schema check must verify columns read-only');
assert.match(withdrawalSchemaCheck, /information_schema\.STATISTICS/i, 'withdrawal schema check must verify the unique request-key index');
assert.match(withdrawalSchemaCheck, /MAX\(SUB_PART\) IS NULL/i, 'withdrawal unique index must cover the full request key');
assert.match(withdrawalSchemaCheck, /withdrawal_and_commission_tables_innodb/i, 'withdrawal reservation and commission tables must support transactional row locks');
assert.match(withdrawalSchemaCheck, /malformed_keyed_request_identity/i, 'withdrawal schema check must validate keyed request and digest formats');
assert.match(withdrawalSchemaCheck, /orphaned_legacy_request_digests/i, 'withdrawal schema check must reject non-empty digests without a request key');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('orphaned_legacy_request_digests'), 'MariaDB fixture must inject and reject orphaned legacy request digests');
assert.match(withdrawalSchemaCheck, /BINARY status <> BINARY 'abandoned_before_submit'/i, 'abandon digest marker must not be accepted on a financial request');
assert.match(withdrawalSchemaCheck, /BINARY request_key NOT REGEXP/i, 'request keys must be checked case-sensitively as lowercase SHA-256 hex');
assert.match(withdrawalSchemaCheck, /BINARY COALESCE\(request_digest/i, 'request digests and abandon marker must be checked case-sensitively');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('request_digest VARCHAR(64) NULL'), 'MariaDB fixture must model the nullable digest column from the ORM');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('VALUES (?, NULL, 1'), 'nullable digest on a keyed request must be covered as malformed identity data');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('MODIFY request_digest VARCHAR(64) NOT NULL'), 'MariaDB fixture must reject a non-nullable digest schema drift');
assert.match(read('third_party/dujiao-next/api/internal/service/affiliate_withdraw_request_identity_test.go'), /TestAffiliateWithdrawIdentityORMColumnsRemainNullable/, 'ORM-generated withdrawal identity columns must remain nullable');
assert.match(read('third_party/dujiao-next/api/internal/service/affiliate_withdraw_request_identity_test.go'), /column\.Length\(\)[\s\S]*length != 64/, 'ORM-generated withdrawal identity columns must retain exact VARCHAR(64) widths');
assert.match(read('third_party/dujiao-next/api/internal/service/affiliate_withdraw_request_identity_test.go'), /repeated migration changed legacy NULL identities[\s\S]*repeated migration changed permanent abandon fence/, 'repeated ORM migrations must preserve legacy NULL rows and permanent abandon fences');
assert.match(withdrawalSchemaCheck, /BINARY w\.status <> BINARY/i, 'abandon status must be canonical and case-sensitive');
assert.match(withdrawalSchemaCheck, /COALESCE\(w\.amount, -1\) <> 0/i, 'abandon fence integrity must fail closed on NULL amount');
assert.match(withdrawalSchemaCheck, /COALESCE\(w\.reject_reason, ''\) <> ''/i, 'abandon fence integrity must reject unexpected rejection metadata');
assert.match(withdrawalSchemaCheck, /w\.affiliate_profile_id IS NULL OR w\.affiliate_profile_id = 0/i, 'abandon fence integrity must require a valid affiliate profile identity');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('$zeroProfileFenceKey'), 'MariaDB fixture must reject an abandon fence without a profile identity');
assert.ok(read('scripts/test-affiliate-withdraw-schema-check.php').includes('unexpected rejection metadata'), 'MariaDB fixture must reject a non-empty abandon fence rejection reason');
assert.match(withdrawalSchemaCheck, /duplicate_non_null_request_keys/i, 'withdrawal schema check must report duplicate request keys');
assert.match(withdrawalSchemaCheck, /malformed_or_commission_bound_abandon_fences/i, 'withdrawal schema check must verify permanent abandon fences');
assert.doesNotMatch(withdrawalSchemaCheck, /\b(INSERT|UPDATE|DELETE|REPLACE|ALTER|DROP|CREATE|TRUNCATE|CALL|LOCK|UNLOCK)\b/i, 'withdrawal schema evidence must remain read-only');
const moduleName = goMod.match(/^module\s+(\S+)/m)?.[1];
const dbVersion = Number(updater.match(/const DB_VERSION\s*=\s*(\d+)/)?.[1]);
const lhcRelease = Number(updater.match(/const LHC_RELEASE\s*=\s*(\d+)/)?.[1]);
assert.ok(moduleName, 'Go module name must be discoverable for the release manifest');
assert.ok(Number.isInteger(dbVersion) && dbVersion >= 358, 'LHC DB_VERSION must be present and current');
assert.ok(Number.isInteger(lhcRelease) && lhcRelease > 0, 'LHC_RELEASE must be present and numeric');

assert.ok(releaseWorkflow.includes('match(/const DB_VERSION = (\\d+)/)'), 'manifest DB_VERSION parser must use the correct regex escape');
assert.ok(releaseWorkflow.includes('match(/const LHC_RELEASE = (\\d+)/)'), 'manifest LHC_RELEASE parser must use the correct regex escape');
for (const asset of ['assets/buyer', 'assets/admin', 'assets/admin-fullstack', 'assets/seller', 'dujiao-api-linux-$arch', 'RELEASE-MANIFEST.json']) {
  assert.ok(releaseWorkflow.includes(asset), 'release bundle is missing expected asset: ' + asset);
}
assert.match(releaseWorkflow, /sha256sum/, 'release bundle must publish SHA-256 checksums');
assert.match(releaseWorkflow, /fail_on_unmatched_files:\s*true/, 'release must fail if a declared asset is missing');
assert.match(ciWorkflow, /test-release-workflow-contract\.mjs/, 'main CI must execute this release contract test');

console.log(JSON.stringify({ version, moduleName, dbVersion, lhcRelease, result: 'release workflow contract passed' }));

const sha='a'.repeat(40);
const base={headSha:sha,headBranch:'main',event:'push',status:'completed',conclusion:'success',createdAt:'2026-01-01T00:00:00Z',databaseId:10};
const later={...base,databaseId:11,createdAt:'2026-01-02T00:00:00Z'};
function execute(mode, data, id) {
  return spawnSync(process.execPath,['scripts/verify-release-ci.mjs',mode,sha,...(id!==undefined?[String(id)]:[])],{input:JSON.stringify(data),encoding:'utf8'});
}
assert.equal(execute('select',[later,base]).stdout.trim(),'11');
assert.equal(execute('select',[base,later]).stdout.trim(),'11');
for(const invalid of [
  [], [base,{...later,status:'in_progress',conclusion:null}], [base,{...later,conclusion:'failure'}],
  [{...base,status:'queued'},later], [{...base,event:'pull_request'}], [{...base,headBranch:'feature'}],
  [{...base,headSha:'b'.repeat(40)}], [{...base,createdAt:null}], [null]
])assert.notEqual(execute('select',invalid).status,0,'invalid CI list must fail closed');

const jobNames=['Deployment safety regression','PHP regression (PHP 8.2)','PHP regression (PHP 8.4)','Seller console build','Buyer storefront build','Dujiao-Next admin build','Dujiao-Next API tests'];
const jobs=jobNames.map(name=>({name,status:'completed',conclusion:'success'}));
const verified={...later,jobs};
assert.equal(execute('verify',verified,11).status,0);
for(const invalid of [
  {...verified,status:'in_progress'}, {...verified,conclusion:'failure'}, {...verified,databaseId:10},
  {...verified,jobs:[]}, {...verified,jobs:jobs.slice(1)},
  {...verified,jobs:[...jobs,{...jobs[0]}]},
  {...verified,jobs:[{...jobs[0],conclusion:'skipped'},...jobs.slice(1)]},
  {...verified,jobs:[{...jobs[0],status:'in_progress'},...jobs.slice(1)]},
  {...verified,headBranch:'feature'}
])assert.notEqual(execute('verify',invalid,11).status,0,'required release job evidence must fail closed');
console.log('PASS exact main-push release CI gate and all seven required jobs.');

const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'koshop-release-gate-'));
try {
  fs.writeFileSync(path.join(tmp,'git'),`#!/usr/bin/env bash
set -eu
if [[ "\${1-}" == rev-parse && "\${2-}" == HEAD ]]; then printf '%s\n' "$FIXTURE_HEAD"; exit 0; fi
if [[ "\${1-}" == merge-base && "\${2-}" == --is-ancestor && "\${3-}" == "$GITHUB_SHA" && "\${4-}" == refs/remotes/origin/main ]]; then [[ "$FIXTURE_ANCESTRY" == yes ]]; exit; fi
exit 99
`,{mode:0o700});
  fs.writeFileSync(path.join(tmp,'gh'),`#!/usr/bin/env bash
set -eu
if [[ "\${1-}" == run && "\${2-}" == list ]]; then printf '%s' "$FIXTURE_LIST"; exit 0; fi
if [[ "\${1-}" == run && "\${2-}" == view && "\${3-}" == 11 ]]; then printf '%s' "$FIXTURE_VIEW"; exit 0; fi
exit 99
`,{mode:0o700});
  const runGate=(overrides={})=>spawnSync('bash',['scripts/verify-release-github-ci.sh'],{
    encoding:'utf8',env:{...process.env,PATH:tmp+path.delimiter+process.env.PATH,GITHUB_SHA:sha,
      FIXTURE_HEAD:sha,FIXTURE_ANCESTRY:'yes',FIXTURE_LIST:JSON.stringify([base,later]),
      FIXTURE_VIEW:JSON.stringify(verified),...overrides}
  });
  assert.equal(runGate().status,0,'valid exact main ancestry and CI fixture must pass full gate');
  assert.notEqual(runGate({FIXTURE_HEAD:'b'.repeat(40)}).status,0,'checkout mismatch must fail');
  assert.notEqual(runGate({FIXTURE_ANCESTRY:'no'}).status,0,'non-main commit must fail before release');
  assert.notEqual(runGate({FIXTURE_LIST:JSON.stringify([base,{...later,status:'queued'}])}).status,0,'pending newest CI must fail');
  assert.notEqual(runGate({FIXTURE_VIEW:JSON.stringify({...verified,status:'in_progress'})}).status,0,'run changed between list and view must fail');
} finally { fs.rmSync(tmp,{recursive:true,force:true}); }
console.log('PASS release shell integration with isolated git/GitHub CLI fixtures.');


const verifyBlockingIssue=(issue)=>spawnSync(process.execPath,['scripts/verify-release-blocking-issues.mjs','verify','614'],{input:JSON.stringify(issue),encoding:'utf8'});
assert.equal(verifyBlockingIssue({number:614,title:'withdrawal protocol rollout',state:'closed'}).status,0);
for(const invalid of [
  {number:614,title:'withdrawal protocol rollout',state:'open'},
  {number:615,title:'wrong issue',state:'closed'},
  {number:614,title:'pull request',state:'closed',pull_request:{url:'https://example.invalid'}},
  {number:614,title:'missing state'},
  null,
]) assert.notEqual(verifyBlockingIssue(invalid).status,0,'open or malformed blocker evidence must fail closed');

const blockerTmp=fs.mkdtempSync(path.join(os.tmpdir(),'koshop-release-blocker-'));
try {
  const issueFile=path.join(blockerTmp,'issue.json');
  const fakeGh = [
    '#!/usr/bin/env bash',
    'set -eu',
    '[[ "$1" == api && "$2" == "repos/$GITHUB_REPOSITORY/issues/614" ]] || exit 99',
    'cat "$FIXTURE_ISSUE_FILE"',
  ].join('\n');
  fs.writeFileSync(path.join(blockerTmp,'gh'),fakeGh,{mode:0o700});
  const runBlocker=(issue)=> {
    fs.writeFileSync(issueFile,JSON.stringify(issue));
    return spawnSync('bash',['scripts/verify-release-blocking-issues.sh'],{
      encoding:'utf8',
      env:{...process.env,PATH:blockerTmp+path.delimiter+process.env.PATH,GITHUB_REPOSITORY:'b8vipvip/koshop',FIXTURE_ISSUE_FILE:issueFile}
    });
  };
  assert.equal(runBlocker({number:614,title:'withdrawal protocol rollout',state:'closed'}).status,0);
  assert.notEqual(runBlocker({number:614,title:'withdrawal protocol rollout',state:'open'}).status,0);
  assert.notEqual(runBlocker({number:614,title:'wrong response',state:'closed',pull_request:{}}).status,0);
} finally { fs.rmSync(blockerTmp,{recursive:true,force:true}); }
console.log('PASS blocking P0 issue gate rejects open or malformed issue state.');
