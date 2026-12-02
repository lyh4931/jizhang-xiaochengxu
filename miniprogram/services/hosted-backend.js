'use strict';

/**
 * 钱途何在 · WorkBuddy 托管云后端
 *
 * 通过 @tencent-ai/workbuddy-cloud-sdk 直连云数据库，云端由平台托管，无需环境 ID 与云函数。
 * 共享与隔离由数据库 RLS 完成：yjz_my_family_codes() 返回当前登录用户所属的家庭码，
 * 三张表的读写策略均限定在同一家庭内，因此家人各自记录、合并展示，且看不到别家数据。
 *
 * 与本地后端实现完全相同的 action 契约：
 *   whoami / bootstrap / list / insert / update / remove / batchInsert
 * 业务层字段（_id / familyId / date / amount / memberId ...）在此与云端列名互转。
 */

const config = require('../config/index');
const C = require('../constants/index');
const { cloud } = require('../utils/cloud');
const { success, failure, guard } = require('../utils/errors');
const { randomFamilyCode, isoFromMillis, millisFromIso } = require('../utils/format');

const T = config.COLLECTIONS;
const mode = 'cloud';

function dateOnly(value) {
    return String(value === null || value === undefined ? '' : value).slice(0, 10);
}

function numId(value) {
    const text = String(value);
    const n = Number(text);
    return /^\d+$/.test(text) && isFinite(n) ? n : text;
}

function familyFromRow(row) {
    return {
        _id: row.code,
        name: row.name,
        inviteCode: row.code,
        ownerOpenid: row.owner_id || '',
        createdAt: millisFromIso(row.created_at),
    };
}

function memberFromRow(row) {
    return {
        _id: String(row.id),
        familyId: row.family_code,
        openid: row.member_uid || '',
        name: row.name,
        color: row.color || C.MEMBER_COLORS[0],
        role: row.role || 'member',
        joinedAt: millisFromIso(row.joined_at),
        createdAt: millisFromIso(row.created_at),
    };
}

function recordFromRow(row) {
    return {
        _id: String(row.id),
        familyId: row.family_code,
        date: dateOnly(row.record_date),
        type: row.type,
        amount: Number(row.amount),
        category: row.category,
        // 两列为空说明是旧版写入的行，由 ledger.refreshData() 按分类树补齐并写回
        primaryCategory: row.primary_category || '',
        secondaryCategory: row.secondary_category || '',
        memberId: row.member_id === null || row.member_id === undefined ? '' : String(row.member_id),
        memberName: row.member_name,
        note: row.note || '',
        signature: row.signature,
        createdBy: row.created_by || '',
        createdAt: millisFromIso(row.created_at),
        updatedAt: millisFromIso(row.updated_at),
    };
}

/** 云端分类标签行 -> 业务层行；key 是稳定标识，改名与删除迁移都不会改变它 */
function categoryFromRow(row) {
    return {
        _id: String(row.key),
        key: String(row.key),
        familyId: row.family_code,
        type: row.type,
        name: row.name,
        level: Number(row.level) || 1,
        parentKey: row.parent_key || '',
        color: row.color || C.categoryColor(row.name),
        sortOrder: Number(row.sort_order) || 0,
        createdAt: millisFromIso(row.created_at),
    };
}

/** 云端加入申请行 -> 业务层行；owner_id 即申请人 uid，端侧只读不写 */
function joinRequestFromRow(row) {
    return {
        _id: String(row.id),
        familyId: row.family_code,
        applicantName: row.applicant_name,
        applicantOpenid: row.owner_id || '',
        status: row.status,
        createdAt: millisFromIso(row.created_at),
        reviewedAt: row.reviewed_at ? millisFromIso(row.reviewed_at) : 0,
        reviewedBy: row.reviewed_by || '',
    };
}

const FROM_ROW = {
    families: familyFromRow,
    members: memberFromRow,
    records: recordFromRow,
    categories: categoryFromRow,
};

