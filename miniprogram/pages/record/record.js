'use strict';

/**
 * 钱途何在 · 记一笔 / 编辑账目
 *
 * 字段：日期、收支类型、金额、分类、备注、记录成员；
 *      分类在数据库与 CSV 里拆成「一级分类」「二级分类」两个独立字段。
 * 交互：底部固定「金额实时结果 + 备注/日期工具条 + 数字键盘」，页面滚动时不动；
 *      键盘支持连续加减并即时试算，右下角「保存」直接提交，
 *      原「清空」键位改为「保存并继续」，原「完成」键移除。
 * 成员：不再手工录入/选择，一个微信账号只对应自己的成员，自动取当前账号成员。
 * 校验仍完全复用 utils/validate.js，保证表单与 CSV 导入规则一致。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const fmt = require('../../utils/format');
const amount = require('../../utils/amount');

// 主键盘 3 列 × 4 行；侧栏为运算符与跨两行的「保存」
const KEYPAD_MAIN = [
    { k: '7', t: '7' }, { k: '8', t: '8' }, { k: '9', t: '9' },
    { k: '4', t: '4' }, { k: '5', t: '5' }, { k: '6', t: '6' },
    { k: '1', t: '1' }, { k: '2', t: '2' }, { k: '3', t: '3' },
    { k: '.', t: '.' }, { k: '0', t: '0' }, { k: 'saveContinue', t: '保存并继续', op: true, fn: true },
];

const KEYPAD_SIDE = [
    { k: '-', t: '−', op: true },
    { k: '+', t: '+', op: true },
    { k: 'save', t: '保存', primary: true },
];

function locateCategory(name) {
    if (!name) return { type: '', key: '' };
    const types = [C.TYPES.EXPENSE, C.TYPES.INCOME];
    for (let t = 0; t < types.length; t += 1) {
        const tree = ledger.getCategoryTree(types[t]);
        for (let i = 0; i < tree.length; i += 1) {
            const primary = tree[i];
            if (primary.name === name) return { type: types[t], key: primary.key };
            for (let j = 0; j < primary.children.length; j += 1) {
                if (primary.children[j].name === name) return { type: types[t], key: primary.key };
            }
        }
    }
    return { type: '', key: '' };
}

function dateLabelOf(date, today) {
    if (date === today) return '今天';
    if (date === fmt.shiftDays(today, -1)) return '昨天';
    return String(date || '').slice(5).replace('-', '/');
}

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        editId: '',
        type: C.TYPES.EXPENSE,
        typeItems: [],
        amountExpr: '',
        amountDisplay: '0',
        amountExprText: '',
        keypadMain: KEYPAD_MAIN,
        keypadSide: KEYPAD_SIDE,
        date: '',
        dateLabel: '今天',
        dateIsToday: true,
        dateIsYesterday: false,
        category: '',
        categoryPathText: '',
        primaryTabs: [],
        activePrimaryKey: '',
        categoryItems: [],
        note: '',
        noteLength: 0,
        noteSummary: '',
        noteMaxLength: C.NOTE_MAX_LENGTH,
        quickNotes: [],
        noteOpen: false,
        dateOpen: false,
        saving: false,
        readOnly: false,
        readOnlyHint: '',
    },

    onLoad(options) {
        this.editId = options.id || '';
        this.copyFrom = options.copy || '';
        this.presetCategory = options.category || '';
        this.myMemberId = '';
        this.sourceMemberId = '';
        this.setData({
            date: fmt.today(),
            editId: this.editId,
            noteMaxLength: C.NOTE_MAX_LENGTH,
        });
        this.load();
    },

    goFamily() {
        wx.navigateTo({ url: '/pages/family/family' });
    },

    async load() {
        const result = await ledger.refresh();
        if (result.error) {
            this.setData({
                viewState: 'error',
                errorText: result.error.message,
                needFamily: result.error.code === 'NO_FAMILY',
            });
            return;
        }
        // 一个账号对应一个成员：始终使用账号本人的成员，不读可切换的 currentMemberId
        const self = ledger.getMyMember();
        this.myMemberId = self ? self._id : '';

        const notes = [];
        C.QUICK_NOTES.concat(ledger.getRecentNotes()).forEach(function (name) {
            if (name && notes.indexOf(name) === -1 && notes.length < 10) {
                notes.push(name);
            }
        });
        const patch = {
            viewState: 'ready',
            needFamily: false,
            quickNotes: notes.map(function (name) { return { name: name }; }),
        };

        const sourceId = this.editId || this.copyFrom;
        if (sourceId) {
            const found = ledger.getRecords().filter((record) => record._id === sourceId);
            const record = found[0];
            if (record) {
                // 编辑历史账目时保留原记录成员，避免把别人的账目改到自己名下
                this.sourceMemberId = this.editId ? (record.memberId || '') : '';
                patch.type = record.type;
                patch.amountExpr = fmt.fenToYuan(record.amount);
                patch.date = this.copyFrom ? fmt.today() : record.date;
                patch.category = record.category;
                patch.note = record.note || '';
                patch.noteLength = (record.note || '').length;
                patch.activePrimaryKey = locateCategory(record.category).key;
                // 编辑他人账目时只读：成员只能改删自己记录的账目，创建者可管理全部
                if (this.editId && !ledger.canModifyRecord(record)) {
                    patch.readOnly = true;
                    patch.readOnlyHint = '这是 ' + (record.memberName || '其他成员')
                        + ' 记录的账目，仅可查看；家庭创建者可以修改或删除。';
                }
            }
        } else {
            const preset = locateCategory(this.presetCategory);
            if (preset.type) {
                patch.type = preset.type;
                patch.category = this.presetCategory;
                patch.activePrimaryKey = preset.key;
            }
        }
        this.setData(patch, () => this.syncView({}));
    },

    /** 统一派生视图数据，避免在 WXML 里调用函数 */
    syncView(patch) {
        const next = Object.assign({}, this.data, patch || {});
        const tree = ledger.getCategoryTree(next.type);
        let active = null;
        for (let i = 0; i < tree.length; i += 1) {
            if (tree[i].key === next.activePrimaryKey) {
                active = tree[i];
                break;
            }
        }
        if (!active) active = tree[0] || null;
        const categoryItems = [];
        if (active) {
            categoryItems.push({
                key: active.key,
                name: active.name,
                color: active.color,
                icon: active.icon,
                glyph: C.categoryGlyph(active.name),
                on: next.category === active.name,
                isPrimary: true,
            });
            active.children.forEach(function (child) {
                categoryItems.push({
                    key: child.key,
                    name: child.name,
                    color: child.color,
                    // 二级标签不显示图标，页面回退显示名称首字
                    icon: '',
                    glyph: C.categoryGlyph(child.name),
                    on: next.category === child.name,
                    isPrimary: false,
                });
            });
        }
        // 连续加减即时试算：主金额直接显示结果，表达式以小字保留，无需点「完成」
        const preview = amount.preview(next.amountExpr);
        const display = preview || next.amountExpr || '0';
        const exprText = preview && preview !== next.amountExpr ? next.amountExpr + ' =' : '';
        const today = fmt.today();
        this.setData(Object.assign({}, patch, {
            typeItems: [
                { key: C.TYPES.EXPENSE, label: '支出', on: next.type === C.TYPES.EXPENSE },
                { key: C.TYPES.INCOME, label: '收入', on: next.type === C.TYPES.INCOME },
            ],
            primaryTabs: tree.map(function (primary) {
                return { key: primary.key, name: primary.name, color: primary.color, on: active && primary.key === active.key };
            }),
            activePrimaryKey: active ? active.key : '',
            categoryItems: categoryItems,
            categoryPathText: next.category ? ledger.getCategoryPathText(next.category, next.type) : '',
            amountDisplay: display,
            amountExprText: exprText,
            dateLabel: dateLabelOf(next.date, today),
            dateIsToday: next.date === today,
            dateIsYesterday: next.date === fmt.shiftDays(today, -1),
            noteSummary: next.note ? (next.note.length > 8 ? next.note.slice(0, 8) + '…' : next.note) : '',
        }));
    },

    /** 只读态下所有输入都不改表单；复制为新账目仍允许（生成的是本人新记录） */
    isReadOnly() {
        return !!this.data.readOnly;
    },

    onTypeTap(event) {
        if (this.isReadOnly()) return;
        this.syncView({
            type: event.currentTarget.dataset.key,
            category: '',
            activePrimaryKey: '',
            errorText: '',
        });
    },

    onPrimaryTap(event) {
        if (this.isReadOnly()) return;
        this.syncView({ activePrimaryKey: event.currentTarget.dataset.key, errorText: '' });
    },

    onCategoryTap(event) {
        if (this.isReadOnly()) return;
        this.syncView({ category: event.currentTarget.dataset.name, errorText: '' });
    },

    /** 备注 / 日期浮层互斥展开，二者都属于底部固定区 */
    onToggleNote() {
        if (this.isReadOnly()) return;
        this.syncView({ noteOpen: !this.data.noteOpen, dateOpen: false });
    },

    onToggleDate() {
        if (this.isReadOnly()) return;
        this.syncView({ dateOpen: !this.data.dateOpen, noteOpen: false });
    },

    onKeyTap(event) {
        if (this.isReadOnly()) return;
        const key = event.currentTarget.dataset.k;
        if (key === 'save') {
            return this.onSubmit();
        }
        if (key === 'saveContinue') {
            return this.onSubmitContinue();
        }
        this.syncView({
            amountExpr: amount.press(this.data.amountExpr, key),
            errorText: '',
        });
    },

    /** 长按金额区一次性清空（键盘上的清空键已改为「保存并继续」） */
    onAmountLongPress() {
        if (this.isReadOnly()) return;
        this.syncView({ amountExpr: '', errorText: '' });
    },

    onNoteInput(event) {
        if (this.isReadOnly()) return;
        const value = event.detail.value;
        this.syncView({ note: value, noteLength: value.length });
    },

    onQuickNoteTap(event) {
        if (this.isReadOnly()) return;
        const value = event.currentTarget.dataset.name;
        this.syncView({ note: value, noteLength: value.length });
    },

    onDateChange(event) {
        if (this.isReadOnly()) return;
        this.syncView({ date: event.detail.value, dateOpen: false });
    },

    onDateShortcut(event) {
        if (this.isReadOnly()) return;
        const delta = Number(event.currentTarget.dataset.delta);
        this.syncView({ date: fmt.shiftDays(fmt.today(), delta), dateOpen: false });
    },

    async submit(continueEditing) {
        if (this.isReadOnly()) {
            this.setData({ errorText: '这条账目仅可查看，无权修改' });
            return null;
        }
        if (this.data.saving) {
            return null;
        }
        const checked = amount.evaluate(this.data.amountExpr);
        if (!checked.ok) {
            this.setData({ errorText: checked.error });
            return null;
        }
        if (!this.data.category) {
            this.setData({ errorText: '请选择分类标签' });
            return null;
        }
        const memberId = this.editId ? (this.sourceMemberId || this.myMemberId) : this.myMemberId;
        if (!memberId) {
            this.setData({ errorText: '当前账号未绑定成员，请在家庭设置中检查' });
            return null;
        }
        this.setData({ saving: true, errorText: '', noteOpen: false, dateOpen: false });
        const result = await ledger.saveRecord({
            date: this.data.date,
            type: this.data.type,
            amount: checked.value,
            category: this.data.category,
            memberId: memberId,
            note: this.data.note,
        }, this.editId);
        this.setData({ saving: false });
        if (result.error) {
            this.setData({ errorText: result.error.message });
            return result;
        }
        if (continueEditing) {
            // 编辑态连记时，保存后转为新增态，避免后续继续覆盖刚编辑的账目
            this.editId = '';
            this.copyFrom = '';
            this.sourceMemberId = '';
            this.syncView({
                editId: '',
                amountExpr: '',
                note: '',
                noteLength: 0,
                errorText: '',
            });
            wx.showToast({ title: '已保存，继续记一笔', icon: 'none' });
            return result;
        }
        wx.showToast({ title: '已保存', icon: 'success' });
        setTimeout(function () {
            wx.navigateBack();
        }, 500);
        return result;
    },

    onSubmit() {
        return this.submit(false);
    },

    onSubmitContinue() {
        return this.submit(true);
    },

    /** 复制当前账目为一条新账目（日期改为今天），保留类型、金额、分类、成员与备注 */
    onCopyRecord() {
        if (!this.editId) {
            return;
        }
        wx.redirectTo({ url: '/pages/record/record?copy=' + this.editId });
    },

    onBack() {
        wx.navigateBack();
    },

    onDelete() {
        if (this.isReadOnly()) {
            return;
        }
        const editId = this.editId;
        wx.showModal({
            title: '删除账目',
            content: '删除后不可恢复，确认删除这条账目吗？',
            confirmColor: '#E8663D',
            success: async function (res) {
                if (!res.confirm) {
                    return;
                }
                const result = await ledger.deleteRecord(editId);
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已删除', icon: 'success' });
                setTimeout(function () {
                    wx.navigateBack();
                }, 500);
            },
        });
    },
});
