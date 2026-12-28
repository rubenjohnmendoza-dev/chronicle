"""Find MCP tools in saved source with tree-sitter. Reads text only. Writes data/tools.csv."""
import csv, json, re, sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path, PurePosixPath

import tree_sitter_python as tsp
import tree_sitter_typescript as tst
from tree_sitter import Language, Parser

HERE = Path(__file__).parent
MCP = re.compile(r"@modelcontextprotocol/|\bfastmcp\b|\bfrom mcp\b|\bimport mcp\b|mcp\.server|mcp-framework|@mastra/mcp|mcp-handler|[\"']tools/(?:list|call)[\"']", re.I)
HINTS = ("readOnlyHint", "destructiveHint", "idempotentHint", "openWorldHint")
SNAKE = {"read_only_hint": "readOnlyHint", "destructive_hint": "destructiveHint", "idempotent_hint": "idempotentHint", "open_world_hint": "openWorldHint"}
SCHEMA_KEYS = ("inputSchema", "input_schema", "parameters", "schema", "paramsSchema", "input", "argsSchema")
NAME_OK = re.compile(r"^[A-Za-z][\w.\-/]{1,80}$")


KEYLIKE = re.compile(r"\b\w*(?:idempoten|dedup|de_dup|client_?(?:request|token|ref|order|transaction|mutation|operation)_?(?:id|token|key|ref)|request_?(?:id|token|key)\b|external_?(?:id|ref)|nonce|operation_?id|transaction_?ref|pregenerated)\w*", re.I)


def text(n): return n.text.decode("utf8", "replace")


def walk(n):
    stack = [n]
    while stack:
        x = stack.pop()
        yield x
        stack.extend(reversed(x.named_children))


def string(n):
    """The value of a plain string, or of strings joined with +. None for anything computed."""
    if n is None: return None
    if n.type in ("string", "template_string"):
        if any(c.type in ("template_substitution", "interpolation") for c in n.named_children): 
            return None if n.type == "string" else text(n).strip("`")
        t = text(n)
        t = re.sub(r"^[rbuRBU]*", "", t) if t[:1] not in "\"'`" else t
        for q in ('"""', "'''", '"', "'", "`"):
            if t.startswith(q) and t.endswith(q): return t[len(q):-len(q)]
        return t
    if n.type in ("binary_expression", "binary_operator", "concatenated_string", "parenthesized_expression"):
        parts = [string(c) for c in n.named_children]
        return "".join(p for p in parts if p) if any(parts) else None
    return None


