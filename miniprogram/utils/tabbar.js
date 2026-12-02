'use strict';

/**
 * 钱途何在 · 自定义 tabBar 选中态同步
 *
 * 自定义 tabBar 不会自动高亮，需要每个 tab 页在 onShow 里显式写入 selected。
 * 这里集中做空值防护：非 tab 页、组件尚未 ready 时静默跳过。
 */
function sync(page, index) {
    if (!page || typeof page.getTabBar !== 'function') {
        return;
    }
    const bar = page.getTabBar();
    if (bar) {
        bar.setData({ selected: index });
    }
}

module.exports = { sync: sync };
