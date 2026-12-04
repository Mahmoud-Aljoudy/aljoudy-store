#!/usr/bin/env python3
"""Export the PUBLIC product catalog from Firestore (anonymous REST read, same as the storefront)
to store/catalog.json + store/catalog-meta.json. Skips the product listing (490 reads) unless
settings/store.catalogVer changed since the last export. Exit 0 always; prints 'changed' when files were written."""
import json, os, sys, base64, hashlib, io, urllib.request, urllib.parse
BASE = "https://firestore.googleapis.com/v1/projects/aljoudy-58c8d/databases/(default)/documents"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "store")
FIELDS = ["badge","category","code","colors","description","discount","group","icon","id","image","images",
          "name","oldPrice","price","section","sizes","stock","sub","variants","visible"]  # public fields only
def get(url):
    import time
    for i in range(12):
        try:
            with urllib.request.urlopen(url, timeout=60) as r: return json.load(r)
        except urllib.error.HTTPError as e:
            if e.code not in (429, 503) or i == 11: raise
            time.sleep(5 + i * 3)
def val(v):
    k, x = next(iter(v.items()))
    if k == "nullValue": return None
    if k == "integerValue": return int(x)
    if k == "doubleValue": return x
    if k == "arrayValue": return [val(i) for i in x.get("values", [])]
    if k == "mapValue": return {a: val(b) for a, b in x.get("fields", {}).items()}
    return x
def externalize(u):
    """Raster data: URIs (admin-uploaded base64 photos) are too heavy for the catalog: save as a file, return its absolute URL."""
    if not (isinstance(u, str) and u.startswith("data:image/") and ";base64," in u and not u.startswith("data:image/svg")):
        return u
    raw = base64.b64decode(u.split(";base64,", 1)[1])
    name = "ex-" + hashlib.sha1(raw).hexdigest()[:12] + ".jpg"
    path = os.path.join(ROOT, "img", name)
    if not os.path.exists(path):
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(raw)).convert("RGB"); im.thumbnail((640, 640))
            im.save(path, "JPEG", quality=72, optimize=True, progressive=True)
        except Exception:
            open(path, "wb").write(raw)
    return "https://aljoudy2026.web.app/img/" + name
def main():
    try: run()
    except Exception as e: print("export skipped:", e)
def run():
    import time
    started = int(time.time() * 1000)
    force = "--force" in sys.argv
    s = get(f"{BASE}/settings/store")
    ver = str(val(s["fields"]["catalogVer"])) if "catalogVer" in s.get("fields", {}) else ""
    mp = os.path.join(ROOT, "catalog-meta.json")
    old = {}
    if os.path.exists(mp): old = json.load(open(mp))
    sdict = {k: val(v) for k, v in s.get("fields", {}).items() if k not in ("livePrices", "liveEdits", "liveDel", "offersT", "notifyWebhook")}  # livePrices is read live by the store; notifyWebhook holds the bot token - never publish
    for o in (sdict.get("offers") or []):  # offer images uploaded from admin are base64: save as files, publish URLs
        if isinstance(o, dict) and o.get("image"): o["image"] = externalize(o["image"])
    if not force and ver and old.get("ver") == ver:
        if old.get("settings") == sdict:
            print("unchanged", ver); return
        # only store settings changed: refresh meta without re-reading products (1 read instead of ~550)
        json.dump({"ver": ver, "count": old.get("count"), "settings": sdict, "exportedAt": old.get("exportedAt", 0)}, open(mp, "w"), ensure_ascii=False)
        print("settings-only", ver); return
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
        g = {k: f[k] for k in FIELDS if k in f}
        if "image" in g: g["image"] = externalize(g["image"])
        if isinstance(g.get("images"), list): g["images"] = [externalize(x) for x in g["images"]]
        out.append(g)
    if len(out) < 50:  # sanity: never publish a truncated catalog
        print("refusing: only", len(out), "products"); return
    json.dump(out, open(os.path.join(ROOT, "catalog.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"ver": ver, "count": len(out), "settings": sdict, "exportedAt": started}, open(mp, "w"), ensure_ascii=False)
    print("changed", ver, len(out))
main()