class Repo:
    def __init__(self, files):
        self.trees, self.consts = {}, {}
        self.mcp_files = {p for p, t in files.items() if MCP.search(t)}
        dirs = {str(PurePosixPath(p).parent) for p in self.mcp_files}
        ts, tsx, py = Parser(Language(tst.language_typescript())), Parser(Language(tst.language_tsx())), Parser(Language(tsp.language()))
        for p, t in files.items():
            parents = {str(q) for q in PurePosixPath(p).parents}
            if not (parents & dirs): continue
            parser = py if p.endswith(".py") else tsx if p.endswith(("x", ".js", ".mjs", ".cjs")) else ts
            root = parser.parse(t.encode("utf8", "replace")).root_node
            self.trees[p] = root
            for n in walk(root):
                if n.type == "variable_declarator" and (v := n.child_by_field_name("value")) is not None:
                    k = text(n.child_by_field_name("name"))
                elif n.type == "assignment" and (v := n.child_by_field_name("right")) is not None:
                    k = text(n.child_by_field_name("left"))
                else: continue
                self.consts.setdefault((p, k), v); self.consts.setdefault(k, v)

    def deref(self, path, n, depth=0):
        while n is not None and n.type in ("as_expression", "satisfies_expression", "parenthesized_expression", "non_null_expression") and n.named_children: n = n.named_children[0]
        if n is not None and n.type in ("identifier", "shorthand_property_identifier") and depth < 5:
            v = self.consts.get((path, text(n))) or self.consts.get(text(n))
            return self.deref(path, v, depth + 1) if v is not None else n
        return n

    def pairs(self, path, obj, depth=0):
        """Key to value for a JS object or a Python dict. Follows spreads of named constants."""
        out = {}
        for c in obj.named_children:
            if c.type == "pair":
                k = c.child_by_field_name("key"); out[(string(k) or text(k)).strip("\"'")] = c.child_by_field_name("value")
            elif c.type == "shorthand_property_identifier": out[text(c)] = c
            elif c.type == "method_definition": out[text(c.child_by_field_name("name"))] = c
            elif c.type in ("spread_element", "dictionary_splat") and c.named_children and depth < 4:
                v = self.deref(path, c.named_children[0])
                if v is not None and v.type in ("object", "dictionary"): out.update(self.pairs(path, v, depth + 1))
        return out

    def params(self, path, n, depth=0):
        """Parameter names from JSON Schema, a zod shape or a zod object. None when they can't be read."""
        n = self.deref(path, n)
        if n is None or depth > 6: return None
        if n.type in ("object", "dictionary"):
            p = self.pairs(path, n)
            if "properties" in p: return self.params(path, p["properties"], depth + 1)
            if text(p["type"]).strip("\"'") == "object" if "type" in p else False: return []
            return list(p)
        if n.type in ("call_expression", "call"):
            found, any_ = [], False
            fn, args = n.child_by_field_name("function"), n.child_by_field_name("arguments")
            if fn is not None and fn.type in ("member_expression", "attribute"):
                o = fn.child_by_field_name("object")
                if o is not None and text(o) not in ("z", "zod", "v", "t", "Type", "s") and (r := self.params(path, o, depth + 1)) is not None: found += r; any_ = True
            for a in (args.named_children if args is not None else []):
                a2 = self.deref(path, a)
                if a2 is not None and a2.type in ("object", "call_expression", "dictionary") and (r := self.params(path, a2, depth + 1)) is not None: found += r; any_ = True
            return found if any_ else None
        return None

    def hints(self, path, n):
        n = self.deref(path, n)
        out = {}
        if n is None: return out
        if n.type in ("object", "dictionary"): items = self.pairs(path, n).items()
        elif n.type == "call":
            items = [(text(a.child_by_field_name("name")), a.child_by_field_name("value")) for a in n.child_by_field_name("arguments").named_children if a.type == "keyword_argument"]
        elif n.type == "call_expression":
            items = [kv for a in n.child_by_field_name("arguments").named_children if (d := self.deref(path, a)) is not None and d.type == "object" for kv in self.pairs(path, d).items()]
        else: return out
        for k, v in items:
            k = SNAKE.get(k, k)
            if k in HINTS and v is not None:
                v = self.deref(path, v)
                out[k] = {"true": "true", "false": "false"}.get(text(v).lower(), "computed")
        return out

    def from_object(self, path, obj, need_schema=True):
        p = self.pairs(path, obj)
        name = string(self.deref(path, p.get("name")))
        cfg = self.deref(path, p.get("config"))
        if cfg is not None and cfg.type == "object": p = {**self.pairs(path, cfg), **p}
        key = next((k for k in SCHEMA_KEYS if k in p), None)
        if not name or not NAME_OK.match(name) or (need_schema and (key is None or key == "input")): return None
        return dict(name=name, description=string(self.deref(path, p.get("description"))) or "", params=self.params(path, p[key]) if key else None, hints=self.hints(path, p.get("annotations")))

    def keylike(self, path, n):
        """Key-like words in a tool's own source and in every named definition it reaches, three steps deep."""
        found, seen, todo = set(), set(), [(n, 0)]
        while todo:
            x, d = todo.pop()
            found |= {m.group(0) for m in KEYLIKE.finditer(text(x))}
            if d == 3: continue
            for c in walk(x):
                if c.type == "identifier" and (k := text(c)) not in seen:
                    seen.add(k)
                    v = self.consts.get((path, k)) or self.consts.get(k)
                    if v is not None and v.end_byte - v.start_byte < 20000 and re.search(r"schema|args|input|param|shape|props|field", k, re.I): todo.append((v, d + 1))
        return " ".join(sorted(found))

    def tools(self):
        for path, root in self.trees.items():
            js = not path.endswith(".py")
            for n in walk(root):
                t = None
                if js and n.type == "call_expression": t = self.js_call(path, n)
                elif js and n.type == "object":
                    p = {text(c.child_by_field_name("key")).strip("\"'") for c in n.named_children if c.type == "pair"}
                    if "name" in p and (p & {"inputSchema", "input_schema"} or (p & {"parameters", "schema", "config"} and p & {"execute", "handler", "callback"})): t = self.from_object(path, n)
                elif not js and n.type == "decorated_definition": t = self.py_def(path, n)
                elif not js and n.type == "call": t = self.py_call(path, n)
                elif not js and n.type == "dictionary":
                    p = self.pairs(path, n)
                    if "name" in p and ("inputSchema" in p or "input_schema" in p): t = self.from_object(path, n)
                if t: yield dict(path=path, keylike=self.keylike(path, n), line=n.start_point[0] + 1, end=n.end_point[0] + 1, **t)

    def js_call(self, path, n):
        fn = n.child_by_field_name("function")
        prop = text(fn.child_by_field_name("property")) if fn.type == "member_expression" else text(fn) if fn.type == "identifier" else ""
        if not re.fullmatch(r"tool|addTool|\w*(?:register|define|create|add)\w*Tool", prop) or (prop == "tool" and fn.type == "identifier"): return None
        args = [a for a in n.child_by_field_name("arguments").named_children if a.type != "comment"]
        i = next((i for i, a in enumerate(args[:3]) if (s := string(self.deref(path, a))) and NAME_OK.match(s)), None)
        if i is None:
            for a in args[:2]:
                d = self.deref(path, a)
                if d is not None and d.type == "object" and (t := self.from_object(path, d, need_schema=False)): return t
            return None
        name, desc, params, hints = string(self.deref(path, args[i])), "", None, {}
        for a in args[i + 1:]:
            d = self.deref(path, a)
            if d is None: continue
            if (s := string(d)) is not None: desc = desc or s; continue
            if d.type == "object":
                p = self.pairs(path, d)
                if any(h in p for h in HINTS): hints = self.hints(path, d); continue
                key = next((k for k in SCHEMA_KEYS if k in p), None)
                if "description" in p and (key or "annotations" in p or "title" in p or len(p) == 1) and string(self.deref(path, p["description"])) is not None:
                    desc = string(self.deref(path, p["description"])) or ""; hints = self.hints(path, p.get("annotations"))
                    params = self.params(path, p[key]) if key else []
                elif params is None: params = self.params(path, d)
            elif d.type == "call_expression" and params is None: params = self.params(path, d)
        if len(args) == i + 1: return None
        return dict(name=name, description=desc, params=params, hints=hints)

    def py_def(self, path, n):
        f = n.child_by_field_name("definition")
        if f is None or f.type != "function_definition": return None
        for d in (c for c in n.named_children if c.type == "decorator"):
            e = d.named_children[0]
            call = e if e.type == "call" else None
            head = text(call.child_by_field_name("function") if call else e)
            if not re.search(r"(?:^|[._])tool$", head) or (head == "tool" and path not in self.mcp_files): continue
            name, desc, hints = text(f.child_by_field_name("name")), None, {}
            for a in (call.child_by_field_name("arguments").named_children if call else []):
                if a.type == "keyword_argument":
                    k, v = text(a.child_by_field_name("name")), a.child_by_field_name("value")
                    if k == "name": name = string(self.deref(path, v)) or name
                    elif k == "description": desc = string(self.deref(path, v))
                    elif k == "annotations": hints = self.hints(path, v)
                elif a.type == "string" and NAME_OK.match(string(a) or ""): name = string(a)
            if desc is None:
                b = f.child_by_field_name("body").named_children
                desc = string(b[0].named_children[0]) if b and b[0].type == "expression_statement" and b[0].named_children else ""
            params = []
            for p in f.child_by_field_name("parameters").named_children:
                q = p.child_by_field_name("name") or (p if p.type == "identifier" else p.named_children[0] if p.named_children else None)
                if q is not None and p.type not in ("comment", "keyword_separator", "positional_separator") and "Context" not in text(p) and text(q) not in ("self", "ctx", "context"): params.append(text(q))
            return dict(name=name, description=desc or "", params=params, hints=hints)
        return None

    def py_call(self, path, n):
        fn = text(n.child_by_field_name("function"))
        if not re.search(r"(?:^|\.)Tool$", fn): return None
        kw = {text(a.child_by_field_name("name")): a.child_by_field_name("value") for a in n.child_by_field_name("arguments").named_children if a.type == "keyword_argument"} if n.child_by_field_name("arguments") else {}
        name = string(self.deref(path, kw.get("name")))
        key = "inputSchema" if "inputSchema" in kw else "input_schema" if "input_schema" in kw else None
        if not name or not key: return None
        return dict(name=name, description=string(self.deref(path, kw.get("description"))) or "", params=self.params(path, kw[key]), hints=self.hints(path, kw.get("annotations")))


