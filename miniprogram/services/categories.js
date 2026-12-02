'use strict';

/**
 * 钱途何在 · 两级分类标签服务
 *
 * 层级模型：
 *   level = 1（一级标签）：parentKey = ''，是账目分类的归集口径；
 *   level = 2（二级标签）：parentKey 指向同收支类型下的一级标签 key。
 *
 * 账目 record.category 只保存「标签名称」（一级或二级均可，与 CSV「分类」列一致），
 * 因此名称在同一收支类型内全局唯一，可无歧义地反查所属一级标签。
 * key 是稳定标识：重命名、删除迁移都不改 key，历史账目无需重写父子关系。
 *
 * 默认树生成的「系统分类」与用户自建标签完全同权：都可重命名、都可删除，
 * 服务层不按 key 前缀做任何只读保护。
 *
 * 数据经 backend.call 走统一契约：云端写 yjz_categories（RLS 按家庭隔离），
 * 本机模式写 wx.storage。两个后端共用同一份字段定义。
 */

const C = require('../constants/index');
const backend = require('./backend');
const { success, failure, isOk } = require('../utils/errors');
const { createId, clampText } = require('../utils/format');

const state = {
    familyId: '',
    rows: [],
    ready: false,
    loadingPromise: null,
};

/** 由默认树构造业务层行；云端与本机共用，保证首次使用体验一致 */
function defaultRows() {
    const rows = [];
    Object.keys(C.DEFAULT_CATEGORY_TREE).forEach(function (type) {
        C.DEFAULT_CATEGORY_TREE[type].forEach(function (primary, index) {
            const parentKey = type + ':' + (index + 1) + ':0';
            rows.push({
                _id: parentKey,
                key: parentKey,
                type: type,
                name: primary.name,
                level: C.CATEGORY_LEVEL.PRIMARY,
                parentKey: '',
                color: C.categoryColor(primary.name),
                icon: C.categoryIconByKey(parentKey) || C.categoryIcon(primary.name, type),
                sortOrder: (index + 1) * 100,
            });
            primary.children.forEach(function (name, childIndex) {
                const key = type + ':' + (index + 1) + ':' + (childIndex + 1);
                // 「XX其它」恒排在该一级最后：新增标签直接追加到数组末尾，
                // 既不用改动已有行的稳定 key，也不会显示在兜底项后面
                const isTail = /其它$/.test(name);
                rows.push({
                    _id: key,
                    key: key,
                    type: type,
                    name: name,
                    level: C.CATEGORY_LEVEL.SECONDARY,
                    parentKey: parentKey,
                color: C.categoryColor(name),
                icon: '', // 二级标签不显示图标
                sortOrder: (index + 1) * 100 + (isTail ? 90 : childIndex + 1),
            });
            });
        });
    });
    // 与运行时缓存保持一致：按 sortOrder 返回，离线回退时「XX其它」同样排在最后
    return rows.sort(function (a, b) { return a.sortOrder - b.sortOrder; });
}

/**
 * 已加载完成时以缓存为准（允许为空数组）：用户删到只剩少量标签时，
 * 不能再回退到默认树，否则被删除的系统分类会「自己回来」。
 */
function activeRows() {
    return state.ready ? state.rows.slice() : defaultRows();
}

function normalize(row) {
    return {
        _id: String(row.key || row._id),
        key: String(row.key || row._id),
        type: row.type,
        name: String(row.name || ''),
        level: Number(row.level) === 2 ? C.CATEGORY_LEVEL.SECONDARY : C.CATEGORY_LEVEL.PRIMARY,
        parentKey: String(row.parentKey || ''),
        color: row.color || C.categoryColor(row.name),
        // 云端分类表不存 icon：只有一级按稳定 key / 名称即时解析（改名不丢图标），
        // 二级标签一律不显示图标
        icon: Number(row.level) === C.CATEGORY_LEVEL.SECONDARY ? ''
            : (row.icon || C.categoryIconByKey(String(row.key || row._id))
                || C.categoryIcon(row.name, row.type)),
        sortOrder: Number(row.sortOrder) || 0,
    };
}

