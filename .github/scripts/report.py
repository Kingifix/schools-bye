"""Release notes block: SHA-256, tracker scan (εxodus signatures for APK/IPA) and VirusTotal result."""
import argparse, glob, hashlib, json, os, re, subprocess, sys, time, urllib.error, urllib.request, zipfile


def get(url, headers=None, data=None, method=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())


_TRACKERS_CACHE = None


def load_trackers():
    global _TRACKERS_CACHE
    if _TRACKERS_CACHE is None:
        _TRACKERS_CACHE = list(get("https://reports.exodus-privacy.eu.org/api/trackers")["trackers"].values())
    return _TRACKERS_CACHE


def scan_apk_trackers(path):
    try:
        tool = glob.glob(os.path.expandvars("$ANDROID_HOME/cmdline-tools/*/bin/apkanalyzer"))[0]
        pkgs = subprocess.run([tool, "dex", "packages", "--defined-only", path], capture_output=True, text=True, check=True).stdout
        classes = "\n".join(line.split()[-1] for line in pkgs.splitlines() if line.strip())
        trackers = load_trackers()
        found = set()
        for t in trackers:
            sig = t.get("code_signature")
            if not sig:
                continue
            try:
                if re.search(sig, classes):
                    found.add(t["name"])
            except re.error:
                continue
        return (
            f"Трекеры: **не найдено** (проверено {len(trackers)} сигнатур [εxodus](https://reports.exodus-privacy.eu.org/trackers/))"
            if not found
            else "Трекеры: " + ", ".join(sorted(found))
        )
    except Exception as e:  # noqa: BLE001
        print(f"tracker scan failed for {path}: {e}", file=sys.stderr)
        return "Трекеры: проверка не удалась"


def scan_ipa_trackers(path):
    """Scan an IPA's binaries, plists, and embedded frameworks against εxodus network signatures."""
    try:
        host_re = re.compile(rb"[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+\.[a-zA-Z]{2,}")
        hosts = set()
        with zipfile.ZipFile(path) as zf:
            for info in zf.infolist():
                if info.is_dir() or info.file_size == 0 or info.file_size > 40 * 1024 * 1024:
                    continue
                data = zf.read(info.filename)
                for m in host_re.findall(data):
                    hosts.add(m.decode("ascii", "ignore").lower())
        corpus = "\n".join(sorted(hosts))
        trackers = [t for t in load_trackers() if t.get("network_signature")]
        found = set()
        for t in trackers:
            sig = t["network_signature"]
            try:
                if re.search(rf"(?:^|[\.\n])(?:{sig})(?:$|\n)", corpus):
                    found.add(t["name"])
            except re.error:
                continue
        return (
            f"Трекеры: **не найдено** (проверено {len(trackers)} сетевых сигнатур [εxodus](https://reports.exodus-privacy.eu.org/trackers/))"
            if not found
            else "Трекеры: " + ", ".join(sorted(found))
        )
    except Exception as e:  # noqa: BLE001
        print(f"tracker scan failed for {path}: {e}", file=sys.stderr)
        return "Трекеры: проверка не удалась"


def vt_lookup(sha, key):
    """Return existing VirusTotal stats by SHA-256 if already analyzed, else None."""
    try:
        attrs = get(f"https://www.virustotal.com/api/v3/files/{sha}", {"x-apikey": key})["data"]["attributes"]
        stats = attrs.get("last_analysis_stats")
        if stats and sum(stats.get(k, 0) for k in ("malicious", "suspicious", "undetected", "harmless")) > 0:
            return stats
    except urllib.error.HTTPError as e:
        if e.code != 404:
            print(f"virustotal lookup failed for {sha[:12]}: {e}", file=sys.stderr)
    except Exception as e:  # noqa: BLE001
        print(f"virustotal lookup failed for {sha[:12]}: {e}", file=sys.stderr)
    return None


