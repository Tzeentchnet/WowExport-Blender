/*!
	WowExport-Blender (https://github.com/Tzeentchnet/WowExport-Blender)
	Copyright (c) 2026 Tzeentchnet
	License: GPL-2.0-or-later, as it follows how addons/blender/wow_export creates the same things
 */
const path = require('path');
const { BLOCK_SIZE, BlendFile, DataBlock, write_block_header } = require('./blend-file');

// Prototype: turns what M2Exporter collects for a glTF file into a .blend file. Covers meshes, weights,
// skeletons, animations, packed textures and the most common materials, see README.md for what is missing.

const SOURCE = path.join(__dirname, '..', '..', 'src', 'js', '3D');
const NO_GLOBAL_SEQUENCE = 0xFFFF;
const CHANNELS = [['translation', 'location', [0, 0, 0]], ['rotation', 'rotation_quaternion', [1, 0, 0, 0]], ['scale', 'scale', [1, 1, 1]]];

const to_z_up = values => {
	const out = new Float32Array(values.length);
	for (let i = 0; i < out.length; i += 3) {
		out[i] = values[i];
		out[i + 1] = -values[i + 2];
		out[i + 2] = values[i + 1];
	}

	return out;
};

/**
 * Writes the curves of an action. There are tens of thousands of them for a model, so unlike everything
 * else they are not blocks of their own, but written to a single buffer.
 */
class CurveWriter {
	constructor(file, seed, paths) {
		this.file = file;
		this.paths = paths.map(path => Buffer.from(path + '\0', 'utf8'));
		this.curve = seed.find('FCurve');
		this.key = seed.find('BezTriple');
		this.ofs = Object.fromEntries(['next', 'prev', 'grp', 'bezt', 'totvert', 'array_index', 'rna_path'].map(name => [name, file.field(this.curve.struct, name).offset]));
		this.vec = file.field(this.key.struct, 'vec').offset;
		this.ipo = file.field(this.key.struct, 'ipo').offset;
	}

	begin(curve_count, key_count) {
		const longest = this.paths.reduce((length, path) => Math.max(length, path.length), 0);
		this.data = Buffer.allocUnsafe(curve_count * (3 * BLOCK_SIZE + this.curve.data.length + longest) + key_count * this.key.data.length);
		this.addresses = Array.from({ length: curve_count }, () => this.file.allocate());
		this.count = 0;
		this.pos = 0;
	}

	_begin_block(struct, address, count, size) {
		this.pos = write_block_header(this.data, this.pos, 'DATA', struct.index, address, count, size);
		return this.pos;
	}

	add({ frames, values, is_linear }, path_index, axis, group) {
		const { data, ofs, key, curve } = this;
		const path = this.paths[path_index];
		const keys_address = this.file.allocate();
		const path_address = this.file.allocate();

		const start = this._begin_block(curve.struct, this.addresses[this.count], 1, curve.data.length);
		this.pos += curve.data.copy(data, start);
		for (const [offset, address] of [[ofs.next, this.addresses[this.count + 1] ?? 0], [ofs.prev, this.addresses[this.count - 1] ?? 0], [ofs.grp, group], [ofs.bezt, keys_address], [ofs.rna_path, path_address]]) {
			data.writeUInt32LE(address, start + offset);
			data.writeUInt32LE(0, start + offset + 4);
		}
		data.writeInt32LE(frames.length, start + ofs.totvert);
		data.writeInt32LE(axis, start + ofs.array_index);

		this._begin_block(key.struct, keys_address, frames.length, frames.length * key.data.length);
		for (let i = 0; i < frames.length; i++) {
			const frame = frames[i];
			const value = values[i][axis];
			key.data.copy(data, this.pos);

			// handles are a third of the way to the next key, they are only used after changing the interpolation.
			let vec = this.pos + this.vec;
			for (const x of [frame - (i > 0 ? (frame - frames[i - 1]) / 3 : 1), frame, frame + (i < frames.length - 1 ? (frames[i + 1] - frame) / 3 : 1)]) {
				data.writeFloatLE(x, vec);
				data.writeFloatLE(value, vec + 4);
				data.writeFloatLE(0, vec + 8);
				vec += 12;
			}
			data[this.pos + this.ipo] = is_linear ? 1 : 0;
			this.pos += key.data.length;
		}

		this._begin_block(this.file.raw_struct, path_address, 1, path.length);
		this.pos += path.copy(data, this.pos);
		this.count++;
	}

