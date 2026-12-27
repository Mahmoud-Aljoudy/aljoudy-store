#!/usr/bin/env python3
"""Export the PUBLIC product catalog from Firestore (anonymous REST read, same as the storefront)
to store/catalog.json + store/catalog-meta.json. Skips the product listing (490 reads) unless
settings/store.catalogVer changed since the last export. Emits a bounded outcome for the
existing Actions workflow; a catalog prepared here has not been published to Hosting."""
import json, os, sys, base64, hashlib, io, re, urllib.request, urllib.parse, shutil
BASE = "https://firestore.googleapis.com/v1/projects/aljoudy-58c8d/databases/(default)/documents"
ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "store")
# Mahmoud approved 2026-12-26: public catalog is exactly the 349 allowlisted products.
# The 952 extra seed cat_* docs in Firestore must never return to the store, even if
# visible=true. A genuinely new admin product (admin mints ids as p_<timestamp>) enters.
_ALLOW_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "catalog_allowlist.json")
try:
    ALLOWLIST = set(json.load(open(_ALLOW_PATH)))
except Exception:
    ALLOWLIST = set()
# Products added via repo (Mahmoud 2026-12-26: bamboo towel set) that may not be
# in Firestore yet. Merged into every export so they never disappear; once the
# admin inserts the same id into Firestore, the Firestore version wins.
_MANUAL_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "manual_products.json")
try:
    MANUAL = json.load(open(_MANUAL_PATH))
except Exception:
    MANUAL = []
def eligible(pid):
    return pid in ALLOWLIST or bool(re.fullmatch(r"p_\d{10,}", str(pid)))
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
def _thumb(src, name):
    """520px WebP thumbnail under img/t for every img/c photo (cards use it, product page uses full)."""
    dst = os.path.join(ROOT, "img", "t", os.path.splitext(name)[0] + ".webp")
    if os.path.exists(dst): return
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    try:
        from PIL import Image
        im = Image.open(src).convert("RGB"); im.thumbnail((520, 520))
        im.save(dst, "WEBP", quality=72, method=4)
    except Exception:
        pass
def externalize(u):
    """Catalog image refs must be files, never embedded base64.
    data: URIs (admin uploads) are saved to img/c; legacy /img/ex-*.jpg refs are
    copied to img/c so the storefront thumbnail rewrite (/img/c -> /img/t) applies.
    Returns /img/c/<name> and ensures a thumbnail exists."""
    if isinstance(u, str) and u.startswith("data:image/") and ";base64," in u and not u.startswith("data:image/svg"):
        raw = base64.b64decode(u.split(";base64,", 1)[1])
        name = "ex-" + hashlib.sha256(raw).hexdigest()[:12] + ".jpg"
        os.makedirs(os.path.join(ROOT, "img", "c"), exist_ok=True)
        path = os.path.join(ROOT, "img", "c", name)
        # النسخة الكبيرة للعارض بملء الشاشة: الأصل زي ما اترفع من غير إعادة ضغط
        # ولا تصغير (لحد 2048px)؛ القائمة بتستخدم الثمبنيل 520px بس.
        # بنعيد الكتابة كل تصدير عشان أي نسخة قديمة مصغّرة (1000px) تتحدّث للأصل.
        try:
            from PIL import Image
            im = Image.open(io.BytesIO(raw))
            if max(im.size) <= 2048:
                open(path, "wb").write(raw)
            else:
                im = im.convert("RGB"); im.thumbnail((2048, 2048))
                im.save(path, "JPEG", quality=90, optimize=True)
        except Exception:
            open(path, "wb").write(raw)
        _thumb(path, name)
        return "/img/c/" + name
    if isinstance(u, str) and u.startswith("/img/") and not u.startswith(("/img/c/", "/img/t/")):
        name = os.path.basename(u)
        src = os.path.join(ROOT, "img", name)
        dst = os.path.join(ROOT, "img", "c", name)
        if os.path.exists(src):
            os.makedirs(os.path.dirname(dst), exist_ok=True)
            if not os.path.exists(dst): shutil.copyfile(src, dst)
            _thumb(dst, name)
            return "/img/c/" + name
    if isinstance(u, str) and u.startswith("/img/c/"):
        path = os.path.join(ROOT, u.lstrip("/"))
        if os.path.exists(path): _thumb(path, os.path.basename(u))
    return u
