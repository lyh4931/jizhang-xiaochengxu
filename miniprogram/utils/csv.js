'use strict';

/**
 * 钱途何在 · CSV 编解码
 *
 * 当前格式（7 列）：日期,类型,金额,一级分类,二级分类,成员,备注
 *  - 一级 / 二级分类直接取自账目的 primaryCategory / secondaryCategory 两个独立字段，
 *    与数据库里的两列一一对应；只记在一级标签下的账目，「二级分类」留空。
 *  - 兼容历史 6 列（日期,类型,金额,分类,成员,备注）：导入时按分类树自动拆成两级。
 *  - 日期 YYYY-MM-DD；导入也接受 YYYY/MM/DD，由 fmt.normalizeDate 统一归一化后入库；
 *    类型「收入 / 支出」；金额为元、最多两位小数、不带货币符号；
 *  - 备注可为空，可包含逗号、双引号与换行（导出时按 RFC 4180 转义）。
 *  - 导出编码 UTF-8 并附加 BOM，兼容 Excel 直接打开；导入按字节自动识别
 *    UTF-8 / UTF-16 / ANSI(GBK)，见 utils/csv-encoding.js。
 */

const C = require('../constants/index');
const { fenToYuan } = require('./format');

function escapeField(value) {
    const text = value === null || value === undefined ? '' : String(value);
    return /[",\r\n]/.test(text)
        ? '"' + text.replace(/"/g, '""') + '"'
        : text;
}

/**
 * 取一条账目的两级分类。
 * 账目两列都为空（旧版写入或云端尚未回填）时，按 parentOf 回调兜底推断，
 * 保证导出的「一级分类」「二级分类」不会是空白。
 */
function categoryLevels(record, parentOf) {
    const name = String((record && record.category) || '').trim();
    let primary = String((record && record.primaryCategory) || '').trim();
    let secondary = String((record && record.secondaryCategory) || '').trim();
    if (!primary && !secondary) {
        const parent = typeof parentOf === 'function' ? String(parentOf(record) || '').trim() : '';
        if (parent && parent !== name) {
            primary = parent;
            secondary = name;
        } else {
            primary = name;
        }
    }
    return { primary: primary, secondary: secondary };
}

/** 内部账目数组 -> CSV 文本（不含 BOM），表头与列顺序由 C.CSV_HEADERS 决定 */
function buildCSV(records, options) {
    const parentOf = options && typeof options.parentOf === 'function' ? options.parentOf : null;
    const lines = [C.CSV_HEADERS.join(',')];
    (records || []).forEach(function (record) {
        const level = categoryLevels(record, parentOf);
        const row = [
            record.date,
            C.TYPE_LABELS[record.type] || '',
            fenToYuan(record.amount),
            level.primary,
            level.secondary,
            record.memberName,
            record.note || '',
        ];
        lines.push(row.map(escapeField).join(','));
    });
    return lines.join(C.CSV_LINE_BREAK) + C.CSV_LINE_BREAK;
}

/** 仅含表头的模板文本（不含 BOM） */
function buildTemplateCSV() {
    return buildCSV([]);
}

/**
 * 解析 CSV 文本。
 * 返回 { headers, rows, error }；rows 元素为 { lineNo, cells }，lineNo 为原始行号（表头为第 1 行）。
 */
function parseCSV(text) {
    if (typeof text !== 'string' || text.length === 0) {
        return { headers: [], rows: [], error: '文件内容为空' };
    }
    const source = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    const parsedRows = [];
    let row = [];
    let field = '';
    let quoted = false;

    for (let i = 0; i < source.length; i += 1) {
        const ch = source[i];
        if (quoted) {
            if (ch === '"') {
                if (source[i + 1] === '"') {
                    field += '"';
                    i += 1;
                } else {
                    quoted = false;
                }
            } else {
                field += ch;
            }
        } else if (ch === '"' && field === '') {
            quoted = true;
        } else if (ch === ',') {
            row.push(field);
            field = '';
        } else if (ch === '\n' || ch === '\r') {
            if (ch === '\r' && source[i + 1] === '\n') {
                i += 1;
            }
            row.push(field);
            field = '';
            if (row.some(function (cell) { return cell.trim() !== ''; })) {
                parsedRows.push(row);
            }
            row = [];
        } else {
            field += ch;
        }
    }
    if (quoted) {
        return { headers: [], rows: [], error: '文件中有未闭合的双引号，请检查备注字段' };
    }
    row.push(field);
    if (row.some(function (cell) { return cell.trim() !== ''; })) {
        parsedRows.push(row);
    }
    if (parsedRows.length === 0) {
        return { headers: [], rows: [], error: '文件内容为空' };
    }

    const headers = parsedRows[0].map(function (cell) { return cell.trim(); });
    const rows = parsedRows.slice(1).map(function (cells, index) {
        return {
            lineNo: index + 2,
            cells: cells.map(function (cell) { return cell.trim(); }),
        };
    });
    return { headers: headers, rows: rows, error: null };
}

function sameHeaders(actual, expected) {
    if (!Array.isArray(actual) || actual.length !== expected.length) {
        return false;
    }
    for (let i = 0; i < expected.length; i += 1) {
        if (actual[i] !== expected[i]) {
            return false;
        }
    }
    return true;
}

/**
 * 表头解析：当前 7 列与历史 6 列都接受。
 * 返回 { error, layout, columnCount }；layout 为 'level'（两级）或 'legacy'（单列）。
 */
function resolveHeaders(headers) {
    if (!Array.isArray(headers) || headers.length === 0) {
        return { error: '表头缺失', layout: null, columnCount: 0 };
    }
    if (sameHeaders(headers, C.CSV_HEADERS)) {
        return { error: null, layout: 'level', columnCount: C.CSV_HEADERS.length };
    }
    if (sameHeaders(headers, C.CSV_LEGACY_HEADERS)) {
        return { error: null, layout: 'legacy', columnCount: C.CSV_LEGACY_HEADERS.length };
    }
    return {
        error: '表头应为 ' + C.CSV_HEADERS.length + ' 列：' + C.CSV_HEADERS.join(',')
            + '（也兼容旧版 ' + C.CSV_LEGACY_HEADERS.length + ' 列：' + C.CSV_LEGACY_HEADERS.join(',') + '）'
            + '；实际为 ' + headers.length + ' 列：' + headers.join(','),
        layout: null,
        columnCount: headers.length,
    };
}

/** 严格校验表头：列名与顺序必须与其中一种约定完全一致 */
function checkHeaders(headers) {
    return resolveHeaders(headers).error;
}

/** 按表头把 6/7 列单元格映射成中文列名键；统一补「分类」键供校验层使用 */
function rowToRaw(cells, headers) {
    const list = Array.isArray(headers) && headers.length ? headers : C.CSV_HEADERS;
    const raw = {};
    list.forEach(function (header, index) {
        raw[header] = cells[index] === undefined ? '' : cells[index];
    });
    if (list.indexOf('一级分类') !== -1) {
        const primary = String(raw['一级分类'] || '').trim();
        const secondary = String(raw['二级分类'] || '').trim();
        raw['分类'] = secondary || primary;
    }
    return raw;
}

module.exports = {
    escapeField,
    categoryLevels,
    buildCSV,
    buildTemplateCSV,
    parseCSV,
    resolveHeaders,
    checkHeaders,
    rowToRaw,
};
