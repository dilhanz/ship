/**
 * go-path reliability invariants (v5.11.0).
 *
 * The turn-cap parity of the long-running agents, the transport-error
 * predicate evaluated as written, and a parse check of the workflow script.
 * The workflow's behaviour under outages is executed in
 * tests/go-path-reliability-adversarial.test.js and -carried.test.js.
 */

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(repoRoot, rel), 'utf8');
const wf = () => readSrc('ship/workflows/go.workflow.js');

describe('turn-cap parity across the long-running agents', () => {
  it('the verifier runs at 80 and the other three share a cap of 60', () => {
    // The verifier sat at 40 while the other three ran at 60 — the agent with
    // the largest workload had the smallest budget. Assert on the *set* of the
    // other three, not on separate literals: the point is that their parity
    // cannot drift again.
    //
    // The verifier is pinned separately at exactly 80 (verify-checklist-gate
    // CONTEXT.md NFR, performance/budget): the trial merge and the verify
    // checklist run before the discretionary tests, so its cap rises 60 → 80
    // and those gates must not starve Stage 3.
    const capOf = (a) => {
      const front = readSrc(`agents/${a}.md`).split('---')[1];
      const m = /^maxTurns:\s*(\d+)$/m.exec(front);
      assert.ok(m, `agents/${a}.md must declare maxTurns in its frontmatter`);
      return Number(m[1]);
    };
    assert.equal(capOf('ship-verifier'), 80,
      'the verifier cap must be exactly 80 — its gates run before the discretionary tests');
    const agents = ['ship-reviewer', 'ship-builder', 'ship-plan-reviewer'];
    const caps = {};
    for (const a of agents) caps[a] = capOf(a);
    const distinct = new Set(Object.values(caps));
    assert.equal(distinct.size, 1,
      `the other three long-running agents must share one turn cap, got ${JSON.stringify(caps)}`);
    assert.equal([...distinct][0], 60,
      `the shared cap must be 60 — a real review costs ~33 turns, got ${JSON.stringify(caps)}`);
  });
});

describe('transport failures are classified apart from spent rounds', () => {
  it('the transport predicate classifies real outage messages, and only those', () => {
    // Evaluate the predicate as written rather than grepping for its patterns:
    // a regex that is present but never reached would pass a grep.
    const src = wf();
    const block = src.slice(src.indexOf('const TRANSPORT_PATTERNS'), src.indexOf('let lastFailure'));
    assert.ok(block.includes('isTransportError'), 'the predicate must sit with its pattern table');
    const isTransportError = new Function(`${block}\nreturn isTransportError`)();

    for (const message of [
      'API Error: ENOTFOUND api.anthropic.com',
      'read ECONNRESET',
      'connect ETIMEDOUT 1.2.3.4:443',
      'connect ECONNREFUSED',
      'getaddrinfo EAI_AGAIN',
      'TypeError: fetch failed',
      'socket hang up',
      'API is temporarily Overloaded',
      'API error: 503 Service Unavailable',
    ]) {
      assert.equal(isTransportError(new Error(message)), true,
        `"${message}" is an outage, not a spent round`);
    }

    for (const message of [
      'subagent completed without calling StructuredOutput',
      'agent stopped at maxTurns',
      'Error: invalid schema property',
      '',
    ]) {
      assert.equal(isTransportError(new Error(message)), false,
        `"${message}" is an agent failure — classifying it as transport would refund a spent round`);
    }
  });
});

describe('the go workflow still parses', () => {
  it('node --check passes on go.workflow.js', () => {
    const r = spawnSync(process.execPath, ['--check', path.join(repoRoot, 'ship/workflows/go.workflow.js')], { encoding: 'utf8' });
    assert.equal(r.status, 0, `go.workflow.js must parse: ${r.stderr}`);
  });
});
