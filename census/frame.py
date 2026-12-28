"""List the official MCP registry, then add GitHub facts. Writes data/frame.csv.

Pages are fetched from many starting points at once. A worker stops when it meets the first
server of any other worker, so the result doesn't depend on how the registry sorts names.
"""
import csv, json, re, string, subprocess, sys, time, urllib.parse, urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).parent
CACHE = HERE / "cache"
API = "https://registry.modelcontextprotocol.io/v0/servers?limit=100&version=latest"


def page(cursor):
    url = API + ("&cursor=" + urllib.parse.quote(cursor) if cursor else "")
    for attempt in range(6):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": "mcp-census"}), timeout=40) as r:
                return json.load(r)
        except Exception as e:
            err = e
            time.sleep(2 * (attempt + 1))
    raise RuntimeError(f"registry page failed after retries: {cursor!r}: {err}")


def registry():
    out = CACHE / "registry.json"
    if out.exists():
        return json.loads(out.read_text("utf8"))
    marks = [""] + [c for c in string.ascii_lowercase] + ["com." + c for c in "cfimpstw"] + ["io.github." + c for c in string.ascii_lowercase + string.ascii_uppercase]
    marks += ["io.github." + a + b for a in "acdjmrs" for b in "ehmr"]
    with ThreadPoolExecutor(10) as ex:
        firsts = list(ex.map(page, marks))
    starts = {p["servers"][0]["server"]["name"] for p in firsts if p["servers"]}
    seen_start, jobs = set(), []
    for p in firsts:
        if p["servers"] and (n := p["servers"][0]["server"]["name"]) not in seen_start:
            seen_start.add(n); jobs.append(p)

    def walk(p):
        got, first = {}, True
        while True:
            for s in p["servers"]:
                n = s["server"]["name"]
                if n in starts and not first:
                    return got
                first = False
                got[n] = (s["server"].get("repository") or {}).get("url") or ""
            cur = p["metadata"].get("nextCursor")
            if not cur:
                return got
            p = page(cur)

    allv = {}
    with ThreadPoolExecutor(10) as ex:
        for g in ex.map(walk, jobs):
            allv.update(g)
    CACHE.mkdir(exist_ok=True)
    out.write_text(json.dumps(allv), "utf8")
    return allv


Q = "isArchived isFork isEmpty isPrivate stargazerCount pushedAt licenseInfo{spdxId} primaryLanguage{name} defaultBranchRef{target{oid}} nameWithOwner"


def github(batch):
    i, repos = batch
    f = CACHE / "gh" / f"{i}.json"
    if f.exists():
        return json.loads(f.read_text("utf8"))
    q = "query{" + " ".join(f'r{k}:repository(owner:{json.dumps(r.split("/")[0])},name:{json.dumps(r.split("/")[1])}){{{Q}}}' for k, r in enumerate(repos)) + "}"
    for attempt in range(6):
        p = subprocess.run(["gh", "api", "graphql", "--input", "-"], input=json.dumps({"query": q}), capture_output=True, text=True, encoding="utf8")
        try:
            data = json.loads(p.stdout)["data"]
            if data is None:
                raise ValueError(p.stdout[:200])
            res = {r: data.get(f"r{k}") for k, r in enumerate(repos)}
            f.write_text(json.dumps(res), "utf8")
            return res
        except Exception as e:
            err = f"{e} {p.stderr[:200]}"
            time.sleep(5 * (attempt + 1))
    raise RuntimeError(f"GitHub batch {i} failed: {err}")


def main():
    t = time.time()
    servers = registry()
    repos = {}
    for n, url in servers.items():
        m = re.match(r"(?:https?://|git\+https://)?(?:www\.)?github\.com/([\w.-]+)/([\w.-]+)", url)
        if m:
            repos.setdefault(f"{m[1]}/{m[2].removesuffix('.git')}".lower(), []).append(n)
    print(f"servers {len(servers)}, repos {len(repos)}, {time.time()-t:.0f}s", flush=True)
    (CACHE / "gh").mkdir(exist_ok=True)
    keys = sorted(repos)
    batches = [(i, keys[i:i + 60]) for i in range(0, len(keys), 60)]
    info = {}
    with ThreadPoolExecutor(6) as ex:
        for r in ex.map(github, batches):
            info.update(r)
    rows = {}
    for r in keys:
        g = info.get(r)
        if not g:
            continue
        name = g["nameWithOwner"]
        ref = g["defaultBranchRef"]
        rows[name] = dict(repo=name, servers=len(repos[r]), stars=g["stargazerCount"], language=(g["primaryLanguage"] or {}).get("name", ""),
                          archived=g["isArchived"], fork=g["isFork"], empty=g["isEmpty"], private=g["isPrivate"],
                          license=(g["licenseInfo"] or {}).get("spdxId", ""), commit=ref["target"]["oid"] if ref else "")
    with open(HERE / "data" / "frame.csv", "w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, fieldnames=list(next(iter(rows.values()))), lineterminator="\n")
        w.writeheader(); w.writerows(rows[k] for k in sorted(rows))
    (HERE / "data" / "frame-summary.json").write_text(json.dumps(dict(
        run_date=time.strftime("%Y-%m-%d"), registry_servers=len(servers), distinct_github_repos=len(repos), resolved_repos=len(rows)), indent=2) + "\n")
    print(f"resolved {len(rows)}, {time.time()-t:.0f}s")


if __name__ == "__main__":
    main()
