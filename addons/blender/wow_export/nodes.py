# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Small expression-style wrapper for building shader node trees."""

import bpy


def _is_socket(value):
    return isinstance(value, bpy.types.NodeSocket)


class NodeBuilder:
    def __init__(self, tree):
        self.tree = tree
        self.nodes = tree.nodes
        self.nodes.clear()

    def new(self, kind, **properties):
        node = self.nodes.new(kind)
        for key, value in properties.items():
            setattr(node, key, value)

        return node

    def set(self, socket, value):
        """Link a socket, or assign a constant."""
        if value is None:
            return

        if _is_socket(value):
            self.tree.links.new(value, socket)
        elif socket.type == 'RGBA' and len(value) == 3:
            socket.default_value = (*value, 1.0)
        else:
            socket.default_value = value

    def math(self, operation, a, b=None, clamp=False):
        node = self.new('ShaderNodeMath', operation=operation, use_clamp=clamp)
        self.set(node.inputs[0], a)
        self.set(node.inputs[1], b)
        return node.outputs[0]

    def add(self, a, b):
        return self.math('ADD', a, b)

    def sub(self, a, b):
        return self.math('SUBTRACT', a, b)

    def mul(self, a, b):
        return self.math('MULTIPLY', a, b)

    def clamp(self, a):
        return self.math('ADD', a, 0.0, clamp=True)

    def invert(self, a):
        return self.sub(1.0, a)

    def total(self, values):
        result = values[0]
        for value in values[1:]:
            result = self.add(result, value)

        return result

    def maximum(self, values):
        result = values[0]
        for value in values[1:]:
            result = self.math('MAXIMUM', result, value)

        return result

    def vector(self, operation, a, b=None):
        node = self.new('ShaderNodeVectorMath', operation=operation)
        self.set(node.inputs[0], a)
        self.set(node.inputs[1], b)
        return node.outputs['Value' if operation == 'DOT_PRODUCT' else 'Vector']

    def scale(self, color, factor):
        node = self.new('ShaderNodeVectorMath', operation='SCALE')
        self.set(node.inputs[0], color)
        self.set(node.inputs['Scale'], factor)
        return node.outputs['Vector']

    def mix(self, a, b, factor, blend_type='MIX'):
        node = self.new('ShaderNodeMix', data_type='RGBA', blend_type=blend_type)
        inputs = {socket.identifier: socket for socket in node.inputs}
        self.set(inputs['Factor_Float'], factor)
        self.set(inputs['A_Color'], a)
        self.set(inputs['B_Color'], b)
        return next(socket for socket in node.outputs if socket.identifier == 'Result_Color')

    def modulate(self, a, b):
        return self.mix(a, b, 1.0, 'MULTIPLY')

    def group(self, tree, **inputs):
        node = self.new('ShaderNodeGroup', node_tree=tree)
        for name, value in inputs.items():
            self.set(node.inputs[name], value)

        return node

    def layout(self):
        """Arrange nodes in columns by their distance from the output."""
        depth = {}
        pending = [(node, 0) for node in self.nodes if not any(s.is_linked for s in node.outputs)]
        sources = {}
        for link in self.tree.links:
            sources.setdefault(link.to_node, set()).add(link.from_node)

        while pending:
            node, level = pending.pop()
            if depth.get(node, -1) >= level:
                continue

            depth[node] = level
            pending.extend((source, level + 1) for source in sources.get(node, ()))

        rows = {}
        for node in self.nodes:
            level = depth.get(node, 0)
            node.location = (-level * 260, -rows.get(level, 0))
            rows[level] = rows.get(level, 0) + (300 if node.type in {'TEX_IMAGE', 'MAPPING', 'BSDF_PRINCIPLED'} else 190)
