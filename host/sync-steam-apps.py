#!/usr/bin/env python3
"""
sync-steam-apps.py — generate Sunshine app entries from installed Steam games.

What it does
  1. Finds every Steam library (libraryfolders.vdf) and reads appmanifest_*.acf
     to enumerate INSTALLED games (StateFlags & 4), filtering out Valve tools
     (Proton, Steam Linux Runtime, Steamworks redistributables, ...).
  2. Resolves portrait box art per game, in order:
        local librarycache/<appid>/library_600x900.jpg   (old-style cache)
     -> Steam CDN library_600x900.jpg                    (proper portrait)
     -> Steam CDN header.jpg                             (landscape fallback)
     -> none
     Art is written to ~/moonlight/covers/<appid>.jpg
  3. Rewrites ~/.config/sunshine/apps.json:
        - generated game entries (launch via steam://rungameid/<appid>)
        - each with its OWN prep-cmd carrying the appid, so pause/resume targets
          that exact game instead of guessing from the focused window
        - any pre-existing NON-game entries (Desktop, etc.) are preserved
        - the previous apps.json is backed up first

Usage:
  ./sync-steam-apps.py              # sync for real
  ./sync-steam-apps.py --dry-run    # show what would change, write nothing
  ./sync-steam-apps.py --no-art     # skip art download (fast)
"""
import io
import json
import re
import shutil
import sys
import time
import urllib.request
from pathlib import Path

try:
    from PIL import Image
    HAVE_PIL = True
except ImportError:
    HAVE_PIL = False

HOME = Path.home()
STEAM = HOME / ".local/share/Steam"
LIBCACHE = STEAM / "appcache/librarycache"
APPS_JSON = HOME / ".config/sunshine/apps.json"
MOON = HOME / "moonlight"
COVERS = MOON / "covers"

# Valve tools/runtimes that show up as appmanifests but are not games
SKIP_NAME = re.compile(
    r"^(Proton|Steam Linux Runtime|Steamworks Common|SteamVR|Steam Controller|"
    r"Steam Deck|Blender|Wallpaper Engine Helper)",
    re.I,
)

DRY = "--dry-run" in sys.argv
NO_ART = "--no-art" in sys.argv


def libraries():
    """All Steam library roots (default + those in libraryfolders.vdf)."""
    libs = {STEAM}
    vdf = STEAM / "steamapps/libraryfolders.vdf"
    if vdf.exists():
        for m in re.finditer(r'"path"\s+"([^"]+)"', vdf.read_text(errors="ignore")):
            libs.add(Path(m.group(1).replace("\\\\", "/")))
    return sorted(libs)


def installed_games():
    """{appid: name} for fully-installed, non-tool apps."""
    games = {}
    for lib in libraries():
        sa = lib / "steamapps"
        if not sa.is_dir():
            continue
        for acf in sorted(sa.glob("appmanifest_*.acf")):
            try:
                t = acf.read_text(errors="ignore")
            except OSError:
                continue

            def field(k):
                m = re.search(r'"%s"\s+"([^"]*)"' % k, t)
                return m.group(1) if m else ""

            appid, name, state = field("appid"), field("name"), field("StateFlags")
            if not appid or not name:
                continue
            try:
                if not (int(state) & 4):  # 4 = fully installed
                    continue
            except ValueError:
                continue
            if SKIP_NAME.match(name):
                continue
            games[appid] = name
    return dict(sorted(games.items(), key=lambda kv: kv[1].lower()))


def fetch(url, timeout=20):
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "sunshine-sync/1.0"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            if r.status == 200:
                data = r.read()
                if len(data) > 1000:  # guard against 404 placeholder bodies
                    return data
    except Exception:
        pass
    return None


def write_png(src, dest):
    """Write src (bytes or Path) to dest as PNG.

    Sunshine/Moonlight only render PNG box art — a JPEG lands in apps.json fine but
    shows as no cover in the client. Steam serves JPEG, so we always transcode.
    """
    COVERS.mkdir(parents=True, exist_ok=True)
    if not HAVE_PIL:
        # No Pillow: copy raw and let the caller flag it. Art likely won't render.
        if isinstance(src, (bytes, bytearray)):
            dest.write_bytes(src)
        else:
            shutil.copyfile(src, dest)
        return False
    img = Image.open(io.BytesIO(src) if isinstance(src, (bytes, bytearray)) else src)
    img.convert("RGB").save(dest, "PNG")
    return True


