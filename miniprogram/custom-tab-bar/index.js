'use strict';

/**
 * 钱途何在 · 自定义底部导航
 *
 * 结构、文案、图标与跳转路径全部取自 constants.TAB_BAR_ITEMS，
 * 中间的凸起圆按钮走 navigateTo（记一笔是独立页面，不是 tab）。
 */
const C = require('../constants/index');

const ITEMS = C.TAB_BAR_ITEMS.map(function (item) {
    return Object.assign({}, item, { url: '/' + item.pagePath });
});

Component({
    data: {
        selected: C.TAB_INDEX.index,
        items: ITEMS,
        brand: C.BRAND_YELLOW,
    },

    methods: {
        onTap(event) {
            const index = Number(event.currentTarget.dataset.index);
            const item = this.data.items[index];
            if (!item) {
                return;
            }
            if (item.action) {
                wx.navigateTo({ url: item.url });
                return;
            }
            if (index === this.data.selected) {
                return;
            }
            wx.switchTab({ url: item.url });
        },
    },
});