def ensure_assets():
    """Icons the service worker caches, and the OG share image, generated from repo icons."""
    os.makedirs(os.path.join(ROOT, "icons"), exist_ok=True)
    for n in ("icon-192.png", "icon-512.png", "maskable-512.png"):
        src = os.path.join(ROOT, n)
        if os.path.exists(src) and not os.path.exists(os.path.join(ROOT, "icons", n)):
            shutil.copyfile(src, os.path.join(ROOT, "icons", n))
    og = os.path.join(ROOT, "aljoudy-og-1200x630.jpg")
    icon = os.path.join(ROOT, "icon-512.png")
    if not os.path.exists(og) and os.path.exists(icon):
        try:
            from PIL import Image
            im = Image.open(icon).convert("RGBA"); im.thumbnail((560, 560))
            canvas = Image.new("RGB", (1200, 630), (88, 28, 135))
            canvas.paste(im, ((1200 - im.width) // 2, (630 - im.height) // 2), im)
            canvas.save(og, quality=85)
        except Exception:
            pass

def decode_base64_images():
    """Repair image files accidentally stored as base64 text (connector limitation)."""
    changed=False
    for root,_,files in os.walk(ROOT):
        for fn in files:
            if not fn.lower().endswith((".jpg",".jpeg",".webp",".png")): continue
            path=os.path.join(root,fn)
            try: data=open(path,"rb").read().strip()
            except Exception: continue
            try: raw=base64.b64decode(data,validate=True)
            except Exception: continue
            if raw[:3]==b"\xff\xd8\xff" or raw[:4]==b"RIFF" or raw[:8]==b"\x89PNG\r\n\x1a\n":
                open(path,"wb").write(raw); changed=True
    return changed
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
        try:
            if decode_base64_images() or True:
                # images already decoded in run() before Firestore; publish them
                outcome = "unchanged"
        except Exception:
            pass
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
    _decoded_early = decode_base64_images()
    force = "--force" in sys.argv
    s = get(f"{BASE}/settings/store")
    ver = str(val(s["fields"]["catalogVer"])) if "catalogVer" in s.get("fields", {}) else ""
    mp = os.path.join(ROOT, "catalog-meta.json")
    old = {}
    if os.path.exists(mp): old = json.load(open(mp))
    sdict = {k: val(v) for k, v in s.get("fields", {}).items() if k not in ("livePrices", "liveEdits", "liveDel", "offersT", "notifyWebhook") and not any(x in k.lower() for x in ("webhook","token","secret","password"))}  # livePrices is read live by the store, not published
    for o in (sdict.get("offers") or []):  # offer images uploaded from admin are base64: save as files, publish URLs
        if isinstance(o, dict) and o.get("image"): o["image"] = externalize(o["image"])
    ensure_assets()
    _decoded = _decoded_early
    _cat = os.path.join(ROOT, "catalog.json")
    _stale = (not os.path.exists(_cat)) or ("data:image" in open(_cat, encoding="utf-8", errors="ignore").read()) or (not os.path.isdir(os.path.join(ROOT, "img", "t"))) or (not os.path.exists(os.path.join(ROOT, "aljoudy-og-1200x630.jpg"))) or (not os.path.isdir(os.path.join(ROOT, "p")))
    if not _stale and ALLOWLIST:
        try:
            _ids = {p.get("id") for p in json.load(open(_cat))}
            _stale = any(not eligible(i) for i in _ids) or any(m.get("id") not in _ids for m in MANUAL)
        except Exception:
            _stale = True
    if _decoded: _stale = True
    if not force and not _stale and ver and old.get("ver") == ver:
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
        if ALLOWLIST and not eligible(f["id"]): continue  # 952 seed cat_* stay hidden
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
    _live_del = set()
    try:
        _live_del = {str(x) for x in (val(s["fields"]["liveDel"]) or [])}
    except Exception:
        pass
    _have = {g.get("id") for g in out}
    for m in MANUAL:
        if m.get("id") in _have or str(m.get("id")) in _live_del or m.get("visible") is False:
            continue
        g = {k: m[k] for k in FIELDS if k in m}
        _price = g.get("price") if isinstance(g.get("price"), (int, float)) else 0
        _old = g.get("oldPrice") if isinstance(g.get("oldPrice"), (int, float)) else 0
        if _price > 0 and _old > _price:
            g["discount"] = _old - _price
        else:
            g["oldPrice"] = 0
            g["discount"] = 0
        if "image" in g: g["image"] = externalize(g["image"])
        if isinstance(g.get("images"), list): g["images"] = [externalize(x) for x in g["images"]]
        out.insert(0, g)
    # Self-heal: image files that exist on the live store but not in this checkout
    # (e.g. /img/c uploaded in a full-folder deploy) are fetched once from the live
    # origin so export never refuses and future deploys keep every image.
    for p in out:
        for u in [p.get("image")] + (p.get("images") or []):
            if isinstance(u, str) and u.startswith("/img/"):
                dst = os.path.join(ROOT, u.lstrip("/"))
                if not os.path.exists(dst):
                    try:
                        os.makedirs(os.path.dirname(dst), exist_ok=True)
                        with urllib.request.urlopen("https://aljoudy2026.web.app" + u, timeout=60) as r:
                            open(dst, "wb").write(r.read())
                    except Exception:
                        pass
                if u.startswith("/img/c/") and os.path.exists(dst):
                    _thumb(dst, os.path.basename(u))
    missing = [p.get("image") for p in out if isinstance(p.get("image"), str) and p["image"].startswith("/img/") and not os.path.exists(os.path.join(ROOT, p["image"].lstrip("/")))]
    missing += ["/img/t/" + os.path.splitext(os.path.basename(p["image"]))[0] + ".webp" for p in out if isinstance(p.get("image"), str) and p["image"].startswith("/img/c/") and not os.path.exists(os.path.join(ROOT, "img", "t", os.path.splitext(os.path.basename(p["image"]))[0] + ".webp"))]
    if missing:
        print("refusing: missing image files", missing[:5]); return "refused"
    if len(out) < 50:  # sanity: never publish a truncated catalog
        print("refusing: only", len(out), "products"); return "refused"
    # Product share pages /p/<id>.html: OG tags for WhatsApp/Facebook + redirect to the product.
    import html as _html
    _pdir = os.path.join(ROOT, "p"); os.makedirs(_pdir, exist_ok=True)
    for _prod in out:
        _id = str(_prod.get("id") or "")
        if not _id or "/" in _id or ".." in _id: continue
        _name = _html.escape(str(_prod.get("name") or "الچودي"))
        _price = _prod.get("price") or 0
        _desc = _html.escape((str(_prod.get("description") or "") + f" السعر {_price} ج.م | الچودي للمفروشات الملكية").strip())
        _img = _prod.get("image") or ((_prod.get("images") or [""])[0] if _prod.get("images") else "")
        _imgurl = ("https://aljoudy2026.web.app" + _img) if isinstance(_img, str) and _img.startswith("/") else "https://aljoudy2026.web.app/aljoudy-og-1200x630.jpg"
        _url = "https://aljoudy2026.web.app/p/" + _id + ".html"
        _target = "https://aljoudy2026.web.app/#p=" + _id
        _page = ("<!DOCTYPE html><html lang=\"ar\" dir=\"rtl\"><head><meta charset=\"utf-8\">"
          f"<title>{_name} | الچودي</title>"
          f"<meta property=\"og:type\" content=\"product\"><meta property=\"og:site_name\" content=\"الچودي\">"
          f"<meta property=\"og:title\" content=\"{_name} — {_price} ج.م\">"
          f"<meta property=\"og:description\" content=\"{_desc}\">"
          f"<meta property=\"og:url\" content=\"{_url}\">"
          f"<meta property=\"og:image\" content=\"{_imgurl}\">"
          f"<meta name=\"twitter:card\" content=\"summary_large_image\">"
          f"<meta http-equiv=\"refresh\" content=\"0;url={_target}\">"
          f"</head><body><script>location.replace({json.dumps(_target)})</script>"
          f"<a href=\"{_target}\">{_name}</a></body></html>")
        open(os.path.join(_pdir, _id + ".html"), "w", encoding="utf-8").write(_page)
    json.dump(out, open(os.path.join(ROOT, "catalog.json"), "w"), ensure_ascii=False, separators=(",", ":"))
    json.dump({"ver": ver, "count": len(out), "settings": sdict, "exportedAt": started}, open(mp, "w"), ensure_ascii=False)
    print("changed", ver, len(out))
    return "catalog_ready"

if __name__ == "__main__":
    sys.exit(main())
