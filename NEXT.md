# Planned for the Next Version

This is what comes after 0.3.4. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md).

## Characters for AI assistants

**This is finished, and will be in the next version.**

AI assistants can already export NPCs, but nobody can choose what those look like. In the next version, they can create characters for you, such as with:

- "Export a male dwarf who carries Thunderfury."
- "Export five random goblins as .blend files, all of them different."
- "Export my saved character as GLB, with only Run and Stand."

| | |
|---|---|
| **Race, sex and appearance** | Choose as much as you want. Everything you leave out is random. |
| **Equipment** | Any item or set of armor of the game, which assistants can find by its name. What you leave out is a random set of armor with fitting weapons. |
| **Random characters** | You get a number with each of them, which creates the same one again. The result also lists everything that was chosen, as updates of the game can add new choices. |
| **Saved characters** | Those in `My Characters` can be exported by name. If several have the same one, your assistant asks which you mean. |
| **Pictures** | Your assistant can look at up to 16 characters at once, and choose between them before exporting any. |
| **Everything else** | Units, front, simple materials and chosen animations work like they do for creatures. |

## Music and sounds for AI assistants

**This is finished, and will be in the next version.**

You can already listen to all sounds in the `Audio` tab, but have to know the names of their files. In the next version, AI assistants find them by where the game uses them, and export them for you, such as with:

- "Export the music of Grizzly Hills."
- "Export every sound that Ragnaros makes."
- "Find some wind for the background of my scene."
- "Export this gryphon, along with the sounds of its animations."

| | |
|---|---|
| **Places** | The music of a zone, town or building by day and by night, what plays when you enter it, and its background sounds. |
| **Creatures** | Sounds for attacks, wounds, death and footsteps, and what NPCs say when you talk to them. This includes mounts and pets. |
| **Objects** | What doors, chests and similar objects sound like when they open or close. |
| **Animations** | Which sound belongs to which event of an animation, for use in game engines. |
| **Everything else** | All of the more than 270,000 sound files, by words in their name. |
| **Files** | The original OGG and MP3 files of the game, without any loss of quality. |
| **Your own folders** | Choose a folder and name for each sound, such as `gryphon/wing_flap`. Game engines often want all variants of a sound in one folder. |
| **Vehicles** | The data of the game does not say which engine some vehicles have, such as goblin trikes. Your assistant gets sounds with a similar name instead. |
| **Better search** | Whole words come first, so that "trike" does not begin with lightning strikes. Speech, which is more than half of all files, comes last or can be left out. |
| **How the game plays them** | How loud and how high a sound is, how much its pitch varies at random, how far away you can hear it, and whether it repeats. |

Assistants can't listen to sounds. They choose by the name, the length and what the game uses a sound for, so you may want to listen before you decide.

## Smaller changes

**These are finished, and will be in the next version.**

- **Furniture only once.** A few buildings have the same furniture in two of their sets, such as the inn of Gadgetzan. Exports had each piece twice in the same place, which flickered.
- **Animations with their last frame.** Many animations in .blend files ended just before a whole frame, such as at 69.99 instead of 70. When you exported them from Blender as glTF, it left out the last frame.
- **More folders to export to.** AI assistants can export directly to other folders, such as the one of your game, but only to those that you add in the settings. Until now, they could only use your export directory.
- **A list of see-through surfaces.** With `Simple Materials`, AI assistants are told which materials are still see-through or cut out, as game engines often need to treat them differently.

## Later

These are planned too, but not necessarily for the next version:

- **Music of a place by its position.** Until now, only places with a name can be looked up. Assistants could then find what plays anywhere on a map, such as in the part that they export.
- **Loudness and silence of sounds.** How loud each file is on average and at most, and how much silence it has at both ends, for choosing between them without listening.
- **Pictures of sounds.** Assistants could look at up to 16 sounds at once, to tell a short knock from a long rumble.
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

**Later**
- `areaID` of terrain chunks says which area a position is in, and `ADTLoader.js` already reads it.
- For their loudness, sounds have to be decoded. Only the app itself can do this, with Web Audio, and it could draw the pictures like those of textures.
- Only Blender puts terrain, buildings and objects together, so GLB files of map tiles need a new writer.

**Known problems**
- Gilneans have no option for the color of their eyes, so nothing decides on the texture.
- Quivers and books are the second model of an item for the main hand. It is not known which attachment point the game uses for them, so `load_equipment_models()` in `src/js/ui/character-model.js` skips them.
- Hands depend on whether the weapon is loaded before the pose is calculated. `setHandGrip()` in `src/js/3D/renderers/M2RendererGL.js` would have to update the pose.
- The missing animations are those which the race that a model is based on does not have.
- The extension uses the texture layers of a single square of terrain for the entire tile if alpha maps are not split.