async function pull(familyId) {
    const listed = await backend.call('list', { collection: 'categories', familyId: familyId });
    if (!isOk(listed)) {
        return listed;
    }
    const rows = (listed.data || []).map(normalize);
    if (rows.length > 0) {
        state.rows = rows.sort(function (a, b) { return a.sortOrder - b.sortOrder; });
        state.familyId = familyId;
        state.ready = true;
        return success(state.rows.slice());
    }
    // 首次使用：一次批量写入完整默认树；并发播种时唯一约束冲突不属于故障，重新读取即可
    const seeded = await backend.call('batchInsert', {
        collection: 'categories',
        rows: defaultRows().map(function (row) {
            return {
                _id: row.key,
                key: row.key,
                type: row.type,
                name: row.name,
                level: row.level,
                parentKey: row.parentKey,
                color: row.color,
                sortOrder: row.sortOrder,
            };
        }),
        familyId: familyId,
    });
    if (!isOk(seeded)) {
        // 另一台设备可能刚刚播种成功，先尝试读回，避免把并发冲突当作错误
        const retry = await backend.call('list', { collection: 'categories', familyId: familyId });
        if (!isOk(retry) || !(retry.data || []).length) {
            return seeded;
        }
        state.rows = retry.data.map(normalize).sort(function (a, b) { return a.sortOrder - b.sortOrder; });
        state.familyId = familyId;
        state.ready = true;
        return success(state.rows.slice());
    }
    const again = await backend.call('list', { collection: 'categories', familyId: familyId });
    if (!isOk(again)) {
        return again;
    }
    state.rows = (again.data || []).map(normalize).sort(function (a, b) { return a.sortOrder - b.sortOrder; });
    state.familyId = familyId;
    state.ready = true;
    return success(state.rows.slice());
}

/** 加载（同一账本每次会话只拉一次）；切换账本 / 运行模式时由 reset() 清空 */
function refresh(familyId) {
    if (!familyId) {
        return Promise.resolve(failure('NO_FAMILY'));
    }
    // 切换家庭（例如凭家庭码加入另一本账）时先丢弃旧账本缓存，避免串用分类
    if (state.familyId && state.familyId !== familyId) {
        state.rows = [];
        state.ready = false;
    }
    if (state.ready && state.familyId === familyId) {
        return Promise.resolve(success(state.rows.slice()));
    }
    if (state.loadingPromise) {
        return state.loadingPromise;
    }
    state.loadingPromise = pull(familyId).then(function (result) {
        state.loadingPromise = null;
        return result;
    }).catch(function (error) {
        state.loadingPromise = null;
        return failure('CLIENT_EXCEPTION', error && error.message ? error.message : String(error));
    });
    return state.loadingPromise;
}

function reset() {
    state.familyId = '';
    state.rows = [];
    state.ready = false;
    state.loadingPromise = null;
}

function getAll() {
    return activeRows();
}

function ofType(type) {
    const wanted = type || C.TYPES.EXPENSE;
    return activeRows().filter(function (row) { return row.type === wanted; });
}

function getPrimaries(type) {
    return ofType(type).filter(function (row) { return row.level === C.CATEGORY_LEVEL.PRIMARY; });
}

function getChildren(parentKey, type) {
    return ofType(type).filter(function (row) {
        return row.level === C.CATEGORY_LEVEL.SECONDARY && row.parentKey === parentKey;
    });
}

/** 页面直接渲染的两级树；只有一级标签带图标，二级标签 icon 恒为空 */
function getTree(type) {
    return getPrimaries(type).map(function (primary) {
        const icon = primary.icon || C.categoryIconByKey(primary.key)
            || C.categoryIcon(primary.name, type);
        return {
            key: primary.key,
            name: primary.name,
            color: primary.color,
            icon: icon,
            level: C.CATEGORY_LEVEL.PRIMARY,
            sortOrder: primary.sortOrder,
            children: getChildren(primary.key, type).map(function (child) {
                return Object.assign({}, child, { icon: '' });
            }),
        };
    });
}

/** 标签名 -> 图标路径：只有一级标签有图标；二级标签一律返回空串 */
function iconFor(name, type) {
    const node = findByName(name, type);
    if (node && node.level === C.CATEGORY_LEVEL.SECONDARY) {
        return '';
    }
    if (!node) {
        // 未知名称只可能来自历史一级标签，按名称兜底；自定义一级仍回退文字首字
        return C.categoryIcon(name, type);
    }
    return node.icon || C.categoryIconByKey(node.key)
        || C.categoryIcon(node.name, node.type);
}

/** 校验账目「分类」列时的合法名称集合（一级与二级都可直接作为分类） */
function getNames(type) {
    return ofType(type).map(function (row) { return row.name; });
}

function getNamesByType() {
    return {
        income: getNames(C.TYPES.INCOME),
        expense: getNames(C.TYPES.EXPENSE),
    };
}

function getColorMap() {
    const map = {};
    activeRows().forEach(function (row) { map[row.name] = row.color; });
    return map;
}

/**
 * 删除前检查：返回直接挂在该标签名下的账目笔数、下级标签数量，
 * 以及可承接的迁移目标。
 *
 * 目标集合排除：
 *   1) 被删分类自身（用户要求目标不包含当前分类）；
 *   2) 删除一级标签时它的全部二级标签（这些标签会被整体迁走，
 *      若同时作为记录目标会造成归属自指，语义不清）。
 * 只有「同收支类型」的标签可选，避免支出记录被迁到收入分类下。
 */
