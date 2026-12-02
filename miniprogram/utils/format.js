'use strict';

/**
 * 钱途何在 · 日期、金额、文本与指纹工具
 *
 * 金额在内部一律以「分」为单位的正整数存储，仅在展示与 CSV 导入导出时转换为「元」。
 */

const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];

function pad2(value) {
    return value < 10 ? '0' + value : String(value);
}

function today() {
    const d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

function currentMonth() {
    return today().slice(0, 7);
}

function timestamp() {
    const d = new Date();
    return String(d.getFullYear()) + pad2(d.getMonth() + 1) + pad2(d.getDate())
        + '_' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds());
}

/** 在 YYYY-MM-DD 日期上偏移天数，返回 YYYY-MM-DD */
function shiftDays(date, delta) {
    const parts = String(date || today()).split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2] + Number(delta || 0));
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
}

/**
 * 归一化日期：接受 YYYY-MM-DD 与 YYYY/MM/DD（Excel 常输出后者），月日允许 1~2 位，
 * 两个分隔符必须一致；统一返回 YYYY-MM-DD，无效日期返回空串。
 *
 * 必须先归一化再入库：账目按 date 字符串做月份筛选、排序与去重指纹，
 * 原样保存 2026/10/13 会与 2026-10-13 被判成两笔不同的账目。
 */
function normalizeDate(value) {
    const text = typeof value === 'string' ? value.trim() : '';
    const matched = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(text);
    if (!matched) {
        return '';
    }
    const y = Number(matched[1]);
    const m = Number(matched[3]);
    const d = Number(matched[4]);
    if (m < 1 || m > 12 || d < 1 || d > 31) {
        return '';
    }
    const date = new Date(y, m - 1, d);
    if (date.getFullYear() !== y || date.getMonth() !== m - 1 || date.getDate() !== d) {
        return '';
    }
    return y + '-' + pad2(m) + '-' + pad2(d);
}

function isValidDate(value) {
    return normalizeDate(value) !== '';
}

function isValidMonth(value) {
    return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

/** 月份起止日期，month 形如 '2026-11' */
function monthBounds(month) {
    if (!isValidMonth(month)) {
        return { from: '', to: '' };
    }
    const parts = month.split('-').map(Number);
    const lastDay = new Date(parts[0], parts[1], 0).getDate();
    return {
        from: month + '-01',
        to: month + '-' + pad2(lastDay),
    };
}

/**
 * 账本里有记录的月份（倒序，YYYY-MM），供「导出范围」按月分批使用。
 * limit > 0 时只返回最近的 limit 个月；无效日期行直接忽略。
 */
function monthsOfRecords(records, limit) {
    const seen = {};
    (records || []).forEach(function (record) {
        const date = record && record.date;
        if (typeof date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(date)) {
            seen[date.slice(0, 7)] = true;
        }
    });
    const months = Object.keys(seen).sort().reverse();
    return limit > 0 ? months.slice(0, limit) : months;
}

/**
 * 账本里有记录的年份（倒序，YYYY），供「账单·年度」顶部的年份选择器使用。
 * 为了让没有历史账目的年份也能翻看，默认把当年往前 span 年一并列出，
 * 同时纳入账目里出现的所有年份（含未来日期），最多 60 个。
 */
function yearsOfRecords(records, currentYear, span) {
    const now = Number(currentYear) || Number(today().slice(0, 4));
    const seen = {};
    (records || []).forEach(function (record) {
        const date = record && record.date;
        if (typeof date === 'string' && /^\d{4}[-/]\d{1,2}[-/]\d{1,2}$/.test(date)) {
            seen[Number(date.slice(0, 4))] = true;
        }
    });
    const years = Object.keys(seen).map(Number).filter(function (year) {
        return year >= 1970 && year <= 9999;
    });
    const start = Math.min(now - (Number(span) || 5), now, ...years);
    const end = Math.max(now, ...years);
    const options = [];
    for (let year = end; year >= start && options.length < 60; year -= 1) {
        options.push(String(year));
    }
    return options;
}

function shiftMonth(month, delta) {
    if (!isValidMonth(month)) {
        return month;
    }
    const parts = month.split('-').map(Number);
    const date = new Date(parts[0], parts[1] - 1 + delta, 1);
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1);
}