	/** @returns {object} takes the place of the blocks which it contains */
	end() {
		return { serialized: this.data.subarray(0, this.pos), struct: this.file.raw_struct };
	}
}

/** Maps up to three integers to consecutive numbers, without creating a key for each. */
class IndexMap {
	constructor(capacity) {
		this.mask = (1 << Math.ceil(Math.log2(Math.max(capacity, 8) * 2))) - 1;
		this.slots = new Int32Array(this.mask + 1).fill(-1);
		this.keys = new Int32Array(capacity * 3);
		this.size = 0;
	}

	/** @returns {number} index of the key, which is new if this is the previous size */
	add(a, b, c = 0) {
		let slot = (Math.imul(a, 73856093) ^ Math.imul(b, 19349663) ^ Math.imul(c, 83492791)) & this.mask;
		for (; ; slot = (slot + 1) & this.mask) {
			const index = this.slots[slot];
			if (index === -1) {
				this.keys.set([a, b, c], this.size * 3);
				return this.slots[slot] = this.size++;
			}

			if (this.keys[index * 3] === a && this.keys[index * 3 + 1] === b && this.keys[index * 3 + 2] === c)
				return index;
		}
	}
}

class ModelBuilder {
	/**
	 * @param {Buffer} seed
	 * @param {object} model - The GLTFWriter which the exporter has filled.
	 * @param {boolean} with_animations
	 */
	constructor(seed, model, with_animations) {
		this.file = new BlendFile(seed);
		this.model = model;
		this.fps = 30;
		this.with_animations = with_animations;
		this.warnings = new Set();
		this.names = new Set();

		this.seeds = Object.fromEntries(Object.entries({
			mesh: 'MESeedMesh', object: 'OBSeedObject', rig: 'OBSeedRig', armature: 'ARSeedArmature',
			image: 'IMSeedImage.dds', material: 'MASeedMaterial', action: 'ACSeedAction', collection: 'GRSeedCollection'
		}).map(([key, name]) => [key, this.file.find(name)]));

		// what is copied is not part of the file itself, except for the collection.
		const seeds = new Set(Object.values(this.seeds));
		this.file.datablocks = this.file.datablocks.filter(entry => !seeds.has(entry) || entry === this.seeds.collection);
	}

	add(blocks) {
		const datablock = new DataBlock(blocks);
		this.file.datablocks.push(datablock);
		return datablock;
	}

	/** Name a data-block, which has to be the only one of its type with this name. */
	set_name(block, type, name) {
		let unique = type + name;
		for (let i = 1; this.names.has(unique); i++)
			unique = type + name + '.' + String(i).padStart(3, '0');

		this.names.add(unique);
		this.file.set(block, { 'id.name': unique });
	}

	build() {
		const { file, model } = this;
		this.set_name(this.seeds.collection.root, 'GR', model.name);

		const images = this.create_images();
		const materials = new Map();
		const parts = model.meshes.map(({ matName, renderState, triangles }) => {
			const key = JSON.stringify([matName, renderState]);
			if (!materials.has(key))
				materials.set(key, this.create_material(matName, renderState, images));

			return { material: materials.get(key), triangles };
		});

		const objects = [];
		if (model.bones.length > 0) {
			this.create_rig();
			objects.push(this.rig);
		}

		objects.push(this.create_mesh(parts));
		this.place(objects);

		if (this.rig && this.with_animations)
			this.create_actions();

		return file.to_buffer();
	}

	/** Put objects in the collection, and in the view layer which lists them again. */
	place(objects) {
		const { file } = this;
		const { root } = this.seeds.collection;
		const entries = objects.map(object => file.set(file.create('CollectionObject'), { ob: object.root }));
		file.link(root, 'gobject', entries);
		this.seeds.collection.blocks = [root, ...entries];

		const scene = file.datablocks.find(entry => entry.root.struct.name === 'Scene');
		const layer = scene.find('ViewLayer');
		const template = scene.find('Base');
		const bases = objects.map(object => file.set(file.copy([template])[0], { object: object.root }));
		file.link(layer, 'object_bases', bases);
		file.set(layer, { basact: bases[0] });
		scene.blocks = scene.blocks.filter(block => block.struct.name !== 'Base').concat(bases);
	}

