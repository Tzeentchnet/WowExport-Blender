! install update uninstall portable folder settings config location disk size
# KB015: Installation, Updates and Your Files
## Where Everything Is
**Installation**
Windows: `%LOCALAPPDATA%\WowExport-Blender`
Linux: `~/.local/share/WowExport-Blender`
macOS: `~/Library/Application Support/WowExport-Blender`

**Settings, cache and runtime log**
Windows: `%LOCALAPPDATA%\WowExport-Blender\User Data\Default`
Linux: `~/.config/WowExport-Blender/Default`
macOS: `~/Library/Application Support/WowExport-Blender/Default`

**Exports**
A folder called `wow.export` in your user folder, unless you changed the `Export Directory` in the settings. Saved characters are in `My Characters` inside that folder.

WowExport-Blender has its own installation and settings, so the original wow.export can be installed alongside it. Both use the same folder for exports by default.

## Updates
WowExport-Blender checks for a new version when it starts and installs it by itself. It closes while doing so, and opens again when it is done. This usually takes a few seconds.

Files of the previous version that are no longer needed are removed. Your settings and exports are not touched.

To stay on the version you have, start it with `--disable-auto-update`. On Windows, add this to the end of `Target` in the properties of the shortcut. You can download any version from the [releases page](::RELEASES).

If an update fails, download the latest version and run its installer. You do not have to uninstall anything first.

## Portable Version
The files starting with `portable` on the releases page do not need to be installed. Extract the archive anywhere and start WowExport-Blender from there. Settings are still stored in the location above, and shared with the installed version.

## Disk Space
On Windows, installed files are compressed by Windows itself. They work like any other file, but take up less space, which is why `Size` and `Size on disk` are different in the properties of the folder. If you copy them elsewhere, the copies are not compressed.

Files downloaded from the game servers are kept in a cache. WowExport-Blender removes what you have not used for a while, which can be changed with `Cache Expiry` in the settings. To remove everything, click `Clear Cache` there.

## Uninstalling
Close WowExport-Blender, then delete the installation folder and the shortcut. On Linux, also delete `~/.config/WowExport-Blender` to remove your settings. On Windows and macOS, these are inside the installation folder.
