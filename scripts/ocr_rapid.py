#!/usr/bin/env python3
"""Card O1 (contract proposals/home-fetch.md 9.4): the Linux implementation of the local OCR command, RapidOCR PP-OCRv5 (mobile detector, English mobile
recognizer, onnxruntime on the CPU). Run by scripts/ocr with the venv scripts/ocr-setup-linux.sh makes; never run by hand with the system python.

usage: ocr_rapid.py <pdf> [--max-pages N]
Prints the one JSON object of 9.4 on stdout (engine "rapidocr-ppocrv5-mobile", dpi 300) and exits 0; {"error":...} and exit 1 on failure.

Each page is rendered with `pdftoppm -r 300 -gray` (poppler, a system package: the same render the bench measured), recognised, and its detections joined
one row to a line in reading order: top to bottom, then left to right within a row, a row's pieces joined by a space. A page with no detections is "" and exit 0. No network is touched.
Everything that depends on the installed rapidocr's version (its constructor's parameter names) is in the setup's marker file, written by the setup script
from scripts/ocr-linux-pins.txt, so this file does not change with a version.
"""
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ENGINE = "rapidocr-ppocrv5-mobile"
DPI = 300
MAX_PAGES_DEFAULT = 200
THREADS_MAX = 8
PAGE_TIMEOUT_S = 300


def fail(code, message, status=1):
    sys.stdout.write(json.dumps({"error": code, "message": message}) + "\n")
    sys.exit(status)


def _geometry(box):
    xs = [float(p[0]) for p in box]
    ys = [float(p[1]) for p in box]
    return min(xs), max(xs), min(ys), max(ys)


def reading_order(detections):
    """Detections as (box, text) pairs, box four [x, y] points: the page's text top to bottom, one row to a line, left to right within a row,
    the row's pieces joined by a space (the order the bench's figures were measured with).

    Rows are formed by vertical overlap: taken top to bottom by their centres, a detection joins the current row when its vertical extent overlaps the row's
    first detection's by at least half of the smaller of the two heights; otherwise it begins a new row.
    """
    items = []
    for box, text in detections:
        text = (text or "").strip()
        if not text:
            continue
        left, _right, top, bottom = _geometry(box)
        items.append({"left": left, "top": top, "bottom": bottom, "centre": (top + bottom) / 2.0, "text": text})
    items.sort(key=lambda item: (item["centre"], item["left"]))
    rows = []
    for item in items:
        if rows:
            first = rows[-1]["items"][0]
            overlap = min(item["bottom"], first["bottom"]) - max(item["top"], first["top"])
            smaller = max(min(item["bottom"] - item["top"], first["bottom"] - first["top"]), 1.0)
            if overlap >= 0.5 * smaller:
                rows[-1]["items"].append(item)
                continue
        rows.append({"items": [item]})
    lines = []
    for row in rows:
        row["items"].sort(key=lambda item: item["left"])
        lines.append(" ".join(item["text"] for item in row["items"]))
    return lines


def detections_of(output):
    """The (box, text) pairs of whatever the engine returned: a list of [box, text, score] (rapidocr 1.x gave `(list, elapse)`), or an object with
    boxes, txts and scores (rapidocr 2 and later). None or empty is no detections."""
    if output is None:
        return []
    if isinstance(output, tuple) and len(output) == 2 and not hasattr(output, "boxes"):
        output = output[0]
    if output is None:
        return []
    if hasattr(output, "txts") or hasattr(output, "boxes"):
        boxes = getattr(output, "boxes", None)
        texts = getattr(output, "txts", None)
        if boxes is None or texts is None:
            return []
        return [(box, text) for box, text in zip(boxes, texts)]
    return [(item[0], item[1]) for item in output]


