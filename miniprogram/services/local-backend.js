'use strict';

/**
 * 钱途何在 · 本地存储后端
 *
 * 无需任何配置即可运行全部功能：家庭、成员、账目、汇总、CSV 导入导出。
 * 数据保存在 wx.setStorageSync 中，仅当前设备可见；
 * 多设备多人共享请使用默认的托管云模式（services/hosted-backend.js）。
 */

const config = require('../config/index');
const C = require('../constants/index');
const { success, failure, guard } = require('../utils/errors');
const { createId, randomFamilyCode } = require('../utils/format');

const KEYS = {
    families: config.STORAGE_PREFIX + 'families',
    members: config.STORAGE_PREFIX + 'members',
    records: config.STORAGE_PREFIX + 'records',
    categories: config.STORAGE_PREFIX + 'categories',
    meta: config.STORAGE_PREFIX + 'meta',
};

const mode = 'local';

function read(collection) {
    const value = wx.getStorageSync(KEYS[collection]);
    if (!Array.isArray(value)) {
        return [];
    }
    // 历史版本批量播种默认分类时把 _id 写成了随机 id，而业务层一直用稳定 key
    // （如 expense:1:2）作为分类主键。读取时就地纠正并写回，让旧账本里的
    // 系统分类也能被重命名、删除与迁移，否则 update/remove 会报「记录不存在或无权修改」。
    if (collection === 'categories') {
        let repaired = false;
        for (let i = 0; i < value.length; i += 1) {
            const row = value[i];
            if (row && typeof row === 'object' && row.key
                && String(row._id) !== String(row.key)) {
                row._id = String(row.key);
                repaired = true;
            }
        }
        if (repaired) {
            write(collection, value);
        }
    }
    // 早期版本把产品名拼进默认家庭名；读取时就地归一为「我的家」并写回，
    // 让本机账本与云端账本在设置页 / 家庭页显示一致，用户自定义名称不受影响。
    if (collection === 'families') {
        let normalized = false;
        for (let i = 0; i < value.length; i += 1) {
            const row = value[i];
            if (row && typeof row === 'object') {
                const name = C.normalizeFamilyName(row.name);
                if (name !== row.name) {
                    row.name = name;
                    normalized = true;
                }
            }
        }
        if (normalized) {
            write(collection, value);
        }
    }
    return value;
}

function write(collection, rows) {
    wx.setStorageSync(KEYS[collection], rows);
}

function readMeta() {
    const value = wx.getStorageSync(KEYS.meta);
    return value && typeof value === 'object' ? value : {};
}

function writeMeta(meta) {
    wx.setStorageSync(KEYS.meta, meta);
}

function getOpenid() {
    const meta = readMeta();
    if (!meta.openid) {
        meta.openid = 'local_' + createId('u');
        writeMeta(meta);
    }
    return meta.openid;
}

function makeInviteCode() {
    // 家庭码统一为 6 位纯数字，与云端共享模式保持一致
    return randomFamilyCode(C.INVITE_CODE_LENGTH);
}

function indexOfId(rows, id, collection) {
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i]._id === id) {
            return i;
        }
    }
    // 分类集合的业务主键是稳定 key；兼容 _id 尚未纠正的历史行
    if (collection === 'categories') {
        const key = String(id);
        for (let i = 0; i < rows.length; i += 1) {
            if (String(rows[i].key || '') === key) {
                return i;
            }
        }
    }
    return -1;
}

function sanitizePatch(patch) {
    const next = {};
    const source = patch && typeof patch === 'object' ? patch : {};
    Object.keys(source).forEach(function (key) {
        if (key !== '_id' && key !== 'familyId' && key !== 'createdAt' && key !== 'createdBy') {
            next[key] = source[key];
        }
    });
    return next;
}

