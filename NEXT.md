# Planned for the Next Version

This is what comes after 0.3.5. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md).

## Music and sounds

AI assistants can already find and export them, but can't listen to them. These help them to choose:

- **Loudness and silence.** How loud each file is on average and at most, and how much silence it has at both ends. **This is finished, and will be in the next version.**
- **Pictures of sounds.** Assistants could look at up to 16 sounds at once, to tell a short knock from a long rumble.

## Maps

- **Map tiles as GLB files.** Terrain, buildings and objects in one file for any 3D software, without needing Blender. Objects which appear several times would share their mesh.

## Known problems

These are not fixed yet:

- Hands of NPCs in the `Creatures` tab are sometimes open instead of closed around their weapon.
- A few animations of female Nightborne and some guards are missing in exports, such as `CustomSpell06` and `BarServerStand`.
- Map tiles exported as OBJ files with `Split Alpha Maps` disabled have the wrong ground textures in the Blender extension. Leave it enabled to avoid this.
- glTF files with `Simple Materials` have textures next to them which they do not use.
- Gilneans in human form have light blue eyes in previews and exports, as their eye color is missing.
- A few artifact weapons are missing their quiver or book, such as Thas'dorah and The Silver Hand.

## Notes for developers

**Plans**
- `describe_loudness()` in `src/js/api/sounds.js` decodes sounds with Web Audio, which only works in the app itself. Pictures could use the same samples, and be drawn like those of textures.
- Only Blender puts terrain, buildings and objects together, so GLB files of map tiles need a new writer.

**Known problems**
- Gilneans have no option for the color of their eyes, so nothing decides on the texture.
- Quivers and books are the second model of an item for the main hand. It is not known which attachment point the game uses for them, so `load_equipment_models()` in `src/js/ui/character-model.js` skips them.
- Hands depend on whether the weapon is loaded before the pose is calculated. `setHandGrip()` in `src/js/3D/renderers/M2RendererGL.js` would have to update the pose.
- The missing animations are those which the race that a model is based on does not have.
- The extension uses the texture layers of a single square of terrain for the entire tile if alpha maps are not split.