	// -- images and materials -------------------------------------------------

	create_images() {
		const { file, model } = this;
		return [...model.textures].map(([id, { matName }]) => {
			const data = model.texture_buffers.get(id)?.raw;
			if (data === undefined)
				return null;

			const is_dds = data.toString('latin1', 0, 4) === 'DDS ';
			const name = path.basename(matName, path.extname(matName)).replace(/^mat_/, '') + (is_dds ? '.dds' : '.png');
			const image = this.add(file.copy(this.seeds.image.blocks));

			const packed = image.find('PackedFile');
			const old = image.blocks.findIndex(block => block.address === file.get_pointer(packed, 'data'));
			image.blocks[old] = file.raw(data);
			file.set(packed, { size: data.length, data: image.blocks[old] });
			file.set(image.root, { name: '//textures/' + name });
			this.set_name(image.root, 'IM', name);
			return image;
		});
	}

	create_material(mat_name, state, images) {
		const { file } = this;
		const name = mat_name ? path.basename(mat_name, path.extname(mat_name)).replace(/^mat_/, '') : 'Untextured';
		const seed = this.seeds.material;

		const tree_seed = seed.find('bNodeTree');
		const [root, tree] = file.copy([seed.root, tree_seed]);
		const material = this.add([root, tree]);
		this.set_name(root, 'MA', name);

		const nodes = [];
		const links = [];
		const add_node = (idname, column) => {
			const template = seed.blocks.find(block => block.struct.name === 'bNode' && file.get_string(block, 'idname') === idname);
			const blocks = file.copy(file.collect(seed, template, ['bNode', 'bNodeLink', 'bNodeTree', 'Material']));
			const node = blocks[0];
			const by_address = new Map(blocks.map(block => [block.address, block]));
			const get_sockets = field => {
				const sockets = {};
				for (let socket = by_address.get(file.get_pointer(node, field)); socket; socket = by_address.get(file.get_pointer(socket, 'next')))
					sockets[file.get_string(socket, 'name')] ??= socket;

				return sockets;
			};

			file.set(node, { identifier: nodes.length + 1, name: file.get_string(node, 'name') + (nodes.length ? '.' + String(nodes.length).padStart(3, '0') : ''), location: [-column * 260, 0] });
			nodes.push(node);
			material.blocks.push(...blocks);
			return { node, inputs: get_sockets('inputs'), outputs: get_sockets('outputs') };
		};

		const connect = (from, output, to, input) => {
			const [link] = file.copy([seed.find('bNodeLink')]);
			file.set(link, { fromnode: from.node, fromsock: from.outputs[output], tonode: to.node, tosock: to.inputs[input] });
			links.push(link);
			material.blocks.push(link);
		};

		// what is common: a single texture which is either opaque, cut out or transparent.
		const [image] = (state?.images ?? []).map(index => images[index]);
		const { blend = 0, flags = 0 } = state ?? {};
		if (blend > 2 || (flags & 0x1) !== 0 || state?.textureCount > 1 || state?.layers || state?.tint !== undefined || state?.opacity?.length)
			this.warnings.add('material is simplified: ' + name);

		const surface = add_node('ShaderNodeBsdfPrincipled', 1);
		if (image) {
			const texture = add_node('ShaderNodeTexImage', 2);
			file.set(texture.node, { id: image.root });
			connect(add_node('ShaderNodeUVMap', 3), 'UV', texture, 'Vector');
			connect(texture, 'Color', surface, 'Base Color');
			if (blend > 0)
				connect(texture, 'Alpha', surface, 'Alpha');
		}

		connect(surface, 'BSDF', add_node('ShaderNodeOutputMaterial', 0), 'Surface');
		file.link(tree, 'nodes', nodes);
		file.link(tree, 'links', links);
		return material;
	}

	// -- mesh -----------------------------------------------------------------

