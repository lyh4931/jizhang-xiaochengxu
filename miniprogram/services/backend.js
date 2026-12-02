'use strict';

/**
 * 钱途何在 · 数据层统一入口
 *
 * 页面与业务门面只依赖此文件，不直接访问存储或云服务。
 * 两种后端实现同一组 action，返回同一契约 Promise<{ data, error }>：
 *
 *   whoami       {}                                            -> { openid }
 *   bootstrap    { mode, familyName, memberName, inviteCode }  -> { family, member, members, created }
 *                mode 默认 idle（只恢复已有账本）；只有 'create' 会生成新家庭码，
 *                'join' 加入、'leave' 退出，端侧由用户显式操作触发。
 *   list         { collection, familyId }                      -> rows[]
 *   insert       { collection, row, familyId }                 -> row
 *   update       { collection, id, patch, familyId }           -> row
 *   remove       { collection, id, familyId }                  -> { removed }
 *   batchInsert  { collection, rows, familyId }                -> { inserted }
 *
 * 加入申请（创建者同意后才能加入，云端由 yjz_join_requests 表与 RLS 保证）：
 *   applyJoin         { inviteCode, memberName }   -> request（status: pending / approved）
 *   myJoinRequests    {}                          -> request[]（本人发出的申请）
 *   listJoinRequests  { familyId }                -> request[]（创建者收到的申请）
 *   reviewJoin        { requestId, decision }     -> request（decision: approve / reject）
 *   cancelJoin        { requestId }               -> { removed }
 *
 * collection 取值为 'families' | 'members' | 'records' | 'categories'。
 * 其中 categories 的主键为业务层稳定字符串 key（familyId 之外不依赖数据库自增 ID），
 * 便于一次批量写入完整的两级分类树，并在改名 / 删除迁移时保持引用稳定。
 */

const config = require('../config/index');
const { guard } = require('../utils/errors');

/**
 * 后端按需加载：本机账本模式不必初始化托管云 SDK，
 * 离线工具（tools/test_core.js）也能直接引用业务层做纯逻辑回归。
 */
function loadBackend(mode) {
    return mode === 'hosted' ? require('./hosted-backend') : require('./local-backend');
}

const MODE_KEY = config.STORAGE_PREFIX + 'modeOverride';
let cached = null;

function storedOverride() {
    try {
        const value = wx.getStorageSync(MODE_KEY);
        return value === 'local' || value === 'hosted' ? value : '';
    } catch (error) {
        return '';
    }
}

function resolveMode() {
    const override = storedOverride();
    if (override) return override;
    return config.MODE === 'local' ? 'local' : 'hosted';
}

function instance() {
    if (!cached) {
        const mode = resolveMode();
        cached = {
            mode: mode,
            backend: loadBackend(mode),
        };
    }
    return cached;
}

function call(action, payload) {
    return guard(function () {
        return instance().backend.call(action, payload || {});
    });
}

function getMode() {
    return instance().mode;
}

function isSharedMode() {
    return getMode() === 'hosted';
}

/** 用户在「设置 → 家庭设置」页显式切换本机账本 / 云端共享时调用，写入本地偏好 */
function setMode(mode) {
    const next = mode === 'local' ? 'local' : 'hosted';
    try {
        wx.setStorageSync(MODE_KEY, next);
    } catch (error) {
        // 存储不可用时至少在当前进程内生效
    }
    cached = { mode: next, backend: loadBackend(next) };
    return next;
}

module.exports = { call, getMode, isSharedMode, setMode };
