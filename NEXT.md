# Planned for the Next Version

This is what comes after 0.3.6. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md). Numbers link to where something was reported or requested for the original wow.export.

## Features

These are finished, and will be in the next version:

- **Shapes of faces.** Many faces of characters also change the shape of the head in the game, and not only its texture. These shapes are now in previews and exports ([#358](https://github.com/Kruithne/wow.export/issues/358), [#359](https://github.com/Kruithne/wow.export/issues/359)).
- **Geosets of saved characters.** What you change with `Custom Geoset Control` is saved along with a character, and there again after loading it ([#585](https://github.com/Kruithne/wow.export/issues/585)).
- **Details in the map viewer.** Selecting an object also shows its position, rotation and size ([#588](https://github.com/Kruithne/wow.export/issues/588)).
- **Easier lists.** Searching for several words at once, in any order, and browsing files by folder ([#279](https://github.com/Kruithne/wow.export/issues/279), [#579](https://github.com/Kruithne/wow.export/pull/579)).

## Known problems

- Newer buildings still have wrong textures in Blender if they are exported as OBJ with `Split WMO Groups`. Leave it disabled for them, or export them as BLEND, glTF or GLB.
- The older Blender add-on, for versions before 5.0, puts wrong textures on parts of some characters and NPCs, such as the helmets of guards in Classic.
- Eyes of some characters and NPCs in OBJ files are black in Blender, if you import them without the Blender extension.
