// drawable-ui.test.mjs — node --test webapp/drawable-ui.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { drawableUI } from './drawable-ui.js';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const CODE = `gain = hslider("Gain", 0.5, 0, 1, 0.01);
wave = (button("Start"), _) : graph("Wave", 256, -1, 1);
process = _ : *(gain) : vgroup("Scope", wave) <: attach(_, hbargraph("Level", 0, 1));`;

const types = (items) => items.flatMap((i) => (i.items ? [`${i.type} ${i.label}`, ...types(i.items)] : [`${i.type} ${i.label}`]));

test('the graphs of a program, and the groups they leave empty, are not in the drawn interface', async () => {
  const { LibFaust, FaustCompiler, FaustMonoDspGenerator, instantiateFaustModuleFromFile } = await import('./faustwasm/index.js');
  const compiler = new FaustCompiler(new LibFaust(await instantiateFaustModuleFromFile(here('./libfaust-wasm/libfaust-wasm.js'))));
  const generator = new FaustMonoDspGenerator();
  assert.ok(await generator.compile(compiler, 'g', CODE, '-I libraries/'), compiler.getErrorMessage());
  const ui = generator.getUI(), before = JSON.stringify(ui);
  assert.ok(types(ui).includes('graph Wave'));
  assert.deepEqual(types(drawableUI(ui)).sort(), types(ui).filter((t) => t !== 'graph Wave').sort());
  assert.equal(JSON.stringify(ui), before);
});

test('a group that only has graphs disappears, an empty root stays', () => {
  const graph = { type: 'graph', label: 'w' };
  const ui = [{ type: 'vgroup', label: 'p', items: [{ type: 'hgroup', label: 'g', items: [graph] }] }];
  assert.deepEqual(drawableUI(ui), [{ type: 'vgroup', label: 'p', items: [] }]);
});
