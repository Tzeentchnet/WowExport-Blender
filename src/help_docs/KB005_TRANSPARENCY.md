! textures alpha transparency
# KB005: Texture Transparency
When importing models into 3D software, you may experience a lack of transparency as shown in the example of a tree below.

![tree](res/KB005_tree.webp)

To resolve this, you need to ensure your 3D software is using the alpha channel from the texture.

In Blender, connect the `Alpha` socket from the `Image Texture` node to the `Alpha` socket of the `Principled BSDF` node.

![shader](res/KB005_shader.webp)

Note: A lot of models in World of Warcraft carry non-transparency data in the alpha channel. For this reason, you should set your `Alpha Mode` to `Channel Packed` on your textures.

![channel packed](res/KB004_channel_packed.webp)

If you import glTF files, transparency is already part of the materials. Glowing surfaces are exported as transparent, as glTF has no equivalent.

Tip: The Blender extension handles all of this for you automatically, see [KB012](::KB012). So does the original add-on.