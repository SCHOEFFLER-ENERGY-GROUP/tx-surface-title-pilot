"""The full text of every page of a document, for search and for other tools.

Each page's text comes from the PDF's own text layer when it has one worth using (born-digital PDFs and
scans the county already OCR'd), otherwise from the model transcribing the page image the program has
already rendered for reading. Transcriptions are kept in runs.sqlite by the file's fingerprint, so a page is
never transcribed twice, even on a re-run or a re-uploaded package.

Each page comes back as {"page": n, "text": "...", "source": "text layer" | "model:<model id>"}.
"""
from pathlib import Path

from .pages import page_texts

MIN_LAYER_CHARS = 80   # a text layer with less than this on a page is a stray stamp or OCR noise: transcribe


def layer_source():
    return "text layer"


def document_page_text(path, page_pngs, extractor, db, digest, transcribe=True, log=print) -> list[dict]:
    path = Path(path)
    try:
        layer = page_texts(path)
    except Exception as e:                       # a damaged text layer: fall back to transcription
        log(f"    {path.name}: text layer could not be read ({e})")
        layer = []
    source = f"model:{extractor.transcribe_model}"
    out = []
    for n, png in enumerate(page_pngs, 1):
        text = layer[n - 1] if n - 1 < len(layer) else ""
        if len(text.strip()) >= MIN_LAYER_CHARS or not transcribe:
            if text.strip():
                out.append({"page": n, "text": text, "source": layer_source()})
            continue
        cached = db.page_text(digest, n, source)
        if cached is None:
            cached = extractor.transcribe_page(png)
            db.save_page_text(digest, n, source, cached)
        out.append({"page": n, "text": cached, "source": source})
    return out
