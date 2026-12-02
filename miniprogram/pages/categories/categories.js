'use strict';

/**
 * 钱途何在 · 分类管理
 *
 * 一级标签 / 二级标签两层结构：查看（可折叠树 + 使用笔数）、新增、重命名、删除。
 * 系统默认分类与自建分类完全同权，均可改名、均可删除。
 *
 * 删除时若该分类下已有记录（一级标签还可能有下级标签），弹出「转移并删除」
 * 对话框：提示「该分类下已有记录」，并让用户选择目标分类 / 分组；目标不含当前分类。
 * 确认后先迁移历史记录，再删除原分类，账目不会丢失。
 *
 * 所有写操作经 ledger -> categories 服务，保证云端共享与本机账本行为一致。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        type: C.TYPES.EXPENSE,
        typeItems: [],
        tree: [],
        primaryCount: 0,
        secondaryCount: 0,
        expandedKeys: {},
        showDialog: false,
        dialogType: '',
        dialogTitle: '',
        dialogValue: '',
        dialogValueLabel: '',
        dialogPlaceholder: '',
        dialogHint: '',
        dialogTargetKey: '',
        dialogParentKey: '',
        showParentPicker: false,
        parentNames: [],
        parentKeys: [],
        parentIndex: 0,
        showDeleteDialog: false,
        deleteKey: '',
        deleteName: '',
        deleteRecordCount: 0,
        deleteChildCount: 0,
        deleteNeedTransfer: false,
        deleteSummary: '',
        deleteTargets: [],
        deleteTargetIndex: 0,
        deleteTargetLabel: '',
        deleteTargetEmpty: false,
        deleteConfirmText: '确认删除',
    },

    onLoad() {
        this.expanded = {};
    },

    onShow() {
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
        this.render();
    },

    render() {
        this.expanded = this.expanded || {};
        const type = this.data.type;
        const records = ledger.getRecords();
        const tree = ledger.getCategoryTree(type).map((primary) => {
            const children = primary.children.map((child) => {
                return {
                    key: child.key,
                    name: child.name,
                    color: child.color,
                    parentKey: child.parentKey,
                    count: records.filter(function (record) {
                        return record.type === type && record.category === child.name;
                    }).length,
                };
            });
            return {
                key: primary.key,
                name: primary.name,
                color: primary.color,
                icon: primary.icon,
                glyph: C.categoryGlyph(primary.name),
                children: children,
                childCount: children.length,
                count: records.filter(function (record) {
                    return record.type === type && record.category === primary.name;
                }).length,
                expanded: !!this.expanded[primary.key],
                levelLabel: '一级',
            };
        });
        const primaryCount = tree.length;
        const secondaryCount = tree.reduce(function (sum, item) { return sum + item.childCount; }, 0);
        const parentNames = tree.map(function (item) { return item.name; });
        const parentKeys = tree.map(function (item) { return item.key; });
        this.setData({
            viewState: 'ready',
            typeItems: [
                { key: C.TYPES.EXPENSE, label: '支出分类', on: type === C.TYPES.EXPENSE },
                { key: C.TYPES.INCOME, label: '收入分类', on: type === C.TYPES.INCOME },
            ],
            tree: tree,
            primaryCount: primaryCount,
            secondaryCount: secondaryCount,
            parentNames: parentNames,
            parentKeys: parentKeys,
        });
    },

    noop() {},

    onTypeTap(event) {
        this.setData({ type: event.currentTarget.dataset.key }, () => this.render());
    },

    onToggleExpand(event) {
        const key = event.currentTarget.dataset.key;
        this.expanded[key] = !this.expanded[key];
        this.render();
    },

    onExpandAll() {
        const next = {};
        const allOpen = this.data.tree.every(function (item) { return item.expanded; });
        this.data.tree.forEach(function (item) { next[item.key] = !allOpen; });
        this.expanded = next;
        this.render();
    },

    baseDialog(type, title) {
        return {
            showDialog: true,
            dialogType: type,
            dialogTitle: title,
            dialogTargetKey: '',
            dialogParentKey: '',
            dialogValue: '',
            showParentPicker: false,
            parentIndex: 0,
        };
    },

    openAddPrimary() {
        this.setData(Object.assign(this.baseDialog('primary', '新增一级标签'), {
            dialogValueLabel: '一级标签名称',
            dialogPlaceholder: '如：交通、宠物',
            dialogHint: '一级标签用于汇总归集，可在其下添加多个二级标签。名称在同一收支类型内不可重复。',
        }));
    },

    openAddSecondary(event) {
        const parentKey = event.currentTarget.dataset.key;
        const index = this.data.parentKeys.indexOf(parentKey);
        this.setData(Object.assign(this.baseDialog('secondary', '新增二级标签'), {
            dialogValueLabel: '二级标签名称',
            dialogPlaceholder: '如：公交地铁、打车',
            dialogHint: '二级标签会归属到所选的一级标签，记一笔时按一级分组展示。',
            showParentPicker: true,
            parentIndex: index >= 0 ? index : 0,
            dialogParentKey: parentKey,
        }));
    },

    openRename(event) {
        const key = event.currentTarget.dataset.key;
        const name = event.currentTarget.dataset.name;
        const level = Number(event.currentTarget.dataset.level);
        this.setData(Object.assign(this.baseDialog('rename', level === 1 ? '重命名一级标签' : '重命名二级标签'), {
            dialogValue: name,
            dialogTargetKey: key,
            dialogValueLabel: '新名称',
            dialogPlaceholder: '请输入新的分类名称',
            dialogHint: '系统分类也可以重命名；重命名会同步更新历史账目与 CSV 导出中的「分类」列。',
        }));
    },

    onDialogInput(event) {
        this.setData({ dialogValue: event.detail.value });
    },

    onParentChange(event) {
        const index = Number(event.detail.value);
        this.setData({
            parentIndex: index,
            dialogParentKey: this.data.parentKeys[index] || '',
        });
    },

    onDialogCancel() {
        this.setData({ showDialog: false });
    },

    async onDialogConfirm() {
        const type = this.data.dialogType;
        const parentKey = this.data.dialogParentKey || this.data.parentKeys[this.data.parentIndex] || '';
        let result;
        if (type === 'primary') {
            result = await ledger.addPrimaryCategory(this.data.type, this.data.dialogValue);
        } else if (type === 'secondary') {
            result = await ledger.addSecondaryCategory(this.data.type, parentKey, this.data.dialogValue);
        } else if (type === 'rename') {
            result = await ledger.renameCategory(this.data.dialogTargetKey, this.data.dialogValue);
        } else {
            this.setData({ showDialog: false });
            return;
        }
        this.setData({ showDialog: false });
        if (result.error) {
            wx.showToast({ title: result.error.message, icon: 'none' });
            return;
        }
        wx.showToast({ title: '已完成', icon: 'success' });
        await this.load();
    },

    /** 点击删除：先查占用，再决定是直接确认还是弹出目标选择 */
    onRemove(event) {
        const key = event.currentTarget.dataset.key;
        const info = ledger.getCategoryRemovalInfo(key);
        if (!info) {
            wx.showToast({ title: '分类标签不存在', icon: 'none' });
            return;
        }
        const targets = info.targets.map(function (item) {
            return { key: item.key, label: item.label };
        });
        const parts = [];
        if (info.recordCount > 0) {
            parts.push('该分类下已有 ' + info.recordCount + ' 笔记录');
        }
        if (info.childCount > 0) {
            parts.push('该分组下还有 ' + info.childCount + ' 个二级标签');
        }
        this.setData({
            showDeleteDialog: true,
            deleteKey: info.key,
            deleteName: info.name,
            deleteRecordCount: info.recordCount,
            deleteChildCount: info.childCount,
            deleteNeedTransfer: info.needsTransfer,
            deleteSummary: parts.join('，'),
            deleteTargets: targets,
            deleteTargetIndex: targets.length > 0 ? 0 : -1,
            deleteTargetLabel: targets.length > 0 ? targets[0].label : '',
            deleteTargetEmpty: info.needsTransfer && targets.length === 0,
            deleteConfirmText: info.needsTransfer ? '转移并删除' : '确认删除',
        });
    },

    onDeleteTargetChange(event) {
        const index = Number(event.detail.value);
        const item = this.data.deleteTargets[index] || this.data.deleteTargets[0] || { label: '' };
        this.setData({ deleteTargetIndex: index, deleteTargetLabel: item.label });
    },

    onDeleteCancel() {
        this.setData({ showDeleteDialog: false });
    },

    async onDeleteConfirm() {
        if (this.data.deleteNeedTransfer && this.data.deleteTargetEmpty) {
            wx.showToast({ title: '请先新增一个分类作为转移目标', icon: 'none' });
            return;
        }
        const target = this.data.deleteNeedTransfer
            ? (this.data.deleteTargets[this.data.deleteTargetIndex]
                || this.data.deleteTargets[0] || null)
            : null;
        wx.showLoading({
            title: this.data.deleteNeedTransfer ? '正在转移记录' : '正在删除',
            mask: true,
        });
        const result = await ledger.removeCategory(this.data.deleteKey, target ? target.key : '');
        wx.hideLoading();
        if (result.error) {
            wx.showToast({ title: result.error.message, icon: 'none' });
            return;
        }
        this.setData({ showDeleteDialog: false });
        const moved = result.data && result.data.transferred ? result.data.transferred : 0;
        wx.showToast({
            title: moved > 0 ? '已转移 ' + moved + ' 笔账目' : '已删除',
            icon: moved > 0 ? 'none' : 'success',
        });
        await this.load();
    },

    onRestoreDefaults() {
        wx.showModal({
            title: '恢复默认分类',
            content: '将删除当前分类并恢复系统默认的一级 / 二级分类树。已有账目会自动迁移到新分类，不会丢失；原分类名称不再保留。确认继续吗？',
            confirmColor: '#E8663D',
            success: async (res) => {
                if (!res.confirm) return;
                const result = await ledger.restoreDefaultCategories();
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                const moved = result.data && result.data.migrated ? result.data.migrated : 0;
                wx.showToast({
                    title: moved > 0 ? '已恢复，迁移 ' + moved + ' 笔账目' : '已恢复',
                    icon: moved > 0 ? 'none' : 'success',
                });
                await this.load();
            },
        });
    },
});
