"""Install/update this project's CCX with an already installed Windows Adobe UPIA."""
import argparse
import json
import locale
import os
from pathlib import Path
import re
import subprocess
import sys
import winreg
from zipfile import BadZipFile, ZipFile

from package_ccx import FILES, PACKAGES, ROOT


def find_upia():
    exe = "UnifiedPluginInstallerAgent.exe"
    subdir = Path("Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent")
    for variable in ("CommonProgramW6432", "CommonProgramFiles", "CommonProgramFiles(x86)"):
        if base := os.environ.get(variable):
            candidate = Path(base) / subdir / exe
            if candidate.is_file():
                return candidate
    key_name = rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}"
    for view in (winreg.KEY_WOW64_64KEY, winreg.KEY_WOW64_32KEY):
        try:
            with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, key_name, 0, winreg.KEY_READ | view) as key:
                path = Path(os.path.expandvars(winreg.QueryValueEx(key, None)[0]).strip('"'))
                if path.is_absolute() and path.name.lower() == exe.lower() and path.is_file():
                    return path
        except FileNotFoundError:
            continue
    raise RuntimeError("Adobe UPIA is unavailable. No components were downloaded.")


def current_package():
    manifest = json.loads((ROOT / "plugin/manifest.json").read_bytes())
    version = manifest["version"]
    if manifest["id"] != "org.photoshopaidiffusion.panel" or not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ValueError("Unexpected project plugin ID or version")
    package = PACKAGES / f"PhotoshopAIDiffusion-{version}.ccx"
    with ZipFile(package) as archive:
        if sorted(archive.namelist()) != sorted(FILES) or archive.testzip() is not None:
            raise ValueError("Invalid CCX archive. Run package-ccx.cmd first.")
        if json.loads(archive.read("manifest.json")) != manifest:
            raise ValueError("Stale packaged manifest. Run package-ccx.cmd first.")
    return package, manifest


def run_upia(tool, *arguments):
    print(f"> {subprocess.list2cmdline([str(tool), *arguments])}", flush=True)
    # UPIA may wait several minutes for Adobe's backend. Wait for its own status.
    lines = []
    with subprocess.Popen([str(tool), *arguments], cwd=tool.parent, stdout=subprocess.PIPE,
                          stderr=subprocess.STDOUT, text=True, encoding=locale.getpreferredencoding(False),
                          errors="replace") as process:
        for line in process.stdout:
            print(line.rstrip(), flush=True)
            lines.append(line)
        code = process.wait()
    text = "".join(lines)
    if code >= 2**31:
        code -= 2**32
    print(f"UPIA exit code: {code}", flush=True)
    if re.search(r"status\s*[:=]\s*-631\b", text, re.I):
        raise RuntimeError("Adobe 返回 -631：安装器未检测到 Creative Cloud 桌面应用的登录会话。")
    if code or re.search(r"(?:status|error\s*code)\s*[:=]\s*-\d+\b|failed to (?:install|list)", text, re.I):
        raise RuntimeError("UPIA operation failed. See %APPDATA%\\Adobe\\UPI\\Log\\Upia.log")
    return text


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-only", action="store_true", help="Only query Photoshop registration")
    parser.add_argument("--product", default="Photoshop 2023 64", help="Adobe product display name")
    args = parser.parse_args()
    tool = find_upia()
    package, manifest = current_package()
    print(f"Verified {package.name} ({manifest['id']})", flush=True)
    if not args.verify_only:
        run_upia(tool, "/install", str(package))
    listing = run_upia(tool, "/list", args.product)
    name = re.compile(r"(?<![\w.-])(?:" + "|".join(re.escape(manifest[k]) for k in ("id", "name"))
                      + r")(?![\w.-])", re.I)
    version = re.compile(r"(?<![\w.])" + re.escape(manifest["version"]) + r"(?![\w.])")
    if not any(name.search(line) and version.search(line) for line in listing.splitlines()):
        raise RuntimeError("UPIA did not confirm the plugin and requested version in the product list.")
    print(f"Registration verified for {args.product}. Reopen Photoshop to check the Plugins menu.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, RuntimeError, BadZipFile) as exc:
        print(f"未能确认插件已注册。{exc}", file=sys.stderr)
        sys.exit(1)
