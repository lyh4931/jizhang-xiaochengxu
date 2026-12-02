"""钱途何在 · 生成一级分类图标（仅依赖 Python 标准库）。

用法：python tools/gen_category_icons.py
输出：assets/category/<icon>.png，192x192 RGBA，白色图形 + 透明底，
      放在各页面的彩色圆底里显示。2 倍超采样后降采样，边缘更平滑。

图标按「一级分类的稳定 key」绑定（见 constants/index.js），分类改名不会丢图标；
二级标签不单独设计图标，沿用所属一级的图标。
"""

import math
import os
import struct
import zlib

D = 192          # 输出边长（设计坐标空间同为 0..192）
S = 2            # 超采样倍数
N = D * S        # 画布边长
INK = 255        # 白色不透明
CLEAR = 0        # 透明（用于镂空五官、按键、十字等细节）


# ---------------------------------------------------------------------------
# 绘图原语：画布只保存 alpha，输出时统一填白色 RGB
# ---------------------------------------------------------------------------

def blank():
    return [[CLEAR for _ in range(N)] for _ in range(N)]


def _set(px, x, y, alpha):
    if 0 <= x < N and 0 <= y < N:
        px[int(y)][int(x)] = alpha


def rect(px, x0, y0, x1, y1, alpha=INK):
    for y in range(int(y0 * S), int(y1 * S)):
        for x in range(int(x0 * S), int(x1 * S)):
            _set(px, x, y, alpha)


def disc(px, cx, cy, r, alpha=INK):
    cx *= S
    cy *= S
    r *= S
    for y in range(int(cy - r) - 1, int(cy + r) + 2):
        for x in range(int(cx - r) - 1, int(cx + r) + 2):
            if (x - cx) ** 2 + (y - cy) ** 2 <= r * r:
                _set(px, x, y, alpha)


def ellipse(px, cx, cy, rx, ry, alpha=INK):
    cx *= S
    cy *= S
    rx *= S
    ry *= S
    for y in range(int(cy - ry) - 1, int(cy + ry) + 2):
        for x in range(int(cx - rx) - 1, int(cx + rx) + 2):
            if ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1:
                _set(px, x, y, alpha)


def arc(px, cx, cy, r, width, a0, a1, alpha=INK):
    """圆弧，角度为度，0=右、90=下；a0 > a1 时表示跨 0 度的区间。"""
    cx *= S
    cy *= S
    r *= S
    inner = (r - width * S / 2) ** 2
    outer = (r + width * S / 2) ** 2
    for y in range(int(cy - r - width * S), int(cy + r + width * S) + 1):
        for x in range(int(cx - r - width * S), int(cx + r + width * S) + 1):
            d2 = (x - cx) ** 2 + (y - cy) ** 2
            if not (inner <= d2 <= outer):
                continue
            angle = math.degrees(math.atan2(y - cy, x - cx)) % 360
            inside = (a0 <= angle <= a1) if a0 <= a1 else (angle >= a0 or angle <= a1)
            if inside:
                _set(px, x, y, alpha)


def stroke(px, x0, y0, x1, y1, width, alpha=INK):
    steps = int(max(abs(x1 - x0), abs(y1 - y0)) * S * 2) + 1
    for i in range(steps + 1):
        t = i / float(steps)
        disc(px, x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, width / 2.0, alpha)


def poly(px, points, alpha=INK):
    pts = [(x * S, y * S) for x, y in points]
    ymin = int(min(y for _, y in pts))
    ymax = int(max(y for _, y in pts))
    for y in range(ymin, ymax + 1):
        crossings = []
        for i in range(len(pts)):
            x0, y0 = pts[i]
            x1, y1 = pts[(i + 1) % len(pts)]
            if y0 == y1:
                continue
            if min(y0, y1) <= y + 0.5 < max(y0, y1):
                crossings.append(x0 + (y + 0.5 - y0) * (x1 - x0) / (y1 - y0))
        crossings.sort()
        for i in range(0, len(crossings) - 1, 2):
            for x in range(int(crossings[i]), int(crossings[i + 1]) + 1):
                _set(px, x, y, alpha)


def round_rect(px, x0, y0, x1, y1, r, alpha=INK):
    rect(px, x0 + r, y0, x1 - r, y1, alpha)
    rect(px, x0, y0 + r, x1, y1 - r, alpha)
    for cx, cy in ((x0 + r, y0 + r), (x1 - r, y0 + r),
                   (x0 + r, y1 - r), (x1 - r, y1 - r)):
        disc(px, cx, cy, r, alpha)


