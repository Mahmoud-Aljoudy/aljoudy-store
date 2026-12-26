#!/usr/bin/env python3
"""Export the PUBLIC product catalog from Firestore (anonymous REST read, same as the storefront)
to store/catalog.json + store/catalog-meta.json. Skips the product listing (490 reads) unless
settings/store.catalogVer changed since the last export. Emits a bounded outcome for the
existing Actions workflow; a catalog prepared here has not been published to Hosting."""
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
    os.makedirs(os.path.join(ROOT, "img", "c"), exist_ok=True)
    path = os.path.join(ROOT, "img", "c", name)
    if not os.path.exists(path):
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(raw)).convert("RGB"); im.thumbnail((640, 640))
            im.save(path, "JPEG", quality=72, optimize=True, progressive=True)
        except Exception:
            open(path, "wb").write(raw)
    return "/img/c/" + name
OUTCOME_MESSAGES = {
    "unchanged": "The catalog data is current. Checking for eligible file changes.",
    "settings_only": "Prepared updated settings. This does not verify Hosting publication.",
    "catalog_ready": "Prepared a catalog and settings. This does not verify Hosting publication.",
    "skipped_throttled": "Skipped: Firestore throttled the export (HTTP 429). No changes will be published.",
    "skipped_unavailable": "Skipped: Firestore was temporarily unavailable (HTTP 503). No changes will be published.",
    "refused": "Refused: too few products to safely replace the catalog. No changes will be published.",
    "failed": "Export failed before it could safely prepare the catalog. No changes will be published.",
}
def main():
    try:
        outcome = run()
    except urllib.error.HTTPError as e:
        outcome = {429: "skipped_throttled", 503: "skipped_unavailable"}.get(e.code, "failed")
        print("export stopped: HTTP", e.code)
    except Exception as e:
        outcome = "failed"
        print("export stopped:", type(e).__name__)
    outcome = outcome if outcome in OUTCOME_MESSAGES else "failed"
    message = OUTCOME_MESSAGES[outcome]
    print("Export outcome:", outcome, "|", message)
    if os.environ.get("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as f:
            f.write(f"outcome={outcome}\n")
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as f:
            f.write(f"### Catalog export outcome\n\n{message}\n")
    if outcome in ("skipped_throttled", "skipped_unavailable", "refused"):
        print(f"::warning title=Catalog export not published::{message}")
    return 1 if outcome == "failed" else 0
def run():
    import time
    started = int(time.time() * 1000)
    force = "--force" in sys.argv
    s = get(f"{BASE}/settings/store")
    ver = str(val(s["fields"]["catalogVer"])) if "catalogVer" in s.get("fields", {}) else ""
    mp = os.path.join(ROOT, "catalog-meta.json")
    old = {}
    if os.path.exists(mp): old = json.load(open(mp))
    sdict = {k: val(v) for k, v in s.get("fields", {}).items() if k not in ("livePrices", "liveEdits", "liveDel", "offersT", "notifyWebhook") and not any(x in k.lower() for x in ("webhook","token","secret","password"))}  # livePrices is read live by the store, not published
    for o in (sdict.get("offers") or []):  # offer images uploaded from admin are base64: save as files, publish URLs
        if isinstance(o, dict) and o.get("image"): o["image"] = externalize(o["image"])
    if not force and ver and old.get("ver") == ver:
        if old.get("settings") == sdict:
            print("unchanged", ver); return "unchanged"
        # only store settings changed: refresh meta without re-reading products (1 read instead of ~550)
        json.dump({"ver": ver, "count": old.get("count"), "settings": sdict, "exportedAt": old.get("exportedAt", 0)}, open(mp, "w"), ensure_ascii=False)
        print("settings-only", ver); return "settings_only"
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
        # Pricing rule: the real sale price is the basis and never changes here.
        # discount is an amount in EGP; recompute it (and clear a bogus before-price)
        # from price/oldPrice so the displayed % always matches the two prices.
        _price = g.get("price") if isinstance(g.get("price"), (int, float)) else 0
        _old = g.get("oldPrice") if isinstance(g.get("oldPrice"), (int, float)) else 0
        if _price > 0 and _old > _price:
            g["discount"] = _old - _price
        else:
            g["oldPrice"] = 0
            g["discount"] = 0
        if "image" in g: g["image"] = externalize(g["image"])
        if isinstance(g.get("images"), list): g["images"] = [externalize(x) for x in g["images"]]
        out.append(g)
    missing = [p.get("image") for p in out if isinstance(p.get("image"), str) and p["image"].startswith("/img/") and not os.path.exists(os.path.join(ROOT, p["image"].lstrip("/")))]
    if missing:
        print("refusing: missing image files", missing[:5]); return "refused"
    if len(out) < 50:  # sanity: never publish a truncated catalog
        print("refusing: only", len(out), "products"); return "refused"
    json.dump(out, open(os.path.join(ROOT, "catalog.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"ver": ver, "count": len(out), "settings": sdict, "exportedAt": started}, open(mp, "w"), ensure_ascii=False)
    print("changed", ver, len(out))
    return "catalog_ready"

if __name__ == "__main__":
    sys.exit(main())
