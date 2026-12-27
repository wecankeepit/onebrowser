# A stand-in for rapidocr (card O1): scripts/ocr_rapid.py loads it through ONEBROWSER_OCR_ENGINE_MODULE. The three pages it answers are the three shapes the
# real engine's output can take; the first is out of order on purpose. It reads no image.
def box(x0, y0, x1, y1):
    return [[x0, y0], [x1, y0], [x1, y1], [x0, y1]]


class Result:
    def __init__(self, boxes, txts):
        self.boxes = boxes
        self.txts = txts


def make_engine(setup):
    calls = {"n": 0}

    def run(image):
        calls["n"] += 1
        n = calls["n"]
        if n == 1:  # rapidocr 1.x's list of [box, text, score], scrambled; one row of two, one empty text
            return [
                [box(300, 100, 400, 130), "world", 0.9],
                [box(100, 202, 300, 232), "Second line", 0.9],
                [box(100, 102, 200, 132), "Hello", 0.9],
                [box(0, 0, 10, 10), "  ", 0.9],
                [box(100, 20, 250, 50), "Title", 0.9],
                [box(100, 300, 160, 330), "Last", 0.9],
            ]
        if n == 2:  # nothing found
            return None
        return Result([box(50, 10, 70, 30), box(10, 12, 30, 32)], ["A", "B"])  # rapidocr 2 and later's object

    return run
