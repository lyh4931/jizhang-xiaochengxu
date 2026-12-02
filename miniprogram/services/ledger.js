'use strict';

/**
 * 钱途何在 · 业务门面
 *
 * 页面只调用本文件的方法，不直接访问后端。这里统一处理：
 *   家庭账本初始化 / 加入、成员管理、账目增删改、CSV 导入导出、重复记录识别。
 * 每次写操作后重新拉取全量数据并写入内存缓存，页面 onShow 调用 refresh() 即可获得合并视图。
 */

const C = require('../constants/index');
const config = require('../config/index');
const backend = require('./backend');
const categories = require('./categories');
const recents = require('./recents');
const csv = require('../utils/csv');
const validate = require('../utils/validate');
const { success, failure, isOk } = require('../utils/errors');
const { createId, timestamp, clampText, fenToYuan } = require('../utils/format');

const state = {
    openid: '',
    family: null,
    myMember: null,
    members: [],
    records: [],
    currentMemberId: '',
    ready: false,
    bootstrapPromise: null,
    // 默认分类升级在 refreshData 末尾执行，防止并发刷新时重复写入
    upgradeRunning: false,
    // 数据同步节流：切 tab 不该把几千行账目从云端重拉一遍
    lastSyncedAt: 0,
    refreshPromise: null,
    upgradeChecked: false,
};

// 内存快照有效期。超过后页面 onShow 会重新同步一次；从后台回前台时由
// app.onShow 调 invalidateCache() 主动置为过期，保证家人新记的账能同步过来。
// 下拉刷新与所有写操作仍是即时的，不受此窗口影响。
const SYNC_TTL = 5 * 60 * 1000;

const STORAGE_CURRENT_MEMBER = config.STORAGE_PREFIX + 'currentMemberId';
// 默认分类树版本升级标记：只跑一次，避免用户主动删掉新增标签后被重新补回
// V3：一级「瓜瓜」及其二级统一改为「孩子」。必须换标记，否则上一轮已写入 V2 标记
// 的设备会跳过本次改名；标记只在成功读到分类行后写入，读失败留待下次刷新重试。
const STORAGE_CATEGORY_UPGRADE = config.STORAGE_PREFIX + 'categoryUpgradeV3';
// 显式退出 / 删除账本后持久化「待加入」状态；加入或创建家庭后清除。
// 启动流程现在默认只恢复已有账本，不依赖该标记，也不会自动新建空账本。
const STORAGE_PENDING_JOIN = config.STORAGE_PREFIX + 'pendingJoin';
// 已提交但尚未完成加入的申请：跨启动保留，创建者同意后由 bootstrap 自动完成加入
const STORAGE_PENDING_APPLY = config.STORAGE_PREFIX + 'pendingJoinApply';

function setPendingJoin(value) {
    try {
        if (value) {
            wx.setStorageSync(STORAGE_PENDING_JOIN, '1');
        } else {
            wx.removeStorageSync(STORAGE_PENDING_JOIN);
        }
    } catch (error) {
        // 存储不可用时忽略
    }
}

function readPendingApplication() {
    try {
        const value = wx.getStorageSync(STORAGE_PENDING_APPLY);
        return value && typeof value === 'object' && value.code ? value : null;
    } catch (error) {
        return null;
    }
}

function setPendingApplication(value) {
    try {
        wx.setStorageSync(STORAGE_PENDING_APPLY, value);
    } catch (error) {
        // 存储不可用时忽略
    }
}

function clearPendingApplication() {
    try {
        wx.removeStorageSync(STORAGE_PENDING_APPLY);
    } catch (error) {
        // 存储不可用时忽略
    }
}

function getPendingApplication() {
    return readPendingApplication();
}

/**
 * 当前账号是否为家庭创建者。云端 family.ownerOpenid 来自 yjz_families.owner_id，
 * 本机账本创建者就是唯一的 openid；服务端审批与改删权限同样按这个身份判定。
 */
function isFamilyOwner() {
    return !!(state.family && state.openid
        && String(state.family.ownerOpenid || '') === String(state.openid));
}

/**
 * 账目改删权限：创建者可改删全部；普通成员只能改删自己记录的账目。
 * created_by 是服务端写入的真实账号；历史行缺该字段时按记录成员兜底。
 * 云端 yjz_records_permission_guard 触发器执行同一套规则，端侧只用于提前拦截与只读 UI。
 */
function canModifyRecord(record) {
    if (!record) {
        return false;
    }
    if (isFamilyOwner()) {
        return true;
    }
    const author = String(record.createdBy || '');
    if (author) {
        return author === String(state.openid || '');
    }
    const mine = state.myMember || findMyMember();
    return !!(mine && String(record.memberId) === String(mine._id));
}

function getState() {
    return {
        openid: state.openid,
        family: state.family,
        myMember: state.myMember,
        members: state.members.slice(),
        records: state.records.slice(),
        currentMemberId: state.currentMemberId,
        ready: state.ready,
        isOwner: isFamilyOwner(),
        mode: backend.getMode(),
        modeLabel: backend.isSharedMode() ? '云端共享' : '本机账本',
        isShared: backend.isSharedMode(),
    };
}

function getRecords() {
    return state.records.slice();
}

function getMembers() {
    return state.members.slice();
}

function getFamily() {
    return state.family;
}

function getCurrentMember() {
    return validate.findMemberById(state.members, state.currentMemberId) || state.members[0] || null;
}

/**
 * 当前微信账号绑定的成员（一个账号只对应一个成员）。
 * 与 getCurrentMember 的区别：后者可能被家庭页临时切换成代记成员，
 * 记一笔必须使用账号本人的成员，不允许手工选别人。
 */
function getMyMember() {
    return state.myMember || getCurrentMember();
}

function getContext() {
    return {
        familyId: state.family ? state.family._id : '',
        openid: state.openid,
        members: state.members,
        categoryNames: categories.getNamesByType(),
        // name -> 所属一级标签名；供表单与旧版 6 列 CSV 把单个分类拆成两列
        categoryParents: (function () {
            const map = { income: {}, expense: {} };
            [C.TYPES.INCOME, C.TYPES.EXPENSE].forEach(function (type) {
                categories.ofType(type).forEach(function (node) {
                    map[type][node.name] = node.level === C.CATEGORY_LEVEL.PRIMARY
                        ? node.name : categories.getParentName(node.name, type);
                });
            });
            return map;
        })(),
        now: Date.now(),
    };
}