/** 把业务层行转成云端列；只映射已知字段，杜绝把 _id / createdAt 等写进不存在的列 */
function toRow(collection, row, familyCode) {
    const src = row && typeof row === 'object' ? row : {};
    if (collection === 'families') {
        const out = {};
        if (src.inviteCode !== undefined) out.code = String(src.inviteCode);
        if (src.name !== undefined) out.name = src.name;
        return out;
    }
    if (collection === 'members') {
        const out = { family_code: familyCode };
        if (src.name !== undefined) out.name = src.name;
        if (src.color !== undefined) out.color = src.color;
        if (src.role !== undefined) out.role = src.role;
        if (src.joinedAt !== undefined) out.joined_at = isoFromMillis(src.joinedAt);
        if (src.memberUid) out.member_uid = src.memberUid;
        return out;
    }
    if (collection === 'categories') {
        const out = { family_code: familyCode };
        if (src.key !== undefined) out.key = String(src.key);
        if (src.type !== undefined) out.type = src.type;
        if (src.name !== undefined) out.name = src.name;
        if (src.level !== undefined) out.level = Number(src.level);
        if (src.parentKey !== undefined) out.parent_key = String(src.parentKey || '');
        if (src.color !== undefined) out.color = src.color;
        if (src.sortOrder !== undefined) out.sort_order = Number(src.sortOrder);
        return out;
    }
    const out = { family_code: familyCode };
    const map = {
        date: 'record_date',
        type: 'type',
        amount: 'amount',
        category: 'category',
        primaryCategory: 'primary_category',
        secondaryCategory: 'secondary_category',
        memberId: 'member_id',
        memberName: 'member_name',
        note: 'note',
        signature: 'signature',
    };
    Object.keys(map).forEach(function (key) {
        if (src[key] === undefined) return;
        let value = src[key];
        if (key === 'date') value = dateOnly(value);
        if (key === 'amount') value = Number(value);
        if (key === 'memberId') value = value === '' || value === null ? null : numId(value);
        out[map[key]] = value;
    });
    return out;
}

function dbError(error) {
    if (!error) return null;
    // 托管云返回的 code 可能是数字或字符串，且 RLS 错误的 code 未必是 42501，需同时匹配文案
    const code = String(error.code || '');
    const message = String(error.message || error.msg || '云端服务返回错误');
    // 触发器 / RLS 的说明文案有时落在 details / hint 上，合并后再做模式匹配
    const detail = [message, error.details, error.hint].filter(Boolean).join(' | ');
    if (code === '23505') {
        return failure('DUPLICATE_MEMBER', '家庭中已存在同名成员，或你已经加入该家庭');
    }
    // family_code 外键校验：申请了一个不存在的家庭码
    if (code === '23503') {
        return failure('INVITE_CODE_INVALID', '家庭码不存在，请向家人确认');
    }
    // yjz_records_permission_guard 触发器：越权修改 / 删除他人账目
    if (/YJZ_NO_RECORD_PERMISSION/i.test(detail)) {
        return failure('NO_RECORD_PERMISSION');
    }
    if (code === '42501' || code === '42P01'
        || /row-level security|permission denied|RLS/i.test(detail)) {
        return failure('NO_PERMISSION', '云端权限校验未通过，请在「设置 → 家庭设置」重新登录后重试');
    }
    return failure('SERVER_EXCEPTION', message);
}

/** 统一执行查询构造器，把 { data, error } 规整为数组形式 */
async function run(builder) {
    try {
        const result = await builder;
        if (result && result.error) {
            return { data: [], error: result.error };
        }
        const data = result && result.data;
        return { data: Array.isArray(data) ? data : (data ? [data] : []), error: null };
    } catch (error) {
        return { data: [], error: error };
    }
}

async function currentUid() {
    try {
        const result = await cloud.auth.getSession();
        const user = result && result.data && result.data.user;
        if (!user) return '';
        return String(user.id || user.sub || user.user_id || '');
    } catch (error) {
        return '';
    }
}

function findOwn(rows, uid) {
    for (let i = 0; i < rows.length; i += 1) {
        if (String(rows[i].member_uid || '') === uid) return rows[i];
    }
    return null;
}

async function whoami() {
    const uid = await currentUid();
    if (!uid) {
        return failure('NO_OPENID', '尚未登录微信账号，请先在「设置 → 家庭设置」登录');
    }
    return success({ openid: uid });
}

