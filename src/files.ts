import { readFile as readFromDisk, access } from 'node:fs/promises';
import { posix } from 'node:path';
import ignore, { type Ignore } from 'ignore';
import picomatch from 'picomatch';
import * as vscode from 'vscode';

/** Forward-slash path used by the import graph. */
export function toPath(uri: vscode.Uri): string {
  return process.platform === 'win32' ? uri.fsPath.replaceAll('\\', '/') : uri.fsPath;
}

export async function readFile(path: string): Promise<string | undefined> {
  try {
    return await readFromDisk(path, 'utf8');
  } catch {
    return undefined; // Missing, unreadable, or deleted since it was listed.
  }
}

/** The files of one workspace folder that take part in the heatmap. */
export interface FolderListing {
  files: string[];
  includes(path: string): boolean;
}

export async function listFolder(folder: vscode.WorkspaceFolder): Promise<FolderListing> {
  const config = vscode.workspace.getConfiguration('importHeatmap', folder.uri);
  const exclude = config.get<string[]>('exclude', []);
  const root = toPath(folder.uri);

  const uris = await vscode.workspace.findFiles(
    new vscode.RelativePattern(folder, '**/*'),
    exclude.length ? `{${exclude.join(',')}}` : undefined,
  );
  const paths = uris.map(toPath);
  const isExcluded = exclude.length ? picomatch(exclude, { dot: true }) : () => false;
  const isGitignored = config.get('useGitignore', true) ? await loadGitignore(root, paths) : () => false;

  const includes = (path: string) => path.startsWith(root + '/') && !isExcluded(path.slice(root.length + 1)) && !isGitignored(path);
  return { files: paths.filter(includes), includes };
}

async function loadGitignore(root: string, paths: string[]): Promise<(path: string) => boolean> {
  const files = paths.filter((path) => posix.basename(path) === '.gitignore');
  files.push(...(await gitignoresAbove(root)));

  const matchers = new Map<string, Ignore>();
  await Promise.all(
    files.map(async (file) => {
      const text = await readFile(file);
      if (text) matchers.set(posix.dirname(file), ignore().add(text));
    }),
  );
  if (!matchers.size) return () => false;

  return (path) => {
    // The closest .gitignore that mentions the file decides.
    for (let dir = posix.dirname(path); ; dir = posix.dirname(dir)) {
      const result = matchers.get(dir)?.test(path.slice(dir.length + 1));
      if (result?.ignored) return true;
      if (result?.unignored || dir === posix.dirname(dir)) return false;
    }
  };
}

/** When the open folder is part of a bigger repository, that repository's rules apply as well. */
async function gitignoresAbove(root: string): Promise<string[]> {
  const found: string[] = [];
  for (let dir = root; ; dir = posix.dirname(dir)) {
    if (dir !== root) found.push(posix.join(dir, '.gitignore'));
    if (await exists(posix.join(dir, '.git'))) return found;
    if (dir === posix.dirname(dir)) return []; // Not in a repository.
  }
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}