function getRemovalInfo(key, records) {
    const node = findByKey(key);
    if (!node) {
        return null;
    }
    const children = getChildren(key, node.type);
    const affected = (records || []).filter(function (record) {
        return record.type === node.type && record.category === node.name;
    });
    const excluded = {};
    excluded[key] = true;
    children.forEach(function (child) { excluded[child.key] = true; });
    const targets = ofType(node.type).filter(function (row) {
        return !excluded[row.key];
    }).map(function (row) {
        return {
            key: row.key,
            name: row.name,
            level: row.level,
            color: row.color,
            label: row.level === C.CATEGORY_LEVEL.PRIMARY
                ? row.name : getPathText(row.name, row.type),
        };
    });
    return {
        key: node.key,
        name: node.name,
        type: node.type,
        level: node.level,
        recordCount: affected.length,
        childCount: children.length,
        children: children,
        childKeys: children.map(function (child) { return child.key; }),
        targets: targets,
        needsTransfer: affected.length > 0 || children.length > 0,
    };
}

function findByName(name, type) {
    const rows = ofType(type);
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].name === name) {
            return rows[i];
        }
    }
    return null;
}

function findByKey(key) {
    const rows = activeRows();
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].key === key) {
            return rows[i];
        }
    }
    return null;
}

/** 该名称归属的一级标签名；本身就是一级时返回自身，未知分类返回空串 */
function getParentName(name, type) {
    const node = findByName(name, type);
    if (!node) {
        return '';
    }
    if (node.level === C.CATEGORY_LEVEL.PRIMARY) {
        return node.name;
    }
    const parent = findByKey(node.parentKey);
    return parent ? parent.name : '';
}

/** 列表展示用的层级文案：餐饮 › 午餐 */
function getPathText(name, type) {
    const parent = getParentName(name, type);
    if (!parent || parent === name) {
        return name;
    }
    return parent + ' › ' + name;
}

function cleanName(value) {
    const text = clampText(value, C.CATEGORY_NAME_MAX_LENGTH);
    if (!text) {
        return { error: failure('INVALID_PAYLOAD', '分类名称不能为空') };
    }
    if (/[\u0000-\u001f|\/,]/.test(text)) {
        return { error: failure('INVALID_PAYLOAD', '分类名称不能包含逗号、竖线、斜杠或换行') };
    }
    return { name: text };
}

function assertUnique(type, name, exceptKey) {
    const rows = ofType(type);
    for (let i = 0; i < rows.length; i += 1) {
        if (rows[i].name === name && rows[i].key !== exceptKey) {
            return failure('DUPLICATE_CATEGORY', '该收支类型下已存在同名分类「' + name + '」');
        }
    }
    return null;
}

async function writeRow(row) {
    const result = await backend.call('insert', {
        collection: 'categories',
        row: row,
        familyId: state.familyId,
    });
    if (!isOk(result)) {
        return result;
    }
    state.rows = state.rows.concat([normalize(result.data)]).sort(function (a, b) { return a.sortOrder - b.sortOrder; });
    return success(normalize(result.data));
}

async function patchRow(key, patch) {
    const result = await backend.call('update', {
        collection: 'categories',
        id: key,
        patch: patch,
        familyId: state.familyId,
    });
    if (!isOk(result)) {
        return result;
    }
    const next = normalize(result.data);
    state.rows = state.rows.map(function (row) { return row.key === key ? next : row; });
    return success(next);
}

function nextSortOrder(type) {
    return ofType(type).reduce(function (max, row) { return Math.max(max, row.sortOrder); }, 0) + 1;
}

function ensureReady() {
    if (!state.ready || !state.familyId) {
        return failure('NO_FAMILY', '分类标签尚未加载完成，请返回重试');
    }
    return null;
}

/** 新增一级标签 */
async function addPrimary(type, name) {
    const blocked = ensureReady();
    if (blocked) return blocked;
    const checked = cleanName(name);
    if (checked.error) return checked.error;
    const duplicate = assertUnique(type, checked.name, '');
    if (duplicate) return duplicate;
    const key = String(type) + ':c:' + createId('p');
    return writeRow({
        _id: key,
        key: key,
        type: type,
        name: checked.name,
        level: C.CATEGORY_LEVEL.PRIMARY,
        parentKey: '',
        color: C.categoryColor(checked.name),
        sortOrder: nextSortOrder(type),
    });
}