function attachMember(openid, family, memberName) {
    const all = read('members');
    let member = null;
    for (let i = 0; i < all.length; i += 1) {
        if (all[i].familyId === family._id && all[i].openid === openid) {
            member = all[i];
            break;
        }
    }
    const familyMembers = all.filter(function (item) { return item.familyId === family._id; });
    const created = !member;
    if (!member) {
        member = {
            _id: createId('mem'),
            familyId: family._id,
            openid: openid,
            name: memberName || C.DEFAULT_MEMBER_NAME,
            color: C.MEMBER_COLORS[familyMembers.length % C.MEMBER_COLORS.length],
            role: familyMembers.length === 0 ? 'owner' : 'member',
            joinedAt: Date.now(),
        };
        all.push(member);
        write('members', all);
    }
    const meta = readMeta();
    meta.familyId = family._id;
    meta.memberId = member._id;
    writeMeta(meta);
    return success({
        family: family,
        member: member,
        members: all.filter(function (item) { return item.familyId === family._id; }),
        created: created,
    });
}

function bootstrap(payload) {
    const openid = getOpenid();
    const families = read('families');
    const code = String(payload.inviteCode || '').trim().toUpperCase();

    if (payload.mode === 'leave') {
        // 本机账本删除即清空本设备全部数据；端侧只在用户二次确认后调用
        write('families', []);
        write('members', []);
        write('records', []);
        write('categories', []);
        const meta = readMeta();
        delete meta.familyId;
        delete meta.memberId;
        writeMeta(meta);
        return success({ left: true, deleted: true, leaveMode: payload.leaveMode || 'empty' });
    }
    if (payload.mode === 'idle' && families.length === 0) {
        return failure('NO_FAMILY', '尚未创建本机账本，请点「创建家庭」或切换为云端共享加入家人账本');
    }

    if (payload.mode === 'join') {
        let target = null;
        for (let i = 0; i < families.length; i += 1) {
            if (families[i].inviteCode === code) {
                target = families[i];
                break;
            }
        }
        if (!target) {
            return failure('LOCAL_JOIN_UNSUPPORTED');
        }
        return attachMember(openid, target, payload.memberName);
    }

    let family = families.length > 0 ? families[0] : null;
    if (!family) {
        // 只有显式点击「创建家庭」才生成家庭码，默认启动不自动建账本
        if (payload.mode !== 'create') {
            return failure('NO_FAMILY', '尚未创建本机账本，请点「创建家庭」或切换为云端共享加入家人账本');
        }
        family = {
            _id: createId('fam'),
            name: payload.familyName || C.DEFAULT_FAMILY_NAME,
            inviteCode: makeInviteCode(),
            ownerOpenid: openid,
            createdAt: Date.now(),
        };
        families.push(family);
        write('families', families);
    }
    return attachMember(openid, family, payload.memberName);
}

function list(payload) {
    const rows = read(payload.collection);
    if (payload.collection === 'families') {
        return success(rows.filter(function (item) {
            return !payload.familyId || item._id === payload.familyId;
        }));
    }
    return success(rows.filter(function (item) {
        return item.familyId === payload.familyId;
    }));
}

function insert(payload) {
    const rows = read(payload.collection);
    const now = Date.now();
    const row = payload.row && typeof payload.row === 'object' ? payload.row : {};
    if (Object.keys(row).length === 0) {
        return failure('INVALID_PAYLOAD');
    }
    const item = Object.assign({
        _id: createId('row'),
        createdBy: getOpenid(),
        createdAt: now,
        updatedAt: now,
    }, row);
    if (payload.collection !== 'families') {
        item.familyId = payload.familyId;
    }
    rows.push(item);
    write(payload.collection, rows);
    return success(item);
}

function update(payload) {
    if (!payload.id) {
        return failure('INVALID_ID');
    }
    const rows = read(payload.collection);
    const index = indexOfId(rows, payload.id, payload.collection);
    if (index === -1) {
        return failure('NOT_FOUND_OR_FORBIDDEN');
    }
    if (payload.collection !== 'families' && rows[index].familyId !== payload.familyId) {
        return failure('NOT_FOUND_OR_FORBIDDEN');
    }
    const patch = sanitizePatch(payload.patch);
    if (Object.keys(patch).length === 0) {
        return failure('INVALID_PAYLOAD');
    }
    const next = Object.assign({}, rows[index], patch, {
        _id: rows[index]._id,
        updatedAt: Date.now(),
    });
    if (payload.collection !== 'families') {
        next.familyId = payload.familyId;
    }
    rows[index] = next;
    write(payload.collection, rows);
    return success(next);
}

