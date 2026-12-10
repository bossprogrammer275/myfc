from __future__ import annotations

import shutil
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = ROOT / "NPC_Ismail_11.zip"
BALL_SOURCE = ROOT / "soccer_ball_low-poly_pbr.glb"

PLAYER_TARGET = ROOT / "public" / "assets" / "player" / "NPC_Ismail_11.glb"
SOCKETS_TARGET = ROOT / "public" / "assets" / "player" / "physics_and_sockets.json"
BALL_TARGET = ROOT / "public" / "assets" / "ball" / "soccer_ball_low-poly_pbr.glb"
ANIMATION_TARGET = ROOT / "public" / "assets" / "player" / "animations"


def read_archive_member(archive: zipfile.ZipFile, suffix: str) -> bytes:
    matches = [
        name
        for name in archive.namelist()
        if name.replace("\\", "/").endswith(suffix)
    ]
    if not matches:
        raise FileNotFoundError(
            f"Could not find {suffix!r} inside {ARCHIVE.name}"
        )
    if len(matches) > 1:
        raise RuntimeError(f"Ambiguous archive member for {suffix!r}: {matches}")
    return archive.read(matches[0])


def main() -> None:
    if not ARCHIVE.is_file():
        raise FileNotFoundError(f"Missing player archive: {ARCHIVE}")
    if not BALL_SOURCE.is_file():
        raise FileNotFoundError(f"Missing ball model: {BALL_SOURCE}")

    PLAYER_TARGET.parent.mkdir(parents=True, exist_ok=True)
    SOCKETS_TARGET.parent.mkdir(parents=True, exist_ok=True)
    BALL_TARGET.parent.mkdir(parents=True, exist_ok=True)
    ANIMATION_TARGET.mkdir(parents=True, exist_ok=True)

    with zipfile.ZipFile(ARCHIVE) as archive:
        PLAYER_TARGET.write_bytes(
            read_archive_member(archive, "NPC_Ismail_11/NPC_Ismail_11.glb")
        )
        SOCKETS_TARGET.write_bytes(
            read_archive_member(archive, "NPC_Ismail_11/physics_and_sockets.json")
        )

    shutil.copy2(BALL_SOURCE, BALL_TARGET)

    print("Prepared browser assets:")
    print(f"  Player:  {PLAYER_TARGET.relative_to(ROOT)}")
    print(f"  Sockets: {SOCKETS_TARGET.relative_to(ROOT)}")
    print(f"  Ball:    {BALL_TARGET.relative_to(ROOT)}")
    print(f"  FBX animations folder: {ANIMATION_TARGET.relative_to(ROOT)}")


if __name__ == "__main__":
    main()
