# Creating .blend files without Blender: findings

December 24, 2026, for version 0.3.2. This is a prototype, nothing in the app uses it.

A later investigation keeps Blender, but [builds scenes without glTF](../direct-scene/README.md). It also found that glTF takes a larger part of the time for characters than for the models below.

**Question:** can `.blend` files be created directly from the files of the game, instead of converting them to another format first?

**Answer:** yes, the prototype does so for animated models, and Blender 5.0, 5.2 and 5.3 open the result. But replacing the current export is not worth it for speed alone. The conversion is a small part of the time, most of it can be saved in simpler ways, and all of the material, skeleton and foliage code would have to exist twice.

## How it works today

Only models go through glTF. Buildings and map tiles are sent as OBJ with `.json` and `.csv` files. All of it stays in memory: a background Blender receives the files, and the code of the extension builds the scene and saves it.

## Where the time goes

A complete export with version 0.3.2, before the changes in the [recommendation](#recommendation), on a Ryzen 7 9800X3D with Blender 5.3. This is the second of two runs.

| | Murloc | Arthas | Farm | Stormwind | Map tile |
|---|---|---|---|---|---|
| **Total** | **1.15 s** | **1.27 s** | **1.00 s** | **4.07 s** | **15.99 s** |
| Find Blender | 0.26 | 0.27 | 0.35 | 0.26 | 0.26 |
| Start and close Blender | 0.60 | 0.60 | 0.58 | 0.62 | 0.97 |
| Write glTF, or OBJ and JSON | 0.05 | 0.05 | 0.00 | 0.78 | 1.77 |
| Read them in Blender | 0.02 | 0.02 | 0.00 | 0.50 | 1.02 |
| Build and save in Blender | 0.19 | 0.27 | 0.06 | 1.07 | 7.02 |

- For the first three, 70 to 90% is finding, starting and closing Blender. This happened once for each export, no matter how many models it had.
- glTF itself is about 6% of exporting a model. It is not used for buildings and maps.
- The rest of the map tile is mostly reading 4,069 files of the game and preparing them, which any approach has to do.

## The prototype

`.blend` files describe their own structures. Blender saves a small file once, with one of everything that is needed (`make_seed.py`). `blend-file.js` reads it, and copies and fills in these structures. `model-to-blend.js` does this with the data that the glTF writer is given.

Compared with the current export of the murloc and Arthas, in all three versions of Blender. For Arthas, this does not include 5 of 44 actions and the 312 curves which loop on their own, as those are missing in the prototype.

| | |
|---|---|
| Faces, vertices, UVs, weights, bones | Identical |
| Keyframes (the murloc has 11,024 curves in 53 actions) | Identical |
| Posed models, in several frames of several actions | Identical, up to rounding |
| Normals at rest | More precise, Blender rounds those of the current export by up to 0.01 |
| Normals when animated | **Wrong**, they do not follow the skeleton, see below |
| Editing, saving again, appending to another file (murloc only) | Works |

| | Murloc | Arthas |
|---|---|---|
| Current, for each further model | about 0.27 s | about 0.38 s |
| Prototype | about 0.14 s | about 0.24 s |

The prototype does less, so its times would go up.

**Normals:** the prototype stores them as plain vectors (`custom_normal`), which Blender does not turn along with the mesh. An armature moves the vertices, but the shading stays as it was at rest, up to 92 degrees off in a test. The same happens when joining objects of which one is rotated, when rotating in Edit Mode, and with most modifiers. The current export stores them relative to the faces, which Blender has to calculate. A direct writer would have to do the same calculation.

**What is missing:** normals which follow the skeleton, all materials other than a single texture, animated opacity and tint, tracks which loop on their own, events, attachment points, billboards, particles, cameras, skins, equipment, custom properties, buildings, map tiles, liquids and foliage.

## Options

| Option | Faster | Effort | Main problem |
|---|---|---|---|
| **Keep Blender, send less** | Yes, by about a quarter for Stormwind and 15% for the map tile (done, see below) | Small | Still needs Blender |
| **Keep Blender, replace glTF with a format of our own** | By 6% at most, for models | Medium | glTF exports still need the same code |
| **Write .blend files directly** | Yes, by about 1 s for each export of models | Large | Two versions of everything, see below |
| **Read the files of the game in Blender** | Not tested | Very large | About 15,000 lines of loaders to rewrite in Python |

What writing files directly would mean:

- **Two versions of the same code.** About 3,200 lines of the extension create materials, skeletons, foliage and so on. It still needs them to import files, so each change would have to be made twice, with the same result.
- **Rules which are not documented.** Two came up right away. Names have to be unique, and bones have to be in the order of the hierarchy, or models are posed wrongly without any error.
- **Mistakes crash Blender.** One wrong pointer ended all three versions, without a message.
- **Only features of the oldest version.** Files based on 5.0 open everywhere, but can't use what 5.2 added, such as texture animations without keyframes. Those would need a seed file and code for each version.
- **License.** The extension is GPL and the app is MIT, so its code can't simply be moved. This is why `model-to-blend.js` is GPL.

The one thing only this option offers is that users don't need Blender installed. Files would also open in versions older than the one on the computer that exported them.

## Recommendation

Keep Blender, and make the current export faster:

1. **Only send metadata which is used.** Done. Most of the metadata of buildings is never read (`materialInfo` and `vertexColours` of each group), and it was indented on top. The metadata of Stormwind went from 62 to 4 MB, and that of the map tile from 101 to 8 MB. Without the time to find Blender, exporting Stormwind takes about 0.6 s less.
2. **Remember where Blender is.** Done. It was searched for on each export, which takes 0.26 s.
3. **Maybe keep Blender running** for a while after an export, which saves another 0.6 s for the next one.

An earlier version of this page also recommended writing normals as an attribute. This saves 0.14 s for 490,000 vertices, but breaks the shading of anything that moves, as described above. Passing the values as tuples instead of lists has the same result as now, and saves 0.1 to 0.2 s for Stormwind in Blender 5.0, but hardly anything in 5.2 and 5.3. Most of the rest is Blender's own calculation.

Write files directly only if exporting without Blender becomes a goal. In that case, start with models, as an additional option.

## Trying it

```
blender --background --factory-startup --python-exit-code 1 --python make_seed.py -- <seed.blend>
TEST_GAME_PATH=<game> node run.js <output directory> <seed.blend> creature/murloc2/murloc2.m2
blender --background --factory-startup --python-exit-code 1 --python compare.py -- <model.blend> <model.direct.blend>
```

Create the seed with the oldest version of Blender that should open the files. `run.js` creates both files, and `compare.py` lists what is different. Materials are, for most models.
