! runtime log errors
# KB001: Accessing the runtime log
When encountering an issue with WowExport-Blender, you may be requested to provide the `runtime.log` for diagnostics to help better understand the error. This log file contains debugging information produced from the last run of WowExport-Blender, including any errors that may have occurred.

The quickest way to view your runtime log is to click the context-menu in the top-right corner of WowExport-Blender and select `Open Runtime Log`.

![context menu](res/KB001_context_menu.webp)

## Manual Access
There may be situations where you are unable to access this menu - loading loops, crashes, etc. In this scenario, you can find the file manually at the following locations.

**Windows**
`%LOCALAPPDATA%\WowExport-Blender\User Data\Default`

**Linux**
`~/.config/WowExport-Blender/Default`

**macOS**
`~/Library/Application Support/WowExport-Blender/Default`

The log is replaced each time WowExport-Blender starts. If it crashed, copy the file before you start it again.

If the problem happened during an update, there is a separate log in the `logs` folder of the installation. See [KB015](::KB015) for where that is.

## Privacy
The runtime log provides developers with diagnostic information from WowExport-Blender. Look through it before you post it publicly, as it can include:

- Paths on your computer, such as your user directory, which references your computer username.
- The name and realm of characters you imported from Battle.net.

Your networking information, such as your IP address, is not included.