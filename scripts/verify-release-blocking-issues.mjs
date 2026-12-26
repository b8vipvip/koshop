import fs from 'node:fs';

try {
  const [mode, rawNumber] = process.argv.slice(2);
  if (mode !== 'verify' || !/^[1-9][0-9]*$/.test(rawNumber ?? '')) {
    throw new Error('Expected: verify <issue-number>.');
  }
  const expected = Number(rawNumber);
  const issue = JSON.parse(fs.readFileSync(0, 'utf8'));
  if (!issue || typeof issue !== 'object' || Array.isArray(issue) ||
      issue.number !== expected || typeof issue.title !== 'string' ||
      typeof issue.state !== 'string' || Object.hasOwn(issue, 'pull_request')) {
    throw new Error('GitHub returned an unexpected issue identity.');
  }
  if (issue.state !== 'closed') {
    throw new Error('Blocking P0 issue #' + expected + ' remains open: ' + issue.title);
  }
  console.log('Verified blocking P0 issue #' + expected + ' is closed.');
} catch (error) {
  console.error('Release blocker gate failed: ' + error.message);
  process.exitCode = 1;
}
