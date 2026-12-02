'use strict';

/**
 * 钱途何在 · 家庭与成员
 * 一个家庭共用一本账：成员各自记录，流水与汇总合并展示。
 * 云端共享模式通过微信登录 + 6 位数字家庭码加入；本机账本只保存在当前设备。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const backend = require('../../services/backend');
const fmt = require('../../utils/format');

function shortTime(millis) {
    if (!millis) return '';
    const date = new Date(millis);
    const pad = function (value) { return value < 10 ? '0' + value : String(value); };
    return (date.getMonth() + 1) + '/' + date.getDate() + ' '
        + pad(date.getHours()) + ':' + pad(date.getMinutes());
}

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needSignIn: false,
        loginError: '',
        appName: C.APP_NAME,
        familyName: '',
        inviteCode: '',
        modeLabel: '',
        isShared: false,
        members: [],
        isOwner: false,
        application: null,
        joinRequests: [],
        pendingCount: 0,
        showDialog: false,
        dialogType: '',
        dialogTitle: '',
        dialogValue: '',
        dialogCode: '',
        dialogTargetId: '',
        dialogValueLabel: '',
        dialogPlaceholder: '',
        dialogHint: '',
        inviteCodeLength: C.INVITE_CODE_LENGTH,
    },

    onShow() {
        this.load();
    },

    async load() {
        this.setData(ledger.isReady()
            ? { errorText: '', needSignIn: false, loginError: '' }
            : { viewState: 'loading', errorText: '', needSignIn: false, loginError: '' });
        if (backend.isSharedMode()) {
            const session = await getApp().ensureSession();
            if (session.error) {
                this.setData({
                    viewState: 'error',
                    needSignIn: true,
                    errorText: '尚未登录微信账号，登录后即可与家人共用一本账',
                    loginError: (session.error && session.error.message) || '',
                });
                return;
            }
        }
        let result = await ledger.refresh();
        // 无论当前是否已加入账本，都先检查「我的加入申请」是否已被创建者同意
        const application = await ledger.resolveJoinApplication();
        if (application.joined) {
            // 从「尚未加入」状态自动完成加入后，重新取一次结果，避免页面仍停留在未加入
            result = await ledger.refresh();
        }
        const requests = await ledger.listJoinRequests();
        const shared = this.joinRequestView(application, requests.error ? [] : requests.data);
        if (result.error) {
            // 退出 / 删除账本后的「待加入」状态：不报错，直接给加入与新建两个入口
            if (result.error.code === 'NO_FAMILY') {
                this.setData(Object.assign({
                    viewState: 'joining',
                    errorText: result.error.message,
                    needSignIn: false,
                    isShared: backend.isSharedMode(),
                }, shared));
                return;
            }
            this.setData(Object.assign({
                viewState: 'error',
                errorText: result.error.message,
                needSignIn: result.error.code === 'NO_OPENID',
            }, shared));
            return;
        }
        this.render(shared);
    },

    /** 把业务层申请状态与待审列表整理成 WXML 可直接渲染的字段 */
    joinRequestView(application, requests) {
        const list = Array.isArray(requests) ? requests : [];
        const joinRequests = list.filter(function (row) {
            return row.status === 'pending';
        }).map(function (row) {
            return {
                id: row._id,
                name: row.applicantName,
                timeText: shortTime(row.createdAt),
            };
        });
        let applicationView = null;
        const pendingApply = application && application.pending ? application.pending : null;
        if (pendingApply && application.status !== 'none') {
            const labels = {
                pending: '等待创建者同意',
                approved: '已同意，正在加入账本',
                rejected: '创建者已拒绝本次申请',
            };
            applicationView = {
                code: pendingApply.code,
                name: pendingApply.name,
                status: application.status,
                statusText: labels[application.status] || '待处理',
                errorText: application.error ? application.error.message : '',
                needSwitch: application.status === 'approved'
                    && !!application.error
                    && application.error.code === 'FAMILY_NOT_EMPTY',
            };
        }
        return {
            application: applicationView,
            joinRequests: joinRequests,
            pendingCount: joinRequests.length,
        };
    },

    render(shared) {
        const state = ledger.getState();
        const records = ledger.getRecords();
        const myId = state.myMember ? state.myMember._id : '';
        const members = ledger.getMembers().map(function (member) {
            const count = records.filter(function (record) {
                return record.memberId === member._id;
            }).length;
            return {
                id: member._id,
                name: member.name,
                initial: fmt.initial(member.name),
                color: member.color || C.MEMBER_COLORS[0],
                roleLabel: member.role === 'owner' ? '创建者'
                    : (member.openid ? '家庭成员' : '代记成员'),
                countText: count + ' 笔',
                isMe: member._id === myId,
                canRemove: member._id !== myId,
            };
        });
        this.setData(Object.assign({
            viewState: 'ready',
            familyName: C.normalizeFamilyName(state.family ? state.family.name : ''),
            inviteCode: state.family ? state.family.inviteCode : '',
            modeLabel: state.modeLabel,
            isShared: state.isShared,
            isOwner: state.isOwner,
            members: members,
        }, shared || {}));
    },

    noop() {},

    async onSignIn() {
        wx.showLoading({ title: '登录中', mask: true });
        const result = await getApp().signIn();
        wx.hideLoading();
        if (result.error) {
            this.setData({ loginError: (result.error && result.error.message) || '登录失败，请重试' });
            wx.showToast({ title: '登录失败', icon: 'none' });
            return;
        }
        wx.showToast({ title: '登录成功', icon: 'success' });
        this.load();
    },

    /** 用户显式选择本机账本（不静默降级：明确告知数据不共享） */
    onUseLocal() {
        wx.showModal({
            title: '仅用本机账本',
            content: '本机账本只保存在这台设备，不会与家人共享。确认切换吗？',
            success: (res) => {
                if (!res.confirm) return;
                getApp().switchMode('local');
                this.load();
            },
        });
    },

    onToggleMode() {
        if (!this.data.isShared) {
            getApp().switchMode('hosted');
            this.load();
            return;
        }
        wx.showModal({
            title: '切换为本机账本',
            content: '切换后数据只保存在这台设备，云端账本仍保留，随时可切回。确认切换吗？',
            success: (res) => {
                if (!res.confirm) return;
                getApp().switchMode('local');
                this.load();
            },
        });
    },

    onCopyCode() {
        wx.setClipboardData({ data: this.data.inviteCode });
    },

    openAdd() {
        this.setData({
            showDialog: true,
            dialogType: 'add',
            dialogTitle: '添加家庭成员',
            dialogValue: '',
            dialogCode: '',
            dialogTargetId: '',
            dialogValueLabel: '成员称呼',
            dialogPlaceholder: '如：爸爸、妈妈、我',
            dialogHint: '用于登记家庭成员；「记一笔」会自动绑定当前微信账号对应的成员。',
        });
    },

    openRename(event) {
        this.setData({
            showDialog: true,
            dialogType: 'rename',
            dialogTitle: '修改成员称呼',
            dialogValue: event.currentTarget.dataset.name,
            dialogCode: '',
            dialogTargetId: event.currentTarget.dataset.id,
            dialogValueLabel: '成员称呼',
            dialogPlaceholder: '请输入新的称呼',
            dialogHint: '改名会同步更新历史账目与已导出数据中的「成员」字段。',
        });
    },

    openRenameFamily() {
        this.setData({
            showDialog: true,
            dialogType: 'family',
            dialogTitle: '修改家庭名称',
            dialogValue: this.data.familyName,
            dialogCode: '',
            dialogTargetId: '',
            dialogValueLabel: '家庭名称',
            dialogPlaceholder: '请输入家庭名称',
            dialogHint: '',
        });
    },

    openJoin() {
        this.setData({
            showDialog: true,
            dialogType: 'join',
            dialogTitle: '加入家人的账本',
            dialogValue: '',
            dialogCode: '',
            dialogTargetId: '',
            dialogValueLabel: '我的称呼',
            dialogPlaceholder: '如：爸爸、妈妈、我',
            dialogHint: '提交后需要家庭创建者同意；同意后下次打开小程序会自动加入。不点「创建家庭」不会生成新的家庭码。',
        });
    },

    onDialogInput(event) {
        this.setData({ dialogValue: event.detail.value });
    },

    onDialogCodeInput(event) {
        const digits = String(event.detail.value || '')
            .replace(/[^0-9]/g, '')
            .slice(0, C.INVITE_CODE_LENGTH);
        this.setData({ dialogCode: digits });
    },

    onDialogCancel() {
        this.setData({ showDialog: false });
    },

    async onDialogConfirm() {
        const type = this.data.dialogType;
        const value = this.data.dialogValue;
        let result;
        if (type === 'add') {
            result = await ledger.addMember(value);
        } else if (type === 'rename') {
            result = await ledger.renameMember(this.data.dialogTargetId, value);
        } else if (type === 'family') {
            result = await ledger.renameFamily(value);
        } else {
            this.pendingJoinArgs = { code: this.data.dialogCode, name: value };
            result = await ledger.applyJoinFamily(this.data.dialogCode, value);
        }
        this.setData({ showDialog: false });
        if (result.error) {
            if (result.error.code === 'FAMILY_NOT_EMPTY') {
                this.confirmSwitch(result.error.message);
                return;
            }
            wx.showToast({ title: result.error.message, icon: 'none' });
            return;
        }
        if (type === 'join') {
            wx.showToast({
                title: result.data && result.data.status === 'joined'
                    ? '已加入新账本' : '申请已提交，等待同意',
                icon: 'none',
            });
            this.load();
            return;
        }
        wx.showToast({ title: '已完成', icon: 'success' });
        this.render();
    },

    /** 原账本有数据时，让用户明确选择「保留原账本并退出」再完成加入 */
    confirmSwitch(message) {
        wx.showModal({
            title: '切换账本需要确认',
            content: message + '\n点「保留并退出」：原账本与账目留在云端，你本人退出后加入新账本；如需彻底删除原账本，请先导出备份，再用「退出 / 删除当前账本」。',
            confirmText: '保留并退出',
            cancelText: '取消',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                const args = this.pendingJoinArgs || { code: '', name: '' };
                const result = await ledger.joinFamily(args.code, args.name, 'keep');
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                await ledger.cancelJoinApplication();
                wx.showToast({ title: '已加入新账本', icon: 'success' });
                this.load();
            },
        });
    },

    // -----------------------------------------------------------------------
    // 加入申请：申请人查看状态 / 撤销，创建者同意 / 拒绝
    // -----------------------------------------------------------------------

    onRefreshApplication() {
        this.load();
        wx.showToast({ title: '已刷新申请状态', icon: 'none' });
    },

    onCancelApplication() {
        wx.showModal({
            title: '撤销加入申请',
            content: '撤销后需要重新提交申请，确认撤销吗？',
            confirmColor: '#E8663D',
            success: async (res) => {
                if (!res.confirm) return;
                const result = await ledger.cancelJoinApplication();
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已撤销申请', icon: 'success' });
                this.load();
            },
        });
    },

    /** 已通过但原账本有数据：让用户确认「保留原账本并退出」后完成加入 */
    onConfirmSwitchApplication() {
        const apply = this.data.application;
        if (!apply) return;
        this.pendingJoinArgs = { code: apply.code, name: apply.name };
        this.confirmSwitch('申请已获同意，但当前账本还有账目，需要先确认如何离开原账本。');
    },

    onApproveJoin(event) {
        const id = event.currentTarget.dataset.id;
        wx.showModal({
            title: '同意加入',
            content: '同意后，对方下次打开小程序会自动加入这本账。确认同意吗？',
            success: async (res) => {
                if (!res.confirm) return;
                const result = await ledger.reviewJoinRequest(id, 'approve');
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已同意，等待对方加入', icon: 'none' });
                this.load();
            },
        });
    },

    onRejectJoin(event) {
        const id = event.currentTarget.dataset.id;
        wx.showModal({
            title: '拒绝加入',
            content: '拒绝后对方可以重新提交申请，确认拒绝吗？',
            confirmColor: '#E8663D',
            success: async (res) => {
                if (!res.confirm) return;
                const result = await ledger.reviewJoinRequest(id, 'reject');
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已拒绝申请', icon: 'none' });
                this.load();
            },
        });
    },

    /** 删除误创建的账本：空账本可直接删；有数据时二次确认并提示先导出备份 */
    onLeaveFamily() {
        const recordCount = ledger.getRecords().length;
        const memberCount = ledger.getMembers().length;
        const isEmpty = recordCount === 0 && memberCount <= 1;
        wx.showModal({
            title: isEmpty ? '删除误创建的账本' : '删除当前账本',
            content: isEmpty
                ? '当前账本没有账目、只有你一人，删除后可重新加入家人的账本。确认删除吗？'
                : '当前账本有 ' + recordCount + ' 笔账目 / ' + memberCount + ' 位成员，删除会清空全部数据且不可恢复。建议先在「数据传输」导出备份；若只想加入别的账本，可直接点「加入家人的账本」并选择保留原账本。确认删除吗？',
            confirmText: '确认删除',
            confirmColor: '#E23D34',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                const result = await ledger.leaveCurrentFamily(isEmpty ? 'empty' : 'purge');
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                wx.showToast({ title: '已删除，可加入家人的账本', icon: 'none' });
                this.load();
            },
        });
    },

    async onCreateFamily() {
        const result = await ledger.createNewFamily();
        if (result.error) {
            wx.showToast({ title: result.error.message, icon: 'none' });
            return;
        }
        await this.load();
        wx.showToast({ title: '家庭已创建', icon: 'success' });
    },

    onRemoveMember(event) {
        const id = event.currentTarget.dataset.id;
        wx.showModal({
            title: '移除成员',
            content: '仅可移除没有任何账目的成员，确认继续吗？',
            confirmColor: '#E8663D',
            success: async (res) => {
                if (!res.confirm) {
                    return;
                }
                const result = await ledger.removeMember(id);
                if (result.error) {
                    wx.showToast({ title: result.error.message, icon: 'none' });
                    return;
                }
                this.render();
                wx.showToast({ title: '已移除', icon: 'success' });
            },
        });
    },
});
