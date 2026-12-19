import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const source = readFileSync(new URL('../.github/workflows/pr-ci-test.yml', import.meta.url), 'utf8');
test('workflow has only approved PR events, branch, read permission and bounded concurrency', () => {
  assert.match(source, /^on:\n  pull_request:\n    types: \[opened, synchronize, reopened, ready_for_review\]\n    branches: \[integration, main\]/m);
  assert.match(source, /^permissions:\n  contents: read\n/m);
  assert.equal((source.match(/permissions:/g) ?? []).length, 1);
  assert.doesNotMatch(source, /:\s*write\s*$|pull_request_target|workflow_run|workflow_dispatch|push:/im);
  assert.match(source, /group: pr-ci-test-\$\{\{ github.event.pull_request.number \|\| github.ref \}\}/);
  assert.match(source, /cancel-in-progress: true/);
  const timeouts = [...source.matchAll(/timeout-minutes: (\d+)/g)];
  assert.equal(timeouts.length, 1); assert.ok(Number(timeouts[0][1]) <= 10);
  assert.match(source, /if: github.event.pull_request.head.repo.full_name == github.repository && !github.event.pull_request.draft/);
  assert.match(source, /runs-on: ubuntu-latest/);
});
test('all actions pinned to supplied immutable revisions, credential persistence disabled', () => {
  const uses = [...source.matchAll(/uses: ([^\s]+) # (v[^\s]+)/g)];
  assert.equal(uses.length, (source.match(/uses:/g) ?? []).length); assert.equal(uses.length, 3);
  const approved = new Map([
    ['actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1', 'v7.0.1'],
    ['actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce', 'v7.2.0']]);
  for (const [, action, version] of uses) { assert.match(action, /@[0-9a-f]{40}$/); assert.equal(approved.get(action), version); }
  assert.equal((source.match(/persist-credentials: false/g) ?? []).length, 2);
  assert.match(source, /node-version: "24"/);
});
test('exact HEAD and merge candidate are independently verified/tested; summary is fixed text', () => {
  assert.equal((source.match(/run: node --test/g) ?? []).length, 2);
  assert.match(source, /ref: \$\{\{ github.event.pull_request.head.sha \}\}/);
  assert.match(source, /ref: \$\{\{ github.sha \}\}/);
  assert.match(source, /git show -s --format=%P HEAD/);
  assert.match(source, /\$EXPECTED_BASE \$EXPECTED_HEAD/);
  assert.match(source, /test "\$\(git rev-parse HEAD\)" = "\$EXPECTED_HEAD"/);
  assert.match(source, /GITHUB_STEP_SUMMARY/); assert.match(source, /success\/success\)/);
  assert.doesNotMatch(source, /secrets\.|deploy|curl|wget|npm|npx|pull_request\.(title|body)|head\.ref|eval\b/i);
  // No provider expressions inside run blocks: only env variables, quoted in shell.
  let inRun = false;
  for (const line of source.split('\n')) {
    if (/^        run:/.test(line)) inRun = true;
    else if (/^ {0,8}\S/.test(line)) inRun = false;
    if (inRun) assert.doesNotMatch(line, /\$\{\{/);
  }
});
test('gate stays pure and runtime has zero external dependencies', () => {
  const gate = readFileSync(new URL('../orchestrator/gate.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(gate, /node:(http|https|child_process|fs)|\bfetch\s*\(|\bimport\s*\(/);
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(pkg.dependencies, undefined); assert.equal(pkg.devDependencies, undefined);
});
