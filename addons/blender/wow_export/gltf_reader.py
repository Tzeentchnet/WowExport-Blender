# SPDX-License-Identifier: GPL-2.0-or-later
"""Minimal glTF/GLB container reader exposing accessors as numpy arrays."""

import json
import os
import struct
from urllib.parse import unquote

import numpy as np

_COMPONENTS = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_WIDTHS = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4, 'MAT4': 16}

_GLB_MAGIC = 0x46546C67
_CHUNK_JSON = 0x4E4F534A
_CHUNK_BIN = 0x004E4942


class Gltf:
    def __init__(self, path):
        self.path = path
        self.base_dir = os.path.dirname(path)
        self._bin = None
        self._buffers = {}

        with open(path, 'rb') as fp:
            data = fp.read()

        if len(data) >= 12 and struct.unpack_from('<I', data)[0] == _GLB_MAGIC:
            self.json = self._read_glb(memoryview(data))
        else:
            try:
                self.json = json.loads(data.decode('utf-8'))
            except ValueError as error:
                raise ValueError('not a valid glTF file') from error

    def _read_glb(self, data):
        root = None
        pos = 12

        while pos + 8 <= len(data):
            length, kind = struct.unpack_from('<II', data, pos)
            chunk = data[pos + 8:pos + 8 + length]
            if kind == _CHUNK_JSON:
                root = json.loads(bytes(chunk).decode('utf-8'))
            elif kind == _CHUNK_BIN:
                self._bin = chunk

            pos += 8 + length

        if root is None:
            raise ValueError('GLB file has no JSON chunk')

        return root

    @property
    def is_wow_export(self):
        return self.json.get('asset', {}).get('generator', '').startswith('wow.export')

    def resolve(self, uri):
        path = os.path.normpath(os.path.join(self.base_dir, uri.replace('\\', '/')))
        if os.path.exists(path):
            return path

        return os.path.normpath(os.path.join(self.base_dir, unquote(uri).replace('\\', '/')))

    def _buffer(self, index):
        if index not in self._buffers:
            uri = self.json['buffers'][index].get('uri')
            if uri is None:
                self._buffers[index] = self._bin
            else:
                with open(self.resolve(uri), 'rb') as fp:
                    self._buffers[index] = memoryview(fp.read())

        return self._buffers[index]

    def view(self, index):
        view = self.json['bufferViews'][index]
        start = view.get('byteOffset', 0)
        return self._buffer(view['buffer'])[start:start + view['byteLength']]

    def accessor(self, index):
        """Read-only array of shape (count, width)."""
        info = self.json['accessors'][index]
        width = _WIDTHS[info['type']]
        array = np.frombuffer(
            self.view(info['bufferView']),
            dtype=_COMPONENTS[info['componentType']],
            count=info['count'] * width,
            offset=info.get('byteOffset', 0),
        )
        return array.reshape(-1, width)

    def image(self, index):
        """Return (path, None) for external images or (None, bytes) for embedded ones."""
        info = self.json['images'][index]
        if 'uri' in info:
            return self.resolve(info['uri']), None

        return None, bytes(self.view(info['bufferView']))