def load_setup(home):
    try:
        with open(os.path.join(home, "ocr-setup.json"), encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


ENUMS = {".ocr_version": "OCRVersion", ".model_type": "ModelType"}


def _enum(name, key, value):
    """rapidocr's own enums by the name the pins file gives (PPOCRV5, MOBILE, CH, EN), falling back to the value text."""
    import rapidocr

    group = key.split(".")[0]
    if key.endswith(".lang_type"):
        cls = getattr(rapidocr, {"Det": "LangDet", "Cls": "LangCls", "Rec": "LangRec"}[group])
    else:
        cls = getattr(rapidocr, name)
    try:
        return cls[value]
    except KeyError:
        return cls(value)


def make_engine(setup):
    """The real engine: rapidocr from the venv, its three models in the setup's model folder (`Global.model_root_dir`: nothing is downloaded when the files
    are there), onnxruntime's threads at most 8 (intra_op) and 1 (inter_op)."""
    threads = max(1, min(THREADS_MAX, os.cpu_count() or 1))
    os.environ["OMP_NUM_THREADS"] = str(threads)
    from rapidocr import RapidOCR  # noqa: imported late so the selftests and an engine module need no install

    params = {}
    for key, value in (setup.get("params") or {}).items():
        suffix = next((s for s in ENUMS if key.endswith(s)), None)
        if suffix:
            params[key] = _enum(ENUMS[suffix], key, value)
        elif key.endswith(".lang_type"):
            params[key] = _enum("", key, value)
        else:
            params[key] = value
    thread_key = setup.get("threads_param")
    if thread_key:
        params[thread_key] = threads
    engine = RapidOCR(params=params)
    return lambda image: detections_of(engine(image))


def engine_from(setup):
    override = os.environ.get("ONEBROWSER_OCR_ENGINE_MODULE")
    if override:
        spec = importlib.util.spec_from_file_location("ocr_engine_override", override)
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        raw = module.make_engine(setup)  # returns what rapidocr's own call returns; read the same way
        return lambda image: detections_of(raw(image))
    return make_engine(setup)


def page_count(pdf):
    try:
        done = subprocess.run(["pdfinfo", pdf], capture_output=True, text=True, timeout=60)
    except FileNotFoundError:
        fail("render_failed", "pdfinfo (poppler-utils) is not installed on this machine")
    except subprocess.TimeoutExpired:
        fail("timeout", "pdfinfo did not answer in 60 s")
    if done.returncode != 0:
        fail("unreadable_pdf", "not a PDF this machine can open")
    match = re.search(r"^Pages:\s+(\d+)", done.stdout, re.M)
    if not match or int(match.group(1)) < 1:
        fail("unreadable_pdf", "the PDF has no pages")
    return int(match.group(1))


def render(pdf, number, folder):
    prefix = os.path.join(folder, "page")
    try:
        done = subprocess.run(
            ["pdftoppm", "-r", str(DPI), "-gray", "-png", "-f", str(number), "-l", str(number), pdf, prefix],
            capture_output=True, text=True, timeout=PAGE_TIMEOUT_S,
        )
    except FileNotFoundError:
        fail("render_failed", "pdftoppm (poppler-utils) is not installed on this machine")
    except subprocess.TimeoutExpired:
        fail("timeout", "page %d did not render in %d s" % (number, PAGE_TIMEOUT_S))
    if done.returncode != 0:
        fail("render_failed", "page %d could not be rendered" % number)
    images = sorted(name for name in os.listdir(folder) if name.startswith("page") and name.endswith(".png"))
    if len(images) != 1:
        fail("render_failed", "page %d rendered no image" % number)
    return os.path.join(folder, images[0])


def main(argv):
    pdf = None
    max_pages = MAX_PAGES_DEFAULT
    index = 0
    while index < len(argv):
        arg = argv[index]
        if arg == "--max-pages" and index + 1 < len(argv) and argv[index + 1].isdigit() and int(argv[index + 1]) >= 1:
            max_pages = int(argv[index + 1])
            index += 2
        elif pdf is None and not arg.startswith("--"):
            pdf = arg
            index += 1
        else:
            fail("bad_arguments", "usage: ocr <pdf> [--max-pages N]")
    if pdf is None:
        fail("bad_arguments", "usage: ocr <pdf> [--max-pages N]")

    home = os.environ.get("ONEBROWSER_OCR_HOME") or os.path.join(os.path.expanduser("~"), ".local", "share", "onebrowser", "ocr")
    setup = load_setup(home)
    if setup is None:
        fail("not_set_up", "the OCR setup is not present (scripts/ocr-setup-linux.sh)", 3)

    total = page_count(pdf)
    last = min(total, max_pages)
    try:
        recognise = engine_from(setup)
    except Exception as error:  # the engine could not be built: a setup that is not whole
        fail("ocr_failed", "the engine could not be started: %s" % type(error).__name__)

    pages = []
    for number in range(1, last + 1):
        folder = tempfile.mkdtemp(prefix="onebrowser-ocr-")
        try:
            image = render(pdf, number, folder)
            try:
                found = recognise(image)
            except Exception as error:
                fail("ocr_failed", "page %d could not be recognised: %s" % (number, type(error).__name__))
            pages.append({"page": number, "text": "\n".join(reading_order(found))})
        finally:
            shutil.rmtree(folder, ignore_errors=True)

    sys.stdout.write(json.dumps({
        "engine": ENGINE, "dpi": DPI, "pageCount": total, "pagesRead": len(pages), "truncated": total > last, "pages": pages,
    }, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main(sys.argv[1:])
