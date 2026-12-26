import assert from 'node:assert/strict';
import { test } from 'node:test';
import { scanImports } from '../../src/core/scan.ts';

const specifiers = (source: string, path = 'a.tsx') => scanImports(source, path).map((ref) => ref.specifier);

test('finds every form of import', () => {
  const source = `
    import './side-effect';
    import a from "./default";
    import * as b from './namespace';
    import c, { d as e, type F } from './mixed'
    import type { G } from './type-only';
    import {
      h, // don't trip on this
      /* or "this" */ i,
    } from './multi-line';
    export * from './star';
    export * as j from './star-as';
    export { k, l as default } from './named';
    export type { M } from './type-export';
    const n = await import('./dynamic');
    const o = import(/* webpackChunkName: "o" */ \`./template\`);
    const p = require('./require');
    const q = require.resolve('./require-resolve');
    import r = require('./import-equals');
  `;
  assert.deepEqual(specifiers(source), [
    './side-effect', './default', './namespace', './mixed', './type-only', './multi-line',
    './star', './star-as', './named', './type-export', './dynamic', './template',
    './require', './require-resolve', './import-equals',
  ]);
});

test('handles minified code and code without semicolons', () => {
  assert.deepEqual(specifiers(`import a,{b}from"./a";import*as c from"./c";export*from"./d";export{e}from"./e"`), ['./a', './c', './d', './e']);
  assert.deepEqual(specifiers(`export { a }\nimport b from './b'\nimport './c'\nexport const d = 1\nimport e from './e'`), ['./b', './c', './e']);
});

test('ignores imports in comments, strings, templates and regular expressions', () => {
  const source = [
    `// import a from './comment'`,
    `/* import a from './block' */`,
    `const a = "import x from './string'";`,
    `const b = 'require("./string")';`,
    "const c = `import x from './template' ${nested(`require('./nested')`, { a: '`' })} require('./after')`;",
    "const d = /[`'\"/]/.test(x); const e = y.replace(/`/g, '');",
    `import real from './real';`,
  ].join('\n');
  assert.deepEqual(specifiers(source), ['./real']);
});

test('ignores things that only look like imports', () => {
  const source = `
    loader.import('./method');
    const url = import.meta.url;
    const important = from('./call');
    myrequire('./other');
    require(variable);
    import(\`./\${dynamic}\`);
    export const x = { from: './object' };
    export default from;
  `;
  assert.deepEqual(specifiers(source), []);
});

test('survives apostrophes, backticks and slashes in JSX text', () => {
  const source = `
    const A = () => <p>Don't stop</p>;
    const B = () => <a href="https://x.dev/*">it's a \` tick</a>;
    const C = () => <br />;
    const lazy = import('./lazy');
  `;
  assert.deepEqual(specifiers(source), ['./lazy']);
});

test('reads only the script parts of single-file components, with correct lines', () => {
  const vue = `<template>\n  <p>import x from './text'</p>\n</template>\n<script setup lang="ts">\nimport a from './a.vue'\n</script>\n`;
  assert.deepEqual(scanImports(vue, 'App.vue'), [{ specifier: './a.vue', line: 4 }]);
  const astro = `---\nimport Layout from './Layout.astro'\n---\n<Layout>it's</Layout>\n<script>\nimport './client'\n</script>`;
  assert.deepEqual(scanImports(astro, 'index.astro'), [
    { specifier: './Layout.astro', line: 1 },
    { specifier: './client', line: 5 },
  ]);
});

test('reports the line that holds the path', () => {
  assert.deepEqual(scanImports(`\nimport a from './a'\n\nimport {\n  b,\n} from './b'\n`, 'a.ts'), [
    { specifier: './a', line: 1 },
    { specifier: './b', line: 5 },
  ]);
});

for (const piece of ['import ', '`${', 'import /* a ', 'export { ', 'export * as a', '/* ', 'import { a, ', 'require( ', "' ", '/[a', 'import // a']) {
  test(`stays fast on repeated ${JSON.stringify(piece)}`, () => {
    const started = performance.now();
    scanImports(piece.repeat(20_000), 'a.js');
    const elapsed = performance.now() - started;
    assert.ok(elapsed < 1_000, `took ${Math.round(elapsed)} ms`);
  });
}
