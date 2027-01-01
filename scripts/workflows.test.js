// @vitest-environment node
// Guards the CI hardening (#198), which a later edit could undo without any run failing. Plain text checks, no YAML parser.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const root = join(import.meta.dirname, '..');
const read = (...parts) => readFileSync(join(root, ...parts), 'utf8').replace(/\r\n/g, '\n');
const files = readdirSync(join(root, '.github', 'workflows')).filter((name) => /\.ya?ml$/.test(name));
const workflow = (name) => read('.github', 'workflows', name);
const swa = workflow(files.find((name) => name.startsWith('azure-static-web-apps-')));
// A job's text: from its key (2 spaces in) to the next job's key or the end of the file.
const job = (text, id) => text.split(`\n  ${id}:\n`)[1]?.split(/\n {2}[\w-]+:\n/)[0] ?? '';

describe('the workflows', () => {
  it.each(files)('%s pins every non-local action to a commit SHA, with the version in a comment', (name) => {
    const uses = workflow(name).split('\n').filter((line) => /^\s*(-\s+)?uses:/.test(line));
    const unpinned = uses.filter((line) => !/uses:\s+\.\//.test(line) && !/uses:\s+[^@\s]+@[0-9a-f]{40}\s+#\s*v\d+(\.\d+)*\s*$/.test(line));
    expect(unpinned).toEqual([]);
  });
});

describe('the Static Web Apps workflow', () => {
  it('gets the OIDC token from github-script\'s own core, with no npm install of @actions packages', () => {
    expect(swa).not.toMatch(/npm\s+(install|i|add)\b.*@actions\//);
    for (const id of ['build_and_deploy_job', 'close_pull_request_job']) expect(job(swa, id), id).toContain('await core.getIDToken()');
  });

  it('queues runs per PR or ref at workflow level, and cancels a running one only for pull requests', () => {
    expect(swa).toMatch(
      /^concurrency:\n {2}group: swa-\$\{\{ github\.event\.pull_request\.number \|\| github\.ref \}\}\n {2}cancel-in-progress: \$\{\{ github\.event_name == 'pull_request' \}\}\n/m,
    );
  });

  it.each(['build_and_deploy_job', 'close_pull_request_job'])('%s skips Dependabot pull requests', (id) => {
    // Joined with && at the top level, so it cannot be one branch of an ||.
    const condition = job(swa, id).match(/^ {4}if: (.*)$/m)?.[1] ?? '';
    expect(condition).toMatch(/(^|&& )github\.event\.pull_request\.user\.login != 'dependabot\[bot\]'( &&|$)/);
  });

  it('calls ci.yml, which must not join the caller\'s concurrency group (the called job would deadlock)', () => {
    expect(swa).toContain('uses: ./.github/workflows/ci.yml');
    expect(workflow('ci.yml')).not.toMatch(/group:\s*['"]?swa-/);
  });
});

// #256: the step limit must outlast the install script's worst case, or the retry it exists for is cut off.
describe('the browser install limits', () => {
  const script = read('scripts', 'install-playwright-browser.sh');
  const value = (pattern) => Number(script.match(pattern)[1]);
  // attempts x (limit + 5 s kill grace) + clear_apt (lock wait + 3 s + ~10 s dpkg repair) + the pause
  const worst = value(/^attempts=(\d+)/m) * (value(/PW_ATTEMPT_TIMEOUT:-(\d+)/) + 5) + value(/PW_LOCK_WAIT:-(\d+)/) + 13 + value(/PW_RETRY_SLEEP:-(\d+)/);
  const steps = files.flatMap((name) => [...workflow(name).matchAll(/run: bash scripts\/install-playwright-browser\.sh\n(?:\s+env:\n\s+\S.*\n)?\s+timeout-minutes: (\d+)/g)]
    .map((found) => [name, Number(found[1])]));

  it('every install step allows for the script\'s worst case', () => {
    expect(steps).toHaveLength(3); // e2e, and the two live smoke jobs
    for (const [name, minutes] of steps) expect(minutes * 60, name).toBeGreaterThan(worst);
  });

  it('the e2e job outlasts its step limits together, so a step reports before the job is cut', () => {
    const [limit, ...stepLimits] = [...job(workflow('ci.yml'), 'e2e').matchAll(/timeout-minutes: (\d+)/g)].map((found) => Number(found[1]));
    expect(stepLimits).toHaveLength(2);
    expect(limit).toBeGreaterThan(stepLimits[0] + stepLimits[1]);
  });
});

// #260: each commit is checked once. PRs into main and pushes to main run ci.yml through the SWA workflow, other PRs directly.
describe('the triggers', () => {
  // The `on:` block without comments and blank lines, so any added or lost trigger or filter shows.
  const triggers = (text) => text.match(/^on:\n((?:(?: .*)?\n)*)/m)[1].split('\n').filter((line) => line.trim() && !line.trim().startsWith('#')).join('\n');

  it('ci.yml runs for PRs into any branch but main, and when called: never on push', () => {
    expect(triggers(workflow('ci.yml'))).toBe('  pull_request:\n    branches-ignore: [main]\n  workflow_call:');
  });

  it('the SWA workflow tests pushes to main and PRs into main, and deploys only after the tests', () => {
    expect(triggers(swa)).toBe(
      '  push:\n    branches:\n      - main\n  pull_request:\n    types: [opened, synchronize, reopened, closed]\n    branches:\n      - main',
    );
    expect(job(swa, 'test')).toMatch(/^ {4}if: github\.event_name == 'push' \|\| \(github\.event_name == 'pull_request' && github\.event\.action != 'closed'\)$/m);
    expect(job(swa, 'test')).toMatch(/^ {4}uses: \.\/\.github\/workflows\/ci\.yml$/m);
    const deploy = job(swa, 'build_and_deploy_job');
    expect(deploy).toMatch(/^ {4}needs: test$/m);
    expect(deploy).not.toMatch(/^ {4}if: .*(always|cancelled|failure)\(\)/m); // would deploy past a failed test
  });
});

describe('the live smoke time limits', () => {
  // The margin is for the steps with no limit of their own: checkout, Node, npm ci and (post-deploy) the build.
  it.each([['the SWA workflow', swa, 3], ['live-smoke.yml', workflow('live-smoke.yml'), 2]])('%s: the job outlasts its step limits together', (_, text, count) => {
    const smoke = job(text, 'live_smoke');
    const limit = Number(smoke.match(/^ {4}timeout-minutes: (\d+)/m)[1]);
    const stepLimits = [...smoke.matchAll(/^ {8}timeout-minutes: (\d+)/gm)].map((found) => Number(found[1]));
    expect(stepLimits).toHaveLength(count);
    expect(limit).toBeGreaterThanOrEqual(stepLimits.reduce((sum, minutes) => sum + minutes) + 3);
  });
});

describe('dependabot.yml', () => {
  it.each(['npm', 'github-actions'])('updates %s from the repo root', (ecosystem) => {
    const entry = read('.github', 'dependabot.yml').split('- package-ecosystem: ').find((part) => part.startsWith(`${ecosystem}\n`));
    expect(entry).toMatch(/\n {4}directory: \/\n/);
    expect(entry).toMatch(/\n {4}schedule:\n {6}interval: \w+\n/);
  });
  // Majors are taken by hand (#223); minor and patch updates arrive as one grouped PR.
  it.each(['npm', 'github-actions'])('%s ignores every semver-major update and groups minor with patch', (ecosystem) => {
    const entry = read('.github', 'dependabot.yml').split('- package-ecosystem: ').find((part) => part.startsWith(`${ecosystem}\n`));
    expect(entry).toMatch(/\n {4}ignore:\n {6}- dependency-name: "\*"\n {8}update-types: \["version-update:semver-major"\]\n/);
    expect(entry).toMatch(/\n {4}groups:\n {6}[\w-]+:\n {8}update-types: \[minor, patch\]/);
  });
});
