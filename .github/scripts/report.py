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


def scan_virustotal(path, sha):
    key = os.environ.get("VT_API_KEY")
    link = f"https://www.virustotal.com/gui/file/{sha}"
    if not key:
        return f"VirusTotal: [проверить]({link})"
    mime = "application/vnd.android.package-archive" if path.endswith(".apk") else "application/octet-stream"
    try:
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
        aid = res["data"]["id"]
        stats = None
        for _ in range(40):  # up to ~10 min
            time.sleep(15)
            a = get(f"https://www.virustotal.com/api/v3/analyses/{aid}", h)["data"]["attributes"]
            if a["status"] == "completed":
                stats = a["stats"]
                break
        if stats:
            bad = stats.get("malicious", 0) + stats.get("suspicious", 0)
            engines = sum(stats.get(k, 0) for k in ("malicious", "suspicious", "undetected", "harmless"))
            return f"VirusTotal: **{bad}/{engines}** — [отчёт]({link})"
        return f"VirusTotal: анализ ещё идёт — [отчёт]({link})"
    except Exception as e:  # noqa: BLE001
        print(f"virustotal failed for {path}: {e}", file=sys.stderr)
        return f"VirusTotal: [отчёт]({link})"


def check_file(path):
    sha = hashlib.sha256(open(path, "rb").read()).hexdigest()
    lines = [f"**{os.path.basename(path)}**", f"SHA-256: `{sha}`"]
    if path.endswith(".apk"):
        lines.append(scan_trackers(path))
    lines.append(scan_virustotal(path, sha))
    return "\n\n".join(lines)


sections = ["### Проверка", *(check_file(p) for p in sys.argv[1:])]
print("\n\n".join(sections))
