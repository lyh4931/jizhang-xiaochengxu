'use strict';

/**
 * 钱途何在 · 自定义底部导航冒烟测试（不依赖微信运行时）
 * 用法：node tools/test_navigation.js
 *
 * 用最小运行时桩加载 custom-tab-bar 组件，验证五格结构与点击行为：
 * 中间按钮 navigateTo 记一笔，两侧 switchTab，重复点当前 tab 不跳转。
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const calls = [];
let component = null;

global.wx = {
    navigateTo: function (options) { calls.push({ kind: 'navigateTo', url: options.url }); },
    switchTab: function (options) { calls.push({ kind: 'switchTab', url: options.url }); },
};
global.Component = function (config) { component = config; };

const C = require('../constants/index');
require('../custom-tab-bar/index');

assert.ok(component, 'custom-tab-bar 未注册为 Component');
const items = component.data.items;
assert.strictEqual(items.length, 5);
assert.strictEqual(component.data.brand, C.BRAND_YELLOW);
assert.strictEqual(items[2].action, true);

function tap(index) {
    component.methods.onTap.call(component, { currentTarget: { dataset: { index: String(index) } } });
}

tap(2);
assert.deepStrictEqual(calls.pop(), { kind: 'navigateTo', url: '/pages/record/record' });
console.log('  ok - 中央凸起按钮进入「记一笔」页');

tap(3);
assert.deepStrictEqual(calls.pop(), { kind: 'switchTab', url: '/pages/bills/bills' });
tap(4);
assert.deepStrictEqual(calls.pop(), { kind: 'switchTab', url: '/pages/settings/settings' });
tap(1);
assert.deepStrictEqual(calls.pop(), { kind: 'switchTab', url: '/pages/stats/stats' });
console.log('  ok - 四个 tab 项 switchTab 路径正确');

tap(0);
assert.strictEqual(calls.length, 0, '重复点击当前 tab 不应产生跳转');
component.data.selected = 1;
tap(0);
assert.deepStrictEqual(calls.pop(), { kind: 'switchTab', url: '/pages/index/index' });
console.log('  ok - 切换选中态后流水页可再次进入');

const app = JSON.parse(fs.readFileSync(path.join(ROOT, 'app.json'), 'utf8'));
assert.strictEqual(app.tabBar.custom, true);
const declared = app.tabBar.list.map(function (item) { return item.pagePath; });
assert.deepStrictEqual(declared, items.filter(function (item) {
    return !item.action;
}).map(function (item) { return item.pagePath; }));
console.log('  ok - app.json tabBar.list 与五格导航非按钮项一致');

console.log('自定义底部导航测试全部通过');
