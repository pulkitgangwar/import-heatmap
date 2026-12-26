import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { runTests } from '@vscode/test-electron';

const FILES: Record<string, string> = {
  'tsconfig.json': '{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }',
  '.gitignore': 'generated/\n',
  'src/core.ts': 'export const core = 1;\n',
  'src/index.ts': "export * from './core';\n",
  'src/a.ts': "import { core } from '@/index';\n",
  'src/b.ts': "\nimport { core } from '.';\n",
  'src/lib/util.ts': 'export {};\n',
  'src/c.ts': "import './lib/util';\n",
  'generated/client.ts': "import '../src/core';\n",
};

// Uses a downloaded copy of VS Code, or the one at VSCODE_PATH.
const root = await realpath(await mkdtemp(join(tmpdir(), 'import-heatmap-')));
try {
  const workspace = join(root, 'workspace');
  for (const [path, content] of Object.entries(FILES)) {
    await mkdir(dirname(join(workspace, path)), { recursive: true });
    await writeFile(join(workspace, path), content);
  }
  await runTests({
    vscodeExecutablePath: process.env.VSCODE_PATH,
    extensionDevelopmentPath: resolve(import.meta.dirname, '../..'),
    extensionTestsPath: resolve(import.meta.dirname, '../../dist-test/suite.cjs'),
    launchArgs: [workspace, '--disable-extensions', `--user-data-dir=${join(root, 'user')}`, `--extensions-dir=${join(root, 'extensions')}`],
  });
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
