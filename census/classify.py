"""Label every extracted tool by rule, then apply the reader's corrections. Writes data/tools.csv."""
import csv, re
from pathlib import Path

HERE = Path(__file__).parent
WRITE = set("""create add update delete remove set send post put patch insert upsert edit modify write save store upload import publish unpublish schedule cancel pay charge
refund transfer buy sell submit approve reject deny archive unarchive restore move rename duplicate merge assign unassign enable disable start stop restart pause resume run
execute exec trigger deploy install uninstall register unregister invite revoke rotate reset clear close open reopen complete finish mark unmark tag untag label link unlink attach detach
connect disconnect sync push commit reply comment react follow unfollow like subscribe unsubscribe grant append replace apply launch kill terminate spawn click type press navigate drag
copy destroy drop purge lock unlock pin unpin star vote claim release acknowledge ack ban unban block unblock record log generate regenerate mint sign withdraw deposit stake
swap borrow repay place book reserve void redeem settle dispatch emit broadcast notify share unshare download capture train init initialize setup configure config activate deactivate
fill scroll hover tap swipe reboot shutdown ingest index reindex promote rollback revert undo redo queue enqueue dequeue retry rerun forget remember learn mute unmute convert transcribe clone
accept decline confirm resolve reorder split join leave request report flag snooze dismiss materialize handoff hire delegate negotiate order process draft vote rate""".split())
READ = set("""get list search find read fetch query describe show view check inspect analyze analyse compare count lookup status preview validate verify calculate compute estimate explain
summarize summary diff is has can browse discover explore info stats statistics metrics health history timeseries retrieve select detect monitor watch wait poll ping test audit scan
recommend suggest lint parse decode encode format trace profile measure rank evaluate score which whoami help docs guide schema capabilities ls cat grep head tail tree peek
load overview top latest recent trending forecast predict resolve_id simulate review assess quote price screen vet identify classify extract download export convert render""".split())
STOP = {"by", "for", "from", "to", "of", "in", "on", "the", "a", "an", "and", "with", "all", "new", "bulk", "batch", "multiple", "many", "id", "ids", "async", "my", "partial", "tool", "now", "single", "v2", "v1", "details", "detail", "item", "items"}
UNDO = {"create": "delete remove cancel archive destroy close revoke void deactivate unregister", "add": "remove delete", "insert": "delete remove", "upload": "delete remove", "post": "delete remove", "write": "delete remove",
        "save": "delete remove", "store": "delete remove forget", "schedule": "cancel unschedule delete", "send": "unsend recall cancel", "enable": "disable", "disable": "enable", "start": "stop cancel terminate kill close", "stop": "start", "pause": "resume",
        "resume": "pause", "archive": "unarchive restore", "unarchive": "archive", "delete": "restore undelete", "remove": "add restore", "link": "unlink", "unlink": "link", "attach": "detach", "detach": "attach", "assign": "unassign", "lock": "unlock",
        "unlock": "lock", "pin": "unpin", "unpin": "pin", "subscribe": "unsubscribe", "unsubscribe": "subscribe", "follow": "unfollow", "connect": "disconnect", "disconnect": "connect", "register": "unregister deregister remove delete", "invite": "revoke remove cancel",
        "charge": "refund void", "pay": "refund void", "place": "cancel", "submit": "cancel withdraw", "open": "close", "close": "open reopen", "install": "uninstall remove", "publish": "unpublish", "share": "unshare revoke", "mark": "unmark", "tag": "untag",
        "launch": "stop close terminate", "spawn": "terminate stop kill", "activate": "deactivate", "deactivate": "activate", "claim": "release", "block": "unblock", "remember": "forget", "import": "delete remove", "duplicate": "delete remove", "clone": "delete remove", "copy": "delete remove", "deploy": "rollback delete undeploy"}