def one(repo):
    files = json.loads((HERE / "cache/src" / (repo.replace("/", "__") + ".json")).read_text("utf8"))
    r = Repo(files)
    best = {}
    for t in r.tools():
        # The same tool is often written twice, as a definition and a registration. Keep the fuller one.
        score = (t["params"] is not None, len(t["hints"]), len(t["description"]))
        if t["name"] not in best or score > best[t["name"]][0]: best[t["name"]] = (score, t)
    return repo, bool(r.trees), sorted((t for _, t in best.values()), key=lambda t: (t["path"], t["line"]))


def main():
    sample = list(csv.DictReader(open(HERE / "data/sample.csv", encoding="utf8")))
    rows, none = [], []
    with ProcessPoolExecutor(8) as ex:
        for s, (repo, mcp, tools) in zip(sample, ex.map(one, [s["repo"] for s in sample])):
            if not tools: none.append((s["stratum"], repo, "uses MCP but no tool was extracted" if mcp else "no MCP code found in the files read"))
            for t in tools:
                rows.append(dict(stratum=s["stratum"], repo=repo, tool=t["name"], path=t["path"], line=t["line"], end=t["end"],
                                 keylike=t["keylike"], params="?" if t["params"] is None else " ".join(dict.fromkeys(t["params"])), **{h: t["hints"].get(h, "") for h in HINTS},
                                 description=re.sub(r"\s+", " ", t["description"])[:300]))
    with open(HERE / "cache/tools-raw.csv", "w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n"); w.writeheader(); w.writerows(rows)
    with open(HERE / "data/no-tools.csv", "w", newline="", encoding="utf8") as f:
        w = csv.writer(f, lineterminator="\n"); w.writerow(["stratum", "repo", "reason"]); w.writerows(none)
    # PostHog keeps descriptions and annotations in one JSON file next to the code, at the same pinned commit.
    extra = HERE / "cache/extra/posthog.json"
    defs = json.loads(extra.read_text("utf8")) if extra.exists() else {}
    for r in rows:
        if r["repo"] == "PostHog/posthog" and (d := defs.get(r["tool"])):
            r["description"] = r["description"] or re.sub(r"\s+", " ", d.get("description") or "")[:300]
            for h in HINTS:
                if h in (d.get("annotations") or {}): r[h] = str(d["annotations"][h]).lower()
    with open(HERE / "cache/tools-raw.csv", "w", newline="", encoding="utf8") as f:
        w = csv.DictWriter(f, fieldnames=list(rows[0]), lineterminator="\n"); w.writeheader(); w.writerows(rows)
    print(len(rows), "tools;", len({r["repo"] for r in rows}), "repos with tools;", len(none), "without;", sum(r["params"] == "?" for r in rows), "unreadable params")


if __name__ == "__main__": main()
