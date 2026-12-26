import * as vscode from 'vscode';
import { ImportGraph } from './core/graph.ts';
import { CONFIG_FILE, Resolver, type Alias } from './core/resolve.ts';
import { SOURCE_FILE } from './core/scan.ts';
import { listFolder, readFile, toPath, type FolderListing } from './files.ts';

const UPDATE_DELAY_MS = 300;
const PARALLEL_READS = 32;
/** Anything bigger is almost certainly a bundle or generated data. */
const MAX_SOURCE_LENGTH = 1_000_000;

/** Keeps the import graph in step with the files on disk. */
export class Indexer implements vscode.Disposable {
  readonly graph = new ImportGraph();
  /** Settles once the first scan is done. */
  readonly ready: Promise<void>;

  private readonly changed = new vscode.EventEmitter<void>();
  readonly onDidChange = this.changed.event;

  private readonly subscriptions: vscode.Disposable[] = [this.changed];
  private readonly filesToRead = new Set<string>();
  private listings: FolderListing[] = [];
  private listingIsStale = true;
  private timer: NodeJS.Timeout | undefined;
  private lastUpdate: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor() {
    const watcher = vscode.workspace.createFileSystemWatcher('**/*');
    this.subscriptions.push(
      watcher,
      watcher.onDidCreate((uri) => this.fileListChanged(uri)),
      watcher.onDidDelete((uri) => this.fileListChanged(uri)),
      watcher.onDidChange((uri) => this.fileChanged(uri)),
      vscode.workspace.onDidChangeWorkspaceFolders(() => this.scheduleListing()),
      vscode.workspace.onDidChangeConfiguration((event) => {
        const affectsFiles = ['importHeatmap.exclude', 'importHeatmap.useGitignore', 'importHeatmap.aliases', 'files.exclude'];
        if (affectsFiles.some((key) => event.affectsConfiguration(key))) this.scheduleListing();
      }),
    );
    this.ready = this.update();
  }

  /** Reads everything again from scratch. */
  rescan(): Promise<void> {
    for (const path of this.graph.paths()) this.filesToRead.add(path);
    this.listingIsStale = true;
    return this.update();
  }

  dispose(): void {
    this.disposed = true;
    clearTimeout(this.timer);
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  private fileListChanged(uri: vscode.Uri): void {
    const path = toPath(uri);
    if (!this.includes(path)) return;
    // Some editors and git replace a file instead of writing to it, which shows up as a create.
    if (this.graph.has(path)) this.filesToRead.add(path);
    this.scheduleListing();
  }

  private fileChanged(uri: vscode.Uri): void {
    const path = toPath(uri);
    if (!this.includes(path)) return;
    if (path.endsWith('/.gitignore') || CONFIG_FILE.test(path)) this.scheduleListing();
    else if (this.graph.has(path)) {
      this.filesToRead.add(path);
      this.schedule();
    }
  }

  private includes(path: string): boolean {
    return this.listings.some((listing) => listing.includes(path));
  }

  private scheduleListing(): void {
    this.listingIsStale = true;
    this.schedule();
  }

  private schedule(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.update(), UPDATE_DELAY_MS);
  }

  /** Updates run one at a time, each picking up whatever has changed by the time it starts. */
  private update(): Promise<void> {
    this.lastUpdate = this.lastUpdate
      .then(() => this.applyChanges())
      .catch((error) => console.error('[Import Heatmap] Could not update the import counts.', error));
    return this.lastUpdate;
  }

  private async applyChanges(): Promise<void> {
    if (this.disposed) return;
    const relist = this.listingIsStale;
    this.listingIsStale = false;
    if (relist) await this.refreshListing();

    const paths = [...this.filesToRead];
    this.filesToRead.clear();
    let changed = relist;
    await forEachInParallel(paths, PARALLEL_READS, async (path) => {
      const source = await readFile(path);
      if (source === undefined) return;
      if (this.graph.setSource(path, source.length > MAX_SOURCE_LENGTH ? '' : source)) changed = true;
    });
    if (changed && !this.disposed) this.changed.fire();
  }

  private async refreshListing(): Promise<void> {
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((folder) => folder.uri.scheme === 'file');
    this.listings = await Promise.all(folders.map(listFolder));
    const files = new Set(this.listings.flatMap((listing) => listing.files));

    for (const path of this.graph.paths()) {
      if (files.has(path)) continue;
      this.graph.delete(path);
      this.filesToRead.delete(path);
    }
    for (const path of files) if (SOURCE_FILE.test(path) && !this.graph.has(path)) this.filesToRead.add(path);

    const aliases = folders.flatMap((folder): Alias[] => {
      const configured = vscode.workspace.getConfiguration('importHeatmap', folder.uri).get<Record<string, string>>('aliases', {});
      return Object.entries(configured).map(([pattern, target]) => ({ root: toPath(folder.uri), pattern, target }));
    });
    this.graph.relink(await Resolver.create(files, aliases, readFile));
  }
}

async function forEachInParallel<T>(items: T[], limit: number, run: (item: T) => Promise<void>): Promise<void> {
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) await run(item);
  };
  await Promise.all(Array.from({ length: limit }, worker));
}
