"""Minimal numpy glTF 2.0 reader for very heavy Poly Haven scans (millions of triangles).

Importing those into Blender costs gigabytes of RAM; reading the accessors straight from the .bin with
numpy (memory-mapped) is cheap. Only what the vegetation build needs: node -> mesh -> primitives with
POSITION / NORMAL / TEXCOORD_0 / COLOR_n / indices, grouped by material name. glTF space (+Y up).
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np

_CT = {5120: np.int8, 5121: np.uint8, 5122: np.int16, 5123: np.uint16, 5125: np.uint32, 5126: np.float32}
_NC = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


class Gltf:
    def __init__(self, path: Path | str):
        self.path = Path(path)
        self.j = json.loads(self.path.read_text())
        self._bufs: dict[int, np.memmap] = {}

    def _buf(self, i: int) -> np.ndarray:
        if i not in self._bufs:
            uri = self.j["buffers"][i]["uri"]
            self._bufs[i] = np.memmap(self.path.parent / uri, dtype=np.uint8, mode="r")
        return self._bufs[i]

    def accessor(self, idx: int) -> np.ndarray:
        a = self.j["accessors"][idx]
        bv = self.j["bufferViews"][a["bufferView"]]
        dt = np.dtype(_CT[a["componentType"]])
        nc = _NC[a["type"]]
        off = bv.get("byteOffset", 0) + a.get("byteOffset", 0)
        stride = bv.get("byteStride", 0)
        buf = self._buf(bv["buffer"])
        n = a["count"]
        if stride and stride != dt.itemsize * nc:
            raw = np.lib.stride_tricks.as_strided(buf[off:], shape=(n, stride), strides=(stride, 1))
            arr = np.ascontiguousarray(raw[:, : dt.itemsize * nc]).view(dt).reshape(n, nc)
        else:
            arr = np.frombuffer(buf, dtype=dt, count=n * nc, offset=off).reshape(n, nc)
        if a.get("normalized"):
            if dt == np.uint8:
                arr = arr.astype(np.float32) / 255.0
            elif dt == np.uint16:
                arr = arr.astype(np.float32) / 65535.0
        return arr if nc > 1 else arr.reshape(n)

    def material_name(self, i: int | None) -> str:
        if i is None:
            return ""
        return self.j["materials"][i].get("name", f"mat{i}")

    def node_names(self) -> list[str]:
        return [n.get("name", "") for n in self.j["nodes"]]

    def node(self, name: str) -> dict:
        for n in self.j["nodes"]:
            if n.get("name") == name:
                return n
        raise KeyError(name)

    def primitives(self, node_name: str):
        """Yield (material_name, dict of arrays) for each primitive of the node's mesh (node transform not applied
        except translation, which is removed: Poly Haven lays variants side by side)."""
        n = self.node(node_name)
        mesh = self.j["meshes"][n["mesh"]]
        for p in mesh["primitives"]:
            attrs = {k: v for k, v in p["attributes"].items()}
            out = {"name": self.material_name(p.get("material"))}
            out["POSITION"] = attrs["POSITION"]
            for k in ("NORMAL", "TEXCOORD_0", "COLOR_0", "COLOR_1"):
                if k in attrs:
                    out[k] = attrs[k]
            out["indices"] = p.get("indices")
            yield out["name"], out

    def load(self, prim: dict, keys=("POSITION", "NORMAL", "TEXCOORD_0")) -> dict:
        res = {}
        for k in keys:
            if k in prim and prim[k] is not None:
                res[k] = np.array(self.accessor(prim[k]))
        if prim.get("indices") is not None:
            res["indices"] = np.array(self.accessor(prim["indices"]), dtype=np.int64).reshape(-1, 3)
        return res
