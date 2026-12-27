# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Where the importer reads exported files from, and what they are in the game."""

import os

from . import materials


def mark_source(obj, file, file_data_id, **ids):
    """Add which file of the game an object is, so that scripts can find it. Older exports do not have all of this."""
    if file:
        obj['wow_file'] = file

    for name, value in {'wow_file_data_id': file_data_id, **ids}.items():
        if value and int(value) > 0:
            obj[name] = int(value)


class DiskFiles:
    def exists(self, path):
        return os.path.isfile(path)

    def read(self, path):
        with open(path, 'rb') as fp:
            return fp.read()

    def image(self, path, pack):
        """Load a texture, or None if it is missing."""
        return materials.load_image(path, pack) if self.exists(path) else None


class MemoryFiles:
    """Files that wow.export sent to a background Blender, see worker.py."""

    def __init__(self):
        self._files = {}

    @staticmethod
    def _key(path):
        # exporters are not consistent about case, which only matters on some systems.
        return os.path.normpath(path).lower()

    def add(self, path, data):
        self._files[self._key(path)] = data

    def clear(self):
        self._files.clear()

    def exists(self, path):
        return self._key(path) in self._files

    def read(self, path):
        try:
            return self._files[self._key(path)]
        except KeyError:
            raise FileNotFoundError(f'not exported: {path}') from None

    def image(self, path, pack):
        """Create a texture without a file, so it is always packed."""
        if not self.exists(path):
            return None

        return materials.embedded_image(os.path.splitext(os.path.basename(path))[0], self.read(path))
