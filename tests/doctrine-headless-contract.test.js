/**
 * Headless-mode contract examples — adversarial verification.
 *
 * The doc's JSON examples ARE the contract external callers copy from, so
 * they must machine-parse and match the schema the doc itself specifies.
 *
 * Scoped to the canonical `ship/` tree only.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');

const doc = readSrc('ship/docs/headless.md');

const OUTCOMES = [
  'done', 'needs-input', 'stuck', 'unresolved', 'blocked', 'infrastructure',
  'verify-fail', 'needs-context', 'exhausted', 'checkpoint', 'error',
];
const REQUIRED_FIELDS = ['schema_version', 'feature', 'outcome', 'status', 'timestamp', 'head', 'detail'];

const jsonBlocks = [...doc.matchAll(/```json\r?\n([\s\S]*?)\r?\n```/g)].map((m) => m[1]);
const shipOutcomeBlock = doc.match(/```ship_outcome\r?\n([\s\S]*?)\r?\n```/);

describe('headless contract — OUTCOME.json example is schema-valid', () => {
  it('the doc contains a parseable OUTCOME.json example', () => {
    assert.ok(jsonBlocks.length >= 1, 'expected at least one fenced json block');
    const example = JSON.parse(jsonBlocks[0]);
    for (const f of REQUIRED_FIELDS) {
      assert.ok(f in example, `example must carry required field ${f}`);
    }
    assert.equal(example.schema_version, 1, 'schema_version is the integer 1');
    assert.ok(OUTCOMES.includes(example.outcome), 'outcome must be one of the 11 words');
    assert.ok(!Number.isNaN(Date.parse(example.timestamp)), 'timestamp must be parseable ISO 8601');
    assert.match(example.head, /^[0-9a-f]{40}$/, 'head is a full git SHA');
  });

  it('questions_file appears exactly when the outcome is needs-input', () => {
    const example = JSON.parse(jsonBlocks[0]);
    if (example.outcome === 'needs-input') {
      assert.ok(typeof example.questions_file === 'string' && example.questions_file.includes('QUESTIONS.md'),
        'needs-input example must carry a questions_file pointing at QUESTIONS.md');
    } else {
      assert.ok(!('questions_file' in example), 'questions_file is needs-input-only');
    }
  });

  it('the ship_outcome fenced example parses and matches the same schema', () => {
    assert.ok(shipOutcomeBlock, 'the doc must show a fenced ship_outcome example');
    const example = JSON.parse(shipOutcomeBlock[1]);
    for (const f of REQUIRED_FIELDS) {
      assert.ok(f in example, `ship_outcome example must carry ${f}`);
    }
    assert.ok(OUTCOMES.includes(example.outcome));
    if (example.outcome !== 'needs-input') {
      assert.ok(!('questions_file' in example), 'questions_file is needs-input-only');
    }
  });
});

describe('headless contract — QUESTIONS.md embedded needs_input example', () => {
  it('the embedded needs_input JSON array parses and matches REPLAN_SCHEMA shape', () => {
    assert.ok(jsonBlocks.length >= 2, 'the QUESTIONS.md example must embed the raw needs_input json block');
    const arr = JSON.parse(jsonBlocks[1]);
    assert.ok(Array.isArray(arr) && arr.length >= 1, 'needs_input is a non-empty array');
    for (const entry of arr) {
      assert.equal(typeof entry.question, 'string');
      assert.ok(Array.isArray(entry.options) && entry.options.length >= 2 && entry.options.length <= 4,
        'each entry carries 2-4 options per REPLAN_SCHEMA');
      assert.equal(typeof entry.why_blocking, 'string');
    }
  });
});
