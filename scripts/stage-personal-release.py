"""Send the reviewed RC1 to a new private directory. OpenSSH handles login."""
import hashlib
from pathlib import Path
import shlex
import subprocess
import sys

NAME = "tilesim-personal-v5-rc1.tar.gz"
SHA256 = "0915971312b0e1e717162e72b84165f981904f830f0cacfc11be89b1dae8cd31"
OUTPUT = Path(__file__).resolve().parents[1] / "output" / "personal-20261213"
REMOTE = r"""
set -eu
umask 077
dir=$(mktemp -d "$HOME/tilesim-personal-rc1.XXXXXXXX")
cd "$dir"
printf 'Staging directory: %s\n' "$dir"
cat > "$1.partial"
printf '%s  %s\n' "$2" "$1.partial" | sha256sum --check -
mv "$1.partial" "$1"
printf '%s  %s\n' "$2" "$1" > "$1.sha256"
mkdir release
tar --no-same-owner -xzf "$1" -C release
python3 -I -B release/ops/check_release.py --files-only
printf 'Verified RC1 in %s/release. No service changed.\n' "$dir"
"""


def stage(destination):
    data = (OUTPUT / NAME).read_bytes()
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise SystemExit("Local package checksum mismatch. No upload attempted.")
    command = shlex.join(["sh", "-c", REMOTE, "tilesim-stage", NAME, SHA256])
    subprocess.run(
        ["ssh", "-T", "-o", "StrictHostKeyChecking=yes", "-o", "NumberOfPasswordPrompts=1",
         "-o", "ConnectTimeout=12", "--", destination, command],
        input=data, check=True,
    )


if __name__ == "__main__":
    if len(sys.argv) != 2 or not sys.argv[1].isascii() or not sys.argv[1].replace("_", "").replace("-", "").replace(".", "").isalnum():
        raise SystemExit("Usage: python stage-personal-release.py USER")
    stage(sys.argv[1] + "@10.26.65.251")