	create_mesh(parts) {
		const { file, model } = this;
		const { triangles, slots, materials } = this.join(parts);

		// a vertex which is not used by any triangle is left out.
		const vertex_of = new Int32Array(model.vertices.length / 3).fill(-1);
		for (const index of triangles)
			vertex_of[index] = 0;

		let count = 0;
		for (let i = 0; i < vertex_of.length; i++)
			if (vertex_of[i] === 0)
				vertex_of[i] = count++;

		const used = new Uint32Array(count);
		vertex_of.forEach((vertex, i) => { if (vertex >= 0) used[vertex] = i; });
		const pick = (values, width) => {
			const out = new Float32Array(count * width);
			for (let i = 0; i < count; i++)
				for (let axis = 0; axis < width; axis++)
					out[i * width + axis] = values[used[i] * width + axis];

			return out;
		};

		const corners = triangles.map(index => vertex_of[index]);
		const edges = new IndexMap(corners.length);
		const corner_edges = new Int32Array(corners.length);
		for (let i = 0; i < corners.length; i++) {
			const a = corners[i];
			const b = corners[i % 3 === 2 ? i - 2 : i + 1];
			corner_edges[i] = edges.add(Math.min(a, b), Math.max(a, b));
		}

		const edge_vertices = new Int32Array(edges.size * 2);
		for (let i = 0; i < edges.size; i++) {
			edge_vertices[i * 2] = edges.keys[i * 3];
			edge_vertices[i * 2 + 1] = edges.keys[i * 3 + 1];
		}

		const attributes = {
			position: to_z_up(pick(model.vertices, 3)),
			'.corner_vert': corners,
			'.corner_edge': corner_edges,
			'.edge_verts': edge_vertices,
			custom_normal: to_z_up(pick(model.normals, 3)),
			material_index: slots
		};

		for (const [index, name] of ['UVMap', 'UV2Map'].entries()) {
			const values = model.uvs[index];
			if (!values)
				continue;

			const uv = attributes[name] = new Float32Array(corners.length * 2);
			for (let i = 0; i < corners.length; i++) {
				uv[i * 2] = values[triangles[i] * 2];
				uv[i * 2 + 1] = 1 - values[triangles[i] * 2 + 1];
			}
		}

		const seed = this.seeds.mesh;
		const [root] = file.copy([seed.root]);
		const mesh = this.add([root]);
		const own = block => { mesh.blocks.push(block); return block; };

		// types and domains are those of the attributes with the same name in the seed.
		const templates = seed.find('Attribute');
		const names = Object.keys(attributes);
		const table = own(file.create('Attribute', names.length));
		for (let i = 0; i < templates.count; i++) {
			const start = i * templates.struct.size;
			const name_block = seed.blocks.find(block => block.address === templates.data.readUInt32LE(start));
			const index = names.indexOf(name_block.data.toString('utf8', 0, name_block.data.length - 1));
			if (index === -1)
				continue;

			templates.data.copy(table.data, index * templates.struct.size, start, start + templates.struct.size);
			const values = attributes[names[index]];
			const width = { position: 3, '.edge_verts': 2, custom_normal: 3, UVMap: 2, UV2Map: 2 }[names[index]] ?? 1;
			const array = own(file.create('AttributeArray'));
			file.set(array, { data: own(file.raw(values)), size: values.length / width });
			file.set(table, { name: own(file.raw(names[index])), data: array }, index);
		}

		const offsets = Int32Array.from({ length: slots.length + 1 }, (_, i) => i * 3);
		this.set_name(root, 'ME', model.name);
		file.set(root, {
			totvert: count, totedge: edges.size, totpoly: slots.length, totloop: corners.length,
			poly_offset_indices: own(file.raw(offsets)), mat: own(file.pointers(materials.map(material => material.root))), totcol: materials.length,
			'attribute_storage.dna_attributes': table, 'attribute_storage.dna_attributes_num': names.length,
			active_uv_map_attribute: own(file.raw('UVMap')), default_uv_map_attribute: own(file.raw('UVMap'))
		});

		const object = this.add(file.copy([this.seeds.object.root, this.seeds.object.find('ArmatureModifierData')]));
		const [object_root, modifier] = object.blocks;
		const matbits = file.raw(Buffer.alloc(materials.length));
		const overrides = file.pointers(materials.map(() => null));
		object.blocks.push(overrides, matbits);
		this.set_name(object_root, 'OB', model.name);
		file.set(object_root, { data: root, parent: this.rig?.root ?? null, mat: overrides, matbits, totcol: materials.length });

		if (this.rig) {
			file.set(modifier, { object: this.rig.root });
			this.add_weights(mesh, used, own);
		} else {
			file.link(object_root, 'modifiers', []);
			file.link(root, 'vertex_group_names', []);
			file.set(root, { 'vdata.layers': null, 'vdata.totlayer': 0, 'vdata.maxlayer': 0 });
			object.blocks.splice(1, 1);
		}

		return object;
	}

