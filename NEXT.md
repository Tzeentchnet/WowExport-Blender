# Planned for the Next Version

This is what comes after 0.3.4. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md).

## Characters for AI assistants

AI assistants can already export NPCs, but nobody can choose what those look like. In the next version, they can create characters for you, such as with:

- "Export a male dwarf who carries Thunderfury."
- "Export five random goblins as .blend files, all of them different."
- "Export my saved character as GLB, with only Run and Stand."

| | |
|---|---|
| **Race, sex and appearance** | Choose as much as you want. Everything you leave out is random. |
| **Equipment** | Any item of the game, which assistants can find by its name. |
| **Random characters** | You get a number with each of them, which creates the same one again. The result also lists everything that was chosen, as updates of the game can add new choices. |
| **Saved characters** | Those in `My Characters` can be exported by name. |
| **Everything else** | Units, front, simple materials and chosen animations work like they do for creatures. |

**Not decided yet:**

- What random equipment is. `Random Equipment` in the app picks single items, which often look odd together. Complete sets of armor would look better.
- What happens if several saved characters have the same name.
- Whether assistants can also look at a picture of a character before exporting it, as they can with creatures.

## Later

These are planned too, but not necessarily for the next version:

- **More folders to export to.** AI assistants can only export to your export directory. They could also use others, such as the folder of your game, but only those that you add in the settings.
- **Map tiles as GLB files.** Terrain, buildings and objects in one file for any 3D software, without needing Blender. Objects which appear several times would share their mesh.

## Known problems

These were found while working on 0.3.4, and are not fixed yet:

- Hands of NPCs in the `Creatures` tab are sometimes open instead of closed around their weapon.
- A few animations of female Nightborne and some guards are missing in exports, such as `CustomSpell06` and `BarServerStand`.
- Map tiles exported as OBJ files with `Split Alpha Maps` disabled have the wrong ground textures in the Blender extension. Leave it enabled to avoid this.
- glTF files with `Simple Materials` have textures next to them which they do not use.

## Notes for developers

**Characters**
- `create_npc_exporter()` in `src/js/ui/creature-model.js` already puts together a race, its customization and equipment without the interface. It has to be split, so that these can come from somewhere else than an NPC.
- These are only in `src/js/modules/tab_characters.js` so far: parts with their own model such as the horns of demon hunters, choices that change the model, versions of items, and guild tabards.
- Saved characters are `.json` files with everything that is needed. Random equipment is in `src/js/wow/random-equipment.js`, and has no seed yet.

**Later**
- `get_directory()` in `src/js/api/export-session.js` is the only place that decides where assistants can export to. It only compares paths as text, so links have to be resolved first. `get_status` should list the folders.
- Only Blender puts terrain, buildings and objects together, so GLB files of map tiles need a new writer.

**Known problems**
- Hands depend on whether the weapon is loaded before the pose is calculated. `setHandGrip()` in `src/js/3D/renderers/M2RendererGL.js` would have to update the pose.
- The missing animations are those which the race that a model is based on does not have.
- The extension uses the texture layers of a single square of terrain for the entire tile if alpha maps are not split.