/** 依据家庭码恢复家庭、成员与本人身份 */
async function restore(uid, code) {
    const fam = await run(cloud.database.from(T.families).select('*').eq('code', code).limit(1));
    if (fam.error) return dbError(fam.error);
    if (fam.data.length === 0) {
        return failure('INVITE_CODE_INVALID', '家庭账本不存在，请向家人确认家庭码');
    }
    const mem = await run(cloud.database.from(T.members)
        .select('*').eq('family_code', code).order('id', { ascending: true }));
    if (mem.error) return dbError(mem.error);

    const rows = mem.data.slice();
    let own = findOwn(rows, uid);
    if (!own) {
        const made = await run(cloud.database.from(T.members).insert({
            family_code: code,
            name: C.DEFAULT_MEMBER_NAME,
            color: C.MEMBER_COLORS[0],
            role: 'member',
            member_uid: uid,
            joined_at: new Date().toISOString(),
        }).select('*'));
        if (made.error) return dbError(made.error);
        if (made.data.length === 0) return failure('NO_PERMISSION');
        own = made.data[0];
        rows.push(own);
    }
    return success({
        family: familyFromRow(fam.data[0]),
        member: memberFromRow(own),
        members: rows.map(memberFromRow),
        created: false,
    });
}

async function createFamily(uid, payload) {
    const name = String(payload.familyName || '').trim() || C.DEFAULT_FAMILY_NAME;
    const memberName = String(payload.memberName || '').trim() || C.DEFAULT_MEMBER_NAME;
    for (let attempt = 0; attempt < 6; attempt += 1) {
        const code = randomFamilyCode(C.INVITE_CODE_LENGTH);
        const made = await run(cloud.database.from(T.families)
            .insert({ code: code, name: name }).select('*'));
        if (made.error) {
            if (made.error.code === '23505') continue;
            return dbError(made.error);
        }
        if (made.data.length === 0) {
            return failure('SERVER_EXCEPTION', '家庭创建未成功，请重试');
        }
        const joined = await run(cloud.database.from(T.members).insert({
            family_code: code,
            name: memberName,
            color: C.MEMBER_COLORS[0],
            role: 'owner',
            member_uid: uid,
            joined_at: new Date().toISOString(),
        }).select('*'));
        if (joined.error || joined.data.length === 0) {
            // 成员写入失败时删除刚创建的家庭，避免留下无成员的空壳账本
            await run(cloud.database.from(T.families).delete().eq('code', code).select('id'));
            if (joined.error) return dbError(joined.error);
            return failure('SERVER_EXCEPTION', '成员创建未成功，请重试');
        }
        return success({
            family: familyFromRow(made.data[0]),
            member: memberFromRow(joined.data[0]),
            members: [memberFromRow(joined.data[0])],
            created: true,
        });
    }
    return failure('SERVER_EXCEPTION', '家庭码生成失败，请重试');
}