	/** Join the triangles of all geosets, without those that Blender does not allow. */
	join(parts) {
		const materials = [...new Set(parts.filter(part => part.triangles.length > 0).map(part => part.material))];
		const total = parts.reduce((sum, part) => sum + part.triangles.length, 0);
		const faces = new IndexMap(total / 3);
		const triangles = new Int32Array(total);
		const slots = new Int32Array(total / 3);

		for (const { material, triangles: list } of parts) {
			const slot = materials.indexOf(material);
			for (let i = 0; i < list.length; i += 3) {
				const a = list[i], b = list[i + 1], c = list[i + 2];
				if (a === b || b === c || a === c)
					continue;

				const low = Math.min(a, b, c), high = Math.max(a, b, c);
				const face = faces.size;
				if (faces.add(low, a + b + c - low - high, high) !== face)
					continue;

				triangles.set([a, b, c], face * 3);
				slots[face] = slot;
			}
		}

		return { triangles: triangles.subarray(0, faces.size * 3), slots: slots.slice(0, faces.size), materials };
	}

	add_weights(mesh, used, own) {
		const { file, model } = this;
		const groups = new Map();
		const vertices = own(file.create('MDeformVert', used.length));

		for (let i = 0; i < used.length; i++) {
			const weights = [];
			for (let j = used[i] * 4; j < used[i] * 4 + 4; j++) {
				const bone = model.boneIndices[j];
				if (model.boneWeights[j] === 0 || bone >= model.bones.length)
					continue;

				if (!groups.has(bone))
					groups.set(bone, groups.size);

				weights.push([groups.get(bone), model.boneWeights[j] / 255]);
			}

			if (weights.length === 0)
				continue;

			const block = own(file.create('MDeformWeight', weights.length));
			weights.forEach(([def_nr, weight], j) => {
				block.data.writeUInt32LE(def_nr, j * 8);
				block.data.writeFloatLE(weight, j * 8 + 4);
			});
			file.set(vertices, { dw: block, totweight: weights.length }, i);
		}

		const layer = own(file.copy([this.seeds.mesh.find('CustomDataLayer')])[0]);
		file.set(layer, { data: vertices });
		file.set(mesh.root, { 'vdata.layers': layer });
		file.link(mesh.root, 'vertex_group_names', [...groups.keys()].map(bone => own(file.set(file.create('bDeformGroup'), { name: this.bone_names[bone] }))));
	}

	// -- skeleton -------------------------------------------------------------

	create_rig() {
		const { file, model } = this;
		const BoneMapper = require(path.join(SOURCE, 'BoneMapper'));
		const heads = model.bones.map(bone => to_z_up(bone.pivot));
		const lengths = get_bone_lengths(heads, model.bones.map(bone => bone.parentBone));
		this.bone_names = model.bones.map((bone, i) => BoneMapper.get_bone_name(bone.boneID, i, bone.boneNameCRC));

		const armature = this.add(file.copy([this.seeds.armature.root]));
		const template = this.seeds.armature.blocks.find(block => block.struct.name === 'Bone' && file.get_string(block, 'name') === 'b');
		const bones = model.bones.map((bone, i) => {
			const parent = model.bones[bone.parentBone];
			const [x, y, z] = heads[i];
			const from = parent ? heads[bone.parentBone] : [0, 0, 0];
			// positions are relative to the end of the parent, all bones have the same rotation.
			const head = [x - from[0], y - from[1] - (parent ? lengths[bone.parentBone] : 0), z - from[2]];
			const [block] = file.copy([template]);
			return file.set(block, {
				name: this.bone_names[i], head, tail: [head[0], head[1] + lengths[i], head[2]], arm_head: [x, y, z], arm_tail: [x, y + lengths[i], z],
				arm_mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1], length: lengths[i]
			});
		});