# ---------------------------------------------------------------------------
# 支出：8 个一级分类
# ---------------------------------------------------------------------------

def icon_dining():
    """餐饮：叉子 + 勺子。"""
    px = blank()
    rect(px, 54, 70, 66, 168)
    rect(px, 40, 26, 50, 80)
    rect(px, 55, 26, 65, 80)
    rect(px, 70, 26, 80, 80)
    rect(px, 40, 68, 80, 82)
    ellipse(px, 132, 50, 20, 28)
    rect(px, 126, 70, 138, 168)
    return px


def icon_daily():
    """日常：购物袋。"""
    px = blank()
    poly(px, [(38, 74), (154, 74), (146, 166), (46, 166)])
    rect(px, 36, 70, 156, 86)
    arc(px, 96, 74, 32, 11, 185, 355)
    return px


def icon_transport():
    """交通：小汽车。"""
    px = blank()
    round_rect(px, 26, 94, 166, 148, 16)
    poly(px, [(58, 54), (134, 54), (158, 96), (34, 96)])
    poly(px, [(68, 66), (124, 66), (140, 92), (52, 92)], CLEAR)
    disc(px, 58, 146, 20)
    disc(px, 134, 146, 20)
    disc(px, 58, 146, 9, CLEAR)
    disc(px, 134, 146, 9, CLEAR)
    rect(px, 30, 112, 42, 122, CLEAR)
    rect(px, 150, 112, 162, 122, CLEAR)
    return px


def icon_baby():
    """孩子（原「瓜瓜」）：小婴儿头像（圆脸 + 呆毛 + 耳朵 + 镂空五官与微笑）。"""
    px = blank()
    disc(px, 34, 102, 15)                 # 左耳
    disc(px, 158, 102, 15)                # 右耳
    disc(px, 96, 102, 62)                 # 脸
    ellipse(px, 92, 28, 9, 17)            # 一撮头发
    disc(px, 104, 24, 10)                 # 卷起的发梢
    disc(px, 74, 96, 8, CLEAR)            # 左眼
    disc(px, 118, 96, 8, CLEAR)           # 右眼
    disc(px, 58, 118, 6, CLEAR)           # 左酒窝
    disc(px, 134, 118, 6, CLEAR)          # 右酒窝
    arc(px, 96, 104, 26, 9, 25, 155, CLEAR)  # 微笑
    disc(px, 96, 112, 4, CLEAR)           # 小鼻子
    return px


def icon_medical():
    """医疗：药箱 + 镂空十字。"""
    px = blank()
    round_rect(px, 28, 54, 164, 166, 18)
    round_rect(px, 74, 28, 118, 58, 10)
    rect(px, 84, 38, 108, 56, CLEAR)
    rect(px, 86, 74, 106, 146, CLEAR)
    rect(px, 66, 98, 126, 118, CLEAR)
    return px


def icon_social():
    """人情：礼物盒 + 蝴蝶结。"""
    px = blank()
    round_rect(px, 38, 92, 154, 166, 8)
    rect(px, 26, 66, 166, 94)
    rect(px, 26, 92, 166, 96, CLEAR)
    rect(px, 88, 66, 104, 166, CLEAR)
    ellipse(px, 70, 48, 24, 16)
    ellipse(px, 122, 48, 24, 16)
    ellipse(px, 70, 48, 12, 7, CLEAR)
    ellipse(px, 122, 48, 12, 7, CLEAR)
    disc(px, 96, 48, 10)
    return px


def icon_leisure():
    """休闲：游戏手柄。"""
    px = blank()
    round_rect(px, 22, 68, 170, 146, 30)
    disc(px, 42, 138, 26)
    disc(px, 150, 138, 26)
    rect(px, 48, 100, 76, 112, CLEAR)
    rect(px, 58, 90, 66, 122, CLEAR)
    disc(px, 126, 98, 9, CLEAR)
    disc(px, 144, 116, 9, CLEAR)
    return px


def icon_misc():
    """其他：三个点。"""
    px = blank()
    for cx in (46, 96, 146):
        disc(px, cx, 96, 13)
    return px


# ---------------------------------------------------------------------------
# 收入：6 个一级分类（「其他」复用 misc）
# ---------------------------------------------------------------------------