/** 用 6 位数字家庭码加入家人的账本；无效码回滚，同名「代记成员」自动认领 */
async function joinFamily(uid, payload, preparation) {
    const code = String(payload.inviteCode || '').replace(/[^0-9]/g, '');
    if (code.length !== C.INVITE_CODE_LENGTH || !/^\d+$/.test(code)) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const name = String(payload.memberName || '').trim() || C.DEFAULT_MEMBER_NAME;

    // 服务端强制「创建者同意后才能加入」：直接调用 bootstrap(mode:'join') 也绕不过审批。
    // 申请行 owner_id = 申请人 uid，本人可读；approved 状态只能由家庭创建者写入。
    const approval = await run(cloud.database.from(T.joinRequests)
        .select('id').eq('owner_id', uid).eq('family_code', code)
        .eq('status', 'approved').limit(1));
    if (approval.error) return dbError(approval.error);
    if (approval.data.length === 0) {
        return failure('JOIN_NOT_APPROVED');
    }

    // 先建立自己的成员关系，RLS 才会放行后续的家庭与成员查询
    const inserted = await run(cloud.database.from(T.members).insert({
        family_code: code,
        name: name,
        color: C.MEMBER_COLORS[0],
        role: 'member',
        member_uid: uid,
        joined_at: new Date().toISOString(),
    }).select('*'));
    if (inserted.error) {
        if (inserted.error.code === '23505') {
            return failure('DUPLICATE_MEMBER', '该账本已有同名成员，请换一个称呼再加入');
        }
        return dbError(inserted.error);
    }
    if (inserted.data.length === 0) {
        return failure('SERVER_EXCEPTION', '加入家庭未成功，请重试');
    }
    const ownRow = inserted.data[0];

    // 插入成员行后 RLS 才放行家庭查询；此时校验目标码，输错码不会动到原账本
    const fam = await run(cloud.database.from(T.families).select('*').eq('code', code).limit(1));
    if (fam.error) return dbError(fam.error);
    if (fam.data.length === 0) {
        await run(cloud.database.from(T.members).delete().eq('id', ownRow.id).select('id'));
        return failure('INVITE_CODE_INVALID', '家庭码不存在，请向家人确认');
    }

    // 目标有效后才离开旧账本；离开失败时回滚临时行，保证原账本不受影响
    if (preparation && preparation.leaveMode) {
        const left = await leaveFamily(uid, preparation.leaveMode, preparation.currentCode);
        if (left.error) {
            await run(cloud.database.from(T.members).delete().eq('id', ownRow.id).select('id'));
            return left;
        }
    }

    const all = await run(cloud.database.from(T.members)
        .select('*').eq('family_code', code).order('id', { ascending: true }));
    if (all.error) return dbError(all.error);

    let claimed = null;
    for (let i = 0; i < all.data.length; i += 1) {
        const row = all.data[i];
        if (row.id !== ownRow.id && !row.member_uid && row.name === name) {
            claimed = row;
            break;
        }
    }
    if (claimed) {
        // 顺序不可颠倒：先让被认领行归属本人，再删除临时行，否则 RLS 会失去家庭可见性
        const updated = await run(cloud.database.from(T.members)
            .update({ member_uid: uid, owner_id: uid })
            .eq('id', claimed.id).select('*'));
        if (updated.error) return dbError(updated.error);
        await run(cloud.database.from(T.members).delete().eq('id', ownRow.id).select('id'));
    }
    return restore(uid, code);
}

/**
 * 当前账号所属家庭及其规模。统计必须在删除成员行之前完成：
 * 成员行还在时 yjz_my_family_codes() 才返回该家庭码，RLS 才放行记录 / 分类的删除。
 */
async function currentFamilyInfo(uid, onlyCode) {
    const mine = await run(cloud.database.from(T.members)
        .select('*').eq('member_uid', uid).limit(10));
    if (mine.error) return { error: dbError(mine.error) };
    if (mine.data.length === 0) return { info: null };
    // 切换账本时本人可能同时有新旧两行成员，必须明确指定要处理的旧家庭码
    const code = onlyCode || mine.data[0].family_code;
    const ownRows = mine.data.filter(function (row) { return row.family_code === code; });
    if (ownRows.length === 0) return { info: null };
    const mem = await run(cloud.database.from(T.members).select('*').eq('family_code', code));
    if (mem.error) return { error: dbError(mem.error) };
    const rec = await run(cloud.database.from(T.records)
        .select('id').eq('family_code', code).limit(1));
    if (rec.error) return { error: dbError(rec.error) };
    const fam = await run(cloud.database.from(T.families).select('*').eq('code', code).limit(1));
    if (fam.error) return { error: dbError(fam.error) };
    const others = mem.data.filter(function (row) {
        return !ownRows.some(function (own) { return own.id === row.id; });
    });
    return {
        info: {
            code: code,
            ownRows: ownRows,
            memberCount: mem.data.length,
            others: others,
            hasRecords: rec.data.length > 0,
            isOwner: !!fam.data[0] && fam.data[0].owner_id === uid,
        },
    };
}

/**
 * 退出当前家庭。leaveMode：
 *   empty 仅当账本是空壳（只有本人、无账目）时删除整个账本
 *   keep  只移除本人成员行，保留账目与其它成员
 *   purge 删除整个账本（含账目与分类），必须由用户显式确认
 * 删除顺序不可颠倒：先删记录 / 分类 / 家庭，最后删本人成员行。
 */
