// graph-source.test.mjs — node --test webapp/graph-source.test.mjs
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GraphSources } from './graph-source.js';

const fakeNode = () => ({
  read: {},
  setGraphHandler(path, handler, reading) {
    if (handler) this.read[path] = [handler, reading];
    else delete this.read[path];
    return true;
  },
});

test('what a panel reads is asked to the node that plays, and to the next one', () => {
  const sources = new GraphSources();
  const panel = sources.panel();
  const wave = () => {};
  assert.equal(panel.setGraphHandler('/p/wave', wave, 'image'), true); // no audio yet
  const first = fakeNode();
  sources.connect(first, 44100);
  assert.equal(panel.sampleRate, 44100);
  assert.deepEqual(first.read, { '/p/wave': [wave, 'image'] });
  panel.setGraphHandler('/p/spectrum', wave, 'stream');
  panel.setGraphHandler('/p/wave', null);
  assert.deepEqual(first.read, { '/p/spectrum': [wave, 'stream'] });
  sources.connect(null);
  const second = fakeNode();
  sources.connect(second, 48000);
  assert.deepEqual(second.read, { '/p/spectrum': [wave, 'stream'] });
});

test('the panel that is replaced does not stop what the new one reads', () => {
  const sources = new GraphSources();
  const [former, next] = [sources.panel(), sources.panel()];
  const node = fakeNode();
  sources.connect(node, 48000);
  const [a, b] = [() => {}, () => {}];
  former.setGraphHandler('/p/wave', a, 'image');
  next.setGraphHandler('/p/wave', b, 'image');
  assert.equal(former.setGraphHandler('/p/wave', null), false);
  assert.deepEqual(node.read, { '/p/wave': [b, 'image'] });
});

test('a node without graphs is left alone', () => {
  const sources = new GraphSources();
  sources.panel().setGraphHandler('/p/wave', () => {}, 'image');
  sources.connect({}, 48000);
  assert.equal(sources.node, null);
});

test('the run view and the other views load the same faustwasm', () => {
  const at = (p) => readFileSync(new URL(p, import.meta.url), 'utf8');
  assert.ok(at('./vendor/faustwasm/index.js') === at('./faustwasm/index.js'));
});