/** 分类树读取入口：页面只经 ledger 访问数据层 */
function getCategoryTree(type) {
    return categories.getTree(type);
}

function getCategoryPrimaries(type) {
    return categories.getPrimaries(type);
}

function getCategoryNodes(type) {
    return categories.ofType(type);
}

function getCategoryColorMap() {
    return categories.getColorMap();
}

function getCategoryPathText(name, type) {
    return categories.getPathText(name, type);
}

function getParentCategoryName(name, type) {
    return categories.getParentName(name, type);
}

/** 账目头像图标：只有一级标签有图标；二级标签返回空串，页面回退文字首字 */
function getCategoryIcon(name, type) {
    return categories.iconFor(name, type);
}

/**
 * 把一个标签名按当前分类树拆成「一级 / 二级」两个独立字段。
 * 一级标签直接记账时二级为空；两列会随账目一起写入数据库与导出 CSV。
 */
function splitCategory(name, type) {
    const parent = getParentCategoryName(name, type);
    if (parent && parent !== name) {
        return { primary: parent, secondary: name };
    }
    return { primary: name, secondary: '' };
}

/** 读取账目两级分类：历史行两列为空时按分类树兜底推断 */
function categoryLevelsFor(record) {
    const primary = String(record.primaryCategory || '').trim();
    const secondary = String(record.secondaryCategory || '').trim();
    if (primary || secondary) {
        return { primary: primary, secondary: secondary };
    }
    return splitCategory(record.category, record.type);
}

function getRecentCategories() {
    return recents.getRecentCategories();
}

function getRecentNotes() {
    return recents.getRecentNotes();
}

function validMemberId(id) {
    return !!validate.findMemberById(state.members, id);
}

function findMyMember() {
    for (let i = 0; i < state.members.length; i += 1) {
        if (state.members[i].openid && state.members[i].openid === state.openid) {
            return state.members[i];
        }
    }
    return null;
}

function applyBootstrap(data) {
    state.family = data.family;
    state.myMember = data.member;
    state.members = data.members || [];
    // 一个账号对应一个成员：不再恢复旧版「默认记录成员」缓存，统一用账号本人
    state.currentMemberId = data.member ? data.member._id
        : (state.members[0] ? state.members[0]._id : '');
    wx.setStorageSync(STORAGE_CURRENT_MEMBER, state.currentMemberId);
}

function sortRecords(records) {
    return records.sort(function (a, b) {
        if (a.date !== b.date) {
            return a.date < b.date ? 1 : -1;
        }
        return (b.createdAt || 0) - (a.createdAt || 0);
    });
}

/**
 * 旧版账目只有 category 一列，数据库里新增的一级 / 二级两列为空。
 * 读取后按当前分类树补齐并写回，让「原始数据库」里的历史数据也是两列；
 * 写回失败不阻断账本，导出层仍会按分类树兜底推断。
 */
async function repairCategoryLevels() {
    const familyId = state.family._id;
    const stale = state.records.filter(function (record) {
        return !record.primaryCategory && !record.secondaryCategory;
    });
    for (let i = 0; i < stale.length; i += 1) {
        const record = stale[i];
        const level = splitCategory(record.category, record.type);
        record.primaryCategory = level.primary;
        record.secondaryCategory = level.secondary;
        await backend.call('update', {
            collection: 'records',
            id: record._id,
            patch: {
                primaryCategory: level.primary,
                secondaryCategory: level.secondary,
            },
            familyId: familyId,
        });
    }
}

async function refreshData() {
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    const familyId = state.family._id;
    const results = await Promise.all([
        backend.call('list', { collection: 'members', familyId: familyId }),
        backend.call('list', { collection: 'records', familyId: familyId }),
    ]);
    if (!isOk(results[0])) {
        return results[0];
    }
    if (!isOk(results[1])) {
        return results[1];
    }
    state.members = results[0].data || [];
    state.records = sortRecords((results[1].data || []).slice());
    // 分类表不可用时不应阻断账本主流程：categories 会自动回退到默认树
    await categories.refresh(familyId);
    await repairCategoryLevels();
    state.myMember = findMyMember();
    // 强制把「当前成员」对齐到账号本人，历史缓存与旧版切换不再影响记账归属
    const myId = state.myMember ? state.myMember._id
        : (state.members[0] ? state.members[0]._id : '');
    if (state.currentMemberId !== myId && (myId || !validMemberId(state.currentMemberId))) {
        state.currentMemberId = myId;
        wx.setStorageSync(STORAGE_CURRENT_MEMBER, myId);
    }
    state.ready = true;
    // 默认分类树升级：每轮会话只检查一次。它每次都要额外读一遍云端分类表，
    // 大账本下每个页面 onShow 都跑一次是纯浪费；迁移本身幂等，成功一次即可。
    // 失败时保持未检查状态，下次刷新继续重试。
    if (!state.upgradeChecked && !state.upgradeRunning) {
        state.upgradeRunning = true;
        let upgradeOk = false;
        try {
            const upgraded = await upgradeDefaultCategories();
            upgradeOk = !upgraded || !upgraded.error;
            if (upgraded && upgraded.error) {
                console.warn('[yjz] 默认分类升级未完成：' + upgraded.error.message);
            }
        } catch (error) {
            console.warn('[yjz] 默认分类升级异常：' + (error && error.message));
        } finally {
            state.upgradeRunning = false;
            state.upgradeChecked = upgradeOk;
        }
    }
    state.lastSyncedAt = Date.now();
    return success({ family: state.family, members: state.members, records: state.records });
}

/**
 * 启动：只恢复已有账本并加载数据，绝不自动生成家庭码。
 * 只有用户在家庭页显式点「创建家庭」时，createNewFamily() 才传 mode:'create'。
 * 待审 / 被拒的加入申请也都停在「尚未加入账本」状态，不创建临时空账本。
 */
