'use strict';

/**
 * 钱途何在 · 流水页
 * 合并展示家庭所有成员的账目，按日期分组，支持月份 / 成员 / 收支类型筛选。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const summary = require('../../services/summary');
const fmt = require('../../utils/format');
const tabbar = require('../../utils/tabbar');

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        needSignIn: false,
        appName: C.APP_NAME,
        slogan: C.APP_SLOGAN,
        currentMemberName: '',
        month: '',
        monthText: '',
        keyword: '',
        quickCategories: [],
        memberNames: ['全部成员'],
        memberIndex: 0,
        memberText: '全部成员',
        typeOptions: ['全部', '支出', '收入'],
        typeIndex: 0,
        typeText: '全部',
        overview: {
            incomeText: '0.00',
            expenseText: '0.00',
            balanceText: '0.00',
            balanceNegative: false,
            count: 0,
        },
        groups: [],
        listCount: 0,
    },

    onLoad() {
        const month = fmt.currentMonth();
        this.setData({ month: month, monthText: fmt.monthLabel(month) });
    },

    onShow() {
        tabbar.sync(this, C.TAB_INDEX.index);
        this.load();
    },

    onPullDownRefresh() {
        // 下拉是用户明确要求「现在就同步」，必须绕过缓存窗口
        this.load(true).then(function () {
            wx.stopPullDownRefresh();
        });
    },

    goFamily() {
        wx.navigateTo({ url: '/pages/family/family' });
    },

    async load(force) {
        this.setData(ledger.isReady()
            ? { errorText: '', needSignIn: false, needFamily: false }
            : { viewState: 'loading', errorText: '', needSignIn: false, needFamily: false });
        const result = force ? await ledger.forceRefresh() : await ledger.refresh();
        if (result.error) {
            this.setData({
                viewState: 'error',
                errorText: result.error.message,
                needSignIn: result.error.code === 'NO_OPENID' || result.error.code === 'NO_PERMISSION',
                needFamily: result.error.code === 'NO_FAMILY',
            });
            return;
        }
        this.render();
    },

    /** 云端会话失效时，从流水页直接重新登录并重建账本 */
    async onSignIn() {
        this.setData({ viewState: 'loading' });
        const session = await getApp().signIn();
        if (session && session.error) {
            this.setData({
                viewState: 'error',
                errorText: session.error.message || '微信登录失败，请重试',
                needSignIn: true,
            });
            return;
        }
        ledger.reset();
        await this.load();
    },

    render() {
        const state = ledger.getState();
        const members = ledger.getMembers();
        const memberNames = ['全部成员'].concat(members.map(function (member) {
            return member.name;
        }));
        let memberIndex = this.data.memberIndex;
        if (memberIndex >= memberNames.length) {
            memberIndex = 0;
        }
        const bounds = fmt.monthBounds(this.data.month);
        const memberId = memberIndex === 0 ? '' : members[memberIndex - 1]._id;
        const typeIndex = this.data.typeIndex;
        const type = typeIndex === 1 ? C.TYPES.EXPENSE
            : (typeIndex === 2 ? C.TYPES.INCOME : '');

        const filtered = summary.filterRecords(ledger.getRecords(), {
            from: bounds.from,
            to: bounds.to,
            memberId: memberId,
            type: type,
            keyword: this.data.keyword,
        });
        const overview = summary.totals(filtered);
        const colorMap = ledger.getCategoryColorMap();
        const quickCategories = ledger.getRecentCategories().slice(0, 6).map(function (name) {
            return {
                name: name,
                color: colorMap[name] || C.categoryColor(name),
                short: fmt.initial(name),
            };
        });

        const groupMap = {};
        filtered.forEach(function (record) {
            if (!groupMap[record.date]) {
                groupMap[record.date] = {
                    date: record.date,
                    dateText: fmt.dateLabel(record.date),
                    income: 0,
                    expense: 0,
                    items: [],
                };
            }
            const group = groupMap[record.date];
            const isIncome = record.type === C.TYPES.INCOME;
            if (isIncome) {
                group.income += record.amount;
            } else {
                group.expense += record.amount;
            }
            group.items.push({
                id: record._id,
                category: record.category,
                categoryPath: ledger.getCategoryPathText(record.category, record.type),
                categoryShort: C.categoryGlyph(record.category),
                categoryIcon: ledger.getCategoryIcon(record.category, record.type),
                color: colorMap[record.category] || C.categoryColor(record.category),
                note: record.note || record.category,
                memberName: record.memberName,
                memberShort: fmt.initial(record.memberName),
                isIncome: isIncome,
                amountText: fmt.formatAmount(record.amount),
                readOnly: !ledger.canModifyRecord(record),
            });
        });

        const groups = Object.keys(groupMap).sort().reverse().map(function (key) {
            const group = groupMap[key];
            group.dayIncomeText = fmt.formatAmount(group.income);
            group.dayExpenseText = fmt.formatAmount(group.expense);
            return group;
        });

        const current = ledger.getCurrentMember();
        this.setData({
            viewState: 'ready',
            currentMemberName: current ? current.name : '',
            monthText: fmt.monthLabel(this.data.month),
            memberNames: memberNames,
            memberIndex: memberIndex,
            memberText: memberNames[memberIndex],
            typeText: this.data.typeOptions[typeIndex],
            overview: overview,
            groups: groups,
            listCount: filtered.length,
            quickCategories: quickCategories,
        });
    },

    onPrevMonth() {
        this.setData({ month: fmt.shiftMonth(this.data.month, -1) }, () => this.render());
    },

    onNextMonth() {
        this.setData({ month: fmt.shiftMonth(this.data.month, 1) }, () => this.render());
    },

    onMonthChange(event) {
        this.setData({ month: String(event.detail.value).slice(0, 7) }, () => this.render());
    },

    onMemberChange(event) {
        this.setData({ memberIndex: Number(event.detail.value) }, () => this.render());
    },

    onTypeChange(event) {
        this.setData({ typeIndex: Number(event.detail.value) }, () => this.render());
    },

    onSearchInput(event) {
        this.setData({ keyword: event.detail.value }, () => this.render());
    },

    onClearSearch() {
        this.setData({ keyword: '' }, () => this.render());
    },

    onQuickCategoryTap(event) {
        const name = event.currentTarget.dataset.name;
        wx.navigateTo({ url: '/pages/record/record?category=' + encodeURIComponent(name) });
    },

    onRecordTap(event) {
        wx.navigateTo({ url: '/pages/record/record?id=' + event.currentTarget.dataset.id });
    }
});
