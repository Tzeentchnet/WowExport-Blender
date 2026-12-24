! alpha maps terrain blending shader
# KB010: Rendering Alpha Maps
Terrain in World of Warcraft is rendered using `alpha maps`. This article is going to walk through how to set these up for rendering.

WARNING: It's important to note that this is a complicated process not intended for inexperienced users. WowExport-Blender does offer simpler methods of exporting terrain, such as pre-baking, outlined in [KB007](::KB007).

BLENDER USERS: Our extension automatically sets up this shader for you if you import ADT terrain using it, see [KB012](::KB012). So does the original add-on.

### Exporting Alpha Maps

To export terrain with alpha maps, change the `Terrain Texture Quality` to `Alpha Maps`.

A terrain tile is made up of 256 chunks. By default, WowExport-Blender is going to export each chunk as *at least* 2 files - a 64x64 alpha map image and a JSON metadata file.

If you would rather have the alpha maps of all chunks in a single 1024x1024 image, with a single JSON metadata file, disable the `Split Alpha Maps` option in settings.

![split alpha maps](res/KB010_split_alpha_maps.webp)

Note: This may result in more than one image due to variable layer counts. See below.

An alpha map is a 64x64 mask which dictates how a specific layer (texture) is painted onto the terrain. These are stacked together and computed with height data to produce the final terrain.

For efficiency, WowExport-Blender combines these masks into fewer images by placing one layer in each channel of the output image.

![rgb](res/KB007_rgb.webp)

NOTE: As of Midnight, terrain can have more than 3 layers on top of the base layer. We compact this into one or more images using the `Red`, `Green`, `Blue` and `Alpha` channels of each image.

### Using Alpha Maps

To render the terrain using alpha maps, you will need to load the exported alpha map textures, the diffuse and height (_h) textures of each layer, and the JSON metadata.

With this data, you can now begin constructing the terrain via a shader.

The `layers` in the JSON metadata have these properties:

- `index`: Number of the layer. Layer 0 is the base layer, which has no alpha map.
- `chunkIndex`: Which of the 256 chunks this is for. Only included if alpha maps are not split.
- `imageIndex` and `channelIndex`: Which alpha map image and channel to use, both starting from 0.
- `file`: Path of the diffuse texture.
- `heightFile`: Path of the height texture. The height is in its *alpha* channel.
- `heightScale` and `heightOffset`: How to use the height. If these are missing, use 0 and 1.
- `scale`: Size of the texture. It repeats `8 / scale` times along each side of a chunk.

Inputs (per layer 0-7):

```
diffuse_{i}       : Color texture
height_{i}        : Height texture (alpha channel)
alpha_{i}         : Blend weight (layers 1-7 only)
height_scale_{i}  : Height multiplier
height_offset_{i} : Height bias
```

Alpha Map Structure (for chunk 0 of tile 30, 25):

```
Alpha Map 0: tex_30_25_0.png
├── Red   → alpha_1
├── Green → alpha_2
├── Blue  → alpha_3
└── Alpha → alpha_4

Alpha Map 1: tex_30_25_0_1.png (if more than 5 layers)
├── Red   → alpha_5
├── Green → alpha_6
├── Blue  → alpha_7
└── Alpha → (unused)
```

NOTE: Channels without a layer are black, except for alpha, which is then 255. Only use the alpha channel if there is a layer with a `channelIndex` of 3 for that image.

1. Base Layer Weight Calculation:

```
alpha_sum = alpha_1 + alpha_2 + alpha_3 + alpha_4 + alpha_5 + alpha_6 + alpha_7
alpha_sum_clamped = clamp(alpha_sum, 0.0, 1.0)
base_weight = 1.0 - alpha_sum_clamped
```

2. Per-Layer Height Modulation:

```
FOR each layer i (0-7):
	height_modulated = height_{i} * height_scale_{i} + height_offset_{i}

	IF i == 0:
		layer_weight = base_weight
	ELSE:
		layer_weight = alpha_{i}

	layer_pct = layer_weight * height_modulated
```

3. Competitive Suppression:

```
max_pct = MAX(layer_pct[0], layer_pct[1], ..., layer_pct[7])

FOR each layer i:
	diff = max_pct - layer_pct[i]
	diff_clamped = clamp(diff, 0.0, 1.0)
	suppression_factor = 1.0 - diff_clamped
	suppressed_pct[i] = layer_pct[i] * suppression_factor
```

4. Normalization:

```
total_suppressed = SUM(suppressed_pct[0] + ... + suppressed_pct[7])

FOR each layer i:
	normalized_pct[i] = suppressed_pct[i] / total_suppressed
```

5. Final Color Blending:

```
final_color = (0,0,0)

FOR each layer i:
	weighted_color = diffuse_{i} * normalized_pct[i]
	final_color += weighted_color
```

6. Vertex Colors (optional):

The game darkens and tints terrain using the `vertexColors` in the JSON metadata. There is one for each of the 145 vertices of a chunk, in the same order as the vertices in the `.obj` file. Each is a signed 32-bit integer, made up of these bytes from highest to lowest: blue, green, red, alpha. A value of 127 means that the color does not change.

```
final_color = final_color * vertex_color * 2
```