function monthLabel(month) {
    if (!isValidMonth(month)) {
        return month || '';
    }
    const parts = month.split('-');
    return Number(parts[0]) + '年' + Number(parts[1]) + '月';
}

function dateLabel(date) {
    const normalized = normalizeDate(date);
    if (!normalized) {
        return date || '';
    }
    const parts = normalized.split('-').map(Number);
    const d = new Date(parts[0], parts[1] - 1, parts[2]);
    return parts[1] + '月' + parts[2] + '日 ' + WEEKDAYS[d.getDay()];
}

/** '2026-11-13' -> '2026-11'；斜杠日期先归一化，避免得到 '2026/11' */
function monthOf(date) {
    if (typeof date !== 'string') {
        return '';
    }
    const normalized = normalizeDate(date);
    return (normalized || date).slice(0, 7);
}

/** 元字符串 -> 分整数；非法返回 null */
function yuanToFen(input) {
    if (typeof input !== 'string' && typeof input !== 'number') {
        return null;
    }
    const text = String(input).trim();
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) {
        return null;
    }
    const parts = text.split('.');
    const fen = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0') || 0);
    if (!Number.isSafeInteger(fen) || fen <= 0 || fen > 99999999999) {
        return null;
    }
    return fen;
}

/** 分整数 -> 元字符串，固定两位小数，不带货币符号和千分位（CSV 使用） */
function fenToYuan(fen) {
    const value = Number(fen) || 0;
    const sign = value < 0 ? '-' : '';
    const abs = Math.abs(Math.round(value));
    return sign + Math.floor(abs / 100) + '.' + pad2(abs % 100);
}

/** 分整数 -> 带千分位的展示文本（页面使用） */
function formatAmount(fen) {
    const parts = fenToYuan(fen).split('.');
    const grouped = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return grouped + '.' + parts[1];
}

/** 稳定哈希：双 FNV 变体，输出 16 位十六进制，用于账目去重指纹 */
function hashString(input) {
    const text = String(input === null || input === undefined ? '' : input);
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        h1 = Math.imul(h1 ^ code, 0x01000193) >>> 0;
        h2 = Math.imul(h2 ^ code, 0x85ebca6b) >>> 0;
        h2 = (h2 ^ (h2 >>> 13)) >>> 0;
    }
    return ('00000000' + h1.toString(16)).slice(-8)
        + ('00000000' + h2.toString(16)).slice(-8);
}

let sequence = 0;

function createId(prefix) {
    sequence = (sequence + 1) % 1000000;
    return String(prefix || 'id') + '_' + Date.now().toString(36)
        + '_' + sequence.toString(36)
        + '_' + Math.random().toString(36).slice(2, 8);
}

/** 6 位纯数字家庭码（保留前导 0），创建家庭与本机模式共用 */
function randomFamilyCode(length) {
    const size = Number(length) || 6;
    let code = '';
    for (let i = 0; i < size; i += 1) {
        code += String(Math.floor(Math.random() * 10));
    }
    return code;
}

/** 毫秒时间戳 -> 云端 timestamptz 可接受的 ISO 字符串 */
function isoFromMillis(value) {
    const n = Number(value);
    if (!isFinite(n) || n <= 0) {
        return new Date().toISOString();
    }
    return new Date(n).toISOString();
}

/** 云端 timestamptz -> 毫秒时间戳，供页面排序使用 */
function millisFromIso(value) {
    if (!value) {
        return 0;
    }
    const parsed = Date.parse(value);
    return isNaN(parsed) ? 0 : parsed;
}

/** 成员头像文字：取名称第一个字符 */
function initial(name) {
    const text = typeof name === 'string' ? name.trim() : '';
    return text ? Array.from(text)[0] : '?';
}

function clampText(value, maxLength) {
    const text = typeof value === 'string' ? value.trim() : '';
    return text.length > maxLength ? text.slice(0, maxLength) : text;
}

module.exports = {
    WEEKDAYS,
    pad2,
    today,
    currentMonth,
    timestamp,
    shiftDays,
    normalizeDate,
    isValidDate,
    isValidMonth,
    monthBounds,
    monthsOfRecords,
    yearsOfRecords,
    shiftMonth,
    monthLabel,
    dateLabel,
    monthOf,
    yuanToFen,
    fenToYuan,
    formatAmount,
    hashString,
    createId,
    randomFamilyCode,
    isoFromMillis,
    millisFromIso,
    initial,
    clampText,
};