KEY = re.compile(r"^(idempot\w*|client_?(request|token|mutation|operation|order)_?(id|key|token)?|dedup\w*_?(key|id|keys)|pregenerated_?id)$", re.I)
FIELDS = ["write", "accepts_key", "has_lookup", "has_compensation"]


def words(name):
    s = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    return [w.lower() for w in re.split(r"[_\-./\s]+", s) if w]


def stem(w):
    if len(w) > 4 and w.endswith("ies"): return w[:-3] + "y"
    return w[:-1] if len(w) > 3 and w.endswith("s") and not w.endswith("ss") else w


def verb_of(name, desc):
    ws = words(name)
    if ws and ws[0] in READ and ws[0] not in WRITE: return ws[0], False
    if ws and ws[0] in WRITE: return ws[0], True
    for w in reversed(ws):  # names such as tasks-create put the verb last
        if w in WRITE and w not in ("log", "report", "order", "index", "config", "tag", "label", "comment", "share", "record", "request", "process", "draft", "queue", "block", "link", "schedule", "import", "type", "sign", "book"): return w, True
        if w in READ: return w, False
    m = re.match(r"\W*([A-Za-z]+)", desc)
    d = m[1].lower() if m else ""
    for form in (d, d[:-1], d[:-2], d[:-3] + "y"):
        if form in READ and form not in WRITE: return form, False
        if form in WRITE: return form, True
    return "", False


def nouns(name):
    return {stem(w) for w in words(name) if w not in STOP and w not in WRITE | READ} or {stem(w) for w in words(name)[1:]}


def label(rows):
    by = {}
    for r in rows:
        r["verb"], r["_w"] = verb_of(r["tool"], r["description"])
        r["_n"] = nouns(r["tool"]); by.setdefault(r["repo"], []).append(r)
    review = {}
    f = HERE / "data/review.csv"
    if f.exists():
        for x in csv.DictReader(open(f, encoding="utf8")): review[(x["repo"], x["tool"], x["field"])] = x["value"]
    f = HERE / "data/corrections.csv"  # found after the second labeller's run. These win over the earlier reading.
    if f.exists():
        for x in csv.DictReader(open(f, encoding="utf8")): review[(x["repo"], x["tool"], x["field"])] = x["now"]
    for r in rows:
        r["write_rule"] = "yes" if r["_w"] else "no"
        r["write"] = review.get((r["repo"], r["tool"], "write"), r["write_rule"])
    for r in rows:
        w = r["write"] == "yes"
        peers = [p for p in by[r["repo"]] if p is not r]
        params = r["params"].split()
        out = dict(accepts_key="yes" if any(KEY.match(p) for p in params) else "no",
                   has_lookup="yes" if any(p["write"] == "no" and r["_n"] & p["_n"] for p in peers) else "no",
                   has_compensation="yes" if any(p["write"] == "yes" and p["verb"] in UNDO.get(r["verb"], "").split() and r["_n"] & p["_n"] for p in peers) else "no")
        for k, v in out.items(): r[k] = review.get((r["repo"], r["tool"], k), v) if w else ""
        r["idempotent_claim"] = review.get((r["repo"], r["tool"], "idempotent_claim"), "") if w and r["idempotentHint"] == "true" else ""
    return rows


COLS = ["stratum", "repo", "tool", "path", "line", "verb", "write_rule", "write", "params", "accepts_key", "has_lookup", "has_compensation", "readOnlyHint", "destructiveHint", "idempotentHint", "idempotent_claim"]

if __name__ == "__main__":
    rows = label(list(csv.DictReader(open(HERE / "cache/tools-raw.csv", encoding="utf8"))))
    with open(HERE / "data/tools.csv", "w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, fieldnames=COLS, extrasaction="ignore", lineterminator="\n"); w.writeheader(); w.writerows(rows)
    print({s: (sum(r["stratum"] == s for r in rows), sum(r["stratum"] == s and r["write"] == "yes" for r in rows)) for s in ("top", "random")})
