import * as vscode from 'vscode';
import { showHottest, showImporters } from './commands.ts';
import { describeCounts } from './core/heat.ts';
import { HeatDecorations } from './decorations.ts';
import { toPath } from './files.ts';
import { Indexer } from './indexer.ts';

/** Everything that exists only while the heatmap is turned on. */
class Heatmap implements vscode.Disposable {
  readonly indexer = new Indexer();
  readonly decorations = new HeatDecorations(this.indexer.graph);
  private readonly statusItem = vscode.window.createStatusBarItem('importers', vscode.StatusBarAlignment.Right, 90);
  private readonly subscriptions: vscode.Disposable[];

  constructor() {
    this.statusItem.name = 'Import Heatmap';
    this.statusItem.command = 'importHeatmap.showImporters';
    this.subscriptions = [
      this.indexer,
      this.decorations,
      this.statusItem,
      vscode.window.registerFileDecorationProvider(this.decorations),
      this.indexer.onDidChange(() => {
        this.decorations.refresh();
        this.updateStatus();
      }),
      vscode.window.onDidChangeActiveTextEditor(() => this.updateStatus()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        if (event.affectsConfiguration('importHeatmap')) this.decorations.refresh();
      }),
    ];
    void vscode.window.withProgress(
      { location: vscode.ProgressLocation.Window, title: 'Counting imports' },
      () => this.indexer.ready,
    );
  }

  dispose(): void {
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  private updateStatus(): void {
    const uri = vscode.window.activeTextEditor?.document.uri;
    const { graph } = this.indexer;
    const path = uri?.scheme === 'file' ? toPath(uri) : undefined;
    const direct = path ? graph.importerCount(path) : 0;
    if (!path || (!direct && !graph.has(path))) {
      this.statusItem.hide();
      return;
    }
    this.statusItem.text = `$(flame) ${direct}`;
    this.statusItem.tooltip = describeCounts(direct, graph.dependentCount(path));
    this.statusItem.accessibilityInformation = { label: this.statusItem.tooltip };
    this.statusItem.show();
  }
}

export function activate(context: vscode.ExtensionContext) {
  let heatmap: Heatmap | undefined;
  const settings = () => vscode.workspace.getConfiguration('importHeatmap');
  const applyEnabled = () => {
    if (settings().get('enabled')) heatmap ??= new Heatmap();
    else {
      heatmap?.dispose();
      heatmap = undefined;
    }
  };
  applyEnabled();

  context.subscriptions.push(
    { dispose: () => heatmap?.dispose() },
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('importHeatmap.enabled')) applyEnabled();
    }),
    vscode.commands.registerCommand('importHeatmap.showImporters', async (uri?: vscode.Uri) => {
      const target = uri ?? vscode.window.activeTextEditor?.document.uri;
      if (!heatmap || !target) return;
      await heatmap.indexer.ready;
      await showImporters(heatmap.indexer.graph, target);
    }),
    vscode.commands.registerCommand('importHeatmap.showHottest', async () => {
      if (!heatmap) return;
      await heatmap.indexer.ready;
      await showHottest(heatmap.indexer.graph);
    }),
    vscode.commands.registerCommand('importHeatmap.rescan', () => heatmap?.indexer.rescan()),
    vscode.commands.registerCommand('importHeatmap.toggle', () =>
      settings().update('enabled', !settings().get('enabled'), vscode.ConfigurationTarget.Global),
    ),
  );

  // Used by the integration tests.
  return { current: () => heatmap };
}
