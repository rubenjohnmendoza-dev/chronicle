"""Census statistics from data/*.csv. Writes data/summary.json and prints the tables used in the README."""
import csv, json, math, random
from collections import defaultdict
from pathlib import Path

D = Path(__file__).parent / "data"
rows = list(csv.DictReader(open(D / "tools.csv", encoding="utf8")))
sample = list(csv.DictReader(open(D / "sample.csv", encoding="utf8")))


def wilson(k, n):
    if not n: return None
    z, p = 1.959964, k / n
    c, h, d = p + z * z / (2 * n), z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)), 1 + z * z / n
    return [round(max(0, (c - h) / d), 4), round(min(1, (c + h) / d), 4)]


def boot(groups, f, reps=4000):
    """Resample whole repositories, because tools in one repository are alike."""
    rng, keys, out = random.Random(7), list(groups), []
    counts = {k: (sum(map(f, v)), len(v)) for k, v in groups.items()}
    for _ in range(reps):
        a = b = 0
        for k in rng.choices(keys, k=len(keys)): a += counts[k][0]; b += counts[k][1]
        out.append(a / b)
    out.sort()
    return [round(out[int(reps * .025)], 4), round(out[int(reps * .975)], 4)]


TESTS = {
    "accepts an idempotency key": lambda r: r["accepts_key"] == "yes",
    "has a lookup tool (upper bound)": lambda r: r["has_lookup"] == "yes",
    "has an undo tool": lambda r: r["has_compensation"] == "yes",
    "has neither key nor lookup": lambda r: r["accepts_key"] == "no" and r["has_lookup"] == "no",
    "has any annotation": lambda r: any(r[h] for h in ("readOnlyHint", "destructiveHint", "idempotentHint")),
    "declares idempotentHint": lambda r: r["idempotentHint"] != "",
    "claims idempotentHint: true": lambda r: r["idempotentHint"] == "true",
    "declares destructiveHint": lambda r: r["destructiveHint"] != "",
}
out = {}
for s in ("random", "top"):
    R = [r for r in rows if r["stratum"] == s]; W = [r for r in R if r["write"] == "yes"]
    g = defaultdict(list)
    for r in W: g[r["repo"]].append(r)
    n = sum(x["stratum"] == s for x in sample)
    o = dict(repos=n, repos_with_tools=len({r["repo"] for r in R}), tools=len(R), repos_with_writes=len(g), write_tools=len(W), largest_repo_share_of_writes=round(max(map(len, g.values())) / len(W), 3), measures={})
    for name, f in TESTS.items():
        k, rk = sum(map(f, W)), sum(any(map(f, v)) for v in g.values())
        o["measures"][name] = dict(tools=k, share=round(k / len(W), 4), ci_by_repo=boot(g, f), mean_of_repos=round(sum(sum(map(f, v)) / len(v) for v in g.values()) / len(g), 4), repos_with_any=rk, repo_share=round(rk / len(g), 4), repo_ci=wilson(rk, len(g)))
    keyed = [r for r in W if r["accepts_key"] == "yes"]
    claims = [r["idempotent_claim"] for r in W if r["idempotentHint"] == "true"]
    o["idempotent_claims_read"] = {v or "not read": claims.count(v) for v in sorted(set(claims))}
    o["keyed_tools_that_claim_idempotent"] = [sum(r["idempotentHint"] == "true" for r in keyed), len(keyed)]
    o["removal_tools_claiming_not_destructive"] = sum(r["destructiveHint"] == "false" and r["verb"] in ("delete", "remove", "destroy", "purge", "clear", "reset", "drop", "wipe") for r in W)
    o["write_tools_claiming_read_only"] = sum(r["readOnlyHint"] == "true" for r in W)
    out[s] = o
v = list(csv.DictReader(open(D / "validation.csv", encoding="utf8")))
def score(rnd, a, b):
    x = [(r[a], r[b]) for r in v if r["round"] == rnd and r[a] and r[b]]
    tp, fp, fn = (sum(p == q for p in x) for q in (("yes", "yes"), ("no", "yes"), ("yes", "no")))
    return dict(checked=len(x), right_when_yes=f"{tp}/{tp+fp}", found=f"{tp}/{tp+fn}")
out["rule_check"] = dict(write=score("1", "reader_write", "rule_write"), lookup=score("2", "reader_lookup", "rule_lookup"), undo=score("2", "reader_compensation", "rule_compensation"))
out["frame"] = json.loads((D / "frame-summary.json").read_text())
(D / "summary.json").write_text(json.dumps(out, indent=2) + "\n")
print(json.dumps(out, indent=1))
