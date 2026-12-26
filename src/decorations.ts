import * as vscode from 'vscode';
import type { ImportGraph } from './core/graph.ts';
import { badgeText, describeCounts, heatLevel } from './core/heat.ts';
import { toPath } from './files.ts';

/** Colors file names wherever VS Code shows them: the Explorer, editor tabs and file lists. */
export class HeatDecorations implements vscode.FileDecorationProvider, vscode.Disposable {
  private readonly changed = new vscode.EventEmitter<undefined>();
  readonly onDidChangeFileDecorations = this.changed.event;
  private readonly graph: ImportGraph;

  constructor(graph: ImportGraph) {
    this.graph = graph;
  }

  refresh(): void {
    this.changed.fire(undefined);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== 'file') return undefined;
    const path = toPath(uri);
    const direct = this.graph.importerCount(path);
    if (!direct) return undefined;

    const config = vscode.workspace.getConfiguration('importHeatmap');
    const all = this.graph.dependentCount(path);
    const count = config.get('metric') === 'transitive' ? all : direct;
    const level = heatLevel(count, config.get<number[]>('thresholds', []));
    if (!level) return undefined;

    return new vscode.FileDecoration(
      config.get('showBadge') ? badgeText(count) : undefined,
      describeCounts(direct, all),
      new vscode.ThemeColor(`importHeatmap.level${level}`),
    );
  }

  dispose(): void {
    this.changed.dispose();
  }
}
