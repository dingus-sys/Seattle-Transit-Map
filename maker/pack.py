"""Writes data in the format of docs/rebuild/DATA.md: one file for each part, named after its content, and the manifest."""
import datetime, hashlib, json, os
from pathlib import Path


def pack(folder, data, first, days, feeds):
    os.makedirs(folder, exist_ok=True); files = {}
    for name, body in data.items():
        raw = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False, separators=(",", ":")).encode(); h = hashlib.sha256(raw).hexdigest(); path = f"{name}.{h[:8]}.{'bin' if raw is body else 'json'}"
        Path(folder, path).write_bytes(raw); files[name] = {"path": path, "bytes": len(raw), "sha256": h}
    built = datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    Path(folder, "manifest.json").write_text(json.dumps({"format": 2, "built": built, "from": first, "days": days, "files": files, "feeds": feeds}, indent=1))
    keep = {f["path"] for f in files.values()} | {"manifest.json"}
    for old in [*Path(folder).glob("*.json"), *Path(folder).glob("*.bin")]:
        if old.name not in keep: old.unlink()
    return files


def flat(points):
    """[(lon, lat)] in degrees -> whole millionths: the first in full, then differences."""
    out, last = [], (0, 0)
    for lon, lat in points:
        q = (round(lon * 1e6), round(lat * 1e6)); out += [q[0] - last[0], q[1] - last[1]]; last = q
    return out