async function leaveFamily(uid, leaveMode, onlyCode) {
    const mode = leaveMode || 'empty';
    const found = await currentFamilyInfo(uid, onlyCode);
    if (found.error) return found.error;
    if (!found.info) return success({ left: true, deleted: false, leaveMode: mode });
    const info = found.info;
    const isShell = info.memberCount <= info.ownRows.length && !info.hasRecords;
    if (mode === 'empty' && !isShell) {
        return failure('FAMILY_NOT_EMPTY',
            '当前账本还有账目或共 ' + info.memberCount + ' 位成员，不能直接删除');
    }
    const purge = mode === 'purge' || mode === 'empty';
    if (purge && info.others.length > 0) {
        return failure('FAMILY_NOT_EMPTY',
            '当前账本还有 ' + info.others.length + ' 位其他成员，不能整体删除，可选择保留原账本并退出');
    }
    if (purge) {
        const delRecords = await run(cloud.database.from(T.records)
            .delete().eq('family_code', info.code).select('id'));
        if (delRecords.error) return dbError(delRecords.error);
        const delCategories = await run(cloud.database.from(T.categories)
            .delete().eq('family_code', info.code).select('id'));
        if (delCategories.error) return dbError(delCategories.error);
        if (info.isOwner) {
            const delFamily = await run(cloud.database.from(T.families)
                .delete().eq('code', info.code).select('id'));
            if (delFamily.error) return dbError(delFamily.error);
        }
    } else if (info.others.length > 0 && info.isOwner) {
        // 退出后原 owner 仍能读到家庭行却看不到账目，先把归属转给留下来的成员
        const nextOwner = info.others[0].owner_id || info.others[0].member_uid || '';
        if (nextOwner) {
            const moved = await run(cloud.database.from(T.families)
                .update({ owner_id: nextOwner }).eq('code', info.code).select('id'));
            if (moved.error) return dbError(moved.error);
        }
    }
    for (let i = 0; i < info.ownRows.length; i += 1) {
        const removed = await run(cloud.database.from(T.members)
            .delete().eq('id', info.ownRows[i].id).select('id'));
        if (removed.error) return dbError(removed.error);
    }
    return success({
        left: true,
        deleted: purge && info.isOwner,
        leaveMode: mode,
        familyCode: info.code,
        memberCount: info.memberCount,
        hasRecords: info.hasRecords,
    });
}

/**
 * 只做切换决策，不执行删除。目标家庭在加入前对本人不可读（RLS 按 my_family_codes 隔离），
 * 因此家庭码有效性必须由 joinFamily 在插入目标成员行之后校验，旧账本也必须等校验通过才清理。
 */
async function prepareJoin(uid, payload) {
    const code = String(payload.inviteCode || '').replace(/[^0-9]/g, '');
    if (code.length !== C.INVITE_CODE_LENGTH) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const found = await currentFamilyInfo(uid);
    if (found.error) return found.error;
    if (!found.info) return success({ leaveMode: '', currentCode: '' });
    const info = found.info;
    if (info.code === code) {
        return failure('INVITE_CODE_INVALID', '你已经在这个账本里，无需重复加入');
    }
    const isShell = info.memberCount <= info.ownRows.length && !info.hasRecords;
    if (isShell) {
        // 误创建的空账本：自动清理，不需要用户先手动删除
        return success({ leaveMode: 'empty', currentCode: info.code });
    }
    if (payload.switchMode === 'keep') {
        return success({ leaveMode: 'keep', currentCode: info.code });
    }
    if (payload.switchMode === 'purge') {
        return success({ leaveMode: 'purge', currentCode: info.code });
    }
    return failure('FAMILY_NOT_EMPTY',
        '你当前的账本（' + info.code + '）已有账目，共 ' + info.memberCount + ' 位成员。' +
        '加入新账本需要先离开：可选「保留原账本并退出」（原账目留在云端），' +
        '或先在「数据传输」导出备份后删除原账本。');
}

