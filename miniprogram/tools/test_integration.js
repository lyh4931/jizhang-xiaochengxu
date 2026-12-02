'use strict';

/**
 * 钱途何在 · 业务链路集成测试（不依赖微信运行时）
 *
 * 用内存版 wx.storage 驱动本地后端，实跑：
 *   启动播种 -> 两级分类记账 -> 重命名级联 -> 系统分类同权与迁移信息
 *   -> CSV 7 列导出/导入（兼容旧 6 列）-> 旧分类迁移口径 -> 一级/二级汇总
 *   -> 删除已有记录的系统分类并迁移账目 -> 删除含子标签的一级标签并迁移分组
 *   -> 恢复默认分类时自动迁移自定义账目。
 * 用法：node tools/test_integration.js
 */

const assert = require('assert');

const store = {};
global.wx = {
    env: { USER_DATA_PATH: '' },
    getStorageSync(key) { return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : ''; },
    setStorageSync(key, value) { store[key] = value; },
    removeStorageSync(key) { delete store[key]; },
};

const C = require('../constants/index');
const config = require('../config/index');
const backend = require('../services/backend');
const ledger = require('../services/ledger');
const categories = require('../services/categories');
const summary = require('../services/summary');
const validate = require('../utils/validate');

function test(name, fn) {
    return Promise.resolve().then(fn).then(function () {
        console.log('  ok - ' + name);
    });
}

function findNode(name, type) {
    return categories.ofType(type).filter(function (row) { return row.name === name; })[0];
}

