const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const helper = require(path.join(__dirname, '..', 'ship', 'auto-run.cjs'));
const readSrc = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8').replace(/\r\n/g, '\n');

// Fixes for the low findings the verifier left open, plus the round cap on
// Route's continue row.

function scratch(slug) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'auto-run-hard-'));
  const dir = path.join(cwd, '.planning', 'features', slug);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'CONTEXT.md'), '---\nstatus: plan-verified\n---\n');
  fs.writeFileSync(path.join(dir, 'PLAN.md'), '<task id="9" status="pending">\n  <name>Fix</name>\n</task>\n');
  return { cwd, dir };
}

describe('auto-run — post-verify hardening (helper)', () => {
  it('an orphaned lock is taken over within the wait instead of failing the command', () => {
    const { cwd, dir } = scratch('demo');
    assert.equal(helper.start('demo', { session: 's1', cwd }).ok, true);
    fs.writeFileSync(path.join(dir, 'AUTO.json.lock'), '');
    const r = helper.setWorkflow('demo', 'build', 't1', { cwd });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.existsSync(path.join(dir, 'AUTO.json.lock')), false);
  });

  it('verdict repeated for the same VERIFY.md returns the stored decision and spends nothing', () => {
    const { cwd, dir } = scratch('demo');
    assert.equal(helper.start('demo', { session: 's1', cwd }).ok, true);
    fs.writeFileSync(path.join(dir, 'VERIFY.md'), 'verify one\n');
    const a = helper.verdict('demo', 4, { cwd });
    const b = helper.verdict('demo', 4, { cwd });
    assert.equal(a.next, 'fix-round');
    assert.equal(a.repeated, undefined);
    assert.equal(b.next, 'fix-round');
    assert.equal(b.repeated, true);
    assert.equal(b.used, 1);
    assert.equal(b.trend, '4');

    fs.writeFileSync(path.join(dir, 'VERIFY.md'), 'verify two\n');
    const c = helper.verdict('demo', 4, { cwd });
    assert.equal(c.next, 'stop');
    assert.equal(c.reason, 'not shrinking');
    assert.equal(c.trend, '4→4');
  });

  it('without a VERIFY.md every verdict call still counts', () => {
    const { cwd } = scratch('demo');
    helper.start('demo', { session: 's1', cwd });
    assert.equal(helper.verdict('demo', 4, { cwd }).next, 'fix-round');
    assert.equal(helper.verdict('demo', 4, { cwd }).reason, 'not shrinking');
  });

  it('the slug "." is rejected and touches nothing', () => {
    const { cwd } = scratch('demo');
    assert.equal(helper.get('.', { cwd }).ok, false);
    assert.equal(helper.end('.', { cwd }).ok, false);
    assert.equal(fs.existsSync(path.join(cwd, '.planning', 'features', 'AUTO.json.lock')), false);
  });
});