function bootstrap(options) {
    if (state.bootstrapPromise) {
        return state.bootstrapPromise;
    }
    state.bootstrapPromise = (async function () {
        const who = await backend.call('whoami', {});
        if (!isOk(who)) {
            return who;
        }
        state.openid = who.data.openid;
        // 申请已被创建者同意时优先完成加入；joinFamily 内部已完成 applyBootstrap + refreshData。
        const application = await resolveJoinApplication();
        if (application.joined) {
            return application.result;
        }
        const mode = options && options.mode === 'create' ? 'create' : 'idle';
        const created = await backend.call('bootstrap', {
            mode: mode,
            familyName: C.DEFAULT_FAMILY_NAME,
            memberName: C.DEFAULT_MEMBER_NAME,
        });
        if (!isOk(created)) {
            return created;
        }
        applyBootstrap(created.data);
        return refreshData();
    })();
    // 启动失败时清除缓存，允许页面「重新加载」再次尝试；只清自己那次启动的结果
    const pending = state.bootstrapPromise;
    pending.then(function (result) {
        if (result && result.error && state.bootstrapPromise === pending) {
            state.bootstrapPromise = null;
        }
    });
    return state.bootstrapPromise;
}

/**
 * 页面渲染前的数据入口：优先使用内存快照。
 * 账本上万行时，每切一个 tab 都重拉全量数据会让每个页面都卡在 loading 上；
 * 这里按 SYNC_TTL 复用快照，并合并并发刷新。写操作仍直接调 refreshData()，
 * 会立刻刷新快照并重置时间戳，所以本设备刚记的账不会延迟出现。
 */
function refresh(options) {
    if (!state.family) {
        return bootstrap();
    }
    if (state.refreshPromise) {
        return state.refreshPromise;
    }
    const force = !!(options && options.force);
    const fresh = state.ready && state.lastSyncedAt > 0
        && Date.now() - state.lastSyncedAt < SYNC_TTL;
    if (fresh && !force) {
        return Promise.resolve(success({
            family: state.family,
            members: state.members,
            records: state.records,
        }));
    }
    const pending = refreshData().then(function (result) {
        if (state.refreshPromise === pending) {
            state.refreshPromise = null;
        }
        return result;
    }, function (error) {
        if (state.refreshPromise === pending) {
            state.refreshPromise = null;
        }
        return failure('CLIENT_EXCEPTION', error && error.message ? error.message : String(error));
    });
    state.refreshPromise = pending;
    return pending;
}

/** 下拉刷新等显式操作：忽略缓存窗口，立即与云端对齐 */
function forceRefresh() {
    return refresh({ force: true });
}

/** 从后台回前台时调用：下一次页面 load 重新同步，家人新记的账不会漏 */
function invalidateCache() {
    state.lastSyncedAt = 0;
}

/** 已有可用快照时，页面不必显示全屏 loading */
function isReady() {
    return !!(state.ready && state.family);
}

/**
 * 云端模式：用邀请码加入家人已创建的账本。
 * 若当前账号已有账本，云端会先按规则离开：空账本自动清理；有数据时需 switchMode 明确选择。
 */
async function joinFamily(inviteCode, memberName, switchMode) {
    const code = String(inviteCode || '').replace(/[^0-9]/g, '').slice(0, C.INVITE_CODE_LENGTH);
    if (code.length !== C.INVITE_CODE_LENGTH || !/^\d+$/.test(code)) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const res = await backend.call('bootstrap', {
        mode: 'join',
        inviteCode: code,
        memberName: clampText(memberName, C.MEMBER_NAME_MAX_LENGTH) || C.DEFAULT_MEMBER_NAME,
        switchMode: switchMode || '',
    });
    if (!isOk(res)) {
        return res;
    }
    setPendingJoin(false);
    applyBootstrap(res.data);
    wx.setStorageSync(STORAGE_CURRENT_MEMBER, res.data.member._id);
    return refreshData();
}

// ---------------------------------------------------------------------------
// 加入申请：提交 -> 等待创建者同意 -> 批准后由 bootstrap / 家庭页自动完成加入
// 申请状态持久化在本机，因此创建者是在另一台设备审批时，申请人下次打开也能感知。
// ---------------------------------------------------------------------------

/**
 * 提交加入申请。云端只写一条 pending 申请，不会立刻成为成员；
 * 本机账本只有一个账号（申请人即创建者），后端直接返回 approved 并立即完成加入。
 */
async function applyJoinFamily(inviteCode, memberName, switchMode) {
    const code = String(inviteCode || '').replace(/[^0-9]/g, '').slice(0, C.INVITE_CODE_LENGTH);
    if (code.length !== C.INVITE_CODE_LENGTH || !/^\d+$/.test(code)) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const name = clampText(memberName, C.MEMBER_NAME_MAX_LENGTH) || C.DEFAULT_MEMBER_NAME;
    const res = await backend.call('applyJoin', { inviteCode: code, memberName: name });
    if (!isOk(res)) {
        return res;
    }
    const request = res.data;
    setPendingApplication({
        code: code,
        name: name,
        requestId: request._id,
        switchMode: switchMode || '',
        createdAt: Date.now(),
    });
    if (request.status === 'approved') {
        const joined = await joinFamily(code, name, switchMode || '');
        if (!isOk(joined)) {
            return joined;
        }
        clearPendingApplication();
        return success({ status: 'joined', request: request });
    }
    return success({ status: 'pending', request: request });
}

/**
 * 查询本人申请状态；已获同意时直接完成加入。
 * 返回 { status, joined, pending, request, error, result }，供 bootstrap 与家庭页共用。
 */
async function resolveJoinApplication() {
    const pending = readPendingApplication();
    if (!pending) {
        return { status: 'none', joined: false };
    }
    const res = await backend.call('myJoinRequests', {});
    if (!isOk(res)) {
        return { status: 'pending', pending: pending, joined: false, error: res.error };
    }
    const rows = res.data || [];
    let request = null;
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].familyId !== pending.code) continue;
        if (pending.requestId && String(rows[i]._id) === String(pending.requestId)) {
            request = rows[i];
            break;
        }
        if (!request) request = rows[i]; // 列表按 id 倒序，先取最新一条
    }
    if (!request) {
        // 申请已被撤回或清理，本机不必再等待
        clearPendingApplication();
        return { status: 'none', joined: false };
    }
    if (request.status === 'rejected') {
        return { status: 'rejected', pending: pending, request: request, joined: false };
    }
    if (request.status !== 'approved') {
        return { status: 'pending', pending: pending, request: request, joined: false };
    }
    if (state.family && state.family._id === pending.code) {
        await cancelJoinApplication();
        clearPendingApplication();
        return { status: 'joined', joined: false, already: true };
    }
    const joined = await joinFamily(pending.code, pending.name, pending.switchMode || '');
    if (!isOk(joined)) {
        // 已经在该账本里（例如上次加入成功后未及时清标记）：清标记，恢复正常启动
        if (joined.error.code === 'INVITE_CODE_INVALID'
            && /已经/.test(joined.error.message)) {
            await cancelJoinApplication();
            clearPendingApplication();
            return { status: 'joined', joined: false, already: true };
        }
        return {
            status: 'approved', pending: pending, request: request,
            joined: false, error: joined.error,
        };
    }
    // 审批已消费：删除云端申请行并清除本机标记，避免同一份同意被反复使用
    await cancelJoinApplication();
    clearPendingApplication();
    return { status: 'joined', joined: true, result: joined };
}

