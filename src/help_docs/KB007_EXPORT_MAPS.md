! export maps terrain world tiles glb gltf minimap foliage grass liquids water adt north direction position coordinates origin units metres yards
# KB007: Exporting Maps
To export a map (or sections of a map) from WowExport-Blender, navigate to the `Maps` tab and find a map of your choosing.

Once selected, you should see an overview of all the tiles available on the map.

![map tab](res/KB007_map_tab.webp)

At the top of the viewer, you can see the controls for navigating and selecting tiles. Start by selecting one or more tiles of your choice:

- Hold `Shift` and click on a tile, or drag over several tiles.
- Press `B` to select tiles by drawing a box.
- Press `Ctrl + A` (`Cmd + A` on macOS) to select all tiles, or `D` to clear the selection.

To look at the map before exporting it, click `Open in Map Viewer (3D)`. See [KB019](::KB019).

![export](res/KB007_export.webp)

On the right-hand side, you'll see numerous options to fine-tune your export.

- **Export WMO**: World Model Objects are larger objects such as buildings or cities, these often contain smaller objects.
- **Export WMO Sets**: World Model Objects have sets of pre-defined objects inside of them. This would be the props inside a building.
- **Export M2**: Map tiles can also have their own individual doodads, such as bushes, fences and other decoration.
- **Export Foliage**: Foliage is the grass and other scattered ground objects. GLB files do not have it.
- **Export Liquids**: Liquids such as lakes, rivers, oceans, slime, lava, etc.
- **Export G-Objects**: Game objects are interactable objects such as signposts.
- **Include Holes**: Map tiles have holes punched into the terrain which allow players to go underneath, this is used for caves and other passages.

The button at the bottom sets what is exported:

- **Export OBJ**: Terrain and models for any 3D software, explained below.
- **Export Blend**: A `.blend` file for each tile with everything in it, see [KB013](::KB013). Objects at the edge of several selected tiles are only in one of the files.
- **Export GLB**: Also a single file for each tile, but for any 3D software, explained below.
- **Export PNG**: One image of the selected tiles, seen from above.
- **Export Minimap Tiles**: The minimap images of the selected tiles.
- **Export Raw**: The original files of the game.
- **Export Heightmaps**: Terrain height as images, see [KB006](::KB006).

Once exported as OBJ, you will have an `.obj` file which contains the geometry of your terrain and a corresponding `.mtl` which maps the textures onto it. You can import this into the 3D software of your choice.

![terrain](res/KB007_terrain.webp)

## World Models
You may have noticed in the above that we exported the world models (WMO/M2) but they didn't import. These models are exported as individual models, and then mapped onto the terrain via a `ModelPlacementInformation.csv` file. Its `SourceFile` and `FileDataID` columns are the file of the game that each model is from.

If you're using Blender, you can use our extension to import the terrain `.obj` and it will automatically use this `.csv` file to load in all of the models as well. See [KB012](::KB012).

![map models](res/KB007_map_models.webp)

If models are missing in Blender, see [KB008](::KB008).

## Liquids
When exporting liquids, you will find a `liquid_x_y.json` file alongside your terrain files. This defines the liquid planes within the tile.

For Blender users, our extension and the original add-on will automatically import these for you. The extension also imports the liquids inside buildings and dungeons.

![liquids](res/KB007_liquids.webp)

## GLB Files
A `.glb` file has the terrain, buildings, objects and liquids of a tile, along with their textures. Most 3D software and game engines can open it, and you need neither Blender nor the extension.

- Objects which appear several times share their model, so a forest does not need more space than its different trees.
- Everything is in groups: `Terrain`, `Buildings`, `Doodads`, `Game Objects` and `Liquids`. The furniture of a building belongs to it, and moves along with it.
- Materials are always simple, as with `Simple Materials` in the settings. See [KB012](::KB012) for what this leaves out.
- `Alpha Maps` only work in Blender, so the terrain has `Medium (4k)` instead. Choose another texture quality if you need more or less detail.
- Liquids are flat surfaces with a color, without waves.
- Foliage, collision and animations are not included.

If you use Blender, `.blend` files look better.

## Foliage
Grass and other small plants are too numerous to export one by one. Instead, their models are exported to a `foliage` folder, along with a `foliage_x_y.json` file which describes where they grow.

The Blender extension uses this to scatter the plants over the terrain. This does not work yet for terrain with more than four texture layers, which is new in Midnight.

## Direction and Position
Everything on a map tile is where it is in the world, so tiles fit together. This is often far away from the center of your scene. To see it in Blender, select it and press `Numpad .` in the 3D viewport.

`Units of Exports` and `Front of Exports` in the settings also apply to map tiles exported as `.blend` or GLB. The front decides which way the map is turned, and how to get from a position in the game to one in Blender:

- `+X`: North is at -Y. X in Blender is the Y of the game, and Y is its X with the opposite sign. This is the default, and what all other files of maps have.
- `+Y`: North is at +X. X and Y are the same as in the game.
- `-Y`: North is at -X. X and Y are those of the game with the opposite sign.

The height is always Z. If you chose metres, also multiply positions by 0.9144. Models exported with the same settings have the right size and direction for the map.

AI assistants can also move the origin of the file to a place on the map, or only export what is around it, see [KB018](::KB018).

## Terrain Texture Quality
WowExport-Blender offers a number of different quality options for terrain exporting.

### Terrain Baking
`Low (1k)`, `Medium (4k)`, `High (8k)` and `Ultra (16k)` use a pre-baking method where the terrain textures are blended together to produce a finalized PNG for your terrain tile.

Use one of these if you enabled `Simple Materials` in the settings, as the ground can then have only one texture. See [KB012](::KB012).

For the `Low` and `Medium` options, these are produced as a single texture file. For the `High` and `Ultra` settings, this produces multiple texture files which are mapped together via the UV map in the `.obj` file. To get a single file instead, disable `Split Large Terrain Maps` in the settings.

In contrast to the appealing quality names, such as `Ultra`, terrain baking has two major flaws. First, the quality will never match the in-game quality, and secondly the file sizes are considerably large.

Despite this, terrain baking is a suitable option for quickly getting decent terrain exported with textures in a simple fashion.

### Minimaps
In-game minimaps are per-tile textures rendered from a birds eye view in-game.

![baked vs minimap](res/KB007_baked_vs_minimap.webp)

Despite being small, these contain a lot of detail and are perfect for an optimized far-shot. As such, we offer the option to export terrain using this as a texture.

![minimap terrain](res/KB007_minimap.webp)

### ADT LoD
`ADT LoD (1k)` uses the low detail textures that the game shows for terrain in the distance.

### Alpha Maps
To render terrain efficiently and at full-resolution, you need to use `alpha maps`. These are small texture masks that define how the different textures layer ontop of each other.

![alpha layers](res/KB007_alpha_layers.webp)

While these are the best option for 1:1 quality and efficiency, they will require some assembly in the 3D software of your choice as they're not natively supported. For a technical breakdown of how to do this, see [KB010](::KB010).

For those using Blender, our extension will automatically set up alpha maps for you, allowing you to get 1:1 in-game quality terrain in a single click. So does the original add-on.

![done](res/KB007_final.webp)