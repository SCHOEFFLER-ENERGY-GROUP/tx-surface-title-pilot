"""Try page transcription with two (or more) models on a tract's scanned pages, side by side, before choosing.

  titlepilot compare-transcribe "C:\\Tracts\\Brazos South Plant" --models claude-sonnet-5-5,claude-haiku-5-5

Only pages without a usable text layer are sent (those are the ones that would be transcribed). --pages N
takes an even spread of N of them (default 40) to keep the test cheap; --pages 0 does all of them. Every
transcription is kept in the page text cache, so whichever model is chosen, its pages are not paid for again
in the real run.

Writes <tract>_transcription_compare.xlsx: one row per page with each model's text side by side, the
characters and [illegible] marks each produced, and a summary with tokens and dollars per model, the
estimate for every scanned page of the tract, and where each model's text differs most from the other's.
"""
import difflib
from pathlib import Path

from .extract import Extractor
from .index import sha256
from .intake import load_package
from .pages import page_texts, to_pages
from .pagetext import MIN_LAYER_CHARS

# $ per million tokens (input, output), first-party API, cached 2026-11-03. Only used for the estimate.
PRICES = {"claude-sonnet-5-5": (2.0, 10.0), "claude-haiku-5-5": (0.10, 0.50), "claude-opus-5-5": (4.0, 20.0),
          "claude-sonnet-5": (2.0, 10.0)}


def scanned_pages(folder, work, log=print):
    """(file, page number, png) for every page of every instrument that has no usable text layer."""
    folder = Path(folder)
    intake = load_package(folder)
    out = []
    for doc in intake.documents:
        path = folder / doc.file_name
        if not path.exists():
            continue
        try:
            layer = page_texts(path)
        except Exception:
            layer = []
        pngs = to_pages(path, Path(work) / Path(doc.file_name).with_suffix("").as_posix().replace("/", "__"))
        for n, png in enumerate(pngs, 1):
            if len((layer[n - 1] if n - 1 < len(layer) else "").strip()) < MIN_LAYER_CHARS:
                out.append((path, doc.file_name, n, png))
    log(f"  {len(out)} scanned pages in {len(intake.documents)} documents")
    return out


def spread(items, n):
    if not n or n >= len(items):
        return items
    step = len(items) / n
    return [items[int(i * step)] for i in range(n)]


def compare(folder, models, db, out_dir="output", pages=40, mock=False, log=print):
    from openpyxl import Workbook
    from openpyxl.styles import Alignment, Font

    folder = Path(folder)
    work = Path(out_dir) / folder.name / "transcribe_compare"
    allpages = scanned_pages(folder, work / "pages", log)
    chosen = spread(allpages, pages)
    ex = Extractor({}, "", mock=mock)
    rows, totals = [], {m: {"in": 0, "out": 0, "chars": 0, "illegible": 0, "pages": 0} for m in models}
    digests = {}
    for i, (path, rel, n, png) in enumerate(chosen, 1):
        digest = digests.setdefault(path, sha256(path))
        texts = {}
        for m in models:
            source = f"model:{'mock' if mock else m}"
            text = db.page_text(digest, n, source)
            if text is None:
                text = ex.transcribe_page(png, model=m)
                db.save_page_text(digest, n, source, text)
                u = getattr(ex, "last_usage", {}) or {}
                totals[m]["in"] += (u.get("input_tokens") or 0) + (u.get("cache_read_input_tokens") or 0) \
                    + (u.get("cache_creation_input_tokens") or 0)
                totals[m]["out"] += u.get("output_tokens") or 0
                totals[m]["pages"] += 1
            texts[m] = text
            totals[m]["chars"] += len(text)
            totals[m]["illegible"] += text.count("[illegible]")
        a, b = texts[models[0]], texts[models[-1]]
        same = difflib.SequenceMatcher(None, a, b, autojunk=False).ratio() if len(models) > 1 else 1.0
        rows.append((rel, n, round(same * 100), texts))
        log(f"  [{i}/{len(chosen)}] {rel} p.{n}: {round(same * 100)}% alike")

    wb = Workbook()
    ws = wb.active
    ws.title = "Summary"
    ws.append(["Model", "Pages sent", "Input tokens", "Output tokens", "Cost of these pages ($)",
               f"Estimate, all {len(allpages)} scanned pages ($)", "Characters", "[illegible] marks"])
    for m in models:
        t = totals[m]
        pin, pout = PRICES.get(m, (None, None))
        cost = (t["in"] * pin + t["out"] * pout) / 1e6 if pin is not None else None
        est = cost / t["pages"] * len(allpages) if cost is not None and t["pages"] else None
        ws.append([m, t["pages"], t["in"], t["out"], round(cost, 4) if cost is not None else "price unknown",
                   round(est, 2) if est is not None else "", t["chars"], t["illegible"]])
    ws.append([])
    ws.append(["Pages are listed on the Pages sheet, least alike first: read those to see which model is right."])
    ws.append(["Pages already in the page text cache were not sent again (not counted in tokens or cost)."])
    for c in ws[1]:
        c.font = Font(bold=True)

    pg = wb.create_sheet("Pages")
    pg.append(["File", "Page", "% alike"] + models)
    for rel, n, same, texts in sorted(rows, key=lambda r: r[2]):
        pg.append([rel, n, same] + [texts[m] for m in models])
    for c in pg[1]:
        c.font = Font(bold=True)
    for col, width in zip("ABC", (40, 6, 8)):
        pg.column_dimensions[col].width = width
    for i in range(len(models)):
        pg.column_dimensions[chr(ord("D") + i)].width = 80
    for row in pg.iter_rows(min_row=2):
        for c in row[3:]:
            c.alignment = Alignment(wrap_text=True, vertical="top")
    out = Path(out_dir) / folder.name / f"{folder.name}_transcription_compare.xlsx"
    out.parent.mkdir(parents=True, exist_ok=True)
    wb.save(out)
    return out, totals, len(allpages), len(chosen)
