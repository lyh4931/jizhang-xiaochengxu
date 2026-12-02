'use strict';

/**
 * 钱途何在 · 共享账本云函数 yjzApi
 *
 * 部署位置：cloudfunctions/yjzApi（需在微信开发者工具中「上传并部署：云端安装依赖」）。
 * 集合名与 miniprogram/config/index.js 的 COLLECTIONS 保持一致：
 *   yjz_families / yjz_members / yjz_records
 *
 * 身份：cloud.getWXContext().OPENID，无需用户注册或手动登录。
 * 权限：除 whoami、bootstrap 外，所有操作先校验 (familyId, openid) 是否为家庭成员；
 *       写入时强制覆盖 familyId 与 createdBy，避免跨家庭读写。
 *
 * 返回契约：{ data, error }，与小程序端 services/local-backend.js 完全一致。
 */

const cloud = require('wx-server-sdk');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();

const TABLES = {
    families: 'yjz_families',
    members: 'yjz_members',
    records: 'yjz_records',
};

const MESSAGES = {
    NO_OPENID: '无法获取微信身份，请在微信中打开小程序',
    NO_FAMILY: '尚未加入家庭账本，请到「设置 → 家庭设置」创建或加入账本',
    NO_PERMISSION: '你不是该家庭成员，无权访问此账本',
    NOT_FOUND_OR_FORBIDDEN: '记录不存在或无权修改',
    INVALID_PAYLOAD: '没有可提交的字段',
    INVALID_ID: '缺少记录编号',
    INVITE_CODE_INVALID: '邀请码不存在，请向家人确认',
    SERVER_EXCEPTION: '服务处理失败，请稍后重试',
};

const MEMBER_COLORS = ['#F0845A', '#4C8BF5', '#59B57C', '#A977E0', '#E0A23C', '#4FA9B8', '#D96C86', '#7A8BA8'];
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const INVITE_CODE_LENGTH = 6;

function ok(data) {
    return { data: data === undefined ? null : data, error: null };
}

function fail(code, message) {
    return { data: null, error: { code: code, message: message || MESSAGES[code] || '操作失败' } };
}

function table(name) {
    if (!TABLES[name]) {
        throw new Error('未知集合：' + name);
    }
    return db.collection(TABLES[name]);
}

function randomCode() {
    let code = '';
    for (let i = 0; i < INVITE_CODE_LENGTH; i += 1) {
        code += INVITE_ALPHABET.charAt(Math.floor(Math.random() * INVITE_ALPHABET.length));
    }
    return code;
}

async function uniqueInviteCode() {
    for (let attempt = 0; attempt < 10; attempt += 1) {
        const code = randomCode();
        const res = await table('families').where({ inviteCode: code }).count();
        if (res.total === 0) {
            return code;
        }
    }
    return randomCode();
}

/** 云数据库单次 get 上限 100 条，分页拉全量 */
async function listAll(name, where) {
    const result = [];
    const limit = 100;
    let skip = 0;
    for (;;) {
        const res = await table(name).where(where).skip(skip).limit(limit).get();
        const chunk = res.data || [];
        result.push.apply(result, chunk);
        if (chunk.length < limit) {
            break;
        }
        skip += limit;
        if (skip >= 10000) {
            break;
        }
    }
    return result;
}

async function addRow(name, row) {
    const res = await table(name).add({ data: row });
    row._id = res._id;
    return row;
}

