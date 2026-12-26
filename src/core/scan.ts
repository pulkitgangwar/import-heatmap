/** One import found in a source file. `line` is zero-based. */
export interface ImportRef {
  specifier: string;
  line: number;
}

export const SOURCE_FILE = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/;

// These patterns are tried at every `import` in a file, so none may scan far ahead before failing:
// that would make a malformed file take quadratic time. Comments inside a statement have a length
// limit, and a clause stops at the next `import` or opening brace.
const COMMENT = String.raw`\/\/[^\n]{0,500}\n|\/\*(?:[^*]|\*(?!\/)){0,500}\*\/`;
const GAP = String.raw`(?:\s|${COMMENT})*`;
const QUOTED = String.raw`(['"])([^'"\n]+)\1`;
const QUOTED_OR_PLAIN_TEMPLATE = String.raw`(['"\`])([^'"\`$\n]+)\1`;

// Everything the scanner has to stop at. The rest of the text is skipped by the regex engine.
const NEXT_TOKEN = /\/\/|\/\*|[/'"`]|(?<![\w$.])(?:import|export|require)(?![\w$])/g;

const LINE_COMMENT = /\/\/[^\n]*/y;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//y;
const SINGLE_QUOTED = /'(?:[^'\\\n]|\\[\s\S])*'/y;
const DOUBLE_QUOTED = /"(?:[^"\\\n]|\\[\s\S])*"/y;
const REGEX_LITERAL = /\/(?:[^\\/[\n]|\\.|\[(?:[^\\\]\n]|\\.)*\])+\/[a-z]*/y;

const SIDE_EFFECT_IMPORT = new RegExp(`import${GAP}${QUOTED}`, 'y');
const IMPORT_FROM = new RegExp(`import(?:${COMMENT}|(?!\\bimport\\b)[^'"\`;()=/])*?\\bfrom${GAP}${QUOTED}`, 'y');
const EXPORT_FROM = new RegExp(
  `export${GAP}(?:type${GAP})?(?:\\*(?:${GAP}as\\s+[^'"\`;()={}/]+?)?|\\{(?:${COMMENT}|[^{}/])*\\})${GAP}from${GAP}${QUOTED}`,
  'y',
);
const CALL = new RegExp(`(?:import|require(?:\\.resolve)?)${GAP}\\(${GAP}${QUOTED_OR_PLAIN_TEMPLATE}`, 'y');

const REGEX_CAN_FOLLOW_CHAR = new Set('(,=:[!&|?{;+-*%~^>');
const REGEX_CAN_FOLLOW_WORD = /(?:^|[^\w$.])(?:return|typeof|case|in|of|do|else|void|delete|throw|new|await|yield)$/;

/**
 * Finds the static imports, re-exports, dynamic imports and require calls in a file.
 *
 * This is a small scanner and not a full parser: it only needs to know what is a comment, a string
 * or a regular expression, so that text which merely looks like an import is not counted. When it
 * meets something it can't make sense of (an apostrophe in JSX text, for example) it steps over
 * that one character and carries on.
 */
export function scanImports(source: string, path: string): ImportRef[] {
  const refs: ImportRef[] = [];
  for (const [start, end] of scriptRanges(source, path)) scanScript(source.slice(start, end), refs, countLines(source, 0, start));
  return refs;
}

function scanScript(text: string, refs: ImportRef[], firstLine: number): void {
  let line = firstLine;
  let lineCountedTo = 0;
  let blockCommentsClose = true;
  let templatesClose = true;

  const add = (specifier: string, end: number) => {
    // The specifier is at the end of the match, which is the useful line to jump to.
    line += countLines(text, lineCountedTo, end);
    lineCountedTo = end;
    refs.push({ specifier, line });
  };

  NEXT_TOKEN.lastIndex = 0;
  for (let token = NEXT_TOKEN.exec(text); token; token = NEXT_TOKEN.exec(text)) {
    const at = token.index;
    let end: number | undefined;

    switch (token[0]) {
      case '//':
        end = matchEnd(LINE_COMMENT, text, at);
        break;
      case '/*':
        // If one is never closed there is no `*/` ahead, so don't search for it again.
        if (blockCommentsClose) end = matchEnd(BLOCK_COMMENT, text, at);
        blockCommentsClose = end !== undefined;
        break;
      case "'":
        end = matchEnd(SINGLE_QUOTED, text, at);
        break;
      case '"':
        end = matchEnd(DOUBLE_QUOTED, text, at);
        break;
      case '`':
        if (templatesClose) end = templateEnd(text, at);
        templatesClose = end !== undefined;
        break;
      case '/':
        if (regexCanStart(text, at)) end = matchEnd(REGEX_LITERAL, text, at);
        break;
      default: {
        const patterns =
          token[0] === 'import' ? [SIDE_EFFECT_IMPORT, CALL, IMPORT_FROM] : token[0] === 'export' ? [EXPORT_FROM] : [CALL];
        for (const pattern of patterns) {
          pattern.lastIndex = at;
          const match = pattern.exec(text);
          if (!match) continue;
          end = pattern.lastIndex;
          add(match[2]!, end);
          break;
        }
      }
    }

    NEXT_TOKEN.lastIndex = end ?? at + token[0].length;
  }
}

/** Single-file components keep their imports in script blocks; other files are all script. */
function scriptRanges(source: string, path: string): [start: number, end: number][] {
  if (!/\.(?:vue|svelte|astro)$/.test(path)) return [[0, source.length]];

  const ranges: [number, number][] = [];
  if (path.endsWith('.astro')) {
    const frontmatter = /^\s*---\r?\n([\s\S]*?)\r?\n---/d.exec(source);
    if (frontmatter) ranges.push(frontmatter.indices![1]!);
  }
  for (const script of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/dgi)) ranges.push(script.indices![1]!);
  return ranges;
}

function matchEnd(pattern: RegExp, text: string, at: number): number | undefined {
  pattern.lastIndex = at;
  return pattern.test(text) ? pattern.lastIndex : undefined;
}

/** End of the template literal that starts at `at`, or undefined if it is never closed. */
function templateEnd(text: string, at: number): number | undefined {
  // One entry per open template; the number is how many braces are open in its current `${}`.
  const open = [0];
  for (let i = at + 1; i < text.length; i++) {
    const depth = open[open.length - 1]!;
    const char = text[i];
    if (depth === 0) {
      if (char === '\\') i++;
      else if (char === '`') {
        open.pop();
        if (open.length === 0) return i + 1;
      } else if (char === '$' && text[i + 1] === '{') {
        open[open.length - 1] = 1;
        i++;
      }
    } else if (char === '{') open[open.length - 1] = depth + 1;
    else if (char === '}') open[open.length - 1] = depth - 1;
    else if (char === '`') open.push(0);
    else if (char === "'" || char === '"') {
      const end = matchEnd(char === "'" ? SINGLE_QUOTED : DOUBLE_QUOTED, text, i);
      if (end) i = end - 1;
    }
  }
  return undefined;
}

function regexCanStart(text: string, at: number): boolean {
  let i = at - 1;
  while (i >= 0 && /\s/.test(text[i]!)) i--;
  if (i < 0 || REGEX_CAN_FOLLOW_CHAR.has(text[i]!)) return true;
  return REGEX_CAN_FOLLOW_WORD.test(text.slice(Math.max(0, i - 10), i + 1));
}

function countLines(text: string, from: number, to: number): number {
  let lines = 0;
  for (let i = text.indexOf('\n', from); i !== -1 && i < to; i = text.indexOf('\n', i + 1)) lines++;
  return lines;
}
