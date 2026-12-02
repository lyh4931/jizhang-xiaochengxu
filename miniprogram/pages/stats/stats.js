'use strict';

/**
 * 钱途何在 · 收支汇总
 *
 * 顶部同屏展示「本月 / 本年 / 全部时间」三段时间范围（点任一段切换分析范围，
 * 并展开该范围的具体流水；流水逐条可点进「记一笔」修改或删除，无权账目只读）；
 * 下方支持按成员 / 按分类 / 按时间三个维度，结果始终以明细列表展示；
 * 按分类且处于一级标签时，点任一行可下钻查看该一级下的二级标签汇总。
 * 数据来源始终是家庭合并账本，因此各成员记录天然汇总在一起。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const summary = require('../../services/summary');
const fmt = require('../../utils/format');
const tabbar = require('../../utils/tabbar');

const PERIOD_RANGES = [
    { key: 'month', range: 0 },
    { key: 'year', range: 2 },
    { key: 'all', range: 3 },
];

// 具体流水按页加载，避免「全部时间」几千条一次 setData
const FLOW_PAGE_SIZE = 30;

const FLOW_TITLES = ['本月流水', '近 3 个月流水', '本年流水', '全部时间流水', '自定义范围流水'];

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        slogan: C.APP_SLOGAN,
        rangeOptions: ['本月', '近 3 个月', '本年', '全部时间', '自定义'],
        rangeIndex: 0,
        from: '',
        to: '',
        rangeText: '',
        showCustom: false,
        dimensionOptions: ['按成员', '按分类', '按时间'],
        dimensionIndex: 0,
        granularityOptions: ['按月', '按日', '按年'],
        granularityIndex: 0,
        categoryType: C.TYPES.EXPENSE,
        categoryLevel: C.CATEGORY_LEVEL.PRIMARY,
        levelOptions: ['一级标签', '二级标签'],
        levelIndex: 0,
        showLevelSwitch: false,
        totals: {
            incomeText: '0.00',
            expenseText: '0.00',
            balanceText: '0.00',
            balanceNegative: false,
            count: 0,
        },
        // 三段时间范围同屏；active 只标记下方的分析范围
        periods: [],
        // 点时间范围后展开的具体流水（可点进记一笔编辑）
        flowOpen: false,
        flowPage: 1,
        flowTitle: FLOW_TITLES[0],
        flowRows: [],
        flowTotal: 0,
        flowShown: 0,
        flowHasMore: false,
        // 一级标签下钻：非空时列表显示该一级对应的二级标签
        drillPrimary: '',
        rows: [],
        listTitle: '',
    },

    onShow() {
        tabbar.sync(this, C.TAB_INDEX.stats);
        this.load();
    },

    goFamily() {
        wx.navigateTo({ url: '/pages/family/family' });
    },

    async load() {
        // 已有内存快照时不切到全屏 loading：旧数据立即可见，后台同步完再重绘
        this.setData(ledger.isReady()
            ? { errorText: '', needFamily: false }
            : { viewState: 'loading', errorText: '', needFamily: false });
        const result = await ledger.refresh();
        if (result.error) {
            this.setData({
                viewState: 'error',
                errorText: result.error.message,
                needFamily: result.error.code === 'NO_FAMILY',
            });
            return;
        }
        this.render();
    },

    range() {
        const index = this.data.rangeIndex;
        const month = fmt.currentMonth();
        const bounds = fmt.monthBounds(month);
        if (index === 0) {
            return bounds;
        }
        if (index === 1) {
            return { from: fmt.shiftMonth(month, -2) + '-01', to: bounds.to };
        }
        if (index === 2) {
            const year = month.slice(0, 4);
            return { from: year + '-01-01', to: year + '-12-31' };
        }
        if (index === 3) {
            return { from: '', to: '' };
        }
        return { from: this.data.from, to: this.data.to };
    },

    /** 把任意维度的汇总行补齐列表渲染所需的数值字段 */
    decorateRows(groups) {
        return groups.map(function (group) {
            return {
                key: group.key,
                name: group.name,
                color: group.color,
                income: Number(group.income) || 0,
                expense: Number(group.expense) || 0,
                amount: Number(group.amount) || 0,
                percent: group.percent,
                primary: group.primary,
                secondary: group.secondary,
                right: group.right || '',
                icon: group.icon || '',
                drillable: !!group.drillable,
            };
        });
    },

    render() {
        const bounds = this.range();
        const allRecords = ledger.getRecords();
        const filtered = summary.filterRecords(allRecords, {
            from: bounds.from,
            to: bounds.to,
        });
        const totals = summary.totals(filtered);
        // 展开状态下才构造具体流水，避免未查看时白算几千行
        const flow = this.data.flowOpen
            ? summary.flowRows(filtered, { limit: FLOW_PAGE_SIZE * this.data.flowPage })
            : null;
        const colorMap = ledger.getCategoryColorMap();
        const flowRows = flow ? flow.rows.map(function (row, index) {
            // 权限按原始账目判定：创建者可改删全部，成员只能改删自己的
            const readOnly = !ledger.canModifyRecord(flow.matched[index]);
            return Object.assign({}, row, {
                color: colorMap[row.category] || C.categoryColor(row.category),
                categoryIcon: ledger.getCategoryIcon(row.category, row.type),
                categoryShort: C.categoryGlyph(row.category),
                categoryPath: ledger.getCategoryPathText(row.category, row.type),
                readOnly: readOnly,
                editHint: readOnly ? '仅查看' : '编辑',
            });
        }) : [];
        const dimensionIndex = this.data.dimensionIndex;
        const granularity = ['month', 'day', 'year'][this.data.granularityIndex];
        let groups = [];
        let listTitle = '';

        if (dimensionIndex === 0) {
            listTitle = '按成员汇总';
            groups = summary.groupByMember(filtered, ledger.getMembers()).map(function (group) {
                return {
                    key: group.key,
                    name: group.name,
                    color: group.color,
                    income: group.income,
                    expense: group.expense,
                    amount: group.expense,
                    primary: '支出 ' + group.expenseText,
                    secondary: '收入 ' + group.incomeText + ' · 结余 ' + group.balanceText,
                    percent: group.percent,
                    right: group.count + ' 笔',
                };
            });
        } else if (dimensionIndex === 1) {
            const level = this.data.categoryLevel;
            const categoryType = this.data.categoryType;
            const nodes = ledger.getCategoryNodes(categoryType);
            const drilled = level === C.CATEGORY_LEVEL.PRIMARY && !!this.data.drillPrimary;
            listTitle = drilled
                ? this.data.drillPrimary + ' · 二级标签汇总'
                : C.TYPE_LABELS[categoryType] + this.data.levelOptions[this.data.levelIndex] + '汇总';
            const source = drilled
                ? summary.groupBySecondaryUnderPrimary(filtered, categoryType, this.data.drillPrimary, nodes)
                : summary.groupByCategoryLevel(filtered, categoryType, level, nodes);
            groups = source.map(function (group) {
                return {
                    key: group.key,
                    name: group.name,
                    color: group.color,
                    // 只有未下钻的一级标签汇总显示图标；二级标签汇总回退纯色圆点
                    icon: level === C.CATEGORY_LEVEL.PRIMARY && !drilled
                        ? ledger.getCategoryIcon(group.name, categoryType) : '',
                    amount: group.amount,
                    primary: group.amountText,
                    secondary: '占比 ' + group.percent + '%',
                    percent: group.percent,
                    // 一级标签行可点开其二级标签；下钻后的二级行不再继续下钻
                    drillable: level === C.CATEGORY_LEVEL.PRIMARY && !drilled,
                    right: level === C.CATEGORY_LEVEL.PRIMARY && !drilled ? '查看二级 ›' : '',
                };
            });
        } else {
            listTitle = this.data.granularityOptions[this.data.granularityIndex] + '汇总';
            groups = summary.groupByTime(filtered, granularity).map(function (group, index) {
                return {
                    key: group.key,
                    name: group.name,
                    color: C.CATEGORY_PALETTE[index % C.CATEGORY_PALETTE.length],
                    income: group.income,
                    expense: group.expense,
                    amount: group.expense,
                    primary: '收 ' + group.incomeText + ' · 支 ' + group.expenseText,
                    secondary: '结余 ' + group.balanceText,
                    percent: group.percent,
                    right: group.count + ' 笔',
                };
            });
        }

        const rows = this.decorateRows(groups);
        const three = summary.periodTotals(allRecords, fmt.currentMonth());
        const periods = PERIOD_RANGES.map(function (item) {
            return Object.assign({}, three[item.key], {
                range: item.range,
                active: item.range === this.data.rangeIndex,
            });
        }, this);

        this.setData({
            viewState: 'ready',
            from: bounds.from,
            to: bounds.to,
            rangeText: (bounds.from || '不限') + ' 至 ' + (bounds.to || '不限'),
            showCustom: this.data.rangeIndex === 4,
            showLevelSwitch: dimensionIndex === 1,
            totals: totals,
            periods: periods,
            flowTitle: FLOW_TITLES[this.data.rangeIndex] || FLOW_TITLES[4],
            flowRows: flowRows,
            flowTotal: flow ? flow.total : 0,
            flowShown: flow ? flow.shown : 0,
            flowHasMore: flow ? flow.hasMore : false,
            rows: rows,
            listTitle: listTitle,
        });
    },

    /** 按分类的一级标签行：点开后显示该一级标签对应的二级标签汇总 */
    onStatRowTap(event) {
        const name = event.currentTarget.dataset.name;
        if (!name) {
            return;
        }
        this.setData({ drillPrimary: name }, () => this.render());
    },

    onDrillBack() {
        this.setData({ drillPrimary: '' }, () => this.render());
    },

    /** 点本月 / 本年 / 全部时间：切换下方分析范围，并展开该范围的具体流水 */
    onPeriodTap(event) {
        const index = Number(event.currentTarget.dataset.range);
        this.setData({
            rangeIndex: index,
            flowOpen: true,
            flowPage: 1,
            drillPrimary: '',
        }, () => this.render());
    },

    onFlowClose() {
        this.setData({ flowOpen: false, flowPage: 1 }, () => this.render());
    },

    onFlowMore() {
        this.setData({ flowPage: this.data.flowPage + 1 }, () => this.render());
    },

    /** 点流水行进入「记一笔」编辑；无权账目由该页显示只读态 */
    onFlowRecordTap(event) {
        const id = event.currentTarget.dataset.id;
        if (!id) {
            return;
        }
        wx.navigateTo({ url: '/pages/record/record?id=' + encodeURIComponent(id) });
    },

    onRangeChange(event) {
        this.setData({ rangeIndex: Number(event.detail.value), flowPage: 1, drillPrimary: '' }, () => this.render());
    },

    onDimensionChange(event) {
        this.setData({
            dimensionIndex: Number(event.currentTarget.dataset.index),
            drillPrimary: '',
        }, () => this.render());
    },

    onGranularityChange(event) {
        this.setData({ granularityIndex: Number(event.detail.value), drillPrimary: '' }, () => this.render());
    },

    onCategoryTypeTap(event) {
        this.setData({ categoryType: event.currentTarget.dataset.type, drillPrimary: '' }, () => this.render());
    },

    onLevelTap(event) {
        const index = Number(event.currentTarget.dataset.index);
        this.setData({
            levelIndex: index,
            categoryLevel: index === 0 ? C.CATEGORY_LEVEL.PRIMARY : C.CATEGORY_LEVEL.SECONDARY,
            drillPrimary: '',
        }, () => this.render());
    },

    onFromChange(event) {
        this.setData({ from: event.detail.value, flowPage: 1, drillPrimary: '' }, () => this.render());
    },

    onToChange(event) {
        this.setData({ to: event.detail.value, flowPage: 1, drillPrimary: '' }, () => this.render());
    },
});