/** 撤回本机记录的加入申请（同时删除云端申请行，之后可重新提交） */
async function cancelJoinApplication() {
    const pending = readPendingApplication();
    if (!pending) {
        return success({ cancelled: false });
    }
    if (pending.requestId) {
        const res = await backend.call('cancelJoin', { requestId: pending.requestId });
        if (!isOk(res)) {
            return res;
        }
    }
    clearPendingApplication();
    return success({ cancelled: true });
}

/** 家庭创建者收到的加入申请；非创建者不发云端请求 */
async function listJoinRequests() {
    if (!isFamilyOwner() || !state.family) {
        return success([]);
    }
    const res = await backend.call('listJoinRequests', { familyId: state.family._id });
    if (!isOk(res)) {
        return res;
    }
    return success(res.data || []);
}

/** 家庭创建者同意 / 拒绝申请；decision 取 'approve' | 'reject' */
async function reviewJoinRequest(requestId, decision) {
    if (!isFamilyOwner()) {
        return failure('NO_FAMILY_OWNER');
    }
    const res = await backend.call('reviewJoin', {
        requestId: requestId,
        decision: decision === 'reject' ? 'reject' : 'approve',
    });
    if (!isOk(res)) {
        return res;
    }
    return success(res.data);
}

/** 退出 / 删除当前账本；成功后停在「待加入」状态，避免启动时又自动建一个空账本 */
async function leaveCurrentFamily(leaveMode) {
    const res = await backend.call('bootstrap', {
        mode: 'leave',
        leaveMode: leaveMode || 'empty',
    });
    if (!isOk(res)) {
        return res;
    }
    setPendingJoin(true);
    reset();
    return res;
}

/** 用户在家庭页显式点「创建家庭」：唯一会生成家庭码的入口 */
function createNewFamily() {
    setPendingJoin(false);
    state.bootstrapPromise = null;
    return bootstrap({ mode: 'create' });
}

function setCurrentMember(id) {
    if (!validMemberId(id)) {
        return failure('INVALID_ID', '成员不存在');
    }
    state.currentMemberId = id;
    wx.setStorageSync(STORAGE_CURRENT_MEMBER, id);
    return success({ currentMemberId: id });
}

async function renameFamily(name) {
    const clean = clampText(name, 20);
    if (!clean) {
        return failure('INVALID_PAYLOAD', '家庭名称不能为空');
    }
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    const res = await backend.call('update', {
        collection: 'families',
        id: state.family._id,
        patch: { name: clean },
        familyId: state.family._id,
    });
    if (!isOk(res)) {
        return res;
    }
    state.family = res.data;
    return success(state.family);
}

async function addMember(name) {
    const clean = clampText(name, C.MEMBER_NAME_MAX_LENGTH);
    if (!clean) {
        return failure('INVALID_PAYLOAD', '成员名称不能为空');
    }
    for (let i = 0; i < state.members.length; i += 1) {
        if (state.members[i].name === clean) {
            return failure('DUPLICATE_MEMBER');
        }
    }
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    const row = {
        name: clean,
        color: C.MEMBER_COLORS[state.members.length % C.MEMBER_COLORS.length],
        // 云端模式下由家人代记的成员没有 openid；本人通过邀请码加入时会自动认领同名成员
        openid: backend.isSharedMode() ? '' : 'local_' + createId('u'),
        role: 'member',
        joinedAt: Date.now(),
    };
    const res = await backend.call('insert', {
        collection: 'members',
        row: row,
        familyId: state.family._id,
    });
    if (!isOk(res)) {
        return res;
    }
    return refreshData();
}

/**
 * 成员改名时同步更新历史账目的成员名称与去重指纹，
 * 保证「成员」字段在账本、汇总与 CSV 中始终一致。
 */