async function bootstrap(payload) {
    const uid = await currentUid();
    if (!uid) {
        return failure('NO_OPENID', '尚未登录微信账号，请先在「设置 → 家庭设置」登录');
    }
    const options = payload || {};
    if (options.mode === 'leave') {
        return leaveFamily(uid, options.leaveMode || 'empty');
    }
    const mine = await run(cloud.database.from(T.members)
        .select('*').eq('member_uid', uid).limit(5));
    if (mine.error) return dbError(mine.error);
    // 默认启动 / idle：只恢复已有账本，不点「创建家庭」绝不生成家庭码
    if (options.mode === 'idle') {
        if (mine.data.length > 0) return restore(uid, mine.data[0].family_code);
        return failure('NO_FAMILY', '尚未加入家庭账本，请到「设置 → 家庭设置」创建或加入账本');
    }
    // 关键：加入请求必须优先于「恢复已有家庭」，否则已有账本的账号永远加不进别人的账本
    if (options.mode === 'join') {
        const prepared = mine.data.length > 0
            ? await prepareJoin(uid, options)
            : success({ leaveMode: '', currentCode: '' });
        if (prepared.error) return prepared;
        return joinFamily(uid, options, prepared.data);
    }
    if (mine.data.length > 0) {
        return restore(uid, mine.data[0].family_code);
    }
    // 只有显式 mode:'create' 才创建家庭并生成家庭码；其余一律停在未加入状态
    if (options.mode === 'create') {
        return createFamily(uid, options);
    }
    return failure('NO_FAMILY', '尚未加入家庭账本，请到「设置 → 家庭设置」创建或加入账本');
}

// ---------------------------------------------------------------------------
// 加入申请：申请人提交 -> 家庭创建者同意 / 拒绝 -> 批准后由 bootstrap(join) 真正入账
// 目标家庭在入账前对申请人 RLS 不可读，家庭码有效性由 family_code 外键校验（23503），
// 因此这里不查询 yjz_families，也不会误伤申请人原来的账本。
// ---------------------------------------------------------------------------

/** 提交申请：已在该家庭、已有 pending 申请时直接复用，历史被拒申请先清理 */
async function applyJoin(uid, payload) {
    const code = String(payload.inviteCode || '').replace(/[^0-9]/g, '');
    if (code.length !== C.INVITE_CODE_LENGTH || !/^\d+$/.test(code)) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const name = String(payload.memberName || '').trim() || C.DEFAULT_MEMBER_NAME;

    // members 读策略含 owner_id = auth.uid() 分支，本人可读自己在各账本的成员行
    const mine = await run(cloud.database.from(T.members)
        .select('*').eq('member_uid', uid).limit(20));
    if (mine.error) return dbError(mine.error);
    for (let i = 0; i < mine.data.length; i += 1) {
        if (mine.data[i].family_code === code) {
            return failure('ALREADY_IN_FAMILY');
        }
    }

    const old = await run(cloud.database.from(T.joinRequests)
        .select('*').eq('owner_id', uid).eq('family_code', code));
    if (old.error) return dbError(old.error);
    let pending = null;
    for (let j = 0; j < old.data.length; j += 1) {
        if (old.data[j].status === 'pending') {
            pending = old.data[j];
        } else {
            const removed = await run(cloud.database.from(T.joinRequests)
                .delete().eq('id', old.data[j].id).select('id'));
            if (removed.error) return dbError(removed.error);
        }
    }
    if (pending) {
        return success(joinRequestFromRow(pending));
    }

    const made = await run(cloud.database.from(T.joinRequests)
        .insert({ family_code: code, applicant_name: name, status: 'pending' }).select('*'));
    if (made.error) return dbError(made.error);
    if (made.data.length === 0) return failure('NO_PERMISSION');
    return success(joinRequestFromRow(made.data[0]));
}

/** 本人发出的申请：用于启动时 / 家庭页检查是否已被创建者同意 */
async function myJoinRequests(uid) {
    const result = await run(cloud.database.from(T.joinRequests)
        .select('*').eq('owner_id', uid).order('id', { ascending: false }));
    if (result.error) return dbError(result.error);
    return success(result.data.map(joinRequestFromRow));
}

/** 创建者收到的申请：RLS 的 read / update 策略已把审批权限限定为家庭创建者 */
async function listJoinRequests(payload) {
    const code = String(payload.familyId || '');
    if (!code) return failure('NO_FAMILY');
    const result = await run(cloud.database.from(T.joinRequests)
        .select('*').eq('family_code', code).order('id', { ascending: false }));
    if (result.error) return dbError(result.error);
    return success(result.data.map(joinRequestFromRow));
}