function remove(payload) {
    if (!payload.id) {
        return failure('INVALID_ID');
    }
    const rows = read(payload.collection);
    const index = indexOfId(rows, payload.id, payload.collection);
    if (index === -1) {
        return failure('NOT_FOUND_OR_FORBIDDEN');
    }
    if (payload.collection !== 'families' && rows[index].familyId !== payload.familyId) {
        return failure('NOT_FOUND_OR_FORBIDDEN');
    }
    rows.splice(index, 1);
    write(payload.collection, rows);
    return success({ removed: 1 });
}

// ---------------------------------------------------------------------------
// 加入申请：本机账本只有一个账号，创建者与申请人是同一人，不存在跨设备审批。
// 因此提交申请直接返回 approved，业务层随即完成加入，保持原有「输入家庭码即加入」体验。
// ---------------------------------------------------------------------------
function applyJoin(payload) {
    const code = String(payload.inviteCode || '').replace(/[^0-9]/g, '');
    if (code.length !== C.INVITE_CODE_LENGTH || !/^\d+$/.test(code)) {
        return failure('INVITE_CODE_INVALID', '请输入 ' + C.INVITE_CODE_LENGTH + ' 位数字家庭码');
    }
    const families = read('families');
    const target = families.filter(function (item) { return item.inviteCode === code; })[0];
    if (!target) {
        return failure('LOCAL_JOIN_UNSUPPORTED');
    }
    return success({
        _id: 'local-join:' + code,
        // 业务层按家庭码匹配申请状态；云端 family_code 也是这个 6 位码
        familyId: code,
        applicantName: String(payload.memberName || '').trim() || C.DEFAULT_MEMBER_NAME,
        applicantOpenid: getOpenid(),
        status: 'approved',
        createdAt: Date.now(),
        reviewedAt: Date.now(),
        reviewedBy: getOpenid(),
    });
}

function myJoinRequests() {
    return success([]);
}

function listJoinRequests() {
    return success([]);
}

function reviewJoin(payload) {
    return success({
        _id: String(payload.requestId || ''),
        status: payload.decision === 'approve' ? 'approved' : 'rejected',
    });
}

function cancelJoin() {
    return success({ removed: 0 });
}

function batchInsert(payload) {
    const incoming = Array.isArray(payload.rows) ? payload.rows : [];
    if (incoming.length === 0) {
        return success({ inserted: 0 });
    }
    const existing = read(payload.collection);
    const added = incoming.map(function (row) {
        const item = Object.assign({
            createdBy: getOpenid(),
            createdAt: Date.now(),
            updatedAt: Date.now(),
        }, row);
        // 与 insert 保持一致：业务层显式提供的稳定主键（如分类 key）优先
        item._id = row._id || createId('row');
        if (payload.collection !== 'families') {
            item.familyId = payload.familyId;
        }
        return item;
    });
    write(payload.collection, added.concat(existing));
    return success({ inserted: added.length });
}

function call(action, payload) {
    return guard(function () {
        switch (action) {
            case 'whoami':
                return success({ openid: getOpenid() });
            case 'bootstrap':
                return bootstrap(payload);
            case 'list':
                return list(payload);
            case 'insert':
                return insert(payload);
            case 'update':
                return update(payload);
            case 'remove':
                return remove(payload);
            case 'batchInsert':
                return batchInsert(payload);
            case 'applyJoin':
                return applyJoin(payload);
            case 'myJoinRequests':
                return myJoinRequests(payload);
            case 'listJoinRequests':
                return listJoinRequests(payload);
            case 'reviewJoin':
                return reviewJoin(payload);
            case 'cancelJoin':
                return cancelJoin(payload);
            default:
                return failure('INVALID_PAYLOAD', '未知的数据操作：' + action);
        }
    });
}

module.exports = { mode: mode, call: call };
