! blender extension addon add-on install update
# KB011: Installing the Blender Extension
Our extension for Blender 5.0 and newer imports models, characters, buildings and complete map tiles, with materials that look like they do in-game.

To install it, click the context-menu in the top-right corner of WowExport-Blender and select `Install Blender Add-on`.

![blender screen](res/KB011_blender_screen.webp)

## Automatic Install
Click `Install Extension (Recommended)`. This installs it for every version of Blender on your computer that is 5.0 or newer. If Blender is open, restart it afterwards.

- **Blender was not found**: Set the `Blender Directory` in the settings to the folder which contains Blender, then try again.
- **A version was skipped**: Open that version of Blender once and close it, then try again. This allows Blender to import your preferences from an older version first.

## Manual Install
Click `Install Manually (Advanced)` to show the file `wow_export_blender.zip`. Drag it into Blender, or open `Edit > Preferences > Get Extensions` in Blender and choose `Install from Disk` in the menu at the top-right.

## Older Versions of Blender
Blender 2.8 up to 4.5 can use the original add-on, which supports `.obj` files. Click `Install Legacy Add-on` to install it, then restart Blender.

If it does not show up, open `Edit > Preferences > Add-ons` in Blender, search for `WoW` and enable it.

You do not need both. The extension replaces the original add-on in Blender 5.0 and newer.

## Updates
The extension comes with WowExport-Blender. If it is newer than what you have in Blender, WowExport-Blender offers to update it on startup.

Next, see [KB012](::KB012) for how to import your exports.