async function main() {
    backend.setMode('local');
    ledger.reset();

    await test('首次启动不生成家庭码，只有点「创建家庭」才生成', async function () {
        Object.keys(store).forEach(function (key) { delete store[key]; });
        ledger.reset();
        const familiesKey = config.STORAGE_PREFIX + 'families';
        const boot = await ledger.bootstrap();
        assert.ok(boot.error, '无账本时启动应停在未加入状态');
        assert.strictEqual(boot.error.code, 'NO_FAMILY');
        assert.strictEqual((wx.getStorageSync(familiesKey) || []).length, 0,
            '启动不得生成任何家庭或家庭码');

        // 再次刷新也不得重建空账本
        const again = await ledger.refresh();
        assert.ok(again.error);
        assert.strictEqual(again.error.code, 'NO_FAMILY');

        // 加入申请待审期间同样不创建临时空账本
        const originalCall = backend.call;
        backend.call = function (action, payload) {
            if (action === 'myJoinRequests') {
                return Promise.resolve({
                    data: [{ _id: 'pending_1', familyId: '123456', status: 'pending' }],
                    error: null,
                });
            }
            return originalCall(action, payload);
        };
        try {
            wx.setStorageSync(config.STORAGE_PREFIX + 'pendingJoinApply', {
                code: '123456', name: '我', requestId: 'pending_1',
                switchMode: '', createdAt: Date.now(),
            });
            ledger.reset();
            const waiting = await ledger.bootstrap();
            assert.ok(waiting.error, '待审申请期间不应有账本');
            assert.strictEqual(waiting.error.code, 'NO_FAMILY');
            assert.strictEqual((wx.getStorageSync(familiesKey) || []).length, 0);
        } finally {
            backend.call = originalCall;
            wx.removeStorageSync(config.STORAGE_PREFIX + 'pendingJoinApply');
        }

        // 唯一会生成家庭码的入口：用户显式点「创建家庭」
        const created = await ledger.createNewFamily();
        assert.ok(!created.error, created.error && created.error.message);
        const families = wx.getStorageSync(familiesKey) || [];
        assert.strictEqual(families.length, 1, '只有显式创建才生成 1 个家庭');
        assert.ok(/^\d{6}$/.test(families[0].inviteCode), '家庭码应为 6 位数字');
        const code = families[0].inviteCode;

        // 已有账本：重启只恢复，不生成第二个家庭码
        ledger.reset();
        const restored = await ledger.bootstrap();
        assert.ok(!restored.error, restored.error && restored.error.message);
        assert.strictEqual((wx.getStorageSync(familiesKey) || []).length, 1);
        assert.strictEqual(ledger.getFamily().inviteCode, code, '重启必须恢复同一个家庭码');
    });

    await test('创建家庭后自动播种两级分类树', async function () {
        const result = await ledger.bootstrap();
        assert.ok(!result.error, result.error && result.error.message);
        const tree = ledger.getCategoryTree(C.TYPES.EXPENSE);
        assert.strictEqual(tree.length, 8);
        assert.ok(tree[0].children.length > 0);
        assert.ok(ledger.getContext().categoryNames.expense.indexOf('三餐') >= 0);
    });

    const memberId = ledger.getMembers()[0]._id;

    await test('用二级标签记账并经动态分类校验', async function () {
        const result = await ledger.saveRecord({
            date: '2026-11-14',
            type: C.TYPES.EXPENSE,
            amount: '20',
            category: '三餐',
            memberId: memberId,
            note: '公司楼下',
        });
        assert.ok(!result.error, result.error && result.error.message);
        assert.strictEqual(ledger.getRecords().length, 1);
        assert.strictEqual(ledger.getRecentCategories()[0], '三餐');
    });

    await test('重命名二级标签级联更新账目分类与去重指纹', async function () {
        const node = findNode('三餐', C.TYPES.EXPENSE);
        const before = ledger.getRecords()[0];
        const result = await ledger.renameCategory(node.key, '午饭');
        assert.ok(!result.error, result.error && result.error.message);
        const after = ledger.getRecords()[0];
        assert.strictEqual(after.category, '午饭');
        assert.notStrictEqual(after.signature, before.signature);
        assert.strictEqual(ledger.getCategoryPathText('午饭', C.TYPES.EXPENSE), '餐饮 › 午饭');
    });

    await test('系统分类与自建分类同权：未使用的系统分类可直接删除', async function () {
        const unused = findNode('饮品', C.TYPES.EXPENSE);
        assert.ok(unused);
        assert.ok(unused.key.indexOf(':c:') === -1, '饮品应为系统默认分类');
        const removed = await ledger.removeCategory(unused.key);
        assert.ok(!removed.error, removed.error && removed.error.message);
        assert.ok(!findNode('饮品', C.TYPES.EXPENSE));
    });

    await test('已有记录的分类删除前返回迁移信息，目标不含当前分类', async function () {
        const used = findNode('午饭', C.TYPES.EXPENSE);
        const info = ledger.getCategoryRemovalInfo(used.key);
        assert.strictEqual(info.recordCount, 1);
        assert.ok(info.targets.length > 0);
        assert.ok(info.targets.every(function (item) { return item.key !== used.key; }));
        assert.ok(info.targets.every(function (item) { return item.name !== '午饭'; }));
        const blocked = await ledger.removeCategory(used.key);
        assert.ok(blocked.error);
        assert.strictEqual(blocked.error.code, 'CATEGORY_NEEDS_TRANSFER');
        assert.strictEqual(ledger.getRecords()[0].category, '午饭', '未选目标时不得改动账目');
    });

    await test('自定义一级 / 二级标签可用于记账', async function () {
        // 「宠物」已是「日常」下的默认二级标签，这里用新名称验证跨层级唯一性
        const primary = await ledger.addPrimaryCategory(C.TYPES.EXPENSE, '养宠');
        assert.ok(!primary.error, primary.error && primary.error.message);
        const secondary = await ledger.addSecondaryCategory(C.TYPES.EXPENSE, primary.data.key, '猫粮');
        assert.ok(!secondary.error, secondary.error && secondary.error.message);
        const duplicate = await ledger.addPrimaryCategory(C.TYPES.EXPENSE, '养宠');
        assert.ok(duplicate.error);
        assert.strictEqual(duplicate.error.code, 'DUPLICATE_CATEGORY');
        const saved = await ledger.saveRecord({
            date: '2026-11-15',
            type: C.TYPES.EXPENSE,
            amount: '68.50',
            category: '猫粮',
            memberId: memberId,
            note: '主粮',
        });
        assert.ok(!saved.error, saved.error && saved.error.message);
    });

    await test('CSV 导出 7 列含一级/二级分类，新旧表头均可导入', async function () {
        const exported = ledger.exportCSV();
        assert.ok(exported.csvText.indexOf('日期,类型,金额,一级分类,二级分类,成员,备注') === 0);
        assert.ok(exported.csvText.indexOf('餐饮,午饭,我') > -1, '二级标签账目应同时导出一级与二级');
        assert.ok(exported.csvText.indexOf('养宠,猫粮,我') > -1);

        // 导出的文件再导回时应全部判为重复：两列还原后的去重指纹与账本一致
        const roundTrip = ledger.previewCSV(exported.csvText);
        assert.ok(!roundTrip.error, roundTrip.error && roundTrip.error.message);
        assert.strictEqual(roundTrip.data.total, 2);
        assert.strictEqual(roundTrip.data.duplicated, 2);
        assert.strictEqual(roundTrip.data.added, 0);

        // 历史 6 列文件仍可导入
        const legacyText = [
            '日期,类型,金额,分类,成员,备注',
            '2026-11-16,支出,12.30,猫粮,我,旧格式',
        ].join('\r\n');
        const legacyPreview = ledger.previewCSV(legacyText);
        assert.ok(!legacyPreview.error, legacyPreview.error && legacyPreview.error.message);
        assert.strictEqual(legacyPreview.data.added, 1);

        const csvText = [
            '日期,类型,金额,一级分类,二级分类,成员,备注',
            '2026-11-16,支出,12.30,养宠,猫粮,我,新的一条',
            '2026-11-16,支出,12.30,养宠,猫粮,我,新的一条',
        ].join('\r\n');
        const preview = ledger.previewCSV(csvText);
        assert.ok(!preview.error, preview.error && preview.error.message);
        assert.strictEqual(preview.data.total, 2);
        assert.strictEqual(preview.data.added, 1);
        assert.strictEqual(preview.data.duplicated, 1);
        const imported = await ledger.importFromCSV(csvText);
        assert.ok(!imported.error, imported.error && imported.error.message);
        assert.strictEqual(imported.data.added, 1);
        assert.strictEqual(ledger.getRecords().length, 3);
        const added = ledger.getRecords().filter(function (record) {
            return record.note === '新的一条';
        })[0];
        assert.ok(added);
        assert.strictEqual(added.category, '猫粮');
        assert.strictEqual(added.primaryCategory, '养宠', '两列应写入数据库');
        assert.strictEqual(added.secondaryCategory, '猫粮');
    });

    await test('汇总支持把二级标签归集到一级标签', async function () {
        const nodes = ledger.getCategoryNodes(C.TYPES.EXPENSE);
        const primary = summary.groupByCategoryLevel(ledger.getRecords(), C.TYPES.EXPENSE, C.CATEGORY_LEVEL.PRIMARY, nodes);
        const dining = primary.filter(function (row) { return row.name === '餐饮'; })[0];
        assert.ok(dining);
        assert.strictEqual(dining.amount, 2000);
        const pet = primary.filter(function (row) { return row.name === '养宠'; })[0];
        assert.ok(pet);
        assert.strictEqual(pet.amount, 6850 + 1230);
    });

    await test('恢复默认分类时旧分类账目按别名迁移', async function () {
        assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense['早餐'], '三餐');
        assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense['公交地铁'], '公共交通');
        assert.ok(!findNode('早餐', C.TYPES.EXPENSE), '旧默认分类不应再出现在新树');
    });

    await test('删除已有记录的系统分类：记录转移到目标分类且不丢失', async function () {
        const node = findNode('午饭', C.TYPES.EXPENSE);
        const target = findNode('大餐', C.TYPES.EXPENSE);
        const before = ledger.getRecords().filter(function (record) {
            return record.category === '午饭';
        })[0];
        assert.ok(before);
        const result = await ledger.removeCategory(node.key, target.key);
        assert.ok(!result.error, result.error && result.error.message);
        assert.strictEqual(result.data.transferred, 1);
        assert.ok(!findNode('午饭', C.TYPES.EXPENSE), '原分类应被删除');
        const records = ledger.getRecords();
        assert.strictEqual(records.length, 3, '账目总数不应减少');
        const moved = records.filter(function (record) { return record._id === before._id; })[0];
        assert.ok(moved);
        assert.strictEqual(moved.category, '大餐');
        assert.strictEqual(moved.primaryCategory, '餐饮', '迁移后一级列应指向目标所属分组');
        assert.strictEqual(moved.secondaryCategory, '大餐');
        assert.notStrictEqual(moved.signature, before.signature, '去重指纹应随分类重算');
        assert.strictEqual(moved.amount, before.amount);
        assert.strictEqual(ledger.getCategoryPathText('大餐', C.TYPES.EXPENSE), '餐饮 › 大餐');
        const recent = ledger.getRecentCategories();
        assert.strictEqual(recent.indexOf('午饭'), -1, '常用分类不应指向已删除标签');
        assert.ok(recent.indexOf('大餐') >= 0, '常用分类应同步到迁移目标');
    });

    await test('删除含二级标签的系统一级标签：子标签整体转移到目标分组', async function () {
        const saved = await ledger.saveRecord({
            date: '2026-11-17',
            type: C.TYPES.EXPENSE,
            amount: '30',
            category: '餐饮',
            memberId: memberId,
            note: '聚餐分摊',
        });
        assert.ok(!saved.error, saved.error && saved.error.message);
        const node = findNode('餐饮', C.TYPES.EXPENSE);
        const target = findNode('日常', C.TYPES.EXPENSE);
        const info = ledger.getCategoryRemovalInfo(node.key);
        assert.ok(info.childCount > 0);
        assert.strictEqual(info.recordCount, 1);
        assert.ok(info.targets.every(function (item) {
            return item.key !== node.key && info.childKeys.indexOf(item.key) === -1;
        }), '目标不得包含当前分类及其子标签');
        const result = await ledger.removeCategory(node.key, target.key);
        assert.ok(!result.error, result.error && result.error.message);
        assert.strictEqual(result.data.transferred, 1);
        assert.strictEqual(result.data.reparented, info.childCount);
        assert.ok(!findNode('餐饮', C.TYPES.EXPENSE));
        const breakfast = findNode('大餐', C.TYPES.EXPENSE);
        assert.ok(breakfast, '二级标签应保留');
        assert.strictEqual(breakfast.parentKey, target.key);
        assert.strictEqual(ledger.getParentCategoryName('大餐', C.TYPES.EXPENSE), '日常');
        const direct = ledger.getRecords().filter(function (record) {
            return record.note === '聚餐分摊';
        })[0];
        assert.ok(direct);
        assert.strictEqual(direct.category, '日常');
        assert.strictEqual(direct.primaryCategory, '日常');
        assert.strictEqual(direct.secondaryCategory, '');
        assert.strictEqual(ledger.getRecords().length, 4, '记录不丢失');
        const inherited = ledger.getRecords().filter(function (record) {
            return record.category === '大餐';
        });
        assert.strictEqual(inherited.length, 1, '挂在原二级标签下的账目仍在');
        assert.strictEqual(inherited[0].primaryCategory, '日常', '子标签账目的一级列应随分组迁移');
        assert.strictEqual(inherited[0].secondaryCategory, '大餐');
    });

    await test('历史账本分类 _id 与 key 不一致时仍能改名与删除', async function () {
        // 复现旧版本批量播种留下的脏数据：_id 是随机 id，业务层始终用稳定 key 定位。
        // 未修复时 update/remove 会返回「记录不存在或无权修改」。
        const storageKey = config.STORAGE_PREFIX + 'categories';
        const rows = store[storageKey] || [];
        assert.ok(rows.length > 0);
        rows.forEach(function (row, index) { row._id = 'legacy_row_' + index; });
        store[storageKey] = rows;
        const target = findNode('零食', C.TYPES.EXPENSE);
        assert.ok(target);
        const renamed = await ledger.renameCategory(target.key, '零嘴');
        assert.ok(!renamed.error, renamed.error && renamed.error.message);
        assert.ok(findNode('零嘴', C.TYPES.EXPENSE));
        const stale = findNode('零嘴', C.TYPES.EXPENSE);
        const removed = await ledger.removeCategory(stale.key);
        assert.ok(!removed.error, removed.error && removed.error.message);
        assert.ok(!findNode('零嘴', C.TYPES.EXPENSE));
        // 读取时已就地自愈，后续写入不会再产生同类脏行
        const repaired = (store[storageKey] || []).filter(function (row) {
            return row._id !== row.key;
        });
        assert.strictEqual(repaired.length, 0, '历史分类行 _id 应已被纠正为 key');
    });

    await test('历史账目缺两级分类列时自动补齐并写回本机账本', async function () {
        const storageKey = config.STORAGE_PREFIX + 'records';
        const rows = store[storageKey] || [];
        assert.ok(rows.length > 0);
        rows.forEach(function (row) {
            delete row.primaryCategory;
            delete row.secondaryCategory;
        });
        store[storageKey] = rows;
        // 直接改 storage 是模拟外部数据变更，需绕过缓存窗口强制重同步
        const result = await ledger.forceRefresh();
        assert.ok(!result.error, result.error && result.error.message);
        assert.ok(ledger.getRecords().every(function (row) {
            return !!row.primaryCategory;
        }), '内存账目应补齐一级分类');
        const stale = (store[storageKey] || []).filter(function (row) {
            return !row.primaryCategory && !row.secondaryCategory;
        });
        assert.strictEqual(stale.length, 0, '本机账本里也应写成两个独立字段');
        assert.ok(ledger.exportCSV().csvText.indexOf('一级分类,二级分类') > -1);
    });

    await test('历史默认家庭名读取时自动归一为「我的家」', async function () {
        const storageKey = config.STORAGE_PREFIX + 'families';
        const rows = store[storageKey] || [];
        assert.ok(rows.length > 0);
        rows.forEach(function (row) { row.name = C.APP_NAME + '·我的家'; });
        store[storageKey] = rows;
        const result = await backend.call('list', { collection: 'families' });
        assert.ok(!result.error, result.error && result.error.message);
        assert.ok(result.data.every(function (row) { return row.name === '我的家'; }));
        assert.ok((store[storageKey] || []).every(function (row) {
            return row.name === '我的家';
        }), '本机账本里的历史家庭名应被写回');
    });

    await test('加入申请：本机账本自动完成，云端才需要创建者同意', async function () {
        const code = ledger.getFamily().inviteCode;
        assert.ok(/^\d{6}$/.test(code), '家庭码应为 6 位数字');
        const applied = await ledger.applyJoinFamily(code, '我');
        assert.ok(!applied.error, applied.error && applied.error.message);
        assert.strictEqual(applied.data.status, 'joined', '本机只有一个账号，申请人即创建者');
        assert.strictEqual(ledger.getPendingApplication(), null, '加入完成后应清除申请标记');
        const invalid = await ledger.applyJoinFamily('000000', '我');
        assert.ok(invalid.error);
        assert.strictEqual(invalid.error.code, 'LOCAL_JOIN_UNSUPPORTED');
        const requests = await ledger.listJoinRequests();
        assert.ok(!requests.error, requests.error && requests.error.message);
        assert.deepStrictEqual(requests.data, []);
        const mine = await backend.call('myJoinRequests', {});
        assert.ok(!mine.error);
        assert.deepStrictEqual(mine.data, []);
    });

    await test('成员只能改删自己记录的账目，家庭创建者可管理全部', async function () {
        const famKey = config.STORAGE_PREFIX + 'families';
        const recKey = config.STORAGE_PREFIX + 'records';
        const famRows = store[famKey] || [];
        const originOwner = famRows[0].ownerOpenid;
        const myUid = ledger.getState().openid;

        // 把本机账本的创建者改成别人，模拟「我是普通成员」
        famRows[0].ownerOpenid = 'another_owner_uid';
        store[famKey] = famRows;
        const rows = store[recKey] || [];
        const own = rows[0];
        own.createdBy = myUid;
        rows.push(Object.assign({}, own, {
            _id: 'other_member_record',
            createdBy: 'another_member_uid',
            memberId: 'mem_other',
            memberName: '家人',
            signature: 'other_signature',
            note: '别人的账目',
        }));
        store[recKey] = rows;
        ledger.reset();
        const boot = await ledger.bootstrap();
        assert.ok(!boot.error, boot.error && boot.error.message);
        assert.strictEqual(ledger.isFamilyOwner(), false);

        const records = ledger.getRecords();
        const ownRecord = records.filter(function (row) { return row._id === own._id; })[0];
        const otherRecord = records.filter(function (row) {
            return row._id === 'other_member_record';
        })[0];
        assert.ok(ownRecord && otherRecord);
        assert.strictEqual(ledger.canModifyRecord(ownRecord), true);
        assert.strictEqual(ledger.canModifyRecord(otherRecord), false);

        const blockedSave = await ledger.saveRecord({
            date: '2026-11-18', type: C.TYPES.EXPENSE, amount: '9.90',
            category: '大餐', memberId: ownRecord.memberId, note: '越权修改',
        }, 'other_member_record');
        assert.ok(blockedSave.error);
        assert.strictEqual(blockedSave.error.code, 'NO_RECORD_PERMISSION');
        const blockedDelete = await ledger.deleteRecord('other_member_record');
        assert.ok(blockedDelete.error);
        assert.strictEqual(blockedDelete.error.code, 'NO_RECORD_PERMISSION');
        assert.ok(ledger.getRecords().filter(function (row) {
            return row._id === 'other_member_record';
        })[0], '被拒绝的操作不得改动账目');

        // 恢复创建者身份：可以改删任意账目
        famRows[0].ownerOpenid = originOwner;
        store[famKey] = famRows;
        ledger.reset();
        const ownerBoot = await ledger.bootstrap();
        assert.ok(!ownerBoot.error, ownerBoot.error && ownerBoot.error.message);
        assert.strictEqual(ledger.isFamilyOwner(), true);
        assert.strictEqual(ledger.canModifyRecord(otherRecord), true);
        const removed = await ledger.deleteRecord('other_member_record');
        assert.ok(!removed.error, removed.error && removed.error.message);
        assert.strictEqual(ledger.getRecords().filter(function (row) {
            return row._id === 'other_member_record';
        }).length, 0);
    });

    await test('删除账本后停在未加入状态，可重新新建账本', async function () {
        const left = await ledger.leaveCurrentFamily('empty');
        assert.ok(!left.error, left.error && left.error.message);
        assert.strictEqual(left.data.deleted, true);
        assert.strictEqual(ledger.getState().family, null, '业务层内存态应已清空');
        const idle = await ledger.refresh();
        assert.ok(idle.error, '待加入状态下不应自动重建账本');
        assert.strictEqual(idle.error.code, 'NO_FAMILY');
        const created = await ledger.createNewFamily();
        assert.ok(!created.error, created.error && created.error.message);
        assert.ok(ledger.getState().family, '新建账本后应恢复家庭');
    });

    await test('恢复默认分类：自定义账目自动迁移到新树且不丢失', async function () {
        // 独立场景：清空本机账本后重新播种，不受前面改名 / 删除操作影响
        Object.keys(store).forEach(function (key) { delete store[key]; });
        ledger.reset();
        const boot = await ledger.createNewFamily();
        assert.ok(!boot.error, boot.error && boot.error.message);
        const member = ledger.getMembers()[0]._id;

        // 「早餐」按别名映射为「三餐」；未登记的自定义名归入「其他」
        const legacy = await ledger.addPrimaryCategory(C.TYPES.EXPENSE, '早餐');
        assert.ok(!legacy.error, legacy.error && legacy.error.message);
        const custom = await ledger.addPrimaryCategory(C.TYPES.EXPENSE, '旧分组');
        assert.ok(!custom.error, custom.error && custom.error.message);
        const first = await ledger.saveRecord({
            date: '2026-11-19', type: C.TYPES.EXPENSE, amount: '18',
            category: '早餐', memberId: member, note: '旧账目A',
        });
        assert.ok(!first.error, first.error && first.error.message);
        const second = await ledger.saveRecord({
            date: '2026-11-19', type: C.TYPES.EXPENSE, amount: '25',
            category: '旧分组', memberId: member, note: '旧账目B',
        });
        assert.ok(!second.error, second.error && second.error.message);

        const restored = await ledger.restoreDefaultCategories();
        assert.ok(!restored.error, restored.error && restored.error.message);
        assert.strictEqual(restored.data.migrated, 2);
        const records = ledger.getRecords();
        assert.strictEqual(records.length, 2, '账目不应丢失');
        const byAlias = records.filter(function (row) { return row.note === '旧账目A'; })[0];
        assert.strictEqual(byAlias.category, '三餐');
        assert.strictEqual(byAlias.primaryCategory, '餐饮');
        assert.strictEqual(byAlias.secondaryCategory, '三餐');
        const byFallback = records.filter(function (row) { return row.note === '旧账目B'; })[0];
        assert.strictEqual(byFallback.category, '其他');
        assert.strictEqual(byFallback.primaryCategory, '其他');
        assert.strictEqual(byFallback.secondaryCategory, '');
        assert.strictEqual(ledger.getCategoryTree(C.TYPES.EXPENSE).length, 8, '分类应恢复为新默认树');
        assert.ok(!findNode('旧分组', C.TYPES.EXPENSE));
    });

    await test('导入 YYYY/MM/DD 日期后归一化为 YYYY-MM-DD，且不与横线格式重复', async function () {
        const header = '日期,类型,金额,一级分类,二级分类,成员,备注';
        const line = function (date) {
            return date + ',支出,38.50,餐饮,三餐,我,日期格式';
        };
        const slash = [header, line('2026/11/20')].join('\r\n');
        const preview = ledger.previewCSV(slash);
        assert.ok(!preview.error, preview.error && preview.error.message);
        assert.strictEqual(preview.data.total, 1);
        assert.strictEqual(preview.data.added, 1);

        const imported = await ledger.importFromCSV(slash);
        assert.ok(!imported.error, imported.error && imported.error.message);
        const added = ledger.getRecords().filter(function (row) {
            return row.note === '日期格式';
        })[0];
        assert.ok(added);
        assert.strictEqual(added.date, '2026-11-20', '斜杠日期必须归一化后入库');
        assert.strictEqual(added.date.slice(0, 7), '2026-11', '月份筛选仍应可用');

        const again = ledger.previewCSV([header, line('2026-11-20')].join('\r\n'));
        assert.ok(!again.error, again.error && again.error.message);
        assert.strictEqual(again.data.duplicated, 1, '两种写法应命中同一去重指纹');
        assert.strictEqual(again.data.added, 0);
    });

    await test('已有账本把「瓜瓜」一级与二级统一升级为「孩子」，并保留自定义标签', async function () {
        // 独立账本，避免继承前面用例留下的家庭 / 待加入状态
        Object.keys(store).forEach(function (key) { delete store[key]; });
        const upgradeKey = config.STORAGE_PREFIX + 'categoryUpgradeV3';
        const v2Key = config.STORAGE_PREFIX + 'categoryUpgradeV2';
        ledger.reset();
        backend.setMode('local');
        const boot = await ledger.createNewFamily();
        assert.ok(!boot.error, boot.error && boot.error.message);
        const familyId = ledger.getFamily()._id;
        const member = ledger.getMembers()[0];

        const custom = await categories.addPrimary(C.TYPES.EXPENSE, '宝宝私房');
        assert.ok(!custom.error, custom.error && custom.error.message);

        // 把账本退回上一版：一级「瓜瓜」+ 8 个「瓜瓜*」二级，并删掉新增的「运动」
        const backTo = {
            '孩子': '瓜瓜',
            '孩子日用品': '瓜瓜日用品', '孩子服装': '瓜瓜服装',
            '孩子食物': '瓜瓜食物', '孩子奶粉': '瓜瓜奶粉',
            '孩子玩具': '瓜瓜玩具', '孩子保健品': '瓜瓜保健品',
            '孩子医疗': '瓜瓜医疗', '孩子其它': '瓜瓜其它',
        };
        async function downgrade() {
            const listed = await backend.call('list', { collection: 'categories', familyId: familyId });
            assert.ok(!listed.error);
            for (const row of listed.data) {
                if (!backTo[row.name]) continue;
                const changed = await backend.call('update', {
                    collection: 'categories', id: row.key,
                    patch: { name: backTo[row.name] }, familyId: familyId,
                });
                assert.ok(!changed.error, changed.error && changed.error.message);
            }
            const sport = listed.data.filter(function (row) { return row.name === '运动'; })[0];
            if (sport) {
                const removed = await backend.call('remove', {
                    collection: 'categories', id: sport.key, familyId: familyId,
                });
                assert.ok(!removed.error);
            }
        }
        await downgrade();

        function oldRecord(category, note, secondary) {
            const row = {
                _id: 'upgrade_' + note,
                date: '2026-11-21', type: C.TYPES.EXPENSE, amount: 1200,
                category: category, primaryCategory: '瓜瓜',
                secondaryCategory: secondary === undefined ? category : secondary,
                memberId: member._id, memberName: member.name, note: note,
                signature: '', createdBy: 'old-user', createdAt: 1, updatedAt: 1,
            };
            row.signature = validate.buildSignature(row);
            return row;
        }
        const inserted = await backend.call('batchInsert', {
            collection: 'records', familyId: familyId,
            rows: [
                oldRecord('瓜瓜医疗', '升级A'),
                oldRecord('瓜瓜日用品', '升级B'),
                oldRecord('瓜瓜', '升级C', ''),      // 一级直接记账
                oldRecord('孩子医疗', '升级D'),     // 二级已是新名，但一级字段仍旧名
            ],
        });
        assert.ok(!inserted.error);

        // 清标记 + 重置内存，模拟用户拿旧账本升级到新版本
        wx.removeStorageSync(upgradeKey);
        ledger.reset();
        const upgraded = await ledger.bootstrap();
        assert.ok(!upgraded.error, upgraded.error && upgraded.error.message);

        const names = categories.ofType(C.TYPES.EXPENSE).map(function (row) { return row.name; });
        ['孩子', '孩子日用品', '孩子服装', '孩子食物', '孩子奶粉', '孩子玩具',
            '孩子保健品', '孩子医疗', '孩子其它'].forEach(function (name) {
            assert.ok(names.indexOf(name) >= 0, name + ' 应出现在升级后的账本');
        });
        ['瓜瓜', '瓜瓜日用品', '瓜瓜服装', '瓜瓜食物', '瓜瓜奶粉', '瓜瓜玩具',
            '瓜瓜保健品', '瓜瓜医疗', '瓜瓜其它'].forEach(function (name) {
            assert.strictEqual(names.indexOf(name), -1, '旧名 ' + name + ' 应已迁移');
        });
        assert.ok(names.indexOf('运动') >= 0, '老账本应补出「运动」');
        assert.ok(names.indexOf('宝宝私房') >= 0, '自定义标签不得被升级清掉');
        const tree = ledger.getCategoryTree(C.TYPES.EXPENSE);
        const childNames = tree.filter(function (row) { return row.name === '孩子'; })[0]
            .children.map(function (row) { return row.name; });
        assert.strictEqual(childNames.length, 8, '一级改名后 8 个二级仍挂在它下面');
        const leisureNames = tree.filter(function (row) { return row.name === '休闲'; })[0]
            .children.map(function (row) { return row.name; });
        assert.ok(leisureNames.indexOf('运动') < leisureNames.indexOf('休闲其它'),
            '新增标签应排在兜底项「休闲其它」之前');

        const records = ledger.getRecords();
        function rec(note) {
            return records.filter(function (row) { return row.note === note; })[0];
        }
        const recA = rec('升级A');
        const recB = rec('升级B');
        const recC = rec('升级C');
        const recD = rec('升级D');
        assert.ok(recA && recB && recC && recD);
        assert.strictEqual(recA.category, '孩子医疗');
        assert.strictEqual(recA.primaryCategory, '孩子');
        assert.strictEqual(recA.secondaryCategory, '孩子医疗');
        assert.strictEqual(recA.signature, validate.buildSignature(recA), '改名后去重指纹必须重算');
        assert.strictEqual(recB.category, '孩子日用品');
        assert.strictEqual(recB.primaryCategory, '孩子');
        assert.strictEqual(recC.category, '孩子', '一级直接记账的账目也要改名');
        assert.strictEqual(recC.primaryCategory, '孩子');
        assert.strictEqual(recC.secondaryCategory, '');
        assert.strictEqual(recD.category, '孩子医疗', '已是新名的分类不能被再改写');
        assert.strictEqual(recD.primaryCategory, '孩子', '只改一级字段的场景也要覆盖');
        assert.strictEqual(recD.signature, validate.buildSignature(recD));

        // 再启动一次：不重复写入
        ledger.reset();
        const again = await ledger.bootstrap();
        assert.ok(!again.error, again.error && again.error.message);
        assert.strictEqual(categories.ofType(C.TYPES.EXPENSE).filter(function (row) {
            return row.name === '运动';
        }).length, 1, '升级必须幂等');

        // 已完成上一轮 V2 升级的设备：换了 V3 标记仍会改名，但用户主动删掉的运动不补回
        await downgrade();
        wx.setStorageSync(v2Key, '1');
        wx.removeStorageSync(upgradeKey);
        ledger.reset();
        const third = await ledger.bootstrap();
        assert.ok(!third.error, third.error && third.error.message);
        const finalNames = categories.ofType(C.TYPES.EXPENSE).map(function (row) { return row.name; });
        assert.ok(finalNames.indexOf('孩子') >= 0, '已完成 V2 的设备也必须完成本次改名');
        assert.strictEqual(finalNames.indexOf('瓜瓜医疗'), -1);
        assert.strictEqual(finalNames.indexOf('运动'), -1, '用户主动删除的运动不能被补回');
    });

    await test('托管云账目分页拉全量：超过单页上限的旧账目不再丢失', async function () {
        // 用桩替换云 SDK（Node 环境没有 wx 与 miniprogram_npm），
        // 实跑 hosted-backend.list('records') 的 range 翻页逻辑。
        const total = 6834;
        const cloudRows = [];
        for (let i = 0; i < total; i += 1) {
            cloudRows.push({
                id: i + 1,
                family_code: 'ABC123',
                record_date: '2018-01-01',
                type: 'expense',
                amount: 100,
                category: '三餐',
                primary_category: '餐饮',
                secondary_category: '三餐',
                member_id: 1,
                member_name: '小崔',
                note: '',
                signature: 'sig-' + i,
                created_by: 'u1',
                created_at: '2026-11-29T00:00:00Z',
                updated_at: '2026-11-29T00:00:00Z',
            });
        }
        const ranges = [];
        function makeBuilder() {
            let offset = 0;
            let end = 0;
            const builder = {
                select() { return builder; },
                eq() { return builder; },
                order() { return builder; },
                range(from, to) {
                    offset = from;
                    end = to;
                    ranges.push([from, to]);
                    return builder;
                },
                then(resolve, reject) {
                    return Promise.resolve({
                        data: cloudRows.slice(offset, end + 1),
                        error: null,
                    }).then(resolve, reject);
                },
            };
            return builder;
        }
        const cloudPath = require.resolve('../utils/cloud');
        const hostedPath = require.resolve('../services/hosted-backend');
        require.cache[cloudPath] = {
            id: cloudPath,
            filename: cloudPath,
            loaded: true,
            exports: { cloud: { database: { from: makeBuilder } }, publicConfig: {} },
        };
        delete require.cache[hostedPath];
        const hosted = require('../services/hosted-backend');
        const res = await hosted.call('list', { collection: 'records', familyId: 'ABC123' });
        assert.ok(!res.error, res.error && res.error.message);
        assert.strictEqual(res.data.length, total, '账目必须拉全量，不能被单页上限截断');
        assert.ok(ranges.length >= Math.ceil(total / config.PAGE_SIZE), '必须翻完所有页');
        assert.deepStrictEqual(ranges[0], [0, config.PAGE_SIZE - 1]);
        assert.deepStrictEqual(ranges[1], [config.PAGE_SIZE, config.PAGE_SIZE * 2 - 1],
            '同一批应并发请求多页，而不是串行等待');
        assert.strictEqual(res.data[0]._id, '1');
        assert.strictEqual(res.data[total - 1]._id, String(total));
        delete require.cache[cloudPath];
        delete require.cache[hostedPath];
    });

    await test('切 tab 复用内存快照：缓存窗口内不重复拉全量账目', async function () {
        const originalCall = backend.call;
        let recordListCalls = 0;
        backend.call = function (action, payload) {
            if (action === 'list' && payload && payload.collection === 'records') {
                recordListCalls += 1;
            }
            return originalCall(action, payload);
        };
        try {
            ledger.reset();
            const boot = await ledger.bootstrap();
            assert.ok(!boot.error, boot.error && boot.error.message);
            assert.ok(ledger.isReady());
            const baseline = recordListCalls;
            assert.ok(baseline >= 1, '启动应至少拉一次账目');

            const first = await ledger.refresh();
            const second = await ledger.refresh();
            assert.ok(!first.error && !second.error);
            assert.strictEqual(recordListCalls, baseline,
                '缓存窗口内切换页面不得重拉全量账目');

            await ledger.forceRefresh();
            assert.strictEqual(recordListCalls, baseline + 1, '下拉刷新必须强制同步');

            ledger.invalidateCache();
            await ledger.refresh();
            assert.strictEqual(recordListCalls, baseline + 2, '回前台后缓存过期应重新同步');
        } finally {
            backend.call = originalCall;
        }
    });

    console.log('业务链路集成测试全部通过');
}

main().catch(function (error) {
    console.error('集成测试失败:', error && error.stack ? error.stack : error);
    process.exit(1);
});
