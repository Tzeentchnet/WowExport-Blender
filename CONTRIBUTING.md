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
- Everything else uses the [MIT License](LICENSE).

Keep existing copyright and license notices in place, and credit the source of any code that is not your own.

## Building (Developers Only)

### Prerequisites
- **Bun** 1.2.14 or above (required)
- **Rust** 1.87 or above with rustup (required for the updater and installer)
- **Node.js** v24.9.0 or above (required for native add-ons)
- **Python 2.7.18** (required for node-gyp)
  - Windows: Install via `choco install python2 -y`
  - macOS: Install via pyenv: `pyenv install 2.7.18`
  - Linux: Install via apt: `sudo apt install python2 python2-dev`
- **nw-gyp** (required for building native add-ons): `npm install -g nw-gyp@latest`
- **Build tools** (platform-specific):
  - Windows: Visual Studio Build Tools with C++ support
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
`src/images/whats-new.webp` is the header of the README. Replace it with an image of the "What's New" panel on the home tab after changing `src/whats-new.html`. It is not included in builds.

## Debugging (Developers Only)
> **Note**: Debugging is currently only supported on Windows.

To debug wow.export, compile a `win-x64-debug` build using the build script. This will produce a bare-bones build using the SDK framework and without any production polish. Upon starting the debug version, DevTools will be automatically launched alongside the application.

For the debug build, source code will not be compiled, rather a symlink is created. This means changes to the source code are instantly reflected in the application, simply run `chrome.runtime.reload()` in DevTools console to refresh sources (pressing F5 does not drop references and will lead to memory leaks).