"""Draw the sample from data/frame.csv and save the source of each repository as text. Runs nothing from them."""
import csv, io, json, random, subprocess, sys, tarfile, time, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path, PurePosixPath

HERE = Path(__file__).parent
SEED, TOP, RANDOM = 20261228, 30, 120
LANGS = {"Python", "TypeScript", "JavaScript"}
EXT = {".py", ".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs", ".jsx"}
SKIP_DIRS = {"node_modules", "vendor", "dist", "build", "out", ".next", "test", "tests", "__tests__", "e2e", "examples", "example", "fixtures", "docs", "site-packages", ".venv", "venv", "third_party", "benchmarks", "coverage"}
MAX_FILE = 400_000


def wanted(path: str) -> bool:
    p = PurePosixPath(path)
    n = p.name.lower()
    return (p.suffix in EXT and not any(d.lower() in SKIP_DIRS for d in p.parts[:-1])
            and not n.endswith((".min.js", ".d.ts", ".d.mts", ".d.cts")) and ".test." not in n and ".spec." not in n
            and not n.startswith(("test_", "conftest")) and not n.endswith("_test.py"))


def draw():
    rows = [r for r in csv.DictReader(open(HERE / "data/frame.csv", encoding="utf8"))
            if r["language"] in LANGS and r["commit"] and all(r[k] == "False" for k in ("archived", "fork", "empty", "private"))]
    rows.sort(key=lambda r: (-int(r["stars"]), r["repo"].lower()))
    top, rest = rows[:TOP], sorted(rows[TOP:], key=lambda r: r["repo"].lower())
    picked = random.Random(SEED).sample(rest, RANDOM)
    return len(rows), [dict(stratum="top", **r) for r in top] + [dict(stratum="random", **r) for r in picked]


def fetch(r):
    out = HERE / "cache/src" / (r["repo"].replace("/", "__") + ".json")
    if out.exists():
        return r["repo"], json.loads(out.read_text("utf8"))
    url = f"https://codeload.github.com/{r['repo']}/tar.gz/{r['commit']}"
    for attempt in range(4):
        try:
            files = {}
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mcp-census"}), timeout=90) as resp, tarfile.open(fileobj=resp, mode="r|gz") as tar:
                for m in tar:  # members are read into memory and never unpacked to disk
                    rel = m.name.split("/", 1)[-1]
                    if m.isfile() and m.size <= MAX_FILE and wanted(rel):
                        files[rel] = tar.extractfile(m).read().decode("utf8", "replace")
            out.write_text(json.dumps(files), "utf8")
            return r["repo"], files
        except Exception as e:
            err = e
            time.sleep(3 * (attempt + 1))
    print("FAILED", r["repo"], err, file=sys.stderr)
    return r["repo"], None


if __name__ == "__main__":
    (HERE / "cache/src").mkdir(parents=True, exist_ok=True)
    eligible, sample = draw()
    with ThreadPoolExecutor(10) as ex:
        got = dict(ex.map(fetch, sample))
    # PostHog declares annotations in JSON next to the code. Without these files they would be miscounted as missing.
    ph = next((r for r in sample if r["repo"] == "PostHog/posthog"), None)
    if ph:
        defs = {}
        for n in ("tool-definitions.json", "generated-tool-definitions.json"):
            with urllib.request.urlopen(f"https://raw.githubusercontent.com/{ph['repo']}/{ph['commit']}/services/mcp/schema/{n}", timeout=60) as resp:
                defs.update(json.load(resp))
        (HERE / "cache/extra").mkdir(exist_ok=True)
        (HERE / "cache/extra/posthog.json").write_text(json.dumps(defs), "utf8")
    for r in sample:
        f = got[r["repo"]]
        r["source_files"] = "" if f is None else len(f)
    with open(HERE / "data/sample.csv", "w", newline="", encoding="utf8") as fh:
        w = csv.DictWriter(fh, fieldnames=list(sample[0]), lineterminator="\n"); w.writeheader(); w.writerows(sample)
    s = json.loads((HERE / "data/frame-summary.json").read_text())
    s.update(eligible_repos=eligible, sampled=len(sample), download_failed=sum(v is None for v in got.values()), no_source_files=sum(v == {} for v in got.values()))
    (HERE / "data/frame-summary.json").write_text(json.dumps(s, indent=2) + "\n")
    print(s)