async function renameMember(id, name) {
    const clean = clampText(name, C.MEMBER_NAME_MAX_LENGTH);
    if (!clean) {
        return failure('INVALID_PAYLOAD', '成员名称不能为空');
    }
    if (!validMemberId(id)) {
        return failure('INVALID_ID', '成员不存在');
    }
    for (let i = 0; i < state.members.length; i += 1) {
        if (state.members[i]._id !== id && state.members[i].name === clean) {
            return failure('DUPLICATE_MEMBER');
        }
    }
    const familyId = state.family._id;
    const res = await backend.call('update', {
        collection: 'members',
        id: id,
        patch: { name: clean },
        familyId: familyId,
    });
    if (!isOk(res)) {
        return res;
    }
    const affected = state.records.filter(function (record) { return record.memberId === id; });
    for (let i = 0; i < affected.length; i += 1) {
        const record = affected[i];
        const next = Object.assign({}, record, { memberName: clean });
        const updated = await backend.call('update', {
            collection: 'records',
            id: record._id,
            patch: { memberName: clean, signature: validate.buildSignature(next) },
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return updated;
        }
    }
    return refreshData();
}

async function removeMember(id) {
    if (!validMemberId(id)) {
        return failure('INVALID_ID', '成员不存在');
    }
    if (state.myMember && state.myMember._id === id) {
        return failure('INVALID_PAYLOAD', '不能移除自己的成员身份');
    }
    const hasRecords = state.records.some(function (record) { return record.memberId === id; });
    if (hasRecords) {
        return failure('MEMBER_HAS_RECORDS');
    }
    const res = await backend.call('remove', {
        collection: 'members',
        id: id,
        familyId: state.family._id,
    });
    if (!isOk(res)) {
        return res;
    }
    if (state.currentMemberId === id) {
        state.currentMemberId = state.myMember ? state.myMember._id : '';
        wx.setStorageSync(STORAGE_CURRENT_MEMBER, state.currentMemberId);
    }
    return refreshData();
}

// ---------------------------------------------------------------------------
// 分类标签：新增 / 重命名 / 删除（含历史记录迁移）/ 恢复默认
// 系统分类与用户自建标签同权，不做 key 前缀区分
// ---------------------------------------------------------------------------

function addPrimaryCategory(type, name) {
    return categories.addPrimary(type, name);
}

function addSecondaryCategory(type, parentKey, name) {
    return categories.addSecondary(type, parentKey, name);
}

/** 删除前的占用与目标信息，供分类管理页渲染「转移并删除」弹窗 */
function getCategoryRemovalInfo(key) {
    return categories.getRemovalInfo(key, state.records);
}

/**
 * 分类改名时同步更新历史账目的 category 与去重指纹，
 * 保证账本、汇总与 CSV「分类」列始终指向同一个标签名称。
 */
async function renameCategory(key, name) {
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    const synced = await refreshData();
    if (!isOk(synced)) {
        return synced;
    }
    const node = categories.findByKey(key);
    if (!node) {
        return failure('INVALID_ID', '分类标签不存在');
    }
    const affected = state.records.filter(function (record) {
        return record.type === node.type && record.category === node.name;
    });
    // 一级标签改名时，挂在其下二级标签的账目也要同步「一级分类」列
    const parented = node.level === C.CATEGORY_LEVEL.PRIMARY
        ? state.records.filter(function (record) {
            return record.type === node.type && record.primaryCategory === node.name
                && record.category !== node.name;
        })
        : [];
    const renamed = await categories.rename(key, name);
    if (!isOk(renamed)) {
        return failure(renamed.error.code, '修改分类失败：' + renamed.error.message);
    }
    const familyId = state.family._id;
    for (let i = 0; i < affected.length; i += 1) {
        const record = affected[i];
        const level = splitCategory(renamed.data.name, record.type);
        const updated = await backend.call('update', {
            collection: 'records',
            id: record._id,
            patch: {
                category: renamed.data.name,
                primaryCategory: level.primary,
                secondaryCategory: level.secondary,
                signature: validate.buildSignature(Object.assign({}, record, { category: renamed.data.name })),
            },
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return failure(updated.error.code, '更新历史账目失败：' + updated.error.message);
        }
    }
    for (let i = 0; i < parented.length; i += 1) {
        const updated = await backend.call('update', {
            collection: 'records',
            id: parented[i]._id,
            patch: { primaryCategory: renamed.data.name },
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return failure(updated.error.code, '更新历史账目分类失败：' + updated.error.message);
        }
    }
    recents.replaceCategory(node.name, renamed.data.name);
    if (affected.length > 0 || parented.length > 0) {
        await refreshData();
    }
    return success(renamed.data);
}

/**
 * 删除分类标签；若该标签下已有账目（一级标签还可能有下级标签），
 * 必须指定 targetKey，把这些账目连同去重指纹一并迁移到目标标签后再删除原标签。
 *
 * 写入顺序：账目迁移 -> 子标签归属迁移 -> 删除标签 -> 刷新缓存。
 * 中途失败时不会产生指向已删除分类的孤立账目。
 */
async function removeCategory(key, targetKey) {
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    // 先与后端对齐账目快照：切换过「本机账本 / 云端共享」或记录已被别的设备删掉时，
    // 旧缓存里的 id 在后端并不存在，直接 update 会返回「记录不存在或无权修改」。
    const synced = await refreshData();
    if (!isOk(synced)) {
        return synced;
    }
    const info = categories.getRemovalInfo(key, state.records);
    if (!info) {
        return failure('INVALID_ID', '分类标签不存在');
    }
    if (info.needsTransfer && !targetKey) {
        return failure('CATEGORY_NEEDS_TRANSFER',
            info.recordCount > 0
                ? '该分类下已有 ' + info.recordCount + ' 笔记录，请选择要转移到的分类'
                : '该分组下还有 ' + info.childCount + ' 个二级标签，请选择要转移到的分组');
    }
    const target = targetKey ? categories.findByKey(targetKey) : null;
    if (info.needsTransfer) {
        const allowed = info.targets.filter(function (row) { return row.key === targetKey; });
        if (!target || allowed.length === 0) {
            return failure('CATEGORY_NO_TARGET');
        }
    }
    const familyId = state.family._id;
    // 目标标签的两级名称：迁移后的账目两列必须同步改写
    const targetLevel = target ? splitCategory(target.name, info.type) : null;
    // 删除一级标签时，子标签会被整体挂到目标所属的一级分组下，其账目的一级列也要跟着改
    const targetParent = target && target.level !== C.CATEGORY_LEVEL.PRIMARY
        ? categories.findByKey(target.parentKey) : target;
    const inheritedPrimary = targetParent ? targetParent.name : '';
    const reparented = info.level === C.CATEGORY_LEVEL.PRIMARY && inheritedPrimary
        ? state.records.filter(function (record) {
            return record.type === info.type && record.primaryCategory === info.name
                && record.category !== info.name;
        })
        : [];
    let transferred = 0;
    if (info.recordCount > 0) {
        const affected = state.records.filter(function (record) {
            return record.type === info.type && record.category === info.name;
        });
        for (let i = 0; i < affected.length; i += 1) {
            const record = affected[i];
            const categoryName = target.name;
            const updated = await backend.call('update', {
                collection: 'records',
                id: record._id,
                patch: {
                    category: categoryName,
                    primaryCategory: targetLevel.primary,
                    secondaryCategory: targetLevel.secondary,
                    signature: validate.buildSignature(
                        Object.assign({}, record, { category: categoryName })
                    ),
                },
                familyId: familyId,
            });
            if (!isOk(updated)) {
                return failure(updated.error.code, '迁移账目失败：' + updated.error.message);
            }
            transferred += 1;
        }
    }
    for (let i = 0; i < reparented.length; i += 1) {
        const updated = await backend.call('update', {
            collection: 'records',
            id: reparented[i]._id,
            patch: { primaryCategory: inheritedPrimary },
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return failure(updated.error.code, '更新子标签账目失败：' + updated.error.message);
        }
    }
    const removed = await categories.remove(key, state.records, {
        transferred: true,
        targetKey: target ? target.key : '',
    });
    if (!isOk(removed)) {
        return failure(removed.error.code, '删除分类失败：' + removed.error.message);
    }
    if (transferred > 0 || reparented.length > 0) {
        const refreshed = await refreshData();
        if (!isOk(refreshed)) {
            return refreshed;
        }
    }
    // 同步本机「常用分类」快捷入口：迁移到目标名，或直接删除时移除该入口
    recents.replaceCategory(info.name, target ? target.name : '');
    return success({
        removed: 1,
        transferred: transferred,
        reparented: info.childCount,
        targetName: target ? target.name : '',
    });
}

/** 按指定分类行集合反查两级字段：恢复默认时以新树为准，不能用当前旧树 */
function levelsFromRows(name, type, rows) {
    const node = rows.filter(function (row) {
        return row.type === type && row.name === name;
    })[0];
    if (!node || node.level === C.CATEGORY_LEVEL.PRIMARY) {
        return { primary: name, secondary: '' };
    }
    const parent = rows.filter(function (row) { return row.key === node.parentKey; })[0];
    return { primary: parent ? parent.name : name, secondary: name };
}

/**
 * 默认分类树升级（一级「瓜瓜」及其 8 个二级统一改为「孩子」、休闲新增「运动」）。
 *
 * 已有账本的分类行是持久化数据，不会随代码里的默认树自动变化，因此刷新账本后
 * 做一次幂等自愈：旧名改新名 + 补新增标签 + 同步历史账目的 category / 两级字段 /
 * 去重指纹 / 常用分类。四点约束：
 *   1. 只处理 key 与默认树一致、名称仍是旧默认值的系统行；用户改过名或自建同名标签不动。
 *   2. 先迁账目再改分类行：中途失败时旧名仍在，下次启动可继续重试，不留悬空引用。
 *   3. 账目只改维护字段，云端 yjz_records_permission_guard 对维护更新放行。
 *   4. 本地标记避免用户主动删掉「运动」后被重新补回；多设备重复执行天然幂等。
 */
async function upgradeDefaultCategories() {
    if (!state.family) {
        return success({ upgraded: false });
    }
    const familyId = state.family._id;
    let marked = false;
    let previousV2 = false;
    try {
        marked = !!wx.getStorageSync(STORAGE_CATEGORY_UPGRADE);
        // 已跑过上一轮升级的设备，用户可能主动删过「运动」，本次不得补回
        previousV2 = !!wx.getStorageSync(config.STORAGE_PREFIX + 'categoryUpgradeV2');
    } catch (error) {
        marked = false;
    }

    // 直接读后端分类行，不依赖 categories 的内存缓存：首次刷新时缓存可能尚未就绪，
    // 会回退到默认树并把旧账本误判成「已升级」。
    const listed = await backend.call('list', { collection: 'categories', familyId: familyId });
    if (!isOk(listed)) {
        return listed;
    }
    const rows = (listed.data || []).map(function (row) {
        return {
            key: String(row.key || row._id),
            type: row.type,
            name: String(row.name || ''),
            level: Number(row.level) === 2 ? C.CATEGORY_LEVEL.SECONDARY : C.CATEGORY_LEVEL.PRIMARY,
            parentKey: String(row.parentKey || ''),
            sortOrder: Number(row.sortOrder) || 0,
            color: row.color,
        };
    });
    const defaults = categories.defaultRows();
    const upgrades = C.DEFAULT_CATEGORY_UPGRADES.expense || {};
    const defaultByKey = {};
    defaults.forEach(function (row) { defaultByKey[row.key] = row; });

    const renames = [];
    // 目标名若已被本账本其它标签占用（例如用户自建了「孩子医疗」），跳过该项改名，
    // 避免撞云端 UNIQUE(family_code, type, name)；该行与其账目保持旧名，数据仍自洽。
    const takenNames = {};
    rows.forEach(function (row) {
        if (row.type === C.TYPES.EXPENSE) {
            takenNames[row.name] = row.key;
        }
    });
    if (!marked) {
        rows.forEach(function (row) {
            if (row.type !== C.TYPES.EXPENSE) {
                return;
            }
            const to = upgrades[row.name];
            const expected = defaultByKey[row.key];
            // 一级与二级都要改：只按稳定 key 对齐，用户改过名的系统行不会命中
            if (to && expected && expected.name === to && to !== row.name && !takenNames[to]) {
                renames.push({ key: row.key, from: row.name, to: to });
            }
        });
    }

    const sportRow = defaults.filter(function (row) {
        return row.type === C.TYPES.EXPENSE && row.name === '运动';
    })[0] || null;
    const leisure = sportRow ? rows.filter(function (row) {
        return row.key === sportRow.parentKey && row.level === C.CATEGORY_LEVEL.PRIMARY;
    })[0] : null;
    const sportExists = !sportRow || rows.some(function (row) {
        return row.type === C.TYPES.EXPENSE
            && (row.name === '运动' || row.key === sportRow.key);
    });
    const needSport = !marked && !previousV2 && !!sportRow && !!leisure && !sportExists;

    if (!renames.length && !needSport) {
        // 只有成功读到分类行才记标记；读不到时留到下次刷新重试，避免过早判定已完成
        if (!marked && rows.length > 0) {
            try { wx.setStorageSync(STORAGE_CATEGORY_UPGRADE, '1'); } catch (error) { /* 存储不可用忽略 */ }
        }
        return success({ upgraded: false });
    }

    const nameMap = {};
    const renameByKey = {};
    renames.forEach(function (item) {
        nameMap[item.from] = item.to;
        renameByKey[item.key] = item.to;
    });
    // 以「改名后的虚拟分类行」反查两级字段，用户改过一级名时仍写入实际名称
    const virtualRows = rows.map(function (row) {
        return renameByKey[row.key] ? Object.assign({}, row, { name: renameByKey[row.key] }) : row;
    });

    // 1. 先迁账目：category 命中改名时同步两级字段与去重指纹；只命中一级名时
    //    （账目 category 已是新名、primaryCategory 仍是「瓜瓜」）仅改一级字段，
    //    不动 category 与 signature，避免误改用户标签或改变重复导入判定。
    for (let i = 0; i < state.records.length; i += 1) {
        const record = state.records[i];
        const from = String(record.category || '');
        const target = nameMap[from];
        const primaryTarget = nameMap[String(record.primaryCategory || '')];
        let patch = null;
        if (target) {
            const level = levelsFromRows(target, record.type, virtualRows);
            patch = {
                category: target,
                primaryCategory: level.primary,
                secondaryCategory: level.secondary,
                signature: validate.buildSignature(Object.assign({}, record, { category: target })),
            };
        } else if (primaryTarget) {
            patch = { primaryCategory: primaryTarget };
        }
        if (!patch) {
            continue;
        }
        const updated = await backend.call('update', {
            collection: 'records',
            id: record._id,
            patch: patch,
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return failure(updated.error.code, '迁移历史账目失败：' + updated.error.message);
        }
        Object.assign(record, patch);
        if (target) {
            recents.replaceCategory(from, target);
        }
    }

    // 2. 改分类行名（key 与颜色不变，避免覆盖用户自定义配色）
    for (let i = 0; i < renames.length; i += 1) {
        const changed = await backend.call('update', {
            collection: 'categories',
            id: renames[i].key,
            patch: { name: renames[i].to },
            familyId: familyId,
        });
        if (!isOk(changed)) {
            return changed;
        }
    }

    // 3. 补插新增标签：父级必须是当前账本真实存在的一级行，排在「XX其它」之前
    if (needSport) {
        const tail = rows.filter(function (row) {
            return row.parentKey === leisure.key && /其它$/.test(row.name);
        }).sort(function (a, b) { return a.sortOrder - b.sortOrder; })[0];
        const inserted = await backend.call('insert', {
            collection: 'categories',
            row: {
                _id: sportRow.key,
                key: sportRow.key,
                type: sportRow.type,
                name: sportRow.name,
                level: sportRow.level,
                parentKey: leisure.key,
                color: sportRow.color,
                sortOrder: tail ? tail.sortOrder - 1 : sportRow.sortOrder,
            },
            familyId: familyId,
        });
        if (!isOk(inserted)) {
            return inserted;
        }
    }

    // 4. 强制重拉分类缓存：refresh() 对同一账本会直接返回旧缓存
    categories.reset();
    await categories.refresh(familyId);
    try { wx.setStorageSync(STORAGE_CATEGORY_UPGRADE, '1'); } catch (error) { /* 存储不可用忽略 */ }
    return success({ upgraded: true, renamed: renames.length, added: needSport ? 1 : 0 });
}

/**
 * 恢复默认分类树：先把历史账目改写到新树，再替换标签。
 *
 * 直接清空旧分类会让账目引用已删除的名称（悬空分类），因此按
 * 「同名保留 → LEGACY_CATEGORY_ALIASES 旧名映射 → 归入其他」迁移，
 * 并同步重算含 category 的去重指纹。迁移失败时立即返回，分类尚未删除，数据保持一致。
 */
async function restoreDefaultCategories() {
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    const synced = await refreshData();
    if (!isOk(synced)) {
        return synced;
    }
    const defaults = categories.defaultRows();
    const validNames = {};
    defaults.forEach(function (row) {
        validNames[row.type + '\u0001' + row.name] = true;
    });
    const fallback = {};
    [C.TYPES.EXPENSE, C.TYPES.INCOME].forEach(function (type) {
        const other = defaults.filter(function (row) {
            return row.type === type && row.name === '其他'
                && row.level === C.CATEGORY_LEVEL.PRIMARY;
        })[0];
        fallback[type] = other ? other.name : '';
    });
    const familyId = state.family._id;
    let migrated = 0;
    for (let i = 0; i < state.records.length; i += 1) {
        const record = state.records[i];
        const type = record.type;
        const current = String(record.category || '');
        let target = validNames[type + '\u0001' + current] ? current : '';
        if (!target) {
            const aliases = C.LEGACY_CATEGORY_ALIASES[type] || {};
            const alias = aliases[current] || '';
            target = validNames[type + '\u0001' + alias] ? alias : (fallback[type] || current);
        }
        if (!validNames[type + '\u0001' + target]) {
            target = current;
        }
        const level = levelsFromRows(target, type, defaults);
        if (target === current
            && String(record.primaryCategory || '') === level.primary
            && String(record.secondaryCategory || '') === level.secondary) {
            continue;
        }
        const updated = await backend.call('update', {
            collection: 'records',
            id: record._id,
            patch: {
                category: target,
                primaryCategory: level.primary,
                secondaryCategory: level.secondary,
                signature: validate.buildSignature(Object.assign({}, record, { category: target })),
            },
            familyId: familyId,
        });
        if (!isOk(updated)) {
            return failure(updated.error.code, '迁移历史账目失败：' + updated.error.message);
        }
        if (target !== current) {
            recents.replaceCategory(current, target);
        }
        migrated += 1;
    }
    const result = await categories.restoreDefaults();
    if (!isOk(result)) {
        return result;
    }
    await refreshData();
    return success({ restored: true, migrated: migrated });
}

/**
 * 编辑 / 删除前对齐账目快照并校验改删权限：
 * 只读缓存过期时先刷新，再按「本人或家庭创建者」判定，避免把越权提交丢给后端才发现。
 */
async function findModifiableRecord(id) {
    let existing = state.records.filter(function (record) { return record._id === id; })[0];
    if (!existing) {
        const synced = await refreshData();
        if (!isOk(synced)) {
            return synced;
        }
        existing = state.records.filter(function (record) { return record._id === id; })[0];
    }
    if (!existing) {
        return failure('NOT_FOUND_OR_FORBIDDEN');
    }
    if (!canModifyRecord(existing)) {
        return failure('NO_RECORD_PERMISSION');
    }
    return success(existing);
}

/** 新增或编辑账目。form 字段：date / type / amount(元) / category / memberId / note */
async function saveRecord(form, id) {
    if (!state.family) {
        return failure('NO_FAMILY');
    }
    if (id) {
        const allowed = await findModifiableRecord(id);
        if (!isOk(allowed)) {
            return allowed;
        }
    }
    const checked = validate.validateFormInput(form, getContext());
    if (checked.errors.length > 0) {
        return failure('INVALID_PAYLOAD', checked.errors.join('；'));
    }
    const record = checked.record;
    const res = id
        ? await backend.call('update', {
            collection: 'records',
            id: id,
            patch: record,
            familyId: state.family._id,
        })
        : await backend.call('insert', {
            collection: 'records',
            row: record,
            familyId: state.family._id,
        });
    if (!isOk(res)) {
        return res;
    }
    recents.pushCategory(record.category);
    recents.pushNote(record.note);
    await refreshData();
    return success(res.data);
}

async function deleteRecord(id) {
    if (!id) {
        return failure('INVALID_ID');
    }
    const allowed = await findModifiableRecord(id);
    if (!isOk(allowed)) {
        return allowed;
    }
    const res = await backend.call('remove', {
        collection: 'records',
        id: id,
        familyId: state.family._id,
    });
    if (!isOk(res)) {
        return res;
    }
    return refreshData();
}

/**
 * CSV 预检：表头与字段完整性校验、重复记录识别，不写入数据。
 * 返回 { error, report, valid }，供导入预览与正式导入复用同一套规则。
 */
function inspectCSV(text) {
    if (!state.family) {
        return { error: failure('NO_FAMILY'), report: null, valid: [] };
    }
    const parsed = csv.parseCSV(text);
    if (parsed.error) {
        return { error: failure('INVALID_PAYLOAD', parsed.error), report: null, valid: [] };
    }
    const analyzed = validate.analyzeImport(parsed, state.records, getContext());
    if (analyzed.headerError) {
        return { error: failure('INVALID_PAYLOAD', analyzed.headerError), report: null, valid: [] };
    }
    if (analyzed.total > C.MAX_IMPORT_ROWS) {
        return {
            error: failure('INVALID_PAYLOAD', '单次最多导入 ' + C.MAX_IMPORT_ROWS + ' 行，当前 ' + analyzed.total + ' 行'),
            report: null,
            valid: [],
        };
    }
    const report = {
        total: analyzed.total,
        added: analyzed.valid.length,
        duplicated: analyzed.duplicates.length,
        invalid: analyzed.invalid.length,
        duplicates: analyzed.duplicates.slice(0, 20).map(function (item) {
            return {
                lineNo: item.lineNo,
                label: item.record.date + ' ' + C.TYPE_LABELS[item.record.type] + ' '
                    + fenToYuan(item.record.amount) + ' ' + item.record.category,
            };
        }),
        invalidRows: analyzed.invalid.slice(0, 20).map(function (item) {
            return { lineNo: item.lineNo, reason: item.reason, raw: item.raw };
        }),
    };
    return { error: null, report: report, valid: analyzed.valid };
}

/** 导入预览：只返回报告，供用户确认后再写入 */
function previewCSV(text) {
    const inspected = inspectCSV(text);
    if (inspected.error) {
        return inspected.error;
    }
    return success(inspected.report);
}

/**
 * 正式导入：仅写入有效且未重复的行，不因个别坏行中断整批数据。
 * 大文件按 IMPORT_BATCH_SIZE 分批写入，避免一条请求塞几千行导致云端拒绝；
 * 中途失败不回滚已写入批次，重新导入时全量去重会自动跳过它们。
 */
async function importFromCSV(text) {
    const inspected = inspectCSV(text);
    if (inspected.error) {
        return inspected.error;
    }
    if (inspected.valid.length === 0) {
        return success(inspected.report);
    }
    const rows = inspected.valid;
    const size = C.IMPORT_BATCH_SIZE;
    let inserted = 0;
    for (let i = 0; i < rows.length; i += size) {
        const res = await backend.call('batchInsert', {
            collection: 'records',
            rows: rows.slice(i, i + size),
            familyId: state.family._id,
        });
        if (!isOk(res)) {
            const reason = res.error && res.error.message ? res.error.message : '云端写入失败';
            return failure('SERVER_EXCEPTION',
                '已写入 ' + inserted + ' 笔后中断（' + reason + '）。请重新导入一次，已写入的账目会自动跳过');
        }
        inserted += (res.data && res.data.inserted) || 0;
    }
    inspected.report.added = inserted;
    await refreshData();
    return success(inspected.report);
}

/** 导出：csvText 用于剪贴板，fileContent 已附加 UTF-8 BOM 用于写文件 */
function exportCSV(records) {
    const list = Array.isArray(records) ? records : state.records;
    // 一级 / 二级分类直接取账目里的两个字段；历史行缺字段时按分类树兜底
    const csvText = csv.buildCSV(list, {
        parentOf: function (record) {
            return getParentCategoryName(record.category, record.type);
        },
    });
    return {
        csvText: csvText,
        fileContent: C.CSV_BOM + csvText,
        fileName: C.CSV_FILE_PREFIX + timestamp() + '.csv',
        rowCount: list.length,
        headerText: C.CSV_HEADERS.join(','),
    };
}

function templateCSV() {
    const csvText = csv.buildTemplateCSV();
    return {
        csvText: csvText,
        fileContent: C.CSV_BOM + csvText,
        fileName: C.CSV_FILE_PREFIX + '导入模板.csv',
        headerText: C.CSV_HEADERS.join(','),
    };
}

/** 切换运行模式后清空内存态，让页面重新 bootstrap 到对应数据源 */
function reset() {
    state.openid = '';
    state.family = null;
    state.myMember = null;
    state.members = [];
    state.records = [];
    state.currentMemberId = '';
    state.ready = false;
    state.bootstrapPromise = null;
    state.lastSyncedAt = 0;
    state.refreshPromise = null;
    state.upgradeChecked = false;
    state.upgradeRunning = false;
    categories.reset();
    try {
        wx.removeStorageSync(STORAGE_CURRENT_MEMBER);
    } catch (error) {
        // 存储不可用时忽略
    }
}

module.exports = {
    getState,
    getRecords,
    getMembers,
    getFamily,
    getCurrentMember,
    getMyMember,
    isFamilyOwner,
    canModifyRecord,
    getPendingApplication,
    getContext,
    getCategoryTree,
    getCategoryPrimaries,
    getCategoryNodes,
    getCategoryColorMap,
    getCategoryPathText,
    getParentCategoryName,
    getCategoryIcon,
    getRecentCategories,
    getRecentNotes,
    reset,
    bootstrap,
    refresh,
    forceRefresh,
    invalidateCache,
    isReady,
    joinFamily,
    applyJoinFamily,
    resolveJoinApplication,
    cancelJoinApplication,
    listJoinRequests,
    reviewJoinRequest,
    leaveCurrentFamily,
    createNewFamily,
    setCurrentMember,
    renameFamily,
    addMember,
    renameMember,
    removeMember,
    addPrimaryCategory,
    addSecondaryCategory,
    getCategoryRemovalInfo,
    renameCategory,
    removeCategory,
    restoreDefaultCategories,
    upgradeDefaultCategories,
    saveRecord,
    deleteRecord,
    previewCSV,
    importFromCSV,
    exportCSV,
    templateCSV,
};
