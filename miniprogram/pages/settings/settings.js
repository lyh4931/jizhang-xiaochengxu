'use strict';

/**
 * 钱途何在 · 设置（唯一入口）
 *
 * 「家庭」与「数据」两个模块不再单列 tab，统一从本页进入：
 *   家庭设置 -> /pages/family/family
 *   分类管理 -> /pages/categories/categories
 *   数据传输 -> /pages/data/data
 * 入口文案与跳转路径全部取自 constants.SETTINGS_ENTRIES，避免命名漂移。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const recents = require('../../services/recents');
const fmt = require('../../utils/format');
const tabbar = require('../../utils/tabbar');

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        appName: C.APP_NAME,
        slogan: C.APP_SLOGAN,
        pageTitle: C.SETTINGS_TITLE,
        familyName: '',
        modeLabel: '',
        isShared: false,
        currentMemberName: '',
        memberCount: 0,
        recordCount: 0,
        monthExpenseText: '0.00',
        groups: [],
        headerText: C.CSV_HEADERS.join(','),
        recentCount: 0,
        familyBadge: '',
    },

    onShow() {
        tabbar.sync(this, C.TAB_INDEX.settings);
        this.load();
    },

    goFamily() {
        wx.navigateTo({ url: '/pages/family/family' });
    },

    async load() {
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
        // 创建者在设置页也能看到待审批的加入申请数量
        const requests = await ledger.listJoinRequests();
        const count = requests.error ? 0 : (requests.data || []).filter(function (row) {
            return row.status === 'pending';
        }).length;
        this.setData({ familyBadge: count > 0 ? count + ' 条待审' : '' });
        this.render();
    },

    render() {
        const state = ledger.getState();
        const entries = C.SETTINGS_ENTRIES;
        const current = ledger.getCurrentMember();
        const bounds = fmt.monthBounds(fmt.currentMonth());
        const monthExpense = ledger.getRecords().filter(function (record) {
            return record.type === C.TYPES.EXPENSE && record.date >= bounds.from && record.date <= bounds.to;
        }).reduce(function (sum, record) { return sum + record.amount; }, 0);
        const groups = [
            {
                title: '账本管理',
                items: [
                    Object.assign({}, entries.family, { icon: '家', badge: this.data.familyBadge }),
                    Object.assign({}, entries.categories, { icon: '签', badge: '' }),
                ],
            },
            {
                title: '数据',
                items: [
                    Object.assign({}, entries.data, { icon: '传', badge: '' }),
                ],
            },
        ];
        this.setData({
            viewState: 'ready',
            familyName: C.normalizeFamilyName(state.family ? state.family.name : ''),
            modeLabel: state.modeLabel,
            isShared: state.isShared,
            currentMemberName: current ? current.name : '',
            memberCount: state.members.length,
            recordCount: state.records.length,
            monthExpenseText: fmt.formatAmount(monthExpense),
            groups: groups,
            recentCount: recents.getRecentCategories().length,
        });
    },

    onMenuTap(event) {
        const path = event.currentTarget.dataset.path;
        if (!path) {
            return;
        }
        wx.navigateTo({ url: path });
    },

    onClearRecents() {
        wx.showModal({
            title: '清空常用分类',
            content: '仅清空本机的记账快捷入口，不会删除任何账目或分类标签。',
            success: (res) => {
                if (!res.confirm) return;
                recents.clear();
                this.render();
                wx.showToast({ title: '已清空', icon: 'success' });
            },
        });
    },
});