		const children = bones.map(() => []);
		const roots = [];
		model.bones.forEach(({ parentBone }, i) => (children[parentBone] ?? roots).push(bones[i]));
		bones.forEach((bone, i) => {
			file.set(bone, { parent: bones[model.bones[i].parentBone] ?? null });
			file.link(bone, 'childbase', children[i]);
		});
		file.link(armature.root, 'bonebase', roots);
		this.set_name(armature.root, 'AR', model.name);
		armature.blocks.push(...bones);

		const seed = this.seeds.rig;
		this.rig = this.add(file.copy([seed.root, seed.find('AnimData'), seed.find('bPose')]));
		const [root, animation, pose] = this.rig.blocks;
		const channel_template = seed.blocks.find(block => block.struct.name === 'bPoseChannel' && file.get_string(block, 'name') === 'b');
		const channels = bones.map((bone, i) => {
			const [x, y, z] = heads[i];
			return file.set(file.copy([channel_template])[0], {
				name: this.bone_names[i], bone, pose_head: [x, y, z], pose_tail: [x, y + lengths[i], z],
				pose_mat: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, z, 1]
			});
		});
		channels.forEach((channel, i) => file.set(channel, { parent: channels[model.bones[i].parentBone] ?? null }));

		// Blender has these in the order of the hierarchy, and poses them wrongly in any other.
		const ordered = [];
		const visit = i => {
			ordered.push(channels[i]);
			model.bones.forEach(({ parentBone }, child) => parentBone === i && visit(child));
		};
		model.bones.forEach(({ parentBone }, i) => !(parentBone in bones) && visit(i));
		file.link(pose, 'chanbase', ordered);
		file.set(pose, { chanhash: null });
		this.set_name(root, 'OB', model.name);
		file.set(root, { data: armature.root });
		file.set(animation, { action: null, slot_handle: 0 });
		this.rig.blocks.push(...channels);
	}

	// -- animations -----------------------------------------------------------

	create_actions() {
		const { file, model, fps } = this;
		const AnimMapper = require(path.join(SOURCE, 'AnimMapper'));

		const is_moving = (bone, track) => bone[track].globalSeq === NO_GLOBAL_SEQUENCE && bone[track].timestamps.some(times => times?.length > 0);
		const animated = model.bones.flatMap((bone, index) => CHANNELS
			.filter(([track]) => bone[track].interpolation <= 1 && (is_moving(bone, track) || bone[track].timestamps[0]?.length > 0))
			.map(([track, property, rest]) => ({ bone, index, track, rest, path: `pose.bones["${this.bone_names[index]}"].${property}` })));

		const seed = this.seeds.action;
		const group_template = seed.find('bActionGroup');
		const writer = new CurveWriter(file, seed, animated.map(({ path }) => path));
		const curve_count = animated.reduce((sum, { rest }) => sum + rest.length, 0);

		let stand;
		for (const [index, animation] of model.animations.entries()) {
			if (!model.bones.some(bone => CHANNELS.some(([track]) => bone[track].interpolation <= 1 && bone[track].globalSeq === NO_GLOBAL_SEQUENCE && bone[track].timestamps[index]?.length > 0)))
				continue;

			// everything but the curves, which are listed twice: for this and for older versions.
			const action = this.add(file.copy(seed.blocks.filter(({ struct }) => !['FCurve', 'BezTriple', 'bActionGroup'].includes(struct.name))));
			const bag = action.find('ActionChannelBag');
			const groups = [];
			let last_frame = animation.duration / 1000 * fps;

			const channels = animated.map(({ bone, track, rest }) => {
				const { timestamps, values } = model._get_keyframes(bone, track, index);
				if (timestamps.length === 0)
					return { frames: [0], values: [rest], is_linear: false };

				const keys = timestamps.map((time, i) => [Math.fround(Math.fround(time / 1000) * fps), values[i]]).sort((a, b) => a[0] - b[0]);
				last_frame = Math.max(last_frame, keys.at(-1)[0]);
				return { frames: keys.map(([frame]) => frame), values: convert_channel(track, keys.map(([, value]) => value)), is_linear: bone[track].interpolation === 1 };
			});

			writer.begin(curve_count, channels.reduce((sum, { frames }, i) => sum + frames.length * animated[i].rest.length, 0));
			for (const [i, { index: bone_index, rest }] of animated.entries()) {
				if (groups.at(-1)?.bone !== bone_index) {
					const [block] = file.copy([group_template]);
					groups.push({ bone: bone_index, first: writer.count, block: file.set(block, { name: this.bone_names[bone_index], channel_bag: bag, fcurve_range_start: writer.count }) });
				}

				for (let axis = 0; axis < rest.length; axis++)
					writer.add(channels[i], i, axis, groups.at(-1).block.address);
			}

			for (const [i, { block, first }] of groups.entries()) {
				const end = groups[i + 1]?.first ?? curve_count;
				file.set(block, { fcurve_range_length: end - first, 'channels.first': writer.addresses[first], 'channels.last': writer.addresses[end - 1] });
				action.blocks.push(block);
			}

			const curve_array = file.pointers(writer.addresses);
			const group_array = file.pointers(groups.map(group => group.block));
			action.blocks.push(writer.end(), curve_array, group_array);
			file.set(bag, { fcurve_array: curve_array, fcurve_array_num: curve_count, group_array, group_array_num: groups.length });
			file.set(action.root, { 'curves.first': writer.addresses[0], 'curves.last': writer.addresses.at(-1) });
			file.link(action.root, 'groups', groups.map(group => group.block));

			const suffix = animation.variationIndex ? '_' + animation.variationIndex : '';
			this.set_name(action.root, 'AC', model.name + '_' + AnimMapper.get_anim_name(animation.id) + suffix);
			file.set(action.root, { frame_start: 0, frame_end: Math.max(last_frame, 1) });
			file.set(action.find('ActionSlot'), { name: 'OB' + model.name });
			stand ??= action;
			if (animation.id === 0 && animation.variationIndex === 0)
				stand = action;
		}

		if (stand)
			file.set(this.rig.find('AnimData'), { action: stand.root, slot_handle: stand.find('ActionSlot').data.readInt32LE(file.field(file.structs.get('ActionSlot'), 'handle').offset), slot_name: 'OB' + model.name });
	}
}

