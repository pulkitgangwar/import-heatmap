import type { Resolver } from './resolve.ts';
import { scanImports, type ImportRef } from './scan.ts';

export interface Importer {
  path: string;
  /** Zero-based line of the import. */
  line: number;
}

/** Which files import which. Imports are kept unresolved too, so files can move without a re-read. */
export class ImportGraph {
  private readonly refs = new Map<string, ImportRef[]>();
  /** importer -> imported file -> line of the import */
  private readonly imports = new Map<string, Map<string, number>>();
  /** imported file -> its importers */
  private readonly importers = new Map<string, Set<string>>();
  private readonly dependentCounts = new Map<string, number>();
  private resolver: Resolver | undefined;

  has(path: string): boolean {
    return this.refs.has(path);
  }

  paths(): string[] {
    return [...this.refs.keys()];
  }

  /** Every file that is imported at least once. */
  importedPaths(): string[] {
    return [...this.importers.keys()];
  }

  /** Reads a file's imports. Returns whether that changed the graph. */
  setSource(path: string, source: string): boolean {
    this.refs.set(path, scanImports(source, path));
    return this.link(path);
  }

  /** Forgets a file's own imports. Imports of it go away at the next `relink`. */
  delete(path: string): void {
    this.refs.delete(path);
    this.link(path);
  }

  /** Resolves every import again. Needed when files appear or disappear, or a config file changes. */
  relink(resolver: Resolver): void {
    this.resolver = resolver;
    for (const path of this.refs.keys()) this.link(path);
  }

  /** How many files import this one directly. */
  importerCount(path: string): number {
    return this.importers.get(path)?.size ?? 0;
  }

  importersOf(path: string): Importer[] {
    return [...(this.importers.get(path) ?? [])]
      .map((importer) => ({ path: importer, line: this.imports.get(importer)!.get(path)! }))
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  /** How many files reach this one through any chain of imports. */
  dependentCount(path: string): number {
    const cached = this.dependentCounts.get(path);
    if (cached !== undefined) return cached;

    const seen = new Set([path]);
    for (const file of seen) for (const importer of this.importers.get(file) ?? []) seen.add(importer);
    this.dependentCounts.set(path, seen.size - 1);
    return seen.size - 1;
  }

  private link(path: string): boolean {
    const before = this.imports.get(path) ?? new Map<string, number>();
    const after = new Map<string, number>();
    for (const { specifier, line } of this.refs.get(path) ?? []) {
      for (const target of this.resolver?.resolve(specifier, path) ?? []) {
        if (target !== path && !after.has(target)) after.set(target, line);
      }
    }

    if (after.size) this.imports.set(path, after);
    else this.imports.delete(path);

    let changed = false;
    for (const target of before.keys()) {
      if (after.has(target)) continue;
      changed = true;
      const importers = this.importers.get(target)!;
      importers.delete(path);
      if (!importers.size) this.importers.delete(target);
    }
    for (const target of after.keys()) {
      if (before.has(target)) continue;
      changed = true;
      const importers = this.importers.get(target);
      if (importers) importers.add(path);
      else this.importers.set(target, new Set([path]));
    }
    if (changed) this.dependentCounts.clear();
    return changed;
  }
}
