import { posix } from 'node:path';

// All paths in core/ are absolute and use forward slashes, on Windows too (`c:/work/app/a.ts`).

export type ReadFile = (path: string) => Promise<string | undefined>;

/** An alias from the user's settings. It applies to files inside `root`. */
export interface Alias {
  root: string;
  pattern: string;
  target: string;
}

interface PathMapping {
  pattern: string;
  targets: string[];
}

/** The parts of a tsconfig or jsconfig that change how imports resolve. */
interface CompilerPaths {
  baseUrl?: string;
  paths?: { map: Record<string, string[]>; definedIn: string };
}

interface ResolvedCompilerPaths {
  baseUrl: string | undefined;
  mappings: PathMapping[];
}

interface Package {
  dir: string;
  json: Record<string, unknown>;
}

// Source comes before type declarations: with `a.js` next to `a.d.ts`, `a.js` is the file people edit.
const EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.d.ts', '.json', '.vue', '.svelte', '.astro'];
const PLATFORMS = ['.native', '.ios', '.android', '.web'];
const PLATFORM_EXTENSIONS = ['.tsx', '.ts', '.jsx', '.js'];
const COMPILED_TO_SOURCE: Record<string, string[]> = {
  '.js': ['.ts', '.tsx'],
  '.jsx': ['.tsx'],
  '.mjs': ['.mts'],
  '.cjs': ['.cts'],
};
const BUILD_FOLDER = /^(?:\.\/)?(?:dist|build|lib|out|es|esm|cjs)\/(?:(?:esm|cjs|es|types|src)\/)?/;

export const CONFIG_FILE = /(?:^|\/)(?:package|[jt]sconfig(?:\.[^/]+)?)\.json$/;

/**
 * Works out which workspace file an import points to. Only files in `files` are ever returned, so
 * imports of npm packages and of excluded files resolve to nothing.
 */
export class Resolver {
  private readonly files: ReadonlySet<string>;
  private readonly aliases: readonly Alias[];
  private readonly compilerPaths = new Map<string, ResolvedCompilerPaths[]>();
  private readonly packagesByDir = new Map<string, Package>();
  private readonly packagesByName = new Map<string, Package>();

  private constructor(files: ReadonlySet<string>, aliases: readonly Alias[]) {
    this.files = files;
    this.aliases = aliases;
  }

  static async create(files: ReadonlySet<string>, aliases: readonly Alias[], readFile: ReadFile): Promise<Resolver> {
    const resolver = new Resolver(files, aliases);
    const loading: Promise<void>[] = [];
    for (const file of files) {
      const name = posix.basename(file);
      if (name === 'package.json') loading.push(resolver.loadPackage(file, readFile));
      else if (name === 'tsconfig.json' || name === 'jsconfig.json') loading.push(resolver.loadCompilerPaths(file, readFile));
    }
    await Promise.all(loading);
    return resolver;
  }

  /** Usually one file or none. Several when React Native picks between `.ios` and `.android` files. */
  resolve(specifier: string, importer: string): string[] {
    const spec = specifier.replace(/\?.*$/, ''); // Vite's `./icon.svg?raw`
    if (!spec) return [];
    const fromTypeScript = !/\.[cm]?jsx?$/.test(importer);
    const importerDir = posix.dirname(importer);

    if (/^\.\.?(?:\/|$)/.test(spec)) return this.findFile(posix.join(importerDir, spec), fromTypeScript);

    for (const { root, pattern, target } of this.aliases) {
      if (!importer.startsWith(root + '/')) continue;
      const star = matchPattern(pattern, spec);
      if (star === undefined) continue;
      const found = this.findFile(posix.join(root, fillPattern(target, star)), fromTypeScript);
      if (found.length) return found;
    }

    let nearestPackage: Package | undefined;
    for (const dir of ancestors(importerDir)) {
      nearestPackage ??= this.packagesByDir.get(dir);
      for (const config of this.compilerPaths.get(dir) ?? []) {
        const found = this.resolveCompilerPaths(spec, config, fromTypeScript);
        if (found.length) return found;
      }
    }

    if (nearestPackage) {
      if (spec.startsWith('/')) return this.findFile(posix.join(nearestPackage.dir, spec), fromTypeScript);
      if (spec.startsWith('#')) return this.resolvePackageMap(nearestPackage, nearestPackage.json.imports, spec, fromTypeScript);
    }
    return this.resolvePackage(spec, fromTypeScript);
  }

  private resolveCompilerPaths(spec: string, config: ResolvedCompilerPaths, fromTypeScript: boolean): string[] {
    for (const { pattern, targets } of config.mappings) {
      const star = matchPattern(pattern, spec);
      if (star === undefined) continue;
      for (const target of targets) {
        const found = this.findFile(fillPattern(target, star), fromTypeScript);
        if (found.length) return found;
      }
    }
    return config.baseUrl ? this.findFile(posix.join(config.baseUrl, spec), fromTypeScript) : [];
  }

