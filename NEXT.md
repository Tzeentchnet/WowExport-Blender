# Planned for the Next Version

This is what comes after 0.3.6. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md). Numbers link to where something was reported or requested for the original wow.export.

## Features

- **Shapes of faces.** Many faces of characters also change the shape of the head in the game, and not only its texture. The app does not use these shapes yet, neither in previews nor in exports ([#358](https://github.com/Kruithne/wow.export/issues/358), [#359](https://github.com/Kruithne/wow.export/issues/359)).
- **Geosets of saved characters.** What you change with `Custom Geoset Control` would be saved along with a character, and be there again after loading it ([#585](https://github.com/Kruithne/wow.export/issues/585)).
- **Details in the map viewer.** Selecting an object would also show its position, rotation and size ([#588](https://github.com/Kruithne/wow.export/issues/588)).
- **Easier lists.** Searching for several words at once, in any order, and browsing files by folder ([#279](https://github.com/Kruithne/wow.export/issues/279), [#579](https://github.com/Kruithne/wow.export/pull/579)).

## Known problems

- Exporting very large buildings as OBJ or BLEND can run out of memory and close the app, such as the raid of Ula'tek. GLB works for this one ([#590](https://github.com/Kruithne/wow.export/pull/590)).
- Shields of characters and NPCs are held in the hand, instead of being strapped to the forearm ([#617](https://github.com/Kruithne/wow.export/pull/617)).
- Importing characters from Wowhead puts some items in the wrong slots, such as a shield on the back ([#571](https://github.com/Kruithne/wow.export/issues/571)).
- One-hand weapons can't be equipped in the off-hand. When choosing an item for the main hand in the `Characters` tab, one-hand and two-hand weapons are missing ([#611](https://github.com/Kruithne/wow.export/issues/611)).
- `Display File Lists in Numerical Order` in the settings does nothing. Lists such as those of textures and models are always in this order ([#592](https://github.com/Kruithne/wow.export/issues/592)).
- About 5,000 files in the lists can't be opened. Some of them only exist in other languages of the game ([#597](https://github.com/Kruithne/wow.export/issues/597)).
- On macOS, opening a game can fail with "offset out of bounds". This is most likely due to hidden files which macOS adds on some external drives ([#596](https://github.com/Kruithne/wow.export/issues/596)).
- `Browse Raw Client Files` fails if no game is open yet ([#603](https://github.com/Kruithne/wow.export/issues/603)).
- Damaged files of a local installation are not downloaded again, unlike missing ones ([#374](https://github.com/Kruithne/wow.export/issues/374)).
- Newer buildings still have wrong textures in Blender if they are exported as OBJ with `Split WMO Groups`. Leave it disabled for them, or export them as BLEND, glTF or GLB.
- The older Blender add-on, for versions before 5.0, puts wrong textures on parts of some characters and NPCs, such as the helmets of guards in Classic.
- Eyes of some characters and NPCs in OBJ files are black in Blender, if you import them without the Blender extension.
