# Planned for the Next Version

This is what comes after 0.3.6. There is no date yet, and plans can change. What each version already has is in the [changelog](CHANGELOG.md).

## Music and sounds

AI assistants can already find and export them, and know how loud they are, but can't listen to them. This would help them to choose:

- **Pictures of sounds.** Assistants could look at up to 16 sounds at once, with their volume and pitch over time, to tell a short knock from a long rumble.

## Maps

- **Map tiles as GLB files.** Terrain, buildings and objects in one file for any 3D software, without needing Blender. Objects which appear several times would share their mesh.

## Known problems

All of those which were here are fixed. The fixes will be in the next version as well.

## Notes for developers

**Plans**
- `describe_loudness()` in `src/js/api/sounds.js` decodes sounds with Web Audio, which only works in the app itself. Pictures could use the same samples, and be drawn like those of textures.
- Only Blender puts terrain, buildings and objects together, so GLB files of map tiles need a new writer.
