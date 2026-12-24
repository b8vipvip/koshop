import fs from 'node:fs';

const requiredJobs = [
  'Deployment safety regression',
  'PHP regression (PHP 8.2)',
  'PHP regression (PHP 8.4)',
  'Seller console build',
  'Buyer storefront build',
  'Dujiao-Next admin build',
  'Dujiao-Next API tests',
];

function checkRunIdentity(run, sha) {
  if (!run || !Number.isSafeInteger(run.databaseId) || run.databaseId <= 0 ||
      run.headSha !== sha || run.headBranch !== 'main' || run.event !== 'push' ||
      typeof run.status !== 'string') {
    throw new Error('Unexpected or incomplete main-push CI run identity.');
  }
}

function checkSuccess(run) {
  if (run.status !== 'completed' || run.conclusion !== 'success') {
    throw new Error('Latest exact main-push CI run is not successfully completed.');
  }
}

function selectRun(runs, sha) {
  if (!Array.isArray(runs) || runs.length === 0) throw new Error('No exact main-push CI run found.');
  for (const run of runs) {
    checkRunIdentity(run, sha);
    if (typeof run.createdAt !== 'string' || !Number.isFinite(Date.parse(run.createdAt))) {
      throw new Error('CI run creation time is missing or invalid.');
    }
    if (run.status !== 'completed') throw new Error('An exact main-push CI run is still unresolved.');
  }
  const latest = [...runs].sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || b.databaseId - a.databaseId)[0];
  checkSuccess(latest);
  return latest.databaseId;
}

function verifyJobs(run, sha, expectedId) {
  checkRunIdentity(run, sha);
  if (String(run.databaseId) !== expectedId) throw new Error('Selected CI run ID changed.');
  checkSuccess(run);
  if (!Array.isArray(run.jobs)) throw new Error('CI job evidence is missing.');
  for (const name of requiredJobs) {
    const matches = run.jobs.filter(job => job && job.name === name);
    if (matches.length !== 1 || matches[0].status !== 'completed' || matches[0].conclusion !== 'success') {
      throw new Error('Required release CI job is missing, duplicated or not successful: ' + name);
    }
  }
}

try {
  const [mode, sha, id] = process.argv.slice(2);
  if (!/^[a-f0-9]{40}$/.test(sha ?? '')) throw new Error('Expected an exact Git commit SHA.');
  const input = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (mode === 'select') {
    console.log(selectRun(input, sha));
  } else if (mode === 'verify' && /^[1-9]\d*$/.test(id ?? '')) {
    verifyJobs(input, sha, id);
    console.log('Verified exact main-push CI and all ' + requiredJobs.length + ' required jobs for ' + sha + '.');
  } else throw new Error('Invalid release CI verification arguments.');
} catch (error) {
  console.error('Release gate failed: ' + error.message);
  process.exitCode = 1;
}
