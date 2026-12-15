/**
 * /ship:finish — the PR stamp.
 *
 * Two halves:
 *
 * - **Documented contract** — the stamp stays a Bash operation (finish holds
 *   neither Write nor Edit, by design).
 * - **Executable behaviour** — the skill calls `ship/finish-record.cjs stamp`,
 *   so the helper is run directly. It replaced an inline `node -e` program,
 *   which a worktree-isolated session refused as too complex to verify.
 *
 * Scoped to the canonical `skills/` tree only — never the legacy `.claude/`
 * mirrors.
 */

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const SKILL_PATH = path.join(ROOT, 'skills', 'finish', 'SKILL.md');
const skill = fs.readFileSync(SKILL_PATH, 'utf8').replace(/\r\n/g, '\n');

describe('finish PR stamp — documented contract', () => {
  it('stays a Bash operation — finish holds neither Write nor Edit', () => {
    const frontmatter = skill.match(/^---\n([\s\S]*?)\n---/)[1];
    const tools = frontmatter.match(/^allowed-tools:\s*(.*)$/m)[1];
    assert.ok(!/\bWrite\b/.test(tools), 'finish must not hold Write');
    assert.ok(!/\bEdit\b/.test(tools), 'finish must not hold Edit');
  });
});

describe('finish PR stamp — executable behaviour', () => {
  const { stamp: stampRecord } = require(path.join(ROOT, 'ship', 'finish-record.cjs'));
  const URL = 'https://github.com/dilhanz/ship/pull/29';

  let dir;
  let ctx;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-pr-stamp-'));
    fs.mkdirSync(path.join(dir, '.planning', 'features', 'f'), { recursive: true });
    ctx = path.join(dir, '.planning', 'features', 'f', 'CONTEXT.md');
  });

  afterEach(() => {
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const stamp = (url = URL) => stampRecord('f', 'pr', url, { cwd: dir });

  const frontmatterOf = (s) => {
    const m = s.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    assert.ok(m, 'stamped file must still open with a frontmatter block');
    return m[1];
  };

  it('inserts pr: directly after status: and leaves every other byte alone', () => {
    const before =
      '---\nfeature: "squash-merge-detection"\nstatus: done\ncreated: "2026-08-29"\n---\n\n## Problem\n\nBody text.\n';
    fs.writeFileSync(ctx, before);

    assert.equal(stamp().ok, true);
    assert.equal(
      fs.readFileSync(ctx, 'utf8'),
      before.replace('status: done\n', `status: done\npr: ${URL}\n`)
    );
  });

  it('replaces an existing pr: line rather than adding a second one', () => {
    fs.writeFileSync(ctx, '---\nfeature: "f"\nstatus: done\n---\n\nBody\n');

    assert.equal(stamp().ok, true);
    const second = 'https://github.com/dilhanz/ship/pull/30';
    assert.equal(stamp(second).ok, true);

    const out = fs.readFileSync(ctx, 'utf8');
    assert.equal((out.match(/^pr:/gm) || []).length, 1, 'exactly one pr: line');
    assert.match(out, new RegExp(`^pr: ${second.replace(/\//g, '\\/')}$`, 'm'));
    assert.ok(!out.includes(URL), 'the stale URL is gone, not kept beside the new one');
  });

  it('appends pr: to the frontmatter when there is no status: line', () => {
    fs.writeFileSync(ctx, '---\nfeature: "f"\ncreated: "2026-08-29"\n---\n\nBody\n');

    assert.equal(stamp().ok, true);
    assert.match(
      frontmatterOf(fs.readFileSync(ctx, 'utf8')),
      new RegExp(`^pr: ${URL.replace(/\//g, '\\/')}$`, 'm'),
      'the field lands inside the frontmatter block, not in the body'
    );
  });

  it('reports failure and changes nothing when there is no frontmatter block', () => {
    const before = '# Just a document\n\nNo frontmatter here.\n';
    fs.writeFileSync(ctx, before);

    assert.equal(stamp().ok, false, 'an unstampable file must report failure');
    assert.equal(fs.readFileSync(ctx, 'utf8'), before);
  });

  it('reports failure and writes no pr: line when the URL is empty or not a URL', () => {
    // Neither `gh pr create` nor the `gh pr view` fallback produced a URL. A
    // literal `pr: ` line with no value would be a false record.
    const before = '---\nfeature: "f"\nstatus: done\n---\n\nBody\n';
    fs.writeFileSync(ctx, before);

    assert.equal(stamp('').ok, false);
    assert.equal(stamp('no pull request found').ok, false);
    assert.equal(fs.readFileSync(ctx, 'utf8'), before);
  });

  it('parses CRLF frontmatter', () => {
    fs.writeFileSync(ctx, '---\r\nfeature: "f"\r\nstatus: done\r\n---\r\n\r\nBody\r\n');

    assert.equal(stamp().ok, true);
    assert.match(
      frontmatterOf(fs.readFileSync(ctx, 'utf8')),
      new RegExp(`^pr: ${URL.replace(/\//g, '\\/')}$`, 'm'),
      'CRLF frontmatter is stamped, not rejected'
    );
  });

  it('the CLI prints one JSON line and exits 0 even on failure', () => {
    fs.writeFileSync(ctx, '# no frontmatter\n');
    const run = spawnSync(
      process.execPath,
      [path.join(ROOT, 'ship', 'finish-record.cjs'), 'stamp', 'f', 'pr', URL],
      { cwd: dir, encoding: 'utf8' }
    );
    assert.equal(run.status, 0);
    assert.equal(JSON.parse(run.stdout).ok, false);
  });
});
