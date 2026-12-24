! blender blend export
# KB013: Exporting .blend Files
Models, creatures, decor, characters and maps can be exported straight to `.blend` files. These open in Blender with materials, animations and textures in place, and nothing else to import.

## Requirements
You need Blender 5.0 or newer on your computer, as WowExport-Blender runs it in the background to create the files. You do not need to open it yourself, and the Blender extension does not have to be installed.

Blender is found automatically. If it is not, set the `Blender Directory` in the settings to the folder which contains Blender. This is also how to choose a version if you have several, as the newest is used otherwise.

## Exporting
Click on the arrow of the export button, and choose `Export Blend`. Then export as usual.

- Textures are packed inside the file, so you can move it or send it to someone.
- Creatures and characters include animations and attachment points if you enabled `Export animations` and `Export attachment points`.
- Buildings include the doodad sets you selected.
- Map tiles are exported to one file each, with everything you enabled in the sidebar. For the best looking terrain, set `Terrain Texture Quality` to `Alpha Maps`.
- Collision of buildings is included if `Export Model Collision` is enabled in the settings.

The first file takes a few seconds longer, while Blender starts.

## Common Problems
- **The file does not open correctly in an older version of Blender**: Files are made for the version of Blender that created them. Set the `Blender Directory` to the version that you use.
- **Blender could not be started**: Click `View Log` on the message to see the reason. Check that you can open this version of Blender normally.
- **You want to combine several exports**: Use `File > Append` in Blender, or `Import Last Export` in the extension, see [KB012](::KB012).