def icon_salary():
    """工资：钱袋 + 镂空 ¥。"""
    px = blank()
    poly(px, [(54, 74), (138, 74), (160, 166), (32, 166)])
    round_rect(px, 68, 42, 124, 82, 10)
    rect(px, 78, 52, 114, 72, CLEAR)
    stroke(px, 78, 100, 96, 124, 8, CLEAR)
    stroke(px, 114, 100, 96, 124, 8, CLEAR)
    rect(px, 74, 124, 118, 132, CLEAR)
    rect(px, 74, 140, 118, 148, CLEAR)
    rect(px, 92, 124, 100, 158, CLEAR)
    return px


def icon_bonus():
    """奖金：奖杯。"""
    px = blank()
    poly(px, [(56, 38), (136, 38), (130, 110), (62, 110)])
    arc(px, 52, 68, 22, 10, 90, 270)
    arc(px, 140, 68, 22, 10, 270, 90)
    rect(px, 88, 108, 104, 148)
    round_rect(px, 58, 146, 134, 166, 8)
    return px


def icon_parttime():
    """兼职：公文包。"""
    px = blank()
    round_rect(px, 26, 74, 166, 162, 14)
    round_rect(px, 68, 36, 124, 82, 16)
    rect(px, 80, 48, 112, 78, CLEAR)
    rect(px, 90, 78, 102, 162, CLEAR)
    disc(px, 96, 112, 9, CLEAR)
    return px


def icon_invest():
    """理财：上升折线 + 箭头。"""
    px = blank()
    rect(px, 28, 36, 40, 166)
    rect(px, 28, 154, 164, 166)
    stroke(px, 52, 132, 82, 104, 11)
    stroke(px, 82, 104, 110, 122, 11)
    stroke(px, 110, 122, 140, 74, 11)
    poly(px, [(168, 44), (168, 92), (124, 68)])
    return px


def icon_gift():
    """红包：红包封 + 镂空圆形图案。"""
    px = blank()
    round_rect(px, 46, 26, 146, 168, 14)
    rect(px, 46, 56, 146, 64, CLEAR)
    disc(px, 96, 94, 26, CLEAR)
    disc(px, 96, 94, 11)
    rect(px, 66, 132, 126, 140, CLEAR)
    rect(px, 80, 148, 112, 156, CLEAR)
    return px


def icon_receipt():
    """报销：票据（锯齿底边 + 明细行）。"""
    px = blank()
    rect(px, 48, 24, 144, 172)
    for x0 in (48, 72, 96, 120):
        poly(px, [(x0, 158), (x0 + 12, 172), (x0 + 24, 158)], CLEAR)
    rect(px, 66, 56, 126, 66, CLEAR)
    rect(px, 66, 84, 126, 94, CLEAR)
    rect(px, 66, 112, 110, 122, CLEAR)
    return px


# ---------------------------------------------------------------------------
# PNG 编码（无第三方依赖）
# ---------------------------------------------------------------------------

def write_png(path, px):
    raw = b""
    for y in range(D):
        line = b"\x00"  # PNG 每行开头的 filter type = None
        for x in range(D):
            alpha = (px[2 * y][2 * x] + px[2 * y][2 * x + 1]
                     + px[2 * y + 1][2 * x] + px[2 * y + 1][2 * x + 1]) // 4
            line += bytes((255, 255, 255, alpha))
        raw += line

    def chunk(tag, data):
        return (struct.pack(">I", len(data)) + tag + data
                + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF))

    content = (b"\x89PNG\r\n\x1a\n"
               + chunk(b"IHDR", struct.pack(">IIBBBBB", D, D, 8, 6, 0, 0, 0))
               + chunk(b"IDAT", zlib.compress(raw, 9))
               + chunk(b"IEND", b""))
    with open(path, "wb") as handle:
        handle.write(content)


BUILDERS = {
    "dining": icon_dining,
    "daily": icon_daily,
    "transport": icon_transport,
    "baby": icon_baby,
    "medical": icon_medical,
    "social": icon_social,
    "leisure": icon_leisure,
    "misc": icon_misc,
    "salary": icon_salary,
    "bonus": icon_bonus,
    "parttime": icon_parttime,
    "invest": icon_invest,
    "gift": icon_gift,
    "receipt": icon_receipt,
}


def main():
    base = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                        "..", "assets", "category")
    os.makedirs(base, exist_ok=True)
    for name, builder in BUILDERS.items():
        write_png(os.path.join(base, name + ".png"), builder())
    print("generated %d category icons into %s" % (len(BUILDERS), os.path.normpath(base)))


if __name__ == "__main__":
    main()
