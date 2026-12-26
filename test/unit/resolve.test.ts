import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseJsonc, Resolver, type Alias } from '../../src/core/resolve.ts';

/** Files are given relative to /w. Ones under node_modules can be read but aren't part of the workspace. */
async function resolver(files: Record<string, unknown>, aliases: Omit<Alias, 'root'>[] = []) {
  const contents = new Map(
    Object.entries(files).map(([path, content]) => [`/w/${path}`, typeof content === 'string' ? content : JSON.stringify(content)]),
  );
  const listed = new Set([...contents.keys()].filter((path) => !path.includes('/node_modules/')));
  const instance = await Resolver.create(listed, aliases.map((alias) => ({ root: '/w', ...alias })), async (path) => contents.get(path));
  return (specifier: string, importer: string) => instance.resolve(specifier, `/w/${importer}`).map((path) => path.slice('/w/'.length));
}

test('relative paths, extensions and index files', async () => {
  const resolve = await resolver({ 'src/a.ts': '', 'src/b/index.tsx': '', 'src/c.vue': '', 'src/data.json': {}, 'src/logo.svg': '', 'index.ts': '' });
  assert.deepEqual(resolve('./a', 'src/x.ts'), ['src/a.ts']);
  assert.deepEqual(resolve('./b', 'src/x.ts'), ['src/b/index.tsx']);
  assert.deepEqual(resolve('./b/', 'src/x.ts'), ['src/b/index.tsx']);
  assert.deepEqual(resolve('.', 'src/b/x.ts'), ['src/b/index.tsx']);
  assert.deepEqual(resolve('..', 'src/x.ts'), ['index.ts']);
  assert.deepEqual(resolve('./c.vue', 'src/x.ts'), ['src/c.vue']);
  assert.deepEqual(resolve('./data.json', 'src/x.ts'), ['src/data.json']);
  assert.deepEqual(resolve('./logo.svg?raw', 'src/x.ts'), ['src/logo.svg']);
  assert.deepEqual(resolve('./missing', 'src/x.ts'), []);
  assert.deepEqual(resolve('react', 'src/x.ts'), []);
  assert.deepEqual(resolve('node:fs', 'src/x.ts'), []);
});

test('.js in a TypeScript file means the .ts source', async () => {
  const resolve = await resolver({ 'a.ts': '', 'b.ts': '', 'b.js': '', 'c.js': '', 'c.d.ts': '', 'user.service.ts': '' });
  assert.deepEqual(resolve('./a.js', 'x.ts'), ['a.ts']);
  assert.deepEqual(resolve('./b.js', 'x.ts'), ['b.ts']);
  assert.deepEqual(resolve('./b.js', 'x.js'), ['b.js']);
  assert.deepEqual(resolve('./c', 'x.ts'), ['c.js']);
  assert.deepEqual(resolve('./user.service', 'x.ts'), ['user.service.ts']);
});

test('React Native platform files all count', async () => {
  const resolve = await resolver({ 'Button.ios.tsx': '', 'Button.android.tsx': '', 'Map.tsx': '', 'Map.web.tsx': '' });
  assert.deepEqual(resolve('./Button', 'x.tsx'), ['Button.ios.tsx', 'Button.android.tsx']);
  assert.deepEqual(resolve('./Map', 'x.tsx'), ['Map.tsx', 'Map.web.tsx']);
});

test('tsconfig paths and baseUrl, with comments and trailing commas', async () => {
  const resolve = await resolver({
    'tsconfig.json': `{
      // comment with "quotes"
      "compilerOptions": { "baseUrl": "./src", "paths": { "@/*": ["*"], "@/special": ["other.ts"], "http://x/*": ["y/*"], }, },
    }`,
    'src/a.ts': '',
    'src/special.ts': '',
    'src/other.ts': '',
    'src/lib/b.ts': '',
  });
  assert.deepEqual(resolve('@/a', 'src/lib/x.ts'), ['src/a.ts']);
  assert.deepEqual(resolve('@/special', 'src/x.ts'), ['src/other.ts']);
  assert.deepEqual(resolve('lib/b', 'src/x.ts'), ['src/lib/b.ts']);
});

