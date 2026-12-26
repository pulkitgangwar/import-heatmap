import { posix } from 'node:path';
import * as vscode from 'vscode';
import type { ImportGraph } from './core/graph.ts';
import { describeCounts } from './core/heat.ts';
import { toPath } from './files.ts';

const HOTTEST_LIMIT = 100;

/** Lists the files that import `uri`, and opens the chosen one at its import. */
export async function showImporters(graph: ImportGraph, uri: vscode.Uri): Promise<void> {
  const path = toPath(uri);
  const name = posix.basename(path);
  const importers = graph.importersOf(path);
  if (!importers.length) {
    void vscode.window.showInformationMessage(`No files import ${name}.`);
    return;
  }

  const picked = await vscode.window.showQuickPick(
    importers.map((importer) => ({ ...fileItem(importer.path), importer })),
    { title: `${name}: ${describeCounts(importers.length, graph.dependentCount(path))}`, matchOnDescription: true },
  );
  if (!picked) return;
  const position = new vscode.Position(picked.importer.line, 0);
  await vscode.window.showTextDocument(vscode.Uri.file(picked.importer.path), { selection: new vscode.Range(position, position) });
}

export async function showHottest(graph: ImportGraph): Promise<void> {
  const files = graph
    .importedPaths()
    .map((path) => ({ path, count: graph.importerCount(path) }))
    .sort((a, b) => b.count - a.count || (a.path < b.path ? -1 : 1))
    .slice(0, HOTTEST_LIMIT);
  if (!files.length) {
    void vscode.window.showInformationMessage('No imports between files were found in this workspace.');
    return;
  }

  const picked = await vscode.window.showQuickPick(
    files.map(({ path, count }) => {
      const item = fileItem(path);
      return { ...item, label: `$(flame) ${count}  ${item.label}`, path };
    }),
    { title: 'Most imported files', matchOnDescription: true },
  );
  // Images and other binary files can be imported too, so let VS Code choose the editor.
  if (picked) await vscode.commands.executeCommand('vscode.open', vscode.Uri.file(picked.path));
}

function fileItem(path: string): vscode.QuickPickItem {
  const folder = posix.dirname(vscode.workspace.asRelativePath(path));
  return { label: posix.basename(path), description: folder === '.' ? '' : folder };
}
