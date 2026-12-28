## Contributing

This is an independent fork of [Kruithne/wow.export](https://github.com/Kruithne/wow.export), focused on Blender. It is developed separately from the original project, whose maintainers are not involved in it and do not support it.

### Where to contribute
- **Changes to what this fork adds**, such as the Blender 5.0+ extension or `.blend` export, belong here. Report problems and suggest features in the [issue tracker](https://github.com/Tzeentchnet/WowExport-Blender/issues). The [README](README.md#what-this-fork-adds) lists what is different.
- **Problems that also happen in the official version** are better reported to the [original project](https://github.com/Kruithne/wow.export), so that everyone gets the fix. Follow its own contribution guidelines when doing so.
- Please don't ask for help with this fork in the original project's issue tracker or Discord.

### Pull requests
Pull requests are welcome. Make sure to open them against `Tzeentchnet/WowExport-Blender`, as GitHub may select the original project by default. Describe what was changed and how it was tested, including the Blender version if it affects importing.

For large changes, new third-party libraries or changes to the build process, please open an issue to discuss the idea first.

### Licensing
Contributions are accepted under the license of the code they change:
- The Blender extension and add-on in `addons/blender` use the GNU General Public License, version 2 or later.
- `prototypes/direct-blend/model-to-blend.js` is based on the extension, so it is also under the GPL, version 2 or later. Nothing in the app uses it.
- Everything else uses the [MIT License](LICENSE).

Keep existing copyright and license notices in place, and credit the source of any code that is not your own.

### File headers
Files say where they come from and who changed them. Never edit or remove the original project's header.

When changing a file from the original project for the first time, add the last two lines below to its header, with your own name:
```js
/*!
	wow.export (https://github.com/Kruithne/wow.export)
	Authors: Kruithne <kruithne@gmail.com>
	License: MIT

	Modified for WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Changes copyright (c) 2026 <your name>
 */
```
- If the file has no header, start a new one with `Part of wow.export (https://github.com/Kruithne/wow.export), License: MIT` followed by the same two lines, using the comment style of the file.
- If the file already has these lines, add your name to the last one, such as `Tzeentchnet and <your name>`.
- In `addons/blender/io_scene_wowobj`, also end the last line with the date of your change, such as `, last modified 2026-12-23`, and update it with every later change. The GNU General Public License requires this.

New files start with this header instead:
```js
/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Based on wow.export by Kruithne (https://github.com/Kruithne/wow.export)
	Copyright (c) 2026 <your name>
	License: MIT
 */
```
New files in `addons/blender/wow_export` use the `SPDX` lines found in its other files.

## Building (Developers Only)

### Prerequisites
- **Bun** 1.2.14 or above (required)
- **Rust** 1.87 or above (required for the updater, installer and MCP server)
  - Windows and Linux: Install via [rustup](https://rustup.rs), which the build uses to add missing targets
  - macOS: Install via `brew install rust` or [rustup](https://rustup.rs)
- **Node.js** v24.15.0 or above (required for tests, and for node-gyp on Windows)
- **Build tools** (required for native add-ons):
  - Windows: Visual Studio Build Tools with C++ support, Python 3 (`choco install python -y`) and node-gyp (`npm install -g node-gyp@latest`)
  - Linux: `build-essential` package (`sudo apt-get install build-essential`)
  - macOS: Xcode Command Line Tools

### Build Steps
```
git clone https://github.com/Tzeentchnet/WowExport-Blender.git
cd WowExport-Blender
bun install

# This will list available builds.
bun ./build.js

# This will compile -all- available builds.
bun ./build.js *

# Substitute <BUILD> for the build(s) you wish to compile, space-delimitated.
bun ./build.js <BUILD1> <BUILD2> ...
```

**Note**: The build process will automatically download nw.js headers and handle native add-on compilation if any are present in the `node_addons/` directory.

### Releasing
1. Update `src/whats-new.html`, which is shown on the home tab, and `docs/behind-the-scenes.html` with what changed internally.
2. Create an image of each, and add the new version to their names, such as `docs/whats-new-0.3.3.webp` and `docs/behind-the-scenes-0.3.3.webp`. Keep the images of earlier versions. They are 1000x560 with a device scale factor of 2, and not included in builds.
3. Show the new images at the top of the README, and later in the notes of the release.
4. Set the version in `package.json`, and replace `Unreleased` in `CHANGELOG.md` with it and the date.
5. Push a tag with the version. GitHub then builds the files for Windows and Linux, and creates the release.
6. Build the files for macOS on a Mac, and add them to the release:

```bash
bun install
bun build.js osx-arm64
bun publish.js osx-arm64

cd publish/osx-arm64
mv update update-macos-arm64
mv update.json update-macos-arm64.json
gh release upload <TAG> *-<TAG>.tar.gz update-macos-arm64 update-macos-arm64.json --repo Tzeentchnet/WowExport-Blender
```

> **Note**: The update files have to be named like this. Copies of 0.3.4 and older look for `osx-arm64` instead, and do not start again after installing an update.

## Testing (Developers Only)
`npm test` runs the tests in `tests` with Node.js, without starting the application:
- Set `TEST_GAME_PATH` to a folder with the current retail version of World of Warcraft to include the tests which read and export from the game. They are skipped otherwise.
- The first run with a game downloads the listfile and table definitions to `tests/user_data`. Set `TEST_DATA_PATH` to use another folder, but not the one of an installed copy, as the tests write to it.
- Tests for `.blend` files also need Blender 5.0 or newer.
- Set `TEST_MCP_PATH` to a compiled MCP server to include the tests which use it, such as `bin/cargo/debug/mcp.exe`.

They use the API in `src/js/api`, which does what the interface does without needing it. Anything that requires WebGL, such as exporting NPCs, can only be tested inside of the application.

`cargo test --target-dir bin/cargo` runs the tests of the installer, updater and MCP server, and compiles them.

### MCP Server
AI assistants use the app with the MCP server in `mcp`. It has a list of tools in `mcp/server.json`, which is created from the API. Run `npm run update-mcp` after changing operations of the API or their parameters.

The app has to be in the same directory as the MCP server, which is the case for release builds. To use a debug build with it, copy `mcp.exe` to `bin/win-x64-debug` and start the app yourself.

## Debugging (Developers Only)
> **Note**: Debugging is currently only supported on Windows.

To debug wow.export, compile a `win-x64-debug` build using the build script. This will produce a bare-bones build using the SDK framework and without any production polish. Upon starting the debug version, DevTools will be automatically launched alongside the application.

For the debug build, source code will not be compiled, rather a symlink is created. This means changes to the source code are instantly reflected in the application, simply run `chrome.runtime.reload()` in DevTools console to refresh sources (pressing F5 does not drop references and will lead to memory leaks).