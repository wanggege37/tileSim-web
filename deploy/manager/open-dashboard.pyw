"""Desktop entry point for the current Windows operator."""
import ctypes
from pathlib import Path
import subprocess

folder = Path(__file__).resolve().parent
try:
    subprocess.run([folder/"node.exe", folder/"workstation.mjs"], cwd=folder, check=True,
                   creationflags=subprocess.CREATE_NO_WINDOW)
except (OSError, subprocess.CalledProcessError):
    ctypes.windll.user32.MessageBoxW(0, "未能连接 5176，请检查内网连接、部署管理账号和证书。", "TileSim 部署管理", 0x10)
