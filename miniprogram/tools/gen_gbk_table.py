# -*- coding: utf-8 -*-
"""生成 utils/gbk-table.js：GBK 双字节码位 -> Unicode 字符对照表。

Windows 中文环境下 Excel / WPS 另存 .csv 默认使用 ANSI(GBK) 编码，
微信小程序 readFile({encoding:'utf8'}) 读这类文件会失败（表现为「文件内容为空」）。
小程序 JS 环境没有可靠的 TextDecoder('gbk')，所以在端侧内置一张码位表自行解码。

索引公式：index = (lead - 0x81) * 191 + (trail - 0x40)
    lead  0x81..0xFE，trail 0x40..0xFE（0x7F 为未定义），共 126 * 191 = 24066 个码位。
空格 ' ' 表示该码位不是合法 GBK 字符，解码时输出 U+FFFD。

改编码表请改本脚本后重跑，不要手改生成的 JS 文件。
"""

import json
import os

LEAD_MIN, LEAD_MAX = 0x81, 0xFE
TRAIL_MIN, TRAIL_MAX = 0x40, 0xFE
TRAIL_SPAN = TRAIL_MAX - TRAIL_MIN + 1
PLACEHOLDER = ' '
FORBIDDEN = ('"', '\\', '\r', '\n', '\t', '\u2028', '\u2029')

chars = []
defined = 0
for lead in range(LEAD_MIN, LEAD_MAX + 1):
    for trail in range(TRAIL_MIN, TRAIL_MAX + 1):
        ch = PLACEHOLDER
        if trail != 0x7F:
            try:
                decoded = bytes((lead, trail)).decode('gbk')
            except UnicodeDecodeError:
                decoded = ''
            if decoded:
                if len(decoded) != 1 or 0xD800 <= ord(decoded[0]) <= 0xDFFF:
                    raise RuntimeError('GBK 码位 %02X%02X 映射到非单字符: %r' % (lead, trail, decoded))
                if decoded in FORBIDDEN or decoded == PLACEHOLDER:
                    raise RuntimeError('GBK 码位 %02X%02X 映射到需转义字符: %r' % (lead, trail, decoded))
                ch = decoded
                defined += 1
        chars.append(ch)

table = ''.join(chars)
assert len(table) == (LEAD_MAX - LEAD_MIN + 1) * TRAIL_SPAN

js_string = json.dumps(table, ensure_ascii=False)
js_string = js_string.replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')

content = """'use strict';

/**
 * GBK 双字节码位 -> Unicode 字符对照表。
 * 由 tools/gen_gbk_table.py 生成，请勿手改；索引 = (lead - 0x81) * 191 + (trail - 0x40)。
 * 空格表示该码位在 GBK 中未定义，解码时输出 U+FFFD。
 * 用途：兼容 Windows Excel / WPS 另存的 ANSI(GBK) 编码 .csv 文件。
 */
module.exports = %s;
""" % js_string

target = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'utils', 'gbk-table.js')
with open(target, 'w', encoding='utf-8', newline='\n') as handle:
    handle.write(content)

print('生成 %s' % target)
print('码位总数 %d，有效字符 %d，文件大小 %d 字节' % (
    len(table), defined, os.path.getsize(target)))
