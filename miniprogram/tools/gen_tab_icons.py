"""钱途何在 · 生成 tabBar 图标（仅依赖 Python 标准库）。

用法：python tools/gen_tab_icons.py
输出：assets/tab/{list,stats,bills,settings,family,data}{-on}.png，81x81 RGBA。
family / data 为历史图标，保留以便需要时复用；自定义 tabBar 实际使用四组。
"""

import os
import struct
import zlib

SIZE = 81
NORMAL = (138, 144, 153, 255)
ACTIVE = (232, 102, 61, 255)
TRANSPARENT = (0, 0, 0, 0)


def blank():
    return [[TRANSPARENT for _ in range(SIZE)] for _ in range(SIZE)]


def rect(px, x0, y0, x1, y1, color):
    for y in range(max(0, y0), min(SIZE, y1)):
        for x in range(max(0, x0), min(SIZE, x1)):
            px[y][x] = color


def disc(px, cx, cy, radius, color):
    for y in range(cy - radius, cy + radius + 1):
        for x in range(cx - radius, cx + radius + 1):
            if (x - cx) ** 2 + (y - cy) ** 2 <= radius ** 2:
                if 0 <= x < SIZE and 0 <= y < SIZE:
                    px[y][x] = color


def icon_list(color):
    px = blank()
    for cy in (24, 40, 56):
        disc(px, 15, cy, 5, color)
        rect(px, 28, cy - 3, 66, cy + 3, color)
    return px


def icon_stats(color):
    px = blank()
    rect(px, 14, 60, 68, 65, color)
    for x0, top in ((18, 40), (34, 26), (50, 34), (60, 46)):
        rect(px, x0, top, x0 + 11, 60, color)
    return px


def icon_family(color):
    px = blank()
    for y in range(14, 40):
        half = int((y - 14) * 1.05) + 3
        rect(px, 40 - half, y, 40 + half + 1, y + 1, color)
    rect(px, 22, 38, 59, 66, color)
    rect(px, 27, 43, 54, 66, TRANSPARENT)
    rect(px, 35, 51, 46, 66, color)
    return px


def icon_data(color):
    px = blank()
    # 向下箭头（导入）
    rect(px, 20, 16, 27, 48, color)
    for y in range(44, 60):
        half = 59 - y
        rect(px, 23 - half, y, 24 + half, y + 1, color)
    # 向上箭头（导出）
    rect(px, 54, 33, 61, 65, color)
    for y in range(21, 37):
        half = y - 20
        rect(px, 57 - half, y, 58 + half, y + 1, color)
    return px


def icon_bills(color):
    """一张账单纸 + 若干明细行，表示「账单」。"""
    px = blank()
    rect(px, 20, 12, 61, 69, color)
    rect(px, 24, 16, 57, 65, TRANSPARENT)
    for cy in (26, 36, 46, 56):
        rect(px, 30, cy, 51, cy + 4, color)
    return px


def icon_settings(color):
    """三道滑杆 + 圆形滑块，表示「设置」。"""
    px = blank()
    knobs = ((28, 24), (54, 40), (36, 56))
    for cy in (24, 40, 56):
        rect(px, 14, cy - 2, 67, cy + 3, color)
    for cx, cy in knobs:
        disc(px, cx, cy, 10, TRANSPARENT)
        disc(px, cx, cy, 7, color)
    return px


def write_png(path, px):
    raw = b""
    for row in px:
        raw += b"\x00" + b"".join(bytes(pixel) for pixel in row)

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    content = (b"\x89PNG\r\n\x1a\n"
               + chunk(b"IHDR", struct.pack(">IIBBBBB", SIZE, SIZE, 8, 6, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress(raw, 9))
               + chunk(b"IEND", b""))
    with open(path, "wb") as handle:
        handle.write(content)


def main():
    base = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "assets", "tab")
    os.makedirs(base, exist_ok=True)
    builders = {
        "list": icon_list,
        "stats": icon_stats,
        "bills": icon_bills,
        "settings": icon_settings,
        "family": icon_family,
        "data": icon_data,
    }
    for name, builder in builders.items():
        write_png(os.path.join(base, name + ".png"), builder(NORMAL))
        write_png(os.path.join(base, name + "-on.png"), builder(ACTIVE))
    print("generated", len(builders) * 2, "icons into", os.path.normpath(base))


if __name__ == "__main__":
    main()
