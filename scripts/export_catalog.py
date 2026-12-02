#!/usr/bin/env python3
"""Export the PUBLIC product catalog from Firestore (anonymous REST read, same as the storefront)
to store/catalog.json + store/catalog-meta.json. Skips the product listing (490 reads) unless
settings/store.catalogVer changed since the last export. Exit 0 always; prints 'changed' when files were written."""
import json, os, sys, urllib.request, urllib.parse
BASE = "https://firestore.googleapis.com/v1/projects/aljoudy-58c8d/databases/(default)/documents"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "store")
FIELDS = ["badge","category","code","colors","description","discount","group","icon","id","image","images",
          "name","oldPrice","price","section","sizes","stock","sub","visible"]  # public fields only
def get(url):
    with urllib.request.urlopen(url, timeout=60) as r: return json.load(r)
def val(v):
    k, x = next(iter(v.items()))
    if k == "nullValue": return None
    if k == "integerValue": return int(x)
    if k == "doubleValue": return x
    if k == "arrayValue": return [val(i) for i in x.get("values", [])]
    if k == "mapValue": return {a: val(b) for a, b in x.get("fields", {}).items()}
    return x
def main():
    try: run()
    except Exception as e: print("export skipped:", e)
def run():
    force = "--force" in sys.argv
    s = get(f"{BASE}/settings/store")
    ver = str(val(s["fields"]["catalogVer"])) if "catalogVer" in s.get("fields", {}) else ""
    mp = os.path.join(ROOT, "catalog-meta.json")
    old = {}
    if os.path.exists(mp): old = json.load(open(mp))
    if not force and ver and old.get("ver") == ver:
        print("unchanged", ver); return
    docs, tok = [], ""
    while True:
        u = f"{BASE}/products?pageSize=300" + (f"&pageToken={urllib.parse.quote(tok)}" if tok else "")
        r = get(u); docs += r.get("documents", []); tok = r.get("nextPageToken", "")
        if not tok: break
    out = []
    for d in docs:
        f = {a: val(b) for a, b in d.get("fields", {}).items()}
        if f.get("visible") is False or f.get("demo"): continue
        f["id"] = d["name"].rsplit("/", 1)[1]
        out.append({k: f[k] for k in FIELDS if k in f})
    if len(out) < 50:  # sanity: never publish a truncated catalog
        print("refusing: only", len(out), "products"); return
    json.dump(out, open(os.path.join(ROOT, "catalog.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"ver": ver, "count": len(out)}, open(mp, "w"))
    print("changed", ver, len(out))
main()
