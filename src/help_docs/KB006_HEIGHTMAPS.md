! heightmaps terrain unreal unity engine
# KB006: Exporting Terrain Heightmaps
Normally, terrain is exported from World of Warcraft as a piece of geometry. For some 3D software, such as game engines, having a heightmap texture is preferred.

A heightmap is a 2D image where the brightness represents the depth. Black is at the lowest point, and white is at the highest.

![heightmap](res/KB006_heightmap.webp)

To export a heightmap, select one or more tiles in the map viewer and set the export mode to `Export Heightmaps`.

You can control both the `resolution` and the `bit-depth` of exported heightmaps from the sidebar.

![heightmap controls](res/KB006_controls.webp)

The terrain of a map tile is a grid of 128x128 squares, with an extra point in the middle of each. Anything in between is interpolated, so resolutions above 256x256 do not add detail. They exist for compatibility with other software/engines. If yours needs a specific size, choose `Custom`.

Choose the bit-depth that is supported by your target software:

- 8-bit: grayscale, 1 byte/pixel, 0-255 range
- 16-bit: grayscale, 2 bytes/pixel, 0-65535 range
- 32-bit: RGBA, 4 bytes/pixel, a float32 from 0 to 1 stored in the four channels

Exporting at a bit-depth (especially 32-bit) that is not supported by your software will result in unexpected results.

![export heightmaps](res/KB006_heightmap_export.webp)

## Global Height Space
Exporting an individual tile, the highest and lowest point will be relative to just that tile. The next tile you export will have a different high and low point. This is `local height space`.

Bringing multiple tiles together in `local height space` results in terrain that does not connect properly.

![local height space](res/KB006_local_height_space.webp)

To ensure that the tiles are exported with `global height space` or at least `relative height space`, ensure that you select all the tiles you want and generate their heightmaps together.

Before exporting, WowExport-Blender will iterate over all of the tiles and calculate the absolute highest and lowest points, and scale the heightmaps relative to this, resulting in seamless terrain.

To give the terrain its original height in your software, you need this range. It is written to the runtime log as `global height range`, in yards. See [KB001](::KB001) for how to open the log.

![relative height space](res/KB006_relative_height_space.webp)