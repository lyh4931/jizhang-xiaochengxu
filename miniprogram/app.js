'use strict';

const C = require('./constants/index');
const ledger = require('./services/ledger');
const backend = require('./services/backend');
const auth = require('./utils/wechat-auth');

App({
    globalData: {
        appName: C.APP_NAME,
        slogan: C.APP_SLOGAN,
        ready: false,
        bootstrapError: null,
    },

    onLaunch() {
        // 云端共享模式下先恢复/静默建立微信会话；登录失败直接返回可操作的错误，不再写云端
        this.readyPromise = this.ensureSession().then((session) => {
            if (session && session.error && backend.getMode() === 'hosted') {
                return {
                    data: null,
                    error: { code: 'NO_OPENID', message: session.error.message || '微信登录失败，请重试' },
                };
            }
            return ledger.bootstrap();
        }).then((result) => {
            this.globalData.ready = !result.error;
            this.globalData.bootstrapError = result.error;
            return result;
        });
    },

    /** 从后台切回前台时再查一次加入申请：创建者往往是在另一台设备同意的 */
    onShow() {
        // 从后台回前台：家人可能在另一台设备记了账，下一次页面 load 重新同步一次。
        // 页面已有内存快照，重同步期间不会白屏，只是数据稍后刷新。
        ledger.invalidateCache();
        // 未加入账本时 globalData.ready 为 false，但申请仍要检查，否则永远进不了家庭
        if (!ledger.getPendingApplication()) {
            return;
        }
        const pending = this.readyPromise || Promise.resolve();
        pending.then(() => ledger.resolveJoinApplication()).then(function (result) {
            if (!result || !result.joined) {
                return;
            }
            const pages = typeof getCurrentPages === 'function' ? getCurrentPages() : [];
            const current = pages[pages.length - 1];
            if (current && typeof current.load === 'function') {
                current.load();
            }
        });
    },

    /** 每次启动只尝试一次静默登录；失败时保留失败态，由「设置 → 家庭设置」提供显式重试 */
    ensureSession() {
        if (!this.sessionPromise) {
            this.sessionPromise = (async () => {
                if (backend.getMode() !== 'hosted') {
                    return { data: null, error: null };
                }
                const current = await auth.getSession();
                if (!current.error && current.data) {
                    return current;
                }
                return auth.signIn();
            })();
        }
        return this.sessionPromise;
    },

    /** 用户点击「微信一键登录」时调用 */
    signIn() {
        this.sessionPromise = auth.signIn();
        return this.sessionPromise;
    },

    signOut() {
        this.sessionPromise = null;
        return auth.signOut();
    },

    /** 显式切换运行模式，并清空内存中的账本状态 */
    switchMode(mode) {
        backend.setMode(mode);
        ledger.reset();
        this.sessionPromise = null;
        this.readyPromise = null;
        this.globalData.ready = false;
        this.globalData.bootstrapError = null;
    },

    ensureReady() {
        return this.readyPromise || Promise.resolve({ data: null, error: null });
    },
});
