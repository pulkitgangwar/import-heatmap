import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ImportGraph } from '../../src/core/graph.ts';
import { badgeText, describeCounts, heatLevel } from '../../src/core/heat.ts';
import { Resolver } from '../../src/core/resolve.ts';

const link = async (graph: ImportGraph, files: string[]) => graph.relink(await Resolver.create(new Set(files), [], async () => undefined));

test('counts each importing file once and follows edits', async () => {
  const graph = new ImportGraph();
  await link(graph, ['/a.ts', '/b.ts', '/c.ts']);
  graph.setSource('/a.ts', '');
  assert.equal(graph.setSource('/b.ts', `import './a';\nimport { x } from './a';\nimport './b';`), true);
  graph.setSource('/c.ts', `\nimport './a';`);
  assert.equal(graph.importerCount('/a.ts'), 2);
  assert.equal(graph.importerCount('/b.ts'), 0, 'importing yourself does not count');
  assert.deepEqual(graph.importersOf('/a.ts'), [{ path: '/b.ts', line: 0 }, { path: '/c.ts', line: 1 }]);

  assert.equal(graph.setSource('/b.ts', `const unrelated = 1; import './a';`), false);
  assert.equal(graph.setSource('/b.ts', ''), true);
  assert.equal(graph.importerCount('/a.ts'), 1);
});

test('counts indirect importers through chains and cycles', async () => {
  const graph = new ImportGraph();
  await link(graph, ['/core.ts', '/index.ts', '/x.ts', '/y.ts']);
  graph.setSource('/index.ts', `export * from './core'; import './y';`);
  graph.setSource('/x.ts', `import './index'`);
  graph.setSource('/y.ts', `import './index'`);
  assert.equal(graph.importerCount('/core.ts'), 1);
  assert.equal(graph.dependentCount('/core.ts'), 3);
  assert.equal(graph.dependentCount('/index.ts'), 2);
  graph.setSource('/x.ts', '');
  assert.equal(graph.dependentCount('/core.ts'), 2);
});

test('follows files being created, moved and deleted', async () => {
  const graph = new ImportGraph();
  await link(graph, ['/a.ts']);
  graph.setSource('/a.ts', `import './later'`);
  assert.equal(graph.importerCount('/later.ts'), 0);
  await link(graph, ['/a.ts', '/later.ts']);
  assert.equal(graph.importerCount('/later.ts'), 1);
  await link(graph, ['/a.ts', '/later/index.ts']);
  assert.deepEqual(graph.importedPaths(), ['/later/index.ts']);
  graph.delete('/a.ts');
  assert.deepEqual(graph.importedPaths(), []);
});

test('heat levels, badges and descriptions', () => {
  assert.deepEqual([0, 1, 2, 3, 10, 24, 25, 999].map((count) => heatLevel(count, [1, 3, 10, 25])), [0, 1, 1, 2, 3, 3, 4, 4]);
  assert.deepEqual([1, 99, 100].map(badgeText), ['1', '99', '!!']);
  assert.equal(describeCounts(0, 0), 'Not imported by any file');
  assert.equal(describeCounts(1, 1), 'Imported by 1 file');
  assert.equal(describeCounts(12, 48), 'Imported by 12 files, 48 counting indirect imports');
});
