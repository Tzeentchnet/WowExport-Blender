# Building Blender scenes without glTF: findings

December 26, 2026, after version 0.3.2. This is a prototype, nothing in the app uses it.

**Question:** should `.blend` exports of models stop using glTF on the way to Blender, as it has no place for surfaces which glow and fade?

**Answer:** yes, it is worth it. The result is identical, characters export in 40 to 55% less time, and it does not need a second version of the material code. But it only solves one of the three problems with glows and fades. The other two are not caused by glTF.

This is not the same as [writing .blend files without Blender](../direct-blend/README.md), which was investigated before. Blender still creates the file here. It only gets a description of the model that is made for it.

## Glows and fades

Checked with 55,443 random models. Shares are of the models in each folder.

| Problem | Items | Creatures | World | Spells | Skies | Cause |
|---|---|---|---|---|---|---|
| Animations in which only surfaces change are not valid glTF | 0.8% | 1.1% | 3.3% | 12.6% | 13.7% | **glTF**, as an animation has to move something |
| Textures always move like in the first animation that has any movement | 0.0% | 0.7% | 0.9% | 7.9% | 0.0% | The extension, which has the data for all of them |
| Fades during `Stand` are missing for what is worn, or placed in buildings and maps | 1.2% | 1.7% | 2.9% | 44.2% | 44.6% | The exporters, which only send how it looks at rest |

- The first problem does not affect `.blend` files as such. The extension reads these animations, but the same code writes `.glb` files, where they are not allowed.
- The last row are models with such fades, whether or not they are ever worn or placed. Spells and skies hardly are.
- Everything else about glows and fades arrives complete, as `extras` can have any data.

## The prototype

`scene-writer.js` takes what the exporter has collected for the glTF writer. It sends bones, keyframes and vertices as plain arrays, along with a small amount of JSON. `scene_builder.py` creates the model from it, with the materials, meshes and surface animations of the extension.

404 models were exported both ways and compared with `compare.py`: a random selection, some with each of the problems above, and the four below. **All of them are identical**, including 4,575 actions with 2.2 million curves, materials with their drivers, weights and normals.

Median of three exports in seconds, on a Ryzen 7 9800X3D with Blender 5.3, without starting Blender:

| glTF > direct | Murloc | Arthas | Blood elf | Human (HD) |
|---|---|---|---|---|
| Animations | 53 | 45 | 339 | 424 |
| **Total** | **0.18 > 0.12** | **0.25 > 0.16** | **1.19 > 0.53** | **6.69 > 3.98** |
| Write | 0.03 > 0.00 | 0.03 > 0.00 | 0.21 > 0.01 | 1.11 > 0.07 |
| Sent to Blender | 3 > 1 MB | 4 > 3 MB | 24 > 3 MB | 117 > 51 MB |
| Read | 0.01 > 0.00 | 0.01 > 0.00 | 0.18 > 0.00 | 0.63 > 0.00 |
| Create actions | 0.07 > 0.04 | 0.10 > 0.06 | 0.55 > 0.30 | 3.56 > 2.40 |

- The earlier investigation found that glTF is about 6% of an export. This is only true for small models, where starting Blender takes longest. For characters it is a quarter to a third of the time above: every track of every bone and animation needs four entries in the JSON, and tracks which loop on their own are repeated for each animation.
- Actions are faster because all keyframes are converted at once. This part would also be possible with glTF.

**What is missing:** equipment, so characters and NPCs with armor, skins of `Batch Blends`, attachment points, particles, cameras, and the pose of models without animations. Buildings and maps do not use glTF, so nothing changes for them.

## Recommendation

1. **Send scenes directly for `.blend` files of models.** To have everything only once, the extension should turn glTF files into the same description, and build both with the same code. Files exported by earlier versions still have to import.
2. **Fix the other two problems on their own**, in the extension and the exporters. This also helps glTF files, buildings and maps.
3. **Make the remaining glTF files valid.** Once `.blend` files do not depend on them, animations in which only surfaces change can move out of the list of animations. There are two ways, neither of which is tested:
   - Into `extras`, for the extension only. Simple, but older versions of it would not find them.
   - As animated materials with the extension `KHR_animation_pointer`. Blender's own importer supports it, so the fades would also show without our extension. Not all programs know it.

## Trying it

```
TEST_GAME_PATH=<game> node run.js <output directory> <rounds> creature/murloc2/murloc2.m2
blender --background --factory-startup --python-exit-code 1 --python compare.py -- <output directory>
```

With more than one round, `run.js` also lists the times of both.
