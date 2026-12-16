"""Release notes block: SHA-256, tracker scan (εxodus signatures) and VirusTotal result."""
import glob, hashlib, json, os, re, subprocess, sys, time, urllib.request


def get(url, headers=None, data=None, method=None):
    req = urllib.request.Request(url, data=data, headers=headers or {}, method=method)
    with urllib.request.urlopen(req, timeout=120) as r:
        return json.loads(r.read())


def scan_trackers(path):
    try:
        tool = glob.glob(os.path.expandvars("$ANDROID_HOME/cmdline-tools/*/bin/apkanalyzer"))[0]
        pkgs = subprocess.run([tool, "dex", "packages", "--defined-only", path], capture_output=True, text=True, check=True).stdout
        classes = "\n".join(line.split()[-1] for line in pkgs.splitlines() if line.strip())
        trackers = list(get("https://reports.exodus-privacy.eu.org/api/trackers")["trackers"].values())
        found = sorted({t["name"] for t in trackers if t.get("code_signature") and re.search(t["code_signature"], classes)})
        return (
            f"Трекеры: **не найдено** (проверено {len(trackers)} сигнатур [εxodus](https://reports.exodus-privacy.eu.org/trackers/))"
            if not found
            else "Трекеры: " + ", ".join(found)
        )
    except Exception as e:  # noqa: BLE001
        print(f"tracker scan failed for {path}: {e}", file=sys.stderr)
        return "Трекеры: проверка не удалась"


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


paths = sys.argv[1:]
key = os.environ.get("VT_API_KEY")
items = []

# 1. Compute SHA-256 and submit all files to VirusTotal first so analyses run in parallel.
for path in paths:
    sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
    link = f"https://www.virustotal.com/gui/file/{sha}"
    aid = None
    vt_line = f"VirusTotal: [проверить]({link})" if not key else None
    if key:
        try:
            aid = vt_upload(path, sha, key)
        except Exception as e:  # noqa: BLE001
            print(f"virustotal upload failed for {path}: {e}", file=sys.stderr)
            vt_line = f"VirusTotal: [отчёт]({link})"
    items.append({"path": path, "sha": sha, "link": link, "aid": aid, "stats": None, "vt_line": vt_line, "trackers": None})

# 2. Run tracker scan while VirusTotal processes the uploads.
for it in items:
    if it["path"].endswith(".apk"):
        it["trackers"] = scan_trackers(it["path"])

# 3. Poll all pending VirusTotal analyses together in one loop (up to ~4 min).
if key and any(it["aid"] for it in items):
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

sections = ["### Проверка"]
for it in items:
    lines = [f"**{os.path.basename(it['path'])}**", f"SHA-256: `{it['sha']}`"]
    if it["trackers"]:
        lines.append(it["trackers"])
    lines.append(it["vt_line"] or vt_format(it["stats"], it["link"]))
    sections.append("\n\n".join(lines))

print("\n\n".join(sections))