async function isMemberOf(familyId, openid) {
    if (!familyId) {
        return false;
    }
    const res = await table('members').where({ familyId: familyId, openid: openid }).count();
    return res.total > 0;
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

async function bootstrap(openid, payload) {
    const existing = await table('members').where({ openid: openid }).limit(1).get();
    const mine = existing.data[0] || null;

    if (payload.mode === 'join') {
        const code = String(payload.inviteCode || '').trim().toUpperCase();
        const found = await table('families').where({ inviteCode: code }).limit(1).get();
        const family = found.data[0];
        if (!family) {
            return fail('INVITE_CODE_INVALID');
        }
        let member = mine;
        if (member && member.familyId !== family._id) {
            await table('members').doc(member._id).update({
                data: {
                    familyId: family._id,
                    role: 'member',
                    name: payload.memberName || member.name,
                    updatedAt: Date.now(),
                },
            });
            member.familyId = family._id;
            member.name = payload.memberName || member.name;
        }
        if (!member) {
            // 家人预先在「家庭」页代建的同名成员可被认领，避免产生重复成员
            const desiredName = payload.memberName || '我';
            const named = await table('members')
                .where({ familyId: family._id, name: desiredName }).limit(1).get();
            const existing = named.data[0];
            if (existing && !existing.openid) {
                await table('members').doc(existing._id).update({
                    data: { openid: openid, updatedAt: Date.now() },
                });
                member = Object.assign({}, existing, { openid: openid });
            } else {
                const count = await table('members').where({ familyId: family._id }).count();
                member = {
                    familyId: family._id,
                    openid: openid,
                    name: desiredName,
                    color: MEMBER_COLORS[count.total % MEMBER_COLORS.length],
                    role: 'member',
                    joinedAt: Date.now(),
                };
                await addRow('members', member);
            }
        }
        return ok({
            family: family,
            member: member,
            members: await listAll('members', { familyId: family._id }),
            created: !mine,
        });
    }

    if (mine) {
        try {
            const res = await table('families').doc(mine.familyId).get();
            if (res && res.data) {
                return ok({
                    family: res.data,
                    member: mine,
                    members: await listAll('members', { familyId: mine.familyId }),
                    created: false,
                });
            }
        } catch (err) {
            // 家庭记录缺失时按首次创建处理
        }
    }

    // 与托管云 / 本机后端一致：只有显式点「创建家庭」才生成家庭码
    if (payload.mode !== 'create') {
        return fail('NO_FAMILY');
    }
    const family = {
        name: payload.familyName || '我的家',
        inviteCode: await uniqueInviteCode(),
        ownerOpenid: openid,
        createdAt: Date.now(),
    };
    await addRow('families', family);
    let member;
    if (mine) {
        // 原家庭记录已不存在时，把已有成员迁移到新账本，避免出现孤立身份
        await table('members').doc(mine._id).update({
            data: { familyId: family._id, role: 'owner', updatedAt: Date.now() },
        });
        member = Object.assign({}, mine, { familyId: family._id, role: 'owner' });
    } else {
        member = {
            familyId: family._id,
            openid: openid,
            name: payload.memberName || '我',
            color: MEMBER_COLORS[0],
            role: 'owner',
            joinedAt: Date.now(),
        };
        await addRow('members', member);
    }
    return ok({
        family: family,
        member: member,
        members: await listAll('members', { familyId: family._id }),
        created: true,
    });
}

async function list(payload) {
    if (payload.collection === 'families') {
        try {
            const res = await table('families').doc(payload.familyId).get();
            return ok(res.data ? [res.data] : []);
        } catch (err) {
            return ok([]);
        }
    }
    return ok(await listAll(payload.collection, { familyId: payload.familyId }));
}

async function insert(payload, openid) {
    const source = payload.row && typeof payload.row === 'object' ? payload.row : {};
    const fields = Object.keys(source).filter(function (key) { return key !== '_id'; });
    if (fields.length === 0) {
        return fail('INVALID_PAYLOAD');
    }
    const row = Object.assign({}, source, {
        familyId: payload.familyId,
        createdBy: openid,
        createdAt: source.createdAt || Date.now(),
        updatedAt: Date.now(),
    });
    delete row._id;
    return ok(await addRow(payload.collection, row));
}

async function update(payload) {
    if (!payload.id) {
        return fail('INVALID_ID');
    }
    let current;
    try {
        const res = await table(payload.collection).doc(payload.id).get();
        current = res.data;
    } catch (err) {
        return fail('NOT_FOUND_OR_FORBIDDEN');
    }
    const owner = payload.collection === 'families' ? current && current._id : current && current.familyId;
    if (!current || owner !== payload.familyId) {
        return fail('NOT_FOUND_OR_FORBIDDEN');
    }
    const patch = sanitizePatch(payload.patch);
    if (Object.keys(patch).length === 0) {
        return fail('INVALID_PAYLOAD');
    }
    patch.updatedAt = Date.now();
    await table(payload.collection).doc(payload.id).update({ data: patch });
    return ok(Object.assign({}, current, patch));
}

async function remove(payload) {
    if (!payload.id) {
        return fail('INVALID_ID');
    }
    let current;
    try {
        const res = await table(payload.collection).doc(payload.id).get();
        current = res.data;
    } catch (err) {
        return fail('NOT_FOUND_OR_FORBIDDEN');
    }
    const owner = payload.collection === 'families' ? current && current._id : current && current.familyId;
    if (!current || owner !== payload.familyId) {
        return fail('NOT_FOUND_OR_FORBIDDEN');
    }
    await table(payload.collection).doc(payload.id).remove();
    return ok({ removed: 1 });
}

async function batchInsert(payload, openid) {
    const rows = Array.isArray(payload.rows) ? payload.rows : [];
    let inserted = 0;
    for (let offset = 0; offset < rows.length; offset += 20) {
        const chunk = rows.slice(offset, offset + 20);
        await Promise.all(chunk.map(function (source) {
            const row = Object.assign({}, source, {
                familyId: payload.familyId,
                createdBy: openid,
                createdAt: source.createdAt || Date.now(),
                updatedAt: Date.now(),
            });
            delete row._id;
            return table(payload.collection).add({ data: row });
        }));
        inserted += chunk.length;
    }
    return ok({ inserted: inserted });
}

exports.main = async function (event) {
    const context = cloud.getWXContext();
    const openid = context.OPENID;
    const action = event && event.action;
    const payload = (event && event.payload) || {};

    if (!openid) {
        return fail('NO_OPENID');
    }

    try {
        if (action === 'whoami') {
            return ok({ openid: openid });
        }
        if (action === 'bootstrap') {
            return await bootstrap(openid, payload);
        }
        if (!await isMemberOf(payload.familyId, openid)) {
            return fail('NO_PERMISSION');
        }
        switch (action) {
            case 'list':
                return await list(payload);
            case 'insert':
                return await insert(payload, openid);
            case 'update':
                return await update(payload);
            case 'remove':
                return await remove(payload);
            case 'batchInsert':
                return await batchInsert(payload, openid);
            default:
                return fail('INVALID_PAYLOAD', '未知的数据操作：' + action);
        }
    } catch (err) {
        return fail('SERVER_EXCEPTION', (err && err.message) || MESSAGES.SERVER_EXCEPTION);
    }
};