/** Give each bone the distance to its nearest child, or half the length of its parent. */
const get_bone_lengths = (heads, parents) => {
	const lengths = heads.map(() => Infinity);
	parents.forEach((parent, i) => {
		const distance = parent >= 0 ? Math.hypot(...heads[i].map((v, axis) => v - heads[parent][axis])) : 0;
		if (distance > 1e-3)
			lengths[parent] = Math.min(lengths[parent], distance);
	});

	const extent = Math.max(...[0, 1, 2].map(axis => Math.max(...heads.map(head => head[axis])) - Math.min(...heads.map(head => head[axis]))));
	const fallback = Math.max(extent * 0.03, 0.01);
	parents.forEach((parent, i) => {
		if (!isFinite(lengths[i]))
			lengths[i] = Math.min(Math.max(parent >= 0 && isFinite(lengths[parent]) ? lengths[parent] * 0.5 : fallback, 0.005), fallback);
	});

	return lengths;
};

/** Turn the axes of keyframes, and keep rotations from going the long way around. */
const convert_channel = (track, values) => {
	if (track === 'translation')
		return values.map(([x, y, z]) => [x, -z, y]);

	if (track === 'scale')
		return values.map(([x, y, z]) => [x, z, y]);

	const out = values.map(([x, y, z, w]) => [w, x, -z, y]);
	for (let i = 1; i < out.length; i++)
		if (out[i].reduce((sum, v, axis) => sum + v * out[i - 1][axis], 0) < 0)
			out[i] = out[i].map(v => -v);

	return out;
};

module.exports = { ModelBuilder };
