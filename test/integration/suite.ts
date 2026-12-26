import assert from 'node:assert/strict';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import * as vscode from 'vscode';
import pkg from '../../package.json' with { type: 'json' };
import type { activate } from '../../src/extension.ts';

/** Called by VS Code inside the extension host. Each step builds on the one before it. */
export async function run(): Promise<void> {
  const extension = vscode.extensions.getExtension<ReturnType<typeof activate>>(`${pkg.publisher}.${pkg.name}`)!;
  const { current } = await extension.activate();
  await current()!.indexer.ready;

  const folder = vscode.workspace.workspaceFolders![0]!.uri;
  const at = (path: string) => vscode.Uri.joinPath(folder, path);
  const decoration = (path: string) => current()?.decorations.provideFileDecoration(at(path));
  const badge = (path: string) => decoration(path)?.badge;
  const settings = vscode.workspace.getConfiguration('importHeatmap');
  const step = async (name: string, check: () => void | Promise<void>) => {
    await check();
    console.log(`  ✔ ${name}`);
  };

  await step('counts importers, through aliases and without gitignored files', () => {
    assert.equal(badge('src/core.ts'), '1');
    assert.equal(badge('src/index.ts'), '2');
    assert.equal(decoration('src/a.ts'), undefined);
    assert.equal(decoration('src/core.ts')!.tooltip, 'Imported by 1 file, 3 counting indirect imports');
    assert.deepEqual(decoration('src/core.ts')!.color, new vscode.ThemeColor('importHeatmap.level1'));
  });

  await step('updates when a file is created, edited and deleted', async () => {
    await writeFile(at('src/d.ts').fsPath, "import './core';\n");
    await until(() => badge('src/core.ts') === '2');
    await writeFile(at('src/d.ts').fsPath, "import './lib/util';\n");
    await until(() => badge('src/core.ts') === '1' && badge('src/lib/util.ts') === '2');
    await rm(at('src/d.ts').fsPath);
    await until(() => badge('src/lib/util.ts') === '1');
  });

  await step('updates when a folder is moved', async () => {
    await rename(at('src/lib').fsPath, at('src/shared').fsPath);
    await until(() => badge('src/lib/util.ts') === undefined);
    await writeFile(at('src/c.ts').fsPath, "import './shared/util';\n");
    await until(() => badge('src/shared/util.ts') === '1');
  });

  await step('updates when tsconfig paths change', async () => {
    await writeFile(at('tsconfig.json').fsPath, '{}');
    await until(() => badge('src/index.ts') === '1');
  });

  await step('ignores changes in excluded folders', async () => {
    let updates = 0;
    const subscription = current()!.indexer.onDidChange(() => updates++);
    await mkdir(at('node_modules/pkg').fsPath, { recursive: true });
    await writeFile(at('node_modules/pkg/index.ts').fsPath, "import '../../src/core';\n");
    await writeFile(at('generated/more.ts').fsPath, "import '../src/core';\n");
    await new Promise((done) => setTimeout(done, 1500));
    subscription.dispose();
    assert.equal(updates, 0);
    assert.equal(badge('src/core.ts'), '1');
  });

  await step('applies settings', async () => {
    await settings.update('metric', 'transitive', vscode.ConfigurationTarget.Global);
    await until(() => badge('src/core.ts') === '2');
    await settings.update('showBadge', false, vscode.ConfigurationTarget.Global);
    await until(() => decoration('src/core.ts')?.badge === undefined);
    await settings.update('exclude', ['**/b.ts'], vscode.ConfigurationTarget.Workspace);
    await until(() => decoration('src/index.ts') === undefined);
  });

  await step('turns off and on again', async () => {
    await vscode.commands.executeCommand('importHeatmap.toggle');
    await until(() => current() === undefined);
    await vscode.commands.executeCommand('importHeatmap.toggle');
    await until(() => decoration('src/core.ts') !== undefined);
  });
}

async function until(condition: () => boolean): Promise<void> {
  const deadline = Date.now() + 10_000;
  while (!condition()) {
    assert.ok(Date.now() < deadline, `Timed out waiting for: ${condition}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}
