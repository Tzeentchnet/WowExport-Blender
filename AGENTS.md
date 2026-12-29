# Guide for coding agents

WowExport-Blender exports models, maps, textures and data of World of Warcraft, mainly for Blender. It is a desktop app made with NW.js (Chromium and Node.js in one process), Vue 3 and WebGL, in plain JavaScript. It comes with a Blender extension in Python, and with an updater, an installer and an MCP server in Rust.

[CONTRIBUTING.md](CONTRIBUTING.md) has the prerequisites, build steps, licensing and file headers. This file is about what is easy to get wrong.

## Rules

- **This is an independent fork.** Never open issues or pull requests in `Kruithne/wow.export`. GitHub and `gh` may select it by default, so always use `--repo Tzeentchnet/WowExport-Blender`.
- **Only commit, push or tag when asked.** This includes starting the release workflow. Pushing a tag should start it, but has not done so in this fork. If there is no run for the tag, use `gh workflow run deploy.yml --repo Tzeentchnet/WowExport-Blender --ref <tag>`.
- **Leave the data of the installed app alone.** Its settings and cache are in a folder named `WowExport-Blender` (see the top of `src/default_config.jsonc`). Debug and release builds use the same folder, see [Testing in the app](#testing-in-the-app).
- **Building deletes `bin/<build>` first.** Ask before replacing a build that you did not create. In debug builds, `bin/win-x64-debug/src` is a link to `src`, so remove this link before deleting the folder in any other way.
- **Keep the licenses apart.** `addons/blender` and `prototypes/direct-blend/model-to-blend.js` are GPL-2.0-or-later, everything else is MIT. Do not copy code out of them.
- **Keep the headers of files**, and add the one for changed or new files as described in CONTRIBUTING.md.
- **Ask before adding dependencies** or changing the build process.

## Commands

| | |
| --- | --- |
| `bun install` | Install packages |
| `npm test` | Quick tests, which take a few seconds and need no game |
| `node --test tests/api.test.js` | A single test file |
| `bun build src/app.js --target=node --outfile=bin/check.js` | Find syntax errors and wrong paths in all of the app's code, without a real build |
| `cargo test` | Tests of the Rust programs |
| `npm run update-mcp` | Update `mcp/server.json` after changing the API |
| `bun build.js win-x64` | Release build, also `linux-x64` and `osx-arm64` |
| `bun build.js win-x64-debug` | Debug build with DevTools, which uses `src` directly |

Set `TEST_GAME_PATH` to a retail installation of the game to include the tests which export from it. Do this after any change to loaders, exporters, writers, data tables or the API. `TEST_MCP_PATH` includes those of the compiled MCP server. There is no linter.

## Where things are

| | |
| --- | --- |
| `src/app.js` | Entry point, starts everything |
| `src/js/core.js` | Shared state, events, messages and the loading screen |
| `src/js/modules.js`, `src/js/modules` | Tabs and screens |
| `src/js/components` | Vue components that tabs share |
| `src/js/ui` | What several tabs do with models, textures and data |
| `src/js/api` | The same without the interface, for the MCP server and tests |
| `src/js/casc`, `src/js/mpq` | Read files of current and of old versions of the game |
| `src/js/db` | Data tables (`.db2`, `.dbc`), with lookups for certain tables in `caches` |
| `src/js/3D/loaders` | Parse models and maps |
| `src/js/3D/renderers`, `src/shaders`, `src/js/map-viewer` | Previews with WebGL |
| `src/js/3D/exporters` | Turn models and maps into files, along with their textures |
| `src/js/3D/writers` | Write a file format, such as glTF or OBJ |
| `src/help_docs` | Help articles, shown in the app |
| `addons/blender/wow_export` | Extension for Blender 5.0+, also used to create `.blend` files |
| `addons/blender/io_scene_wowobj` | Original add-on for older versions of Blender |
| `installer`, `updater`, `mcp`, `common` | Rust programs, and the code they share |

## How it works

**State.** `core.view` is the data of the Vue app, and is available everywhere. Templates are strings in each module, and use it as `$core.view`.

**Settings.** `core.view.config` has those of the user, and any change to it is saved. Exporters read `core.config` instead, which the API can override for one export with `core.with_config()`. The legacy exporters still read `core.view.config`, which has to change before the API can use them.

**Versions of the game.** Current versions use CASC (`core.view.casc`), old ones from 1.12 to 3.3.5 use MPQ (`core.view.mpq`). They have separate tabs and classes, with `legacy` in their name. Most files are identified by a file data ID, which `casc/listfile.js` converts to a name and back.

**Data tables.** Use `require('./casc/db2')`, for example `await db2.CreatureDisplayInfo.getAllRows()`. `getRelationRows()` needs `await db2.preload.TableName()` first. Their columns are different between versions of the game.

**Exports.** They use `ExportHelper` for progress, cancelling, paths and results, and lock the interface with `using _lock = core.create_busy_lock()`. Always use `ExportHelper.getExportPath()` for paths, and check `helper.isCancelled()` between items. Report files and problems with `export-recorder.js`, which is where the API has them from.

**`.blend` files.** `BlendExporter` sends what is exported to `worker.py` in a background Blender. Buildings and map tiles are OBJ files. Other models are a description of what to create, which `SceneWriter` makes from the same data as glTF files. The extension reads both this and glTF files into the classes of `scene.py`, so everything after that exists only once. Nothing is written to disk on the way: `file-writer.js` and others pass files to `staging.js`. Code which writes files with `fs` directly would skip this.

**AI assistants.** `mcp` implements the protocol and has the list of tools built in. It starts the app when a tool is used, and connects to `src/js/api/server.js` with a named pipe or socket.

## Common changes

- **Setting:** add the default to `src/default_config.jsonc`, and the control to `screen_settings.js` or the sidebar of a tab.
- **Tab:** add the module to `MODULES` in `modules.js`, and to `NAV_BUTTON_ORDER` in `constants.js`.
- **Component:** add it to both `COMPONENTS` and `COMPONENT_PATH_MAP` in `modules.js`.
- **Shader:** add it to `SHADER_MANIFEST` in `src/js/3D/Shaders.js`.
- **API operation:** add it in `src/js/api` with a description for people who do not know the app, run `npm run update-mcp` and add a test.
- **Export option for Blender:** the exporter writes the data, and the extension reads it. For models this has to be in `SceneWriter` and in the `extras` of glTF files, for OBJ files it is in the `.json` file next to them. Files of earlier versions still have to import.
- **Blender extension:** increase the version in `blender_manifest.toml` if it is the same as in the latest release, or users are not offered the update. The older add-on has its version in `__init__.py`.
- **Help article:** the first line is `!` and its search terms, the second `# KB019: Title`. Link to others with `[KB015](::KB015)`.
- **JavaScript file that is not loaded with `require`**, such as a worker: it is not part of the bundle, so add it and every file that it requires to `include` of each release build in `build.json`.

Add changes that users notice to `Unreleased` in `CHANGELOG.md`, in plain language and without names of functions. Bigger features also go into the README. `src/whats-new.html` is only updated for releases, which have new images with their version in the name. See "Releasing" in CONTRIBUTING.md.

## Style

- Follow the file you are in. Newer code uses `snake_case` for functions and variables, much of the older code `camelCase`.
- Tabs, single quotes, semicolons, and no braces around single statements. Four spaces in Python.
- Comments are for reasons that the code can't show. Functions which other files use have JSDoc.
- Some files are stored with CRLF line endings. Keep those of each file, so that changes stay readable.
- Text in the app, help and changelog is short and avoids jargon.
- Commit messages start with a short line in lower case, such as `fix white shapes in exports of items`. Leave a blank line before any details.

## Testing in the app

`npm test` does not open the app. The interface, previews and everything else that needs WebGL, such as exporting NPCs, can only be tested there. To do this without touching the data or builds of the user:

1. Copy the repository to a temporary folder, without `.git` and `bin`, and link or install `node_modules`.
2. In `build.json` of the copy, change `name` in `manifest`. This gives the app its own data folder, and lets it run next to the installed one. Set `cacheDirectory` to `bin/_cache` of the repository to not download NW.js again.
3. Run `bun build.js win-x64` in the copy.
4. Before starting it, create `config.json` in its data folder with an `exportDirectory` inside of the temporary folder. On Windows, this is `%LOCALAPPDATA%\<name>\User Data\Default`.
5. Use `mcp.exe` of this build to export, or add code to `src/app.js` of the copy to use the interface.
6. Close the app, and delete its data folder and the copy. Remove a linked `node_modules` first.

When changing how something works without changing the result, export the same files before and after. They should be identical, byte for byte. Files of Blender never are, so compare what is in them with `tests/compare_blend.py`.

To test the extension without installing it, run a script with `blender --background --factory-startup --python-exit-code 1 --python <script>`, which adds `addons/blender` to `sys.path`. `_convert()` in `worker.py` shows how to import a file.

## Pitfalls

- Tests have no DOM and only a stand-in for `nw`, and `mmap.node` only loads in NW.js. Code in `src/js/api` and everything it uses has to work without them, except for exporting NPCs, baked terrain textures, pictures and the loudness of sounds.
- `BUILD_RELEASE` is false in debug builds, which load files from `src` instead of the bundle. Test changes to paths, workers and `build.json` with a release build.
- Chromium only keeps a certain number of WebGL contexts, and drops the oldest ones without an error if there are more. Each tab with a preview has one, and so does each texture of a character, so `build.json` raises this limit. Always release those which are not needed anymore.
- NW.js calls listeners of `nw.App.on('open')` only once, so they have to be added again each time. They are never called after `chrome.runtime.reload()`, which also keeps the arguments the app was started with.
- `mcp.exe` can't be replaced while an assistant is using it. The installer and updater rename it first, see `replace_mcp_server()` in `common`.
- Names of creatures are not unique. The API adds the ID to file names if needed, but the Creatures tab does not, so the last one replaces the others.
