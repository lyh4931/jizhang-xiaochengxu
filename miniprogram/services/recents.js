'use strict';

/**
 * 钱途何在 · 本机使用偏好
 *
 * 记录「最近使用的分类」与「最近使用的备注」，用于流水页快捷入口和记一笔页的常用项。
 * 属于设备级交互偏好，不写入共享账本，各成员互不影响。
 */

const C = require('../constants/index');
const config = require('../config/index');

const KEY_CATEGORY = config.STORAGE_PREFIX + 'recentCategories';
const KEY_NOTE = config.STORAGE_PREFIX + 'recentNotes';

function safeGet(key) {
    try {
        if (typeof wx === 'undefined' || !wx.getStorageSync) return [];
        const value = wx.getStorageSync(key);
        return Array.isArray(value) ? value : [];
    } catch (error) {
        return [];
    }
}

function safeSet(key, rows) {
    try {
        if (typeof wx === 'undefined' || !wx.setStorageSync) return;
        wx.setStorageSync(key, rows);
    } catch (error) {
        // 存储不可用时忽略，不影响记账主流程
    }
}

function push(key, value, limit) {
    const text = String(value || '').trim();
    if (!text) return;
    const next = [text].concat(safeGet(key).filter(function (item) { return item !== text; }));
    safeSet(key, next.slice(0, limit));
}

function getRecentCategories() {
    return safeGet(KEY_CATEGORY);
}

function pushCategory(name) {
    push(KEY_CATEGORY, name, C.RECENT_CATEGORY_LIMIT);
}

function getRecentNotes() {
    return safeGet(KEY_NOTE);
}

function pushNote(note) {
    push(KEY_NOTE, note, 8);
}

/**
 * 分类改名或删除迁移后同步本机快捷入口，避免「常用分类」指向已不存在的标签。
 * to 为空字符串表示删除该快捷项；若目标名称已存在会自动去重。
 */
function replaceCategory(from, to) {
    const text = String(to || '').trim();
    const next = [];
    safeGet(KEY_CATEGORY).forEach(function (item) {
        const value = item === from ? text : item;
        if (value && next.indexOf(value) === -1) {
            next.push(value);
        }
    });
    safeSet(KEY_CATEGORY, next.slice(0, C.RECENT_CATEGORY_LIMIT));
}

function clear() {
    safeSet(KEY_CATEGORY, []);
    safeSet(KEY_NOTE, []);
}

module.exports = {
    getRecentCategories,
    pushCategory,
    getRecentNotes,
    pushNote,
    replaceCategory,
    clear,
};