/** 同意 / 拒绝：只能改 pending 行，重复审批返回「已处理」 */
async function reviewJoin(uid, payload) {
    if (!payload.requestId) return failure('INVALID_ID');
    const decision = payload.decision === 'approve' ? 'approved'
        : (payload.decision === 'reject' ? 'rejected' : '');
    if (!decision) return failure('INVALID_PAYLOAD');
    const result = await run(cloud.database.from(T.joinRequests)
        .update({
            status: decision,
            reviewed_at: new Date().toISOString(),
            reviewed_by: uid,
        }).eq('id', numId(payload.requestId)).eq('status', 'pending').select('*'));
    if (result.error) return dbError(result.error);
    if (result.data.length === 0) return failure('JOIN_REQUEST_NOT_FOUND');
    return success(joinRequestFromRow(result.data[0]));
}

/** 申请人撤回：删除自己的申请行，之后可重新提交 */
async function cancelJoin(uid, payload) {
    if (!payload.requestId) return failure('INVALID_ID');
    const result = await run(cloud.database.from(T.joinRequests)
        .delete().eq('id', numId(payload.requestId)).eq('owner_id', uid).select('id'));
    if (result.error) return dbError(result.error);
    return success({ removed: result.data.length });
}

async function joinRequestAction(action, payload) {
    const uid = await currentUid();
    if (!uid) {
        return failure('NO_OPENID', '尚未登录微信账号，请先在「设置 → 家庭设置」登录');
    }
    switch (action) {
        case 'applyJoin': return applyJoin(uid, payload);
        case 'myJoinRequests': return myJoinRequests(uid);
        case 'listJoinRequests': return listJoinRequests(payload);
        case 'reviewJoin': return reviewJoin(uid, payload);
        case 'cancelJoin': return cancelJoin(uid, payload);
        default: return failure('INVALID_PAYLOAD', '未知的加入申请操作：' + action);
    }
}

/**
 * 拉取家庭全部账目（分页）。
 * 早期版本是 order(record_date desc).limit(5000) 一次截断：账本超过上限后，
 * 日期较早的账目既不会出现在任何页面，导入去重也只看得见近 5000 条，
 * 于是重复导入同一份 CSV 会把旧账目一遍遍写进库。这里用 range 逐页取完，
 * 双字段排序保证翻页不会因为同日期多行而漏行或重行。
 */
const PARALLEL_PAGES = 4;

function recordsPage(familyCode, offset, size) {
    const query = cloud.database.from(T.records)
        .select('*')
        .eq('family_code', familyCode)
        .order('record_date', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + size - 1);
    return run(query);
}

async function listAllRecords(familyCode) {
    const size = config.PAGE_SIZE;
    const max = config.MAX_RECORD_ROWS || 50000;
    const rows = [];
    let offset = 0;
    let finished = false;
    while (!finished && offset < max) {
        // 一批并发发 4 页：上万行账目从 10 次串行往返降到 3 轮。
        // 某一页不满即到末尾，其后并发页必然为空，按序拼接时直接收尾。
        const batch = [];
        for (let i = 0; i < PARALLEL_PAGES && offset + i * size < max; i += 1) {
            batch.push(recordsPage(familyCode, offset + i * size, size));
        }
        const results = await Promise.all(batch);
        for (let i = 0; i < results.length; i += 1) {
            if (results[i].error) return dbError(results[i].error);
            const chunk = results[i].data;
            rows.push.apply(rows, chunk);
            if (chunk.length < size) {
                finished = true;
                break;
            }
        }
        offset += batch.length * size;
    }
    if (rows.length >= max) {
        return failure('SERVER_EXCEPTION', '账目超过 ' + max + ' 笔，请先按月份分批导出并清理旧数据');
    }
    return success(rows.map(recordFromRow));
}

