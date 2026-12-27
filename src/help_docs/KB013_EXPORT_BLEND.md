! blender blend export batch skins units metres front simple materials
# KB013: Exporting .blend Files
Models, creatures, decor, characters and maps can be exported straight to `.blend` files. These open in Blender with materials, animations and textures in place, and nothing else to import.

## Requirements
You need Blender 5.0 or newer on your computer, as WowExport-Blender runs it in the background to create the files. You do not need to open it yourself, and the Blender extension does not have to be installed.

Blender is found automatically. If it is not, set the `Blender Directory` in the settings to the folder which contains Blender. This is also how to choose a version if you have several, as the newest is used otherwise. If you install a newer version while WowExport-Blender is open, restart it to have that one used.

## Exporting
Click on the arrow of the export button, and choose `Export Blend`. Then export as usual.

- Textures are packed inside the file, so you can move it or send it to someone.
- Creatures and characters include animations and attachment points if you enabled `Export animations` and `Export attachment points`.
- Opacity, tint and events of animations are included with the animations, see [KB012](::KB012).
- If you enabled `Export cameras`, press `Numpad 0` to look through the camera of the model.
- Buildings include the doodad sets you selected.
- Map tiles are exported to one file each, with everything you enabled in the sidebar. If you export neighbouring tiles together, objects at their edges are only in one of the files. For the best looking terrain, set `Terrain Texture Quality` to `Alpha Maps`.
- Collision of buildings is included if `Export Model Collision` is enabled in the settings. Map tiles also have that of all other objects, in a hidden collection. Click on the eye next to `Collision` in the Outliner to show it.
- Everything is in yards and faces +X, as in the game. To change this, use `Units of Exports` and `Front of Exports` in the settings, see [KB014](::KB014) for models and [KB007](::KB007) for maps.
- To use the file for a game engine or other software, enable `Simple Materials` in the settings, see [KB012](::KB012).

The first file takes a few seconds longer, while Blender starts.

## All Skins in One File
Many creatures and items have several skins, which are listed in the sidebar of the `Models`, `Creatures` and `Mounts & Pets` tabs. Enable `Batch Blends` to include all of them in the file, rather than only the selected one.

To choose a skin in Blender, select the model and use the `Skin` menu. It changes the textures and the geosets, just like the list in the app.

- Without the extension, the menu is in the `Modifiers` tab of the properties. The file opens with this in view.
- With the extension, it is also in the `wow.export` tab of the sidebar. Press `N` in the 3D viewport to open it.

The file opens with the skin you had selected, including any geosets you changed by hand. It is named after the model instead of the skin.

`Batch Blends` requires `Textures` to be enabled. Models with a single skin are exported as usual. In the `Creatures` tab, it does not apply to NPCs which use a character model.

## Common Problems
- **The file does not open correctly in an older version of Blender**: Files are made for the version of Blender that created them. Set the `Blender Directory` to the version that you use.
- **Blender could not be started**: Click `View Log` on the message to see the reason. Check that you can open this version of Blender normally.
- **All geosets are visible at once in Edit Mode**: The model contains the geosets of every skin, and the menu hides those which are not used. To keep only one skin, choose it and apply the `Skin` modifier.
- **You want to combine several exports**: Use `File > Append` in Blender, or `Import Last Export` in the extension, see [KB012](::KB012).