def cover(appid):
    """Resolve portrait art -> (Path|None, source_tag). Always written as PNG."""
    dest = COVERS / f"{appid}.png"
    local = LIBCACHE / appid / "library_600x900.jpg"
    if local.exists():
        if not DRY:
            write_png(local, dest)
        return dest, "local"
    if NO_ART:
        return (dest if dest.exists() else None), ("cached" if dest.exists() else "skipped")
    base = f"https://cdn.cloudflare.steamstatic.com/steam/apps/{appid}"
    for url, tag in ((f"{base}/library_600x900.jpg", "cdn-portrait"),
                     (f"{base}/header.jpg", "cdn-header")):
        data = fetch(url)
        if data:
            if not DRY:
                write_png(data, dest)
            return dest, tag
    return None, "none"


def strip_pause(entry):
    """Remove our suspend/resume prep-cmds from an app entry.

    Auto-pause was UNHOOKED from Sunshine on 2026-07-19 (user decision): stop/resume
    will be owned by a custom launcher instead. The scripts stay in ~/moonlight for
    that launcher to reuse, but Sunshine must not call them — so this generator
    strips any pause wiring instead of adding it. If the launcher plan changes, see
    git-less history in CLAUDE.md §5.2 for how the per-app wiring worked.
    """
    pc = [c for c in entry.get("prep-cmd", [])
          if "suspend-game.sh" not in c.get("undo", "")
          and "resume-game.sh" not in c.get("do", "")]
    if pc:
        entry["prep-cmd"] = pc
    else:
        entry.pop("prep-cmd", None)
    return entry


def entry_for(appid, name, art):
    """A Sunshine app entry with per-game pause wired to this appid."""
    e = {
        "name": name,
        "detached": [f"setsid steam steam://rungameid/{appid}"],
        "auto-detach": True,
        "wait-all": True,
        "exit-timeout": 5,
        "exclude-global-prep-cmd": False,
        # NOTE: no pause prep-cmd — auto-pause is unhooked (custom launcher will own it)
    }
    if art:
        e["image-path"] = str(art)
    return e


def main():
    games = installed_games()
    if not games:
        print("No installed Steam games found — nothing to do.")
        return 1

    print(f"Found {len(games)} installed game(s):\n")
    generated, art_report = [], []
    for appid, name in games.items():
        art, src = cover(appid)
        art_report.append((name, appid, src))
        generated.append(entry_for(appid, name, art))
        print(f"  {appid:<9} {name:<42.42} art={src}")

    # --- merge into apps.json, preserving non-game entries ---
    doc = {"apps": [], "env": {}}
    if APPS_JSON.exists():
        try:
            doc = json.loads(APPS_JSON.read_text())
        except json.JSONDecodeError:
            print(f"\n! {APPS_JSON} is not valid JSON — starting from a clean skeleton")
    gen_names = set(games.values())
    preserved = [a for a in doc.get("apps", []) if a.get("name") not in gen_names]
    # strip any old pause wiring from hand-made entries too (see strip_pause docstring)
    for a in preserved:
        strip_pause(a)
    doc["apps"] = preserved + generated

    print(f"\nPreserved {len(preserved)} existing entr(y/ies): "
          f"{', '.join(a.get('name', '?') for a in preserved) or '(none)'}")
    print(f"Generated {len(generated)} game entr(y/ies).")

    if DRY:
        print("\n--dry-run: no files written.")
        return 0

    APPS_JSON.parent.mkdir(parents=True, exist_ok=True)
    if APPS_JSON.exists():
        bak = APPS_JSON.with_suffix(f".json.bak-{time.strftime('%Y%m%d-%H%M%S')}")
        shutil.copyfile(APPS_JSON, bak)
        print(f"Backed up -> {bak}")
    APPS_JSON.write_text(json.dumps(doc, indent=4) + "\n")
    print(f"Wrote {APPS_JSON}")

    missing = [n for n, _, s in art_report if s in ("none", "skipped")]
    if missing:
        print(f"\nNote: no box art for: {', '.join(missing)}")
    print("\nRestart Sunshine (or reconnect) for the new app list to appear in Moonlight.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