  /** Imports of another package in the same workspace, such as `@acme/ui/button`. */
  private resolvePackage(spec: string, fromTypeScript: boolean): string[] {
    const [, name, rest] = /^((?:@[^/]+\/)?[^/]+)(?:\/(.*))?$/.exec(spec) ?? [];
    const pkg = name && this.packagesByName.get(name);
    if (!pkg) return [];

    const { json, dir } = pkg;
    if (json.exports) {
      const found = this.resolvePackageMap(pkg, json.exports, rest ? `./${rest}` : '.', fromTypeScript);
      if (found.length) return found;
    }
    if (rest) return firstFound([rest, `src/${rest}`], (path) => this.findFile(posix.join(dir, path), fromTypeScript));

    const entries = [json.source, json.types, json.typings, json.module, json.main].filter((entry) => typeof entry === 'string');
    const found = firstFound(entries, (entry) => this.findPackageTarget(pkg, entry, fromTypeScript));
    return found.length ? found : firstFound(['src/index', 'index'], (path) => this.findFile(posix.join(dir, path), fromTypeScript));
  }

  /** Looks up a key in a package.json `exports` or `imports` field. */
  private resolvePackageMap(pkg: Package, map: unknown, key: string, fromTypeScript: boolean): string[] {
    let targets: string[] = [];
    if (isRecord(map) && Object.keys(map).some((entry) => /^[.#]/.test(entry))) {
      for (const pattern of sortPatterns(Object.keys(map))) {
        const star = matchPattern(pattern, key);
        if (star === undefined) continue;
        targets = conditionTargets(map[pattern]).map((target) => fillPattern(target, star));
        break;
      }
    } else if (key === '.') targets = conditionTargets(map);
    return firstFound(targets, (target) => this.findPackageTarget(pkg, target, fromTypeScript));
  }

  /** Package entry points mostly name built files, which aren't in the workspace, so also try their source. */
  private findPackageTarget(pkg: Package, target: string, fromTypeScript: boolean): string[] {
    const found = this.findFile(posix.join(pkg.dir, target), fromTypeScript);
    if (found.length || !BUILD_FOLDER.test(target)) return found;
    const source = target.replace(BUILD_FOLDER, '').replace(/(?:\.d)?\.[cm]?[jt]sx?$/, '');
    return firstFound([`src/${source}`, source], (path) => this.findFile(posix.join(pkg.dir, path), fromTypeScript));
  }

  private findFile(path: string, fromTypeScript: boolean, allowFolder = true): string[] {
    const { files } = this;
    const extension = posix.extname(path);
    const stem = path.slice(0, path.length - extension.length);
    const sources = (COMPILED_TO_SOURCE[extension] ?? []).map((ext) => stem + ext);

    // TypeScript files write `./a.js` and mean `a.ts`; JavaScript files mean `a.js`.
    for (const candidate of fromTypeScript ? [...sources, path] : [path, ...sources]) {
      if (files.has(candidate)) return [candidate];
    }

    const main = EXTENSIONS.map((ext) => path + ext).find((candidate) => files.has(candidate));
    const variants = PLATFORMS.flatMap((platform) => {
      const variant = PLATFORM_EXTENSIONS.map((ext) => path + platform + ext).find((candidate) => files.has(candidate));
      return variant ? [variant] : [];
    });
    if (main || variants.length) return main ? [main, ...variants] : variants;
    if (!allowFolder) return [];

    const folderMain = this.packagesByDir.get(path)?.json.main;
    if (typeof folderMain === 'string') {
      const found = this.findFile(posix.join(path, folderMain), fromTypeScript, false);
      if (found.length) return found;
    }
    return this.findFile(posix.join(path, 'index'), fromTypeScript, false);
  }

  private async loadPackage(file: string, readFile: ReadFile): Promise<void> {
    const json = parseJsonc(await readFile(file));
    if (!json) return;
    const pkg = { dir: posix.dirname(file), json };
    this.packagesByDir.set(pkg.dir, pkg);
    if (typeof json.name !== 'string') return;
    // Two packages can share a name (a copy in a templates folder, say). The one nearest the root wins.
    const existing = this.packagesByName.get(json.name);
    if (!existing || pkg.dir.length < existing.dir.length) this.packagesByName.set(json.name, pkg);
  }

  private async loadCompilerPaths(file: string, readFile: ReadFile): Promise<void> {
    const dir = posix.dirname(file);
    const configs = [file];
    // Vite's template puts `paths` in tsconfig.app.json, which tsconfig.json only references.
    const references = parseJsonc(await readFile(file))?.references;
    for (const reference of Array.isArray(references) ? references : []) {
      if (typeof reference?.path !== 'string') continue;
      const path = posix.join(dir, reference.path);
      if (path.endsWith('.json') && posix.dirname(path) === dir) configs.push(path);
    }

    const loaded: ResolvedCompilerPaths[] = [];
    for (const config of configs) {
      const { baseUrl, paths } = await readCompilerPaths(config, readFile, new Set());
      if (!baseUrl && !paths) continue;
      const locate = (path: string, base: string) =>
        path.startsWith('${configDir}') ? posix.join(dir, path.slice('${configDir}'.length)) : posix.join(base, path);
      const base = baseUrl && locate(baseUrl, '');
      loaded.push({
        baseUrl: base,
        mappings: sortPatterns(Object.keys(paths?.map ?? {})).map((pattern) => ({
          pattern,
          targets: paths!.map[pattern]!.map((target) => locate(target, base ?? paths!.definedIn)),
        })),
      });
    }
    if (loaded.length) this.compilerPaths.set(dir, [...(this.compilerPaths.get(dir) ?? []), ...loaded]);
  }
}

async function readCompilerPaths(file: string, readFile: ReadFile, seen: Set<string>): Promise<CompilerPaths> {
  if (seen.has(file)) return {};
  seen.add(file);
  const json = parseJsonc(await readFile(file));
  if (!json) return {};

  const dir = posix.dirname(file);
  let result: CompilerPaths = {};
  for (const parent of [json.extends].flat()) {
    if (typeof parent !== 'string') continue;
    for (const candidate of extendsCandidates(parent, dir)) {
      if ((await readFile(candidate)) === undefined) continue;
      result = { ...result, ...(await readCompilerPaths(candidate, readFile, seen)) };
      break;
    }
  }

  const options = isRecord(json.compilerOptions) ? json.compilerOptions : {};
  if (typeof options.baseUrl === 'string') {
    result.baseUrl = options.baseUrl.startsWith('${configDir}') ? options.baseUrl : posix.join(dir, options.baseUrl);
  }
  if (isRecord(options.paths)) {
    const map: Record<string, string[]> = {};
    for (const [pattern, targets] of Object.entries(options.paths)) {
      if (Array.isArray(targets)) map[pattern] = targets.filter((target) => typeof target === 'string');
    }
    result.paths = { map, definedIn: dir };
  }
  return result;
}

function extendsCandidates(parent: string, dir: string): string[] {
  if (/^\.\.?(?:\/|$)/.test(parent)) return withJson(posix.join(dir, parent));
  return ancestors(dir).flatMap((folder) => withJson(posix.join(folder, 'node_modules', parent)));
}

function withJson(path: string): string[] {
  return path.endsWith('.json') ? [path] : [`${path}.json`, `${path}/tsconfig.json`];
}

/** Text matched by the `*` in `pattern` (empty if it has none), or undefined if `value` doesn't match. */
function matchPattern(pattern: string, value: string): string | undefined {
  const star = pattern.indexOf('*');
  if (star === -1) return pattern === value ? '' : undefined;
  const suffix = pattern.slice(star + 1);
  if (value.length < pattern.length - 1 || !value.startsWith(pattern.slice(0, star)) || !value.endsWith(suffix)) return undefined;
  return value.slice(star, value.length - suffix.length);
}

function fillPattern(target: string, star: string): string {
  return target.replaceAll('*', () => star);
}

/** Exact entries first, then the longest prefix before the `*`, as TypeScript and Node both do. */
function sortPatterns(patterns: string[]): string[] {
  const rank = (pattern: string) => (pattern.includes('*') ? pattern.indexOf('*') : Infinity);
  return patterns.sort((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)));
}

/** Every path named in an `exports` entry, whatever its condition (`import`, `types`, `default`...). */
function conditionTargets(entry: unknown): string[] {
  if (typeof entry === 'string') return [entry];
  if (Array.isArray(entry)) return entry.flatMap(conditionTargets);
  return isRecord(entry) ? Object.values(entry).flatMap(conditionTargets) : [];
}

function firstFound<T>(items: T[], find: (item: T) => string[]): string[] {
  for (const item of items) {
    const found = find(item);
    if (found.length) return found;
  }
  return [];
}

function ancestors(dir: string): string[] {
  const result = [dir];
  for (let parent = posix.dirname(dir); parent !== dir && parent !== '.'; dir = parent, parent = posix.dirname(dir)) result.push(parent);
  return result;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** JSON with comments and trailing commas, which tsconfig files allow. Undefined if it can't be read. */
export function parseJsonc(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  const json = text
    .replace(/^\uFEFF/, '')
    .replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, string) => string ?? '')
    .replace(/("(?:[^"\\]|\\.)*")|,(?=\s*[}\]])/g, (_, string) => string ?? '');
  try {
    const value: unknown = JSON.parse(json);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}
