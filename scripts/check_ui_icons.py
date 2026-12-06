"""Match the visible toolbar glyphs against the actual archive's artwork."""
from math import sqrt
from PyQt5.QtCore import Qt
from PyQt5.QtGui import QImage


def icon_similarity(image, rect, png, size, scale):
    x,y,w,h = rect
    side = round(size*scale)
    left, top = round((x+w/2)*scale-side/2), round((y+h/2)*scale-side/2)
    icon = QImage.fromData(png, "PNG")
    if icon.isNull():
        raise ValueError("Missing toolbar artwork")
    icon = icon.scaled(side, side, Qt.IgnoreAspectRatio, Qt.SmoothTransformation)
    # Contrast against a dark toolbar also accounts for dark cutouts inside opaque glyphs.
    weights = [(icon.pixelColor(i,j).lightness()-70)*icon.pixelColor(i,j).alphaF()
               for j in range(side) for i in range(side)]
    mean = sum(weights)/len(weights)
    centered = [v-mean for v in weights]
    norm = sqrt(sum(v*v for v in centered))
    if not norm:
        raise ValueError("Flat reference artwork")
    best = 0
    for dy in range(-2,3):
        for dx in range(-2,3):
            if not (0 <= left+dx <= image.width()-side and 0 <= top+dy <= image.height()-side):
                continue
            sample = [image.pixelColor(left+dx+i,top+dy+j).lightness()
                      for j in range(side) for i in range(side)]
            average = sum(sample)/len(sample)
            deviation = sqrt(sum((v-average)**2 for v in sample))
            if deviation > 4*side:
                best = max(best, sum(a*b for a,b in zip(centered,sample))/(norm*deviation))
    return round(best,3)


def toolbar_icons(image, rects, read_file, scale=1.0):
    scores = {}
    for control, name, size in [("addControl","control-add",20), ("addRegion","region-add",20),
                                ("settingsToggle","settings",16)]:
        png = read_file(f"assets/{name}-dark.png")
        scores[control] = icon_similarity(image, rects[control], png, size, scale)
    return scores


def visible_glyph(image, rect, scale):
    """Crop the lit glyph within a toolbar button on a dark native screenshot."""
    x, y, width, height = rect
    left, top = round(x * scale), round(y * scale)
    right, bottom = round((x + width) * scale), round((y + height) * scale)
    points = [(col, row) for row in range(top, bottom) for col in range(left, right)
              if image.pixelColor(col, row).lightness() > 122]
    if not points:
        raise ValueError(f"No visible artwork in toolbar rectangle {rect}")
    cols, rows = zip(*points)
    return image.copy(min(cols), min(rows), max(cols) - min(cols) + 1, max(rows) - min(rows) + 1)