/** 新增二级标签，并指定归属的一级标签 */
async function addSecondary(type, parentKey, name) {
    const blocked = ensureReady();
    if (blocked) return blocked;
    const checked = cleanName(name);
    if (checked.error) return checked.error;
    const parent = findByKey(parentKey);
    if (!parent || parent.level !== C.CATEGORY_LEVEL.PRIMARY || parent.type !== type) {
        return failure('INVALID_PAYLOAD', '请选择该一级标签作为归属');
    }
    const duplicate = assertUnique(type, checked.name, '');
    if (duplicate) return duplicate;
    const key = String(type) + ':c:' + createId('s');
    return writeRow({
        _id: key,
        key: key,
        type: type,
        name: checked.name,
        level: C.CATEGORY_LEVEL.SECONDARY,
        parentKey: parent.key,
        color: C.categoryColor(checked.name),
        sortOrder: nextSortOrder(type),
    });
}

/** 重命名：key 不变，账目 category 与 signature 的级联更新由 ledger.renameCategory 完成 */
async function rename(key, name) {
    const blocked = ensureReady();
    if (blocked) return blocked;
    const node = findByKey(key);
    if (!node) return failure('INVALID_ID', '分类标签不存在');
    const checked = cleanName(name);
    if (checked.error) return checked.error;
    const duplicate = assertUnique(node.type, checked.name, key);
    if (duplicate) return duplicate;
    return patchRow(key, { name: checked.name });
}

/**
 * 删除标签。系统分类与自定义分类走同一条路径，不按 key 前缀做只读保护。
 *
 * 账目迁移由 ledger.removeCategory 在调用本方法之前完成：直接账目的 category
 * 与 signature 已改写到目标标签；options.transferred=true 时跳过占用检查
 * （此时传入的 records 仍是迁移前的旧快照）。
 *
 * 本方法负责把一级标签下的二级标签整体挂到目标一级标签下，避免产生孤儿标签；
 * 二级标签名称不变，挂在它们名下的账目因此不受影响、不会丢失。
 */
async function remove(key, records, options) {
    const blocked = ensureReady();
    if (blocked) return blocked;
    const node = findByKey(key);
    if (!node) return failure('INVALID_ID', '分类标签不存在');
    const opts = options || {};
    const info = getRemovalInfo(key, records || []);
    if (!opts.transferred) {
        if (info.childCount > 0) {
            return failure('CATEGORY_HAS_CHILDREN',
                '该一级标签下还有 ' + info.childCount + ' 个二级标签，请选择转移目标后再删除');
        }
        if (info.recordCount > 0) {
            return failure('CATEGORY_NEEDS_TRANSFER',
                '该分类下已有 ' + info.recordCount + ' 笔记录，请选择要转移到的分类');
        }
    }
    // 账本至少保留一个一级标签：既保证记一笔始终有可选分类，
    // 也避免分类表被清空后触发「首次使用」的默认树重新播种。
    if (node.level === C.CATEGORY_LEVEL.PRIMARY
        && getPrimaries(node.type).length <= 1) {
        return failure('CATEGORY_LAST_PRIMARY');
    }
    if (info.childCount > 0) {
        const target = findByKey(opts.targetKey);
        if (!target) {
            return failure('CATEGORY_NO_TARGET');
        }
        const newParent = target.level === C.CATEGORY_LEVEL.PRIMARY
            ? target : findByKey(target.parentKey);
        if (!newParent || newParent.level !== C.CATEGORY_LEVEL.PRIMARY
            || newParent.type !== node.type) {
            return failure('INVALID_PAYLOAD', '转移目标无法承接二级标签');
        }
        for (let i = 0; i < info.children.length; i += 1) {
            const child = info.children[i];
            if (child.parentKey === newParent.key) {
                continue;
            }
            const moved = await patchRow(child.key, { parentKey: newParent.key });
            if (!isOk(moved)) {
                return moved;
            }
        }
    }
    const result = await backend.call('remove', {
        collection: 'categories',
        id: key,
        familyId: state.familyId,
    });
    if (!isOk(result)) {
        return result;
    }
    state.rows = state.rows.filter(function (row) { return row.key !== key; });
    return success({ removed: 1, reparented: info.childCount });
}

/** 恢复默认分类树：先清空当前家庭的标签，再写回默认树 */
async function restoreDefaults() {
    const blocked = ensureReady();
    if (blocked) return blocked;
    const existing = state.rows.slice();
    for (let i = 0; i < existing.length; i += 1) {
        const result = await backend.call('remove', {
            collection: 'categories',
            id: existing[i].key,
            familyId: state.familyId,
        });
        if (!isOk(result)) return result;
    }
    state.rows = [];
    state.ready = false;
    const familyId = state.familyId;
    state.familyId = '';
    return refresh(familyId);
}

module.exports = {
    defaultRows,
    refresh,
    reset,
    getAll,
    ofType,
    getPrimaries,
    getChildren,
    getTree,
    iconFor,
    getNames,
    getNamesByType,
    getColorMap,
    findByName,
    findByKey,
    getRemovalInfo,
    getParentName,
    getPathText,
    addPrimary,
    addSecondary,
    rename,
    remove,
    restoreDefaults,
};