test('tsconfig extends, from a relative file and from a package', async () => {
  const resolve = await resolver({
    'tsconfig.base.json': { compilerOptions: { paths: { '@shared/*': ['./shared/*'] } } },
    'apps/web/tsconfig.json': { extends: '../../tsconfig.base' },
    'apps/api/tsconfig.json': { extends: ['@acme/tsconfig/node.json'] },
    'node_modules/@acme/tsconfig/node.json': { compilerOptions: { paths: { '~/*': ['${configDir}/src/*'] } } },
    'shared/a.ts': '',
    'apps/api/src/b.ts': '',
  });
  assert.deepEqual(resolve('@shared/a', 'apps/web/x.ts'), ['shared/a.ts']);
  assert.deepEqual(resolve('~/b', 'apps/api/src/x.ts'), ['apps/api/src/b.ts']);
});

test('paths in a referenced tsconfig.app.json, as in the Vite template', async () => {
  const resolve = await resolver({
    'tsconfig.json': { files: [], references: [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }] },
    'tsconfig.app.json': { compilerOptions: { paths: { '@/*': ['./src/*'] } } },
    'tsconfig.node.json': {},
    'src/a.ts': '',
  });
  assert.deepEqual(resolve('@/a', 'src/x.ts'), ['src/a.ts']);
});

test('tsconfig files that extend each other do not hang', async () => {
  const resolve = await resolver({ 'tsconfig.json': { extends: './b.json' }, 'b.json': { extends: './tsconfig.json' }, 'a.ts': '' });
  assert.deepEqual(resolve('./a', 'x.ts'), ['a.ts']);
});

test('workspace packages, whose entry points are usually unbuilt', async () => {
  const resolve = await resolver({
    'packages/source/package.json': { name: '@acme/source', main: './src/index.ts' },
    'packages/source/src/index.ts': '',
    'packages/source/src/deep.ts': '',
    'packages/built/package.json': { name: '@acme/built', main: 'dist/main.js', types: 'dist/main.d.ts' },
    'packages/built/src/main.ts': '',
    'packages/exports/package.json': {
      name: 'exports',
      exports: {
        '.': { types: './dist/index.d.ts', import: './dist/index.js' },
        './button': './src/components/button.tsx',
        './hooks/*': { default: './dist/hooks/*.js' },
        './hidden': null,
      },
    },
    'packages/exports/src/index.ts': '',
    'packages/exports/src/components/button.tsx': '',
    'packages/exports/src/hooks/use-a.ts': '',
    'packages/bare/package.json': { name: 'bare' },
    'packages/bare/index.js': '',
  });
  assert.deepEqual(resolve('@acme/source', 'apps/x.ts'), ['packages/source/src/index.ts']);
  assert.deepEqual(resolve('@acme/source/src/deep', 'apps/x.ts'), ['packages/source/src/deep.ts']);
  assert.deepEqual(resolve('@acme/source/deep', 'apps/x.ts'), ['packages/source/src/deep.ts']);
  assert.deepEqual(resolve('@acme/built', 'apps/x.ts'), ['packages/built/src/main.ts']);
  assert.deepEqual(resolve('exports', 'apps/x.ts'), ['packages/exports/src/index.ts']);
  assert.deepEqual(resolve('exports/button', 'apps/x.ts'), ['packages/exports/src/components/button.tsx']);
  assert.deepEqual(resolve('exports/hooks/use-a', 'apps/x.ts'), ['packages/exports/src/hooks/use-a.ts']);
  assert.deepEqual(resolve('bare', 'apps/x.ts'), ['packages/bare/index.js']);
  assert.deepEqual(resolve('@acme/unknown', 'apps/x.ts'), []);
});

test('package.json imports, and aliases from settings', async () => {
  const resolve = await resolver(
    { 'package.json': { imports: { '#db': './src/db.ts', '#lib/*': './src/lib/*.js' } }, 'src/db.ts': '', 'src/lib/a.ts': '' },
    [{ pattern: '~/*', target: 'src/*' }],
  );
  assert.deepEqual(resolve('#db', 'src/x.ts'), ['src/db.ts']);
  assert.deepEqual(resolve('#lib/a', 'src/x.ts'), ['src/lib/a.ts']);
  assert.deepEqual(resolve('~/lib/a', 'src/x.ts'), ['src/lib/a.ts']);
});

test('parseJsonc leaves strings alone', () => {
  assert.deepEqual(parseJsonc('\uFEFF{"a": "x // y /* z */ ,}", /* c */ "b": [1, 2,],}'), { a: 'x // y /* z */ ,}', b: [1, 2] });
  assert.equal(parseJsonc('{ nope'), undefined);
});
