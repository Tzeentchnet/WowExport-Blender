# SPDX-FileCopyrightText: 2026 Tzeentchnet
# SPDX-License-Identifier: GPL-2.0-or-later
"""Units, front and origin of what is created, which can be others than those of the game.

Models with a skeleton have already been converted by wow.export. OBJ files never are, so buildings and map
tiles have to be.
"""

import numpy as np
from mathutils import Matrix

UNITS = {'yards': 1.0, 'metres': 0.9144}

# how far models are turned around the Z axis, in steps of 90 degrees counterclockwise.
FRONTS = {'+X': 0, '+Y': 1, '-Y': -1}


class Space:
    """Converts from yards and models which face +X, with Z up.

    The origin is a position on the map, as the game has it. Its X axis is -Y here, and its Y axis is X.
    """

    def __init__(self, units='yards', front='+X', origin=None):
        self.units = units
        self.front = front
        self.origin = None if origin is None else tuple(origin)
        self.scale = UNITS[units]
        self._turn = FRONTS[front]

        north, west, height = self.origin or (0.0, 0.0, 0.0)
        self._offset = np.array((west, -north, height), dtype=np.float64)

        # all of these numbers are whole, so that nothing gets less accurate.
        cos, sin = (1, 0) if self._turn == 0 else (0, self._turn)
        self._rotation = Matrix(((cos, -sin, 0, 0), (sin, cos, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)))

    def directions(self, vectors):
        if self._turn == 0:
            return vectors

        out = np.empty_like(vectors)
        out[:, 0] = vectors[:, 1] * -self._turn
        out[:, 1] = vectors[:, 0] * self._turn
        out[:, 2] = vectors[:, 2]
        return out

    def positions(self, vectors):
        """Convert positions which are relative to something, or to the origin already."""
        vectors = self.directions(vectors)
        return vectors if self.scale == 1.0 else vectors * self.scale

    def from_map(self, vectors):
        """Convert positions on the map, which should still have 64 bits as they are far away from its origin."""
        return self.positions(vectors - self._offset)

    def to_map(self, vectors):
        """The opposite of from_map()."""
        vectors = vectors / self.scale
        if self._turn != 0:
            vectors = np.stack((vectors[:, 1] * self._turn, vectors[:, 0] * -self._turn, vectors[:, 2]), axis=1)

        return vectors + self._offset

    def location_on_map(self, location):
        """Move a location on the map to the origin. This is for matrices, which only have 32 bits."""
        return tuple(value - offset for value, offset in zip(location, self._offset.tolist()))

    def matrix(self, matrix):
        """Convert where something is, which has been converted itself."""
        if self._turn == 0 and self.scale == 1.0:
            return matrix

        matrix = self._rotation @ matrix @ self._rotation.transposed()
        matrix.translation *= self.scale
        return matrix

    def mark(self, obj):
        """Add what differs from the game to an object, so that scripts are able to tell."""
        if self.units != 'yards':
            obj['wow_units'] = self.units

        if self.front != '+X':
            obj['wow_front'] = self.front

        if self.origin is not None:
            obj['wow_origin'] = self.origin