async function list(payload) {
    const table = T[payload.collection];
    if (!table) return failure('INVALID_PAYLOAD', '未知集合：' + payload.collection);
    if (payload.collection === 'families') {
        let query = cloud.database.from(table).select('*');
        if (payload.familyId) query = query.eq('code', payload.familyId);
        const result = await run(query);
        if (result.error) return dbError(result.error);
        return success(result.data.map(FROM_ROW[payload.collection]));
    }
    if (!payload.familyId) return failure('NO_FAMILY');
    if (payload.collection === 'records') {
        return listAllRecords(payload.familyId);
    }
    let query = cloud.database.from(table).select('*').eq('family_code', payload.familyId);
    if (payload.collection === 'categories') {
        query = query.order('sort_order', { ascending: true });
    } else {
        query = query.order('id', { ascending: true });
    }
    const result = await run(query);
    if (result.error) return dbError(result.error);
    return success(result.data.map(FROM_ROW[payload.collection]));
}

async function insert(payload) {
    const table = T[payload.collection];
    if (!table) return failure('INVALID_PAYLOAD', '未知集合：' + payload.collection);
    const row = toRow(payload.collection, payload.row, payload.familyId);
    if (Object.keys(row).length <= 1) return failure('INVALID_PAYLOAD');
    const result = await run(cloud.database.from(table).insert(row).select('*'));
    if (result.error) return dbError(result.error);
    if (result.data.length === 0) return failure('NOT_FOUND_OR_FORBIDDEN');
    return success(FROM_ROW[payload.collection](result.data[0]));
}

function idFilter(collection, id) {
    if (collection === 'families') {
        return { column: 'code', value: String(id) };
    }
    if (collection === 'categories') {
        return { column: 'key', value: String(id) };
    }
    return { column: 'id', value: numId(id) };
}

async function update(payload) {
    const table = T[payload.collection];
    if (!table) return failure('INVALID_PAYLOAD', '未知集合：' + payload.collection);
    if (!payload.id) return failure('INVALID_ID');
    const patch = toRow(payload.collection, payload.patch, payload.familyId);
    delete patch.family_code;
    if (Object.keys(patch).length === 0) return failure('INVALID_PAYLOAD');
    const filter = idFilter(payload.collection, payload.id);
    const result = await run(cloud.database.from(table)
        .update(patch).eq(filter.column, filter.value).select('*'));
    if (result.error) return dbError(result.error);
    if (result.data.length === 0) return failure('NOT_FOUND_OR_FORBIDDEN');
    return success(FROM_ROW[payload.collection](result.data[0]));
}

async function remove(payload) {
    const table = T[payload.collection];
    if (!table) return failure('INVALID_PAYLOAD', '未知集合：' + payload.collection);
    if (!payload.id) return failure('INVALID_ID');
    const filter = idFilter(payload.collection, payload.id);
    const result = await run(cloud.database.from(table)
        .delete().eq(filter.column, filter.value).select('*'));
    if (result.error) return dbError(result.error);
    if (result.data.length === 0) return failure('NOT_FOUND_OR_FORBIDDEN');
    return success({ removed: result.data.length });
}

async function batchInsert(payload) {
    const table = T[payload.collection];
    if (!table) return failure('INVALID_PAYLOAD', '未知集合：' + payload.collection);
    const incoming = Array.isArray(payload.rows) ? payload.rows : [];
    if (incoming.length === 0) return success({ inserted: 0 });
    const rows = incoming.map(function (row) {
        return toRow(payload.collection, row, payload.familyId);
    });
    const result = await run(cloud.database.from(table).insert(rows).select('id'));
    if (result.error) return dbError(result.error);
    return success({ inserted: result.data.length });
}

function call(action, payload) {
    return guard(function () {
        switch (action) {
            case 'whoami': return whoami();
            case 'bootstrap': return bootstrap(payload || {});
            case 'list': return list(payload || {});
            case 'insert': return insert(payload || {});
            case 'update': return update(payload || {});
            case 'remove': return remove(payload || {});
            case 'batchInsert': return batchInsert(payload || {});
            case 'applyJoin':
            case 'myJoinRequests':
            case 'listJoinRequests':
            case 'reviewJoin':
            case 'cancelJoin':
                return joinRequestAction(action, payload || {});
            default: return failure('INVALID_PAYLOAD', '未知的数据操作：' + action);
        }
    });
}

module.exports = { mode: mode, call: call };