def vt_upload(path, sha, key):
    mime = "application/vnd.android.package-archive" if path.endswith(".apk") else "application/octet-stream"
    h = {"x-apikey": key}
    boundary = "----vt" + sha[:16]
    body = (
        f'--{boundary}\r\nContent-Disposition: form-data; name="file"; filename="{os.path.basename(path)}"\r\n'
        f"Content-Type: {mime}\r\n\r\n"
    ).encode() + open(path, "rb").read() + f"\r\n--{boundary}--\r\n".encode()
    res = get(
        "https://www.virustotal.com/api/v3/files",
        {**h, "Content-Type": f"multipart/form-data; boundary={boundary}"},
        body,
        "POST",
    )
    return res["data"]["id"]


def vt_format(stats, link):
    if not stats:
        return f"VirusTotal: анализ ещё идёт — [отчёт]({link})"
    bad = stats.get("malicious", 0) + stats.get("suspicious", 0)
    engines = sum(stats.get(k, 0) for k in ("malicious", "suspicious", "undetected", "harmless"))
    return f"VirusTotal: **{bad}/{engines}** — [отчёт]({link})"


def render(items):
    sections = ["### Проверка"]
    for it in items:
        lines = [f"**{os.path.basename(it['path'])}**", f"SHA-256: `{it['sha']}`"]
        if it.get("trackers"):
            lines.append(it["trackers"])
        lines.append(it.get("vt_line") or vt_format(it.get("stats"), it["link"]))
        sections.append("\n\n".join(lines))
    return "\n\n".join(sections)


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--submit-only", action="store_true", help="Only upload uncached files to VirusTotal and exit.")
    p.add_argument("--no-wait", action="store_true", help="Do not poll pending VirusTotal analyses.")
    p.add_argument("--wait-state", metavar="FILE", help="Resume polling from a previously saved state JSON.")
    p.add_argument("--save-state", metavar="FILE", help="Save state JSON for a later --wait-state call.")
    p.add_argument("paths", nargs="*")
    args = p.parse_args()

    key = os.environ.get("VT_API_KEY")

    if args.wait_state:
        items = json.load(open(args.wait_state, encoding="utf-8"))
    else:
        items = []
        # 1. Compute SHA-256, check existing VT report first, else submit so analyses run in parallel.
        for path in args.paths:
            sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
            link = f"https://www.virustotal.com/gui/file/{sha}"
            aid = None
            stats = None
            vt_line = f"VirusTotal: [проверить]({link})" if not key else None
            if key:
                stats = vt_lookup(sha, key)
                if not stats:
                    try:
                        aid = vt_upload(path, sha, key)
                    except Exception as e:  # noqa: BLE001
                        print(f"virustotal upload failed for {path}: {e}", file=sys.stderr)
                        vt_line = f"VirusTotal: [отчёт]({link})"
            items.append({"path": path, "sha": sha, "link": link, "aid": aid, "stats": stats, "vt_line": vt_line, "trackers": None})

        if args.submit_only:
            return

        # 2. Run tracker scan (APK + IPA) while VirusTotal processes the uploads.
        for it in items:
            if it["path"].endswith(".apk"):
                it["trackers"] = scan_apk_trackers(it["path"])
            elif it["path"].endswith(".ipa"):
                it["trackers"] = scan_ipa_trackers(it["path"])

    # 3. Poll pending VirusTotal analyses (unless --no-wait).
    if not args.no_wait and key and any(it["aid"] and it["stats"] is None and it["vt_line"] is None for it in items):
        h = {"x-apikey": key}
        for _ in range(24):
            pending = [it for it in items if it["aid"] and it["stats"] is None and it["vt_line"] is None]
            if not pending:
                break
            time.sleep(10)
            for it in pending:
                try:
                    a = get(f"https://www.virustotal.com/api/v3/analyses/{it['aid']}", h)["data"]["attributes"]
                    if a["status"] == "completed":
                        it["stats"] = a["stats"]
                except Exception as e:  # noqa: BLE001
                    print(f"virustotal poll failed for {it['path']}: {e}", file=sys.stderr)
                    it["vt_line"] = f"VirusTotal: [отчёт]({it['link']})"

    if args.save_state:
        json.dump(items, open(args.save_state, "w", encoding="utf-8"), ensure_ascii=False)

    print(render(items))


if __name__ == "__main__":
    main()
