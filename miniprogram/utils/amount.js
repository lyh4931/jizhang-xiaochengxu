'use strict';

/**
 * 钱途何在 · 记账键盘金额表达式
 *
 * 键盘输入的是字符串表达式（如 "38.5+12-6"），提交前统一求值成两位小数的「元」字符串，
 * 再交给 utils/format.yuanToFen 转成「分」。全程使用整数分累加，避免浮点误差。
 * 对外只暴露纯函数，便于离线回归测试。
 */

const { fenToYuan, yuanToFen } = require('./format');

function lastOperand(expr) {
    const parts = String(expr).split(/[+-]/);
    return parts[parts.length - 1];
}

/** 键盘按键 -> 新表达式；非法输入被静默忽略，不产生畸形表达式 */
function press(expr, key) {
    const text = String(expr || '');
    if (key === 'clear') {
        return '';
    }
    if (key === 'backspace') {
        return text.slice(0, -1);
    }
    if (key === '+' || key === '-') {
        if (!text) return text;
        if (/[+-]$/.test(text)) {
            return text.slice(0, -1) + key;
        }
        return text + key;
    }
    if (key === '.') {
        const last = lastOperand(text);
        if (last.indexOf('.') >= 0) return text;
        if (!last) return text + '0.';
        return text + '.';
    }
    if (/^[0-9]$/.test(String(key))) {
        if (text.length >= 24) return text;
        const last = lastOperand(text);
        if (last.indexOf('.') >= 0) {
            if (last.split('.')[1].length >= 2) return text;
        } else if (last.length >= 9) {
            return text;
        }
        if (last === '0') {
            return text.slice(0, -1) + key;
        }
        return text + key;
    }
    return text;
}

function toFen(text) {
    if (!/^\d{1,9}(\.\d{1,2})?$/.test(text)) {
        return null;
    }
    const parts = text.split('.');
    const fen = Number(parts[0]) * 100 + Number((parts[1] || '').padEnd(2, '0') || 0);
    return Number.isSafeInteger(fen) ? fen : null;
}

/** 表达式 -> { ok, value, error }；value 为两位小数的元字符串 */
function evaluate(expr) {
    let text = String(expr || '').trim();
    if (!text) {
        return { ok: false, value: '', error: '请输入金额' };
    }
    // 末尾的运算符或小数点视为未完成输入，先截掉；中间的空操作数仍属于非法表达式
    while (/[+-]$/.test(text) || /\.$/.test(text)) {
        text = text.slice(0, -1);
    }
    if (!text) {
        return { ok: false, value: '', error: '请输入完整金额' };
    }
    const parts = text.split(/([+-])/);
    let total = 0;
    let sign = 1;
    for (let i = 0; i < parts.length; i += 1) {
        const token = parts[i];
        if (token === '+' || token === '-') {
            sign = token === '+' ? 1 : -1;
            continue;
        }
        if (!token || !/^[\d.]+$/.test(token)) {
            return { ok: false, value: '', error: '金额表达式不完整' };
        }
        const fen = toFen(token);
        if (fen === null) {
            return { ok: false, value: '', error: '金额最多保留两位小数' };
        }
        total += sign * fen;
        sign = 1;
    }
    if (!Number.isSafeInteger(total) || total <= 0) {
        return { ok: false, value: '', error: '金额应大于 0' };
    }
    const value = fenToYuan(total);
    if (yuanToFen(value) === null) {
        return { ok: false, value: '', error: '金额超出可记录范围' };
    }
    return { ok: true, value: value, error: '' };
}

/** 键盘上方的即时试算结果，仅用于提示，不参与提交 */
function preview(expr) {
    const result = evaluate(expr);
    return result.ok ? result.value : '';
}

module.exports = { press, evaluate, preview };
