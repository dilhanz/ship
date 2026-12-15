'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const readSrc = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function frontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  return m ? m[1] : '';
}

describe('build-context-diet — builder agent', () => {
  const c = readSrc('agents/ship-builder.md');

  it('frontmatter maxTurns: 60 is unchanged', () => {
    assert.match(frontmatter(c), /^maxTurns: 60$/m);
  });
});

describe('build-context-diet — reviewer agent', () => {
  const c = readSrc('agents/ship-reviewer.md');

  it('frontmatter maxTurns: 60 is unchanged', () => {
    assert.match(frontmatter(c), /^maxTurns: 60$/m);
  });
});
