# Import Heatmap

**See which files are risky to touch.** Import Heatmap colors files in the VS Code Explorer by how many other files import them.

![The Explorer with file names in blue, yellow, orange and pink, and the number of importers next to each name](images/explorer.png)

In this project, 28 files import `format.ts`, so a small change there can break a lot. Nothing imports `legacy-cart.ts`.

| Color | Imported by |
| --- | --- |
| Blue | 1 or 2 files |
| Yellow | 3 to 9 files |
| Orange | 10 to 24 files |
| Pink | 25 files or more |

There is nothing to set up. Open a JavaScript or TypeScript project and the colors appear. Counts update when you save, move or delete files. Everything runs on your machine, and no code leaves it.

## Features

### Hover for the full picture

The hover shows how many files import a file directly, and how many depend on it once you follow the whole chain of imports.

![Hovering over logger.ts shows "Imported by 19 files, 20 counting indirect imports"](images/hover.png)

### See who imports a file

Right-click a file and choose **Show Files That Import This**.

![The Explorer right-click menu with "Show Files That Import This" highlighted](images/context-menu.png)

Pick a file from the list to jump straight to its import. For the file you're editing, you can also click the flame in the status bar.

![A list of the 28 files that import format.ts](images/importers.png)

### Find the hotspots

Run **Import Heatmap: Show Most Imported Files** from the Command Palette to rank the files your project leans on most.

![A list of files ranked by import count, starting with index.ts at 30 and format.ts at 28](images/most-imported.png)

### Works with light themes

![The same project in a light theme, with darker versions of the same colors](images/light-theme.png)

## See through index files

If your code imports through index files, the files behind them look safer than they are. Set `importHeatmap.metric` to `transitive` to count every file that depends on them, however indirectly.

| `direct` (default) | `transitive` |
| --- | --- |
| ![Button.tsx and the other components each show 1, and index.ts shows 30](images/metric-direct.png) | ![Button.tsx and the other components each show 32, and index.ts shows 31](images/metric-transitive.png) |

## What it understands

- JavaScript, TypeScript, JSX, Vue, Svelte and Astro files
- `import`, `export … from`, `import()`, `require()` and type-only imports
- `paths` and `baseUrl` in `tsconfig.json` and `jsconfig.json`, including `extends`
- Packages in the same monorepo, including their `exports`
- React Native platform files such as `Button.ios.tsx`
- Imported assets such as `.json`, `.css` and `.svg` files

## Commands

| Command | What it does |
| --- | --- |
| **Show Files That Import This** | Lists the importers of the current or selected file. |
| **Show Most Imported Files** | Ranks files by how many others import them. |
| **Toggle Heatmap** | Turns the colors off and on. |
| **Rescan Workspace** | Reads every file again, if a count ever looks wrong. |

## Settings

| Setting | Default | What it does |
| --- | --- | --- |
| `importHeatmap.enabled` | `true` | Turns the heatmap on or off. |
| `importHeatmap.metric` | `direct` | `transitive` also counts files that depend on a file through other files. |
| `importHeatmap.thresholds` | `[1, 3, 10, 25]` | The smallest count for each color. |
| `importHeatmap.showBadge` | `true` | Shows the count next to the file name. |
| `importHeatmap.exclude` | `node_modules`, build folders | Files to leave out. Add `**/*.test.*` to stop tests from adding to the count. |
| `importHeatmap.useGitignore` | `true` | Leaves out files ignored by git. |
| `importHeatmap.aliases` | `{}` | Aliases that exist only in a bundler config, such as `{ "@/*": "src/*" }`. |

To change a color, add this to your `settings.json`. The levels run from `level1` (coolest) to `level4` (hottest).

```json
"workbench.colorCustomizations": {
  "importHeatmap.level4": "#FF0000"
}
```

## Good to know

**Git colors win.** A file with uncommitted changes keeps its git color, but its count is still there. Here, `auth.ts` is modified and has 11 importers.

![auth.ts in git's modified color with the badge "M, 11"](images/git.png)

**100 or more shows as `!!`.** VS Code allows only two characters next to a file name. Hover for the exact number.

**Paths built while the code runs aren't counted**, such as `` import(`./pages/${name}`) ``.

## Contributing

Bug reports and pull requests are welcome. If a count looks wrong, please include the import line and the path of the file it should point to.

You need Node.js 24 or newer.

```sh
npm install
npm test                  # the import engine
npm run test:integration  # the extension inside a real VS Code
npm run package           # builds the .vsix
```

Press F5 in VS Code to try your changes. The import engine in `src/core` doesn't depend on VS Code, so most changes can be covered by the fast unit tests.
