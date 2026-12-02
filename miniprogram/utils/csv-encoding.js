'use strict';

/**
 * 钱途何在 · CSV 文件编码识别与解码
 *
 * 背景：Windows 中文环境下 Excel / WPS「另存为 CSV」默认使用 ANSI(GBK) 编码，
 * 而小程序导出的是 UTF-8（带 BOM）。若用 readFile({encoding:'utf8'}) 直接读 GBK
 * 文件，微信底层解码失败会返回空字符串，页面随即提示「文件内容为空」。
 *
 * 解决：读取时不指定 encoding，拿到 ArrayBuffer 后自行判断：
 *   1) BOM：EF BB BF -> UTF-8；FF FE -> UTF-16LE；FE FF -> UTF-16BE；
 *   2) 无 BOM 且整段字节是合法 UTF-8 -> UTF-8；
 *   3) 否则按 GBK 解码（内置 utils/gbk-table.js 码位表）。
 * 小程序 JS 环境不保证支持 TextDecoder('gbk')，因此 UTF-8 与 GBK 都自行实现。
 *
 * 返回 { text, encoding, label }；label 可直接展示给用户，说明识别到的编码。
 */

const GBK_TABLE = require('./gbk-table');
const GBK_TRAIL_SPAN = 191; // 0x40..0xFE

function toBytes(input) {
    if (!input) {
        return null;
    }
    if (typeof ArrayBuffer !== 'undefined' && input instanceof ArrayBuffer) {
        return new Uint8Array(input);
    }
    if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView(input)) {
        return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    }
    if (Array.isArray(input)) {
        return Uint8Array.from(input);
    }
    return null;
}

/** 严格 UTF-8 解码：任一字节序列非法即返回 null，交给 GBK 解码器处理 */
function decodeUtf8(bytes, start, end) {
    let out = '';
    let i = start;
    while (i < end) {
        const b = bytes[i];
        if (b < 0x80) {
            out += String.fromCharCode(b);
            i += 1;
            continue;
        }
        let count = 0;
        let codePoint = 0;
        let minimum = 0;
        if (b >= 0xC2 && b <= 0xDF) {
            count = 2; codePoint = b & 0x1F; minimum = 0x80;
        } else if (b >= 0xE0 && b <= 0xEF) {
            count = 3; codePoint = b & 0x0F; minimum = 0x800;
        } else if (b >= 0xF0 && b <= 0xF4) {
            count = 4; codePoint = b & 0x07; minimum = 0x10000;
        } else {
            return null;
        }
        if (i + count > end) {
            return null;
        }
        for (let k = 1; k < count; k += 1) {
            const continuation = bytes[i + k];
            if (continuation < 0x80 || continuation > 0xBF) {
                return null;
            }
            codePoint = (codePoint << 6) | (continuation & 0x3F);
        }
        if (codePoint < minimum || codePoint > 0x10FFFF
            || (codePoint >= 0xD800 && codePoint <= 0xDFFF)) {
            return null;
        }
        if (codePoint <= 0xFFFF) {
            out += String.fromCharCode(codePoint);
        } else {
            const shifted = codePoint - 0x10000;
            out += String.fromCharCode(0xD800 + (shifted >> 10), 0xDC00 + (shifted & 0x3FF));
        }
        i += count;
    }
    return out;
}

/** GBK 解码：ASCII 单字节直通，双字节查码位表；未定义码位输出 U+FFFD */
function decodeGbk(bytes, start, end) {
    let out = '';
    let i = start;
    while (i < end) {
        const b = bytes[i];
        if (b < 0x80) {
            out += String.fromCharCode(b);
            i += 1;
            continue;
        }
        if (b === 0x80) {
            out += '\u20AC'; // GBK 扩展的欧元符号
            i += 1;
            continue;
        }
        const trail = bytes[i + 1];
        if (b >= 0x81 && b <= 0xFE && i + 1 < end
            && trail >= 0x40 && trail <= 0xFE && trail !== 0x7F) {
            const index = (b - 0x81) * GBK_TRAIL_SPAN + (trail - 0x40);
            const ch = GBK_TABLE.charAt(index);
            out += (ch && ch !== ' ') ? ch : '\uFFFD';
            i += 2;
            continue;
        }
        out += '\uFFFD';
        i += 1;
    }
    return out;
}

function decodeUtf16(bytes, start, end, littleEndian) {
    let out = '';
    for (let i = start; i + 1 < end; i += 2) {
        const unit = littleEndian
            ? (bytes[i] | (bytes[i + 1] << 8))
            : ((bytes[i] << 8) | bytes[i + 1]);
        out += String.fromCharCode(unit);
    }
    return out;
}

function decodeCsvFile(input) {
    if (typeof input === 'string') {
        return { text: input, encoding: 'text', label: '' };
    }
    const bytes = toBytes(input);
    if (!bytes || bytes.length === 0) {
        return { text: '', encoding: 'unknown', label: '' };
    }
    const end = bytes.length;
    if (end >= 3 && bytes[0] === 0xEF && bytes[1] === 0xBB && bytes[2] === 0xBF) {
        const bomText = decodeUtf8(bytes, 3, end);
        if (bomText !== null) {
            return { text: bomText, encoding: 'utf8-bom', label: 'UTF-8（带 BOM）' };
        }
        // 少数工具先写 UTF-8 BOM、内容却按 ANSI 保存，仍按 GBK 兜底
        return { text: decodeGbk(bytes, 3, end), encoding: 'gbk', label: 'ANSI/GBK（已自动识别）' };
    }
    if (end >= 2 && bytes[0] === 0xFF && bytes[1] === 0xFE) {
        return { text: decodeUtf16(bytes, 2, end, true), encoding: 'utf16le', label: 'UTF-16 LE' };
    }
    if (end >= 2 && bytes[0] === 0xFE && bytes[1] === 0xFF) {
        return { text: decodeUtf16(bytes, 2, end, false), encoding: 'utf16be', label: 'UTF-16 BE' };
    }
    const utf8 = decodeUtf8(bytes, 0, end);
    if (utf8 !== null) {
        // 极小概率：GBK 双字节恰好拼成合法 UTF-8 序列。用表头首列「日期」二次判定，
        // 避免把中文 CSV 解成拉丁字母乱码；不含表头时两种解码结果一致，不影响判定。
        if (utf8.indexOf('日期') === -1) {
            const gbk = decodeGbk(bytes, 0, end);
            if (gbk.indexOf('日期') !== -1) {
                return { text: gbk, encoding: 'gbk', label: 'ANSI/GBK（已自动识别）' };
            }
        }
        return { text: utf8, encoding: 'utf8', label: 'UTF-8' };
    }
    return { text: decodeGbk(bytes, 0, end), encoding: 'gbk', label: 'ANSI/GBK（已自动识别）' };
}

module.exports = {
    decodeCsvFile,
    toBytes,
};
