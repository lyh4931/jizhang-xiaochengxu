'use strict';

/**
 * 钱途何在 · 核心逻辑回归测试（不依赖微信运行时）
 * 用法：node tools/test_core.js
 */

const assert = require('assert');
const C = require('../constants/index');
const fmt = require('../utils/format');
const csv = require('../utils/csv');
const validate = require('../utils/validate');
const summary = require('../services/summary');
const categories = require('../services/categories');
const amount = require('../utils/amount');
const calendar = require('../utils/calendar');
const errors = require('../utils/errors');

function test(name, fn) {
    fn();
    console.log('  ok - ' + name);
}

const members = [
    { _id: 'm1', name: '我', color: '#F0845A' },
    { _id: 'm2', name: '爸爸', color: '#4C8BF5' },
];
const context = { familyId: 'f1', openid: 'u1', members: members, now: 1700000000000 };

const record = {
    date: '2026-11-13',
    type: 'expense',
    amount: 3850,
    category: '餐饮',
    primaryCategory: '餐饮',
    secondaryCategory: '',
    memberId: 'm1',
    memberName: '我',
    note: '晚餐, 买菜\n含"引号"',
    signature: '',
    createdBy: 'u1',
    createdAt: 1,
    updatedAt: 1,
};
record.signature = validate.buildSignature(record);

test('CSV 表头与产品名固定', function () {
    assert.strictEqual(C.APP_NAME, '钱途何在');
    assert.strictEqual(C.CSV_HEADERS.join(','), '日期,类型,金额,一级分类,二级分类,成员,备注');
    assert.strictEqual(C.CSV_LEGACY_HEADERS.join(','), '日期,类型,金额,分类,成员,备注');
    assert.strictEqual(C.CSV_FILE_PREFIX, '钱途何在_账目_');
    assert.strictEqual(C.DEFAULT_FAMILY_NAME, '我的家');
    assert.strictEqual(C.APP_SLOGAN, '记清每一笔，花着不烧心');
    // 内部标识不随展示名变化，避免本地账本与云端表失联
    assert.strictEqual(C.APP_SLUG, 'yijiazhang');
    assert.ok(Object.keys(C.SETTINGS_ENTRIES).every(function (key) {
        return C.SETTINGS_ENTRIES[key].pageTitle.indexOf(C.APP_NAME) === 0;
    }), '设置入口页面标题未统一使用产品名');
});

test('家庭名归一：历史默认名去掉产品名前缀，自定义名保留', function () {
    assert.strictEqual(C.normalizeFamilyName(C.APP_NAME + '·我的家'), '我的家');
    assert.strictEqual(C.normalizeFamilyName('旧名称·我的家'), '我的家');
    assert.strictEqual(C.normalizeFamilyName('我的家'), '我的家');
    assert.strictEqual(C.normalizeFamilyName('王家账本'), '王家账本');
    assert.strictEqual(C.normalizeFamilyName(''), '我的家');
});

test('金额以分为单位归一化', function () {
    assert.strictEqual(fmt.yuanToFen('38.5'), 3850);
    assert.strictEqual(fmt.yuanToFen('38.50'), 3850);
    assert.strictEqual(fmt.fenToYuan(3850), '38.50');
    assert.strictEqual(fmt.yuanToFen('0'), null);
    assert.strictEqual(fmt.yuanToFen('-5'), null);
    assert.strictEqual(fmt.yuanToFen('1.234'), null);
});

test('日期校验：YYYY-MM-DD 与 YYYY/MM/DD 统一归一化', function () {
    assert.strictEqual(fmt.isValidDate('2026-11-13'), true);
    assert.strictEqual(fmt.isValidDate('2026/11/13'), true);
    assert.strictEqual(fmt.isValidDate('2026-02-30'), false);
    assert.strictEqual(fmt.isValidDate('2026-11-13/'), false);
    assert.strictEqual(fmt.normalizeDate('2026-11-13'), '2026-11-13');
    assert.strictEqual(fmt.normalizeDate('2026/11/13'), '2026-11-13');
    assert.strictEqual(fmt.normalizeDate('2026/1/5'), '2026-01-05', 'Excel 常输出单位数月日');
    assert.strictEqual(fmt.normalizeDate('2026-10/13'), '', '两个分隔符必须一致');
    assert.strictEqual(fmt.normalizeDate('2026/02/30'), '', '非法日历日期不得放行');
    assert.strictEqual(fmt.monthOf('2026/11/13'), '2026-11');
    assert.ok(fmt.dateLabel('2026/11/13').indexOf('11月13日') === 0);
    assert.deepStrictEqual(fmt.monthBounds('2026-11'), { from: '2026-11-01', to: '2026-11-30' });
});

test('CSV 往返：备注中的逗号、双引号、换行', function () {
    const text = csv.buildCSV([record]);
    assert.ok(text.indexOf('"晚餐, 买菜') > -1);
    const parsed = csv.parseCSV(C.CSV_BOM + text);
    assert.strictEqual(csv.checkHeaders(parsed.headers), null);
    assert.strictEqual(parsed.rows.length, 1);
    assert.strictEqual(parsed.rows[0].cells[3], '餐饮');
    assert.strictEqual(parsed.rows[0].cells[4], '');
    assert.strictEqual(parsed.rows[0].cells[6], record.note);
});

test('导出的分类两列直接来自账目字段，历史行按分类树兜底', function () {
    const secondary = Object.assign({}, record, {
        category: '午餐', primaryCategory: '餐饮', secondaryCategory: '午餐',
    });
    const parsed = csv.parseCSV(csv.buildCSV([secondary]));
    assert.deepStrictEqual(parsed.rows[0].cells.slice(3, 5), ['餐饮', '午餐']);

    const legacy = Object.assign({}, record, {
        category: '午餐', primaryCategory: '', secondaryCategory: '',
    });
    const guessed = csv.parseCSV(csv.buildCSV([legacy], {
        parentOf: function () { return '餐饮'; },
    }));
    assert.deepStrictEqual(guessed.rows[0].cells.slice(3, 5), ['餐饮', '午餐']);
    assert.strictEqual(csv.categoryLevels(legacy).primary, '午餐');
});

test('表头严格校验：当前 7 列、旧版 6 列都接受', function () {
    assert.strictEqual(csv.checkHeaders(C.CSV_HEADERS.slice()), null);
    assert.strictEqual(csv.checkHeaders(C.CSV_LEGACY_HEADERS.slice()), null);
    assert.ok(csv.checkHeaders(['日期', '类型', '金额', '分类', '备注', '成员']));
    assert.ok(csv.checkHeaders(['日期', '类型', '金额', '分类', '成员']));
    assert.ok(csv.checkHeaders(['日期', '类型', '金额', '一级分类', '二级分类', '成员']));
    assert.strictEqual(csv.resolveHeaders(C.CSV_HEADERS.slice()).layout, 'level');
    assert.strictEqual(csv.resolveHeaders(C.CSV_LEGACY_HEADERS.slice()).layout, 'legacy');
});

test('7 列 CSV 导入：两列分类还原到账目字段并校验层级', function () {
    const dynamic = {
        familyId: 'f1', openid: 'u1', members: members, now: 1700000000000,
        categoryNames: { income: ['工作收入', '工资'], expense: ['餐饮', '午餐', '交通'] },
        categoryParents: {
            income: { '工作收入': '工作收入', '工资': '工作收入' },
            expense: { '餐饮': '餐饮', '午餐': '餐饮', '交通': '交通' },
        },
    };
    const lines = [
        '日期,类型,金额,一级分类,二级分类,成员,备注',
        '2026-11-13,支出,38.50,餐饮,午餐,我,晚餐买菜',
        '2026-11-14,收入,5000,工作收入,,爸爸,月薪',
        '2026-11-15,支出,10,交通,午餐,我,二级标签不属于该一级分类',
    ].join('\r\n');
    const result = validate.analyzeImport(csv.parseCSV(lines), [], dynamic);
    assert.strictEqual(result.headerError, null);
    assert.strictEqual(result.valid.length, 2);
    assert.strictEqual(result.invalid.length, 1);
    assert.ok(result.invalid[0].reason.indexOf('不属于一级分类') > -1);
    assert.strictEqual(result.valid[0].category, '午餐');
    assert.strictEqual(result.valid[0].primaryCategory, '餐饮');
    assert.strictEqual(result.valid[0].secondaryCategory, '午餐');
    assert.strictEqual(result.valid[1].category, '工作收入');
    assert.strictEqual(result.valid[1].primaryCategory, '工作收入');
    assert.strictEqual(result.valid[1].secondaryCategory, '');

    // 只填二级列时自动补一级；把二级名误填到一级列时自动纠正
    const patched = validate.analyzeImport(csv.parseCSV([
        '日期,类型,金额,一级分类,二级分类,成员,备注',
        '2026-11-16,支出,20,,午餐,我,只填二级',
        '2026-11-17,支出,30,午餐,,我,二级名填在一级列',
    ].join('\r\n')), [], dynamic);
    assert.strictEqual(patched.valid.length, 2);
    assert.strictEqual(patched.valid[0].primaryCategory, '餐饮');
    assert.strictEqual(patched.valid[0].secondaryCategory, '午餐');
    assert.strictEqual(patched.valid[1].primaryCategory, '餐饮');
    assert.strictEqual(patched.valid[1].secondaryCategory, '午餐');
});

test('旧版 6 列 CSV 导入按分类树拆成两列', function () {
    const dynamic = {
        familyId: 'f1', openid: 'u1', members: members, now: 1700000000000,
        categoryNames: { income: ['工资'], expense: ['餐饮', '午餐'] },
        categoryParents: {
            income: { '工资': '工资' },
            expense: { '餐饮': '餐饮', '午餐': '餐饮' },
        },
    };
    const result = validate.analyzeImport(csv.parseCSV([
        '日期,类型,金额,分类,成员,备注',
        '2026-11-18,支出,18,午餐,我,旧格式',
    ].join('\r\n')), [], dynamic);
    assert.strictEqual(result.valid.length, 1);
    assert.strictEqual(result.valid[0].category, '午餐');
    assert.strictEqual(result.valid[0].primaryCategory, '餐饮');
    assert.strictEqual(result.valid[0].secondaryCategory, '午餐');
});

test('导入字段校验 + 文件内/账本内去重', function () {
    const lines = [
        '日期,类型,金额,分类,成员,备注',
        '2026-11-13,支出,38.50,餐饮,我,晚餐买菜',
        '2026-11-13,支出,38.5,餐饮,我,晚餐买菜',
        '2026-11-14,收入,5000,工资,爸爸,月薪',
        '2026-11-15,支出,abc,餐饮,我,金额非法',
        '2026-11-16,支出,10,餐饮,陌生人,成员不存在',
        '2026-13-01,支出,10,餐饮,我,日期非法',
    ].join('\r\n');
    const parsed = csv.parseCSV(lines);
    const result = validate.analyzeImport(parsed, [], context);
    assert.strictEqual(result.total, 6);
    assert.strictEqual(result.valid.length, 2);
    assert.strictEqual(result.duplicates.length, 1);
    assert.strictEqual(result.invalid.length, 3);
    assert.strictEqual(result.valid[0].amount, 3850);

    const existing = [{
        signature: validate.buildSignature({
            date: '2026-11-13', type: 'expense', amount: 3850,
            category: '餐饮', memberName: '我', note: '晚餐买菜',
        }),
    }];
    const second = validate.analyzeImport(parsed, existing, context);
    assert.strictEqual(second.valid.length, 1);
    assert.strictEqual(second.duplicates.length, 2);
});

test('按成员 / 分类 / 时间汇总', function () {
    const rows = [
        Object.assign({}, record, { _id: 'r1', note: '', signature: 'a' }),
        {
            _id: 'r2', date: '2026-11-14', type: 'income', amount: 500000,
            category: '工资', memberId: 'm2', memberName: '爸爸',
            note: '', signature: 'b', createdAt: 2,
        },
    ];
    assert.strictEqual(summary.totals(rows).balance, 496150);
    assert.strictEqual(summary.groupByMember(rows, members).length, 2);
    assert.strictEqual(summary.groupByCategory(rows, 'expense')[0].name, '餐饮');
    assert.strictEqual(summary.groupByCategory(rows, 'income')[0].name, '工资');
    assert.strictEqual(summary.groupByTime(rows, 'month')[0].key, '2026-11');
    assert.strictEqual(summary.filterRecords(rows, { memberId: 'm2' }).length, 1);
});

test('设置入口命名与跳转路径由单点定义', function () {
    const entries = C.SETTINGS_ENTRIES;
    assert.strictEqual(C.SETTINGS_TAB_TEXT, '设置');
    assert.deepStrictEqual(Object.keys(entries).sort(), ['categories', 'data', 'family']);
    assert.strictEqual(entries.family.title, '家庭设置');
    assert.strictEqual(entries.family.path, '/pages/family/family');
    assert.strictEqual(entries.categories.title, '分类管理');
    assert.strictEqual(entries.categories.path, '/pages/categories/categories');
    assert.strictEqual(entries.data.title, '数据传输');
    assert.strictEqual(entries.data.path, '/pages/data/data');
});

test('两级分类树：层级、名称唯一与归属映射', function () {
    ['income', 'expense'].forEach(function (type) {
        const names = C.CATEGORIES[type];
        assert.strictEqual(new Set(names).size, names.length, type + ' 分类名称应唯一');
    });
    const tree = categories.getTree('expense');
    // 支出默认树按约定固定为 8 个一级标签，顺序即展示顺序；收入树保持 7 个一级
    assert.strictEqual(tree.length, 8);
    assert.deepStrictEqual(tree.map(function (row) { return row.name; }),
        ['餐饮', '日常', '交通', '孩子', '医疗', '人情', '休闲', '其他']);
    assert.strictEqual(categories.getTree('income').length, 7);
    assert.deepStrictEqual(tree[0].children.map(function (row) { return row.name; }),
        ['三餐', '大餐', '零食', '饮品']);
    assert.strictEqual(tree[7].children.length, 0, '「其他」允许直接记账，不带二级标签');
    // 孩子下二级统一「孩子」前缀；休闲新增「运动」，兜底项仍排最后
    assert.deepStrictEqual(tree[3].children.map(function (row) { return row.name; }),
        ['孩子日用品', '孩子服装', '孩子食物', '孩子奶粉', '孩子玩具', '孩子保健品', '孩子医疗', '孩子其它']);
    const leisureChildren = tree[6].children.map(function (row) { return row.name; });
    assert.ok(leisureChildren.indexOf('运动') >= 0, '休闲下应新增「运动」');
    assert.strictEqual(leisureChildren[leisureChildren.length - 1], '休闲其它',
        '新增标签不能排在兜底项「休闲其它」之后');
    assert.ok(C.CATEGORIES.expense.indexOf('孩子服装') >= 0);
    assert.ok(C.CATEGORIES.expense.indexOf('孩子保健品') >= 0);
    assert.strictEqual(C.CATEGORIES.expense.filter(function (n) { return n === '游戏'; }).length, 1);
    assert.strictEqual(tree[0].level, C.CATEGORY_LEVEL.PRIMARY);
    assert.ok(tree[0].children.length > 0);
    assert.strictEqual(tree[0].children[0].level, C.CATEGORY_LEVEL.SECONDARY);
    assert.strictEqual(tree[0].children[0].parentKey, tree[0].key);
    assert.strictEqual(categories.getParentName(tree[0].children[0].name, 'expense'), tree[0].name);
    assert.strictEqual(categories.getPathText(tree[0].children[0].name, 'expense'),
        tree[0].name + ' › ' + tree[0].children[0].name);
    assert.strictEqual(categories.getParentName(tree[0].name, 'expense'), tree[0].name);
    assert.ok(categories.getColorMap()['餐饮']);
    assert.strictEqual(C.categoryGlyph('餐饮'), '食');
    assert.strictEqual(C.categoryGlyph('孩子'), '孩');
    assert.strictEqual(C.categoryGlyph('瓜瓜'), '瓜', '历史一级名仍有文字兜底');
    assert.strictEqual(C.categoryGlyph('自定义'), '自');
    // 默认分类与自建标签同权：仍可删除，并给出迁移目标
    const firstChild = categories.getRemovalInfo(tree[0].children[0].key, []);
    assert.ok(firstChild.targets.length > 0, '系统默认分类应可删除并给出迁移目标');
});

test('旧默认分类迁移口径全部指向新默认树中的合法名称', function () {
    const valid = {};
    C.CATEGORIES.expense.forEach(function (name) { valid[name] = true; });
    const aliases = C.LEGACY_CATEGORY_ALIASES.expense;
    Object.keys(aliases).forEach(function (oldName) {
        assert.ok(valid[aliases[oldName]], oldName + ' 的迁移目标必须存在于新默认树');
    });
    assert.strictEqual(aliases['早餐'], '三餐');
    assert.strictEqual(aliases['公交地铁'], '公共交通');
    assert.strictEqual(aliases['停车'], '停车费');
});

test('删除分类的迁移目标排除当前分类与其子标签', function () {
    const dining = categories.getTree('expense').filter(function (row) {
        return row.name === '餐饮';
    })[0];
    const primaryInfo = categories.getRemovalInfo(dining.key, []);
    assert.ok(primaryInfo);
    assert.strictEqual(primaryInfo.level, C.CATEGORY_LEVEL.PRIMARY);
    assert.ok(primaryInfo.childCount > 0);
    assert.strictEqual(primaryInfo.recordCount, 0);
    assert.ok(primaryInfo.needsTransfer, '含二级标签的一级标签也需要选择目标');
    assert.ok(primaryInfo.targets.every(function (item) { return item.key !== dining.key; }));
    assert.ok(primaryInfo.targets.every(function (item) {
        return primaryInfo.childKeys.indexOf(item.key) === -1;
    }));
    const breakfast = dining.children.filter(function (row) { return row.name === '三餐'; })[0];
    const childInfo = categories.getRemovalInfo(breakfast.key, [
        { type: 'expense', category: '三餐' },
    ]);
    assert.strictEqual(childInfo.recordCount, 1);
    assert.ok(childInfo.targets.every(function (item) { return item.key !== breakfast.key; }));
    assert.ok(childInfo.targets.some(function (item) { return item.key === dining.key; }));
    const expenseKeys = categories.ofType('expense').map(function (row) { return row.key; });
    assert.ok(childInfo.targets.every(function (item) {
        return expenseKeys.indexOf(item.key) >= 0;
    }), '目标必须都是同一收支类型下的分类');
});

test('表单校验使用动态分类树并写入两级分类字段', function () {
    const dynamic = {
        familyId: 'f1', openid: 'u1', members: members, now: 1700000000000,
        categoryNames: { income: ['工资'], expense: ['餐饮', '午餐'] },
        categoryParents: {
            income: { '工资': '工资' },
            expense: { '餐饮': '餐饮', '午餐': '餐饮' },
        },
    };
    const ok = validate.normalizeRow({
        '日期': '2026-11-14', '类型': '支出', '金额': '20',
        '分类': '午餐', '成员': '我', '备注': '',
    }, dynamic);
    assert.strictEqual(ok.errors.length, 0);
    assert.strictEqual(ok.record.category, '午餐');
    assert.strictEqual(ok.record.primaryCategory, '餐饮');
    assert.strictEqual(ok.record.secondaryCategory, '午餐');
    const bad = validate.normalizeRow({
        '日期': '2026-11-14', '类型': '支出', '金额': '20',
        '分类': '工资', '成员': '我', '备注': '',
    }, dynamic);
    assert.ok(bad.errors.length > 0);
    assert.strictEqual(C.CSV_HEADERS.length, 7);
    assert.strictEqual(C.CSV_HEADERS.join(','), '日期,类型,金额,一级分类,二级分类,成员,备注');
});

test('数字键盘表达式与金额归一化', function () {
    let expr = '';
    '38.5'.split('').forEach(function (key) { expr = amount.press(expr, key); });
    assert.strictEqual(expr, '38.5');
    assert.strictEqual(amount.press(expr, '9'), '38.59');
    assert.strictEqual(amount.press('38.59', '9'), '38.59');
    assert.strictEqual(amount.evaluate('38.5+12-6').value, '44.50');
    assert.strictEqual(amount.evaluate('0.1+0.2').value, '0.30');
    assert.strictEqual(amount.evaluate('1.').value, '1.00');
    assert.strictEqual(amount.evaluate('12+').value, '12.00');
    assert.strictEqual(amount.evaluate('9-10').ok, false);
    assert.strictEqual(amount.evaluate('').ok, false);
    assert.strictEqual(amount.evaluate('1.234').ok, false);
    assert.strictEqual(fmt.yuanToFen(amount.evaluate('38.5+12-6').value), 4450);
    assert.strictEqual(fmt.shiftDays('2026-11-14', -1), '2026-11-13');
});

test('记录金额展示文本不带正负号（收支靠颜色区分）', function () {
    assert.strictEqual(fmt.formatAmount(3850), '38.50');
    assert.strictEqual(fmt.formatAmount(123456789), '1,234,567.89');
    assert.strictEqual(fmt.fenToYuan(3850), '38.50');
    // 结余允许为负并保留负号；账目金额恒为正，因此记录文本不会出现 + / -
    assert.strictEqual(fmt.formatAmount(-3850), '-38.50');
});

test('连续加减即时试算（金额区实时显示结果，无需点完成）', function () {
    assert.strictEqual(amount.preview('7+8'), '15.00');
    assert.strictEqual(amount.preview('38.5+12-6'), '44.50');
    assert.strictEqual(amount.preview('12+'), '12.00');
    assert.strictEqual(amount.preview('0.1+0.2'), '0.30');
    assert.strictEqual(amount.preview(''), '');
    assert.strictEqual(amount.preview('9-10'), '');
});

test('按一级 / 二级标签汇总口径', function () {
    const nodes = categories.ofType('expense');
    const rows = [
        { type: 'expense', amount: 2000, category: '三餐' },
        { type: 'expense', amount: 1000, category: '大餐' },
        { type: 'expense', amount: 500, category: '餐饮' },
        { type: 'income', amount: 9000, category: '工资' },
    ];
    const primary = summary.groupByCategoryLevel(rows, 'expense', C.CATEGORY_LEVEL.PRIMARY, nodes);
    assert.strictEqual(primary[0].name, '餐饮');
    assert.strictEqual(primary[0].amount, 3500);
    assert.strictEqual(primary.length, 1);
    const secondary = summary.groupByCategoryLevel(rows, 'expense', C.CATEGORY_LEVEL.SECONDARY, nodes);
    assert.strictEqual(secondary.length, 3);
    assert.strictEqual(secondary[0].name, '三餐');
});

test('一级标签下钻：只返回该一级下的二级标签，且不丢直接记在一级的账目', function () {
    const nodes = categories.ofType('expense');
    const rows = [
        { type: 'expense', amount: 2000, category: '三餐' },
        { type: 'expense', amount: 1000, category: '大餐' },
        { type: 'expense', amount: 500, category: '餐饮' },
        { type: 'expense', amount: 700, category: '交通费' },
        { type: 'income', amount: 9000, category: '工资' },
    ];
    const groups = summary.groupBySecondaryUnderPrimary(rows, 'expense', '餐饮', nodes);
    assert.deepStrictEqual(groups.map(function (group) { return group.name; }), ['三餐', '大餐', '餐饮']);
    assert.strictEqual(groups.reduce(function (sum, group) { return sum + group.amount; }, 0), 3500);
    assert.deepStrictEqual(
        summary.groupBySecondaryUnderPrimary(rows, 'expense', '不存在的分类', nodes), []);
});

test('月历：周一开头、闰年与月份天数', function () {
    const nov = calendar.buildMonthCells('2026-11', [], '2026-11-14');
    assert.strictEqual(nov.length, 42);
    assert.strictEqual(nov.filter(function (cell) { return !cell.empty; }).length, 30);
    assert.strictEqual(nov[6].date, '2026-11-01');
    const leap = calendar.buildMonthCells('2024-02', [], '2024-02-29');
    assert.strictEqual(leap.filter(function (cell) { return !cell.empty; }).length, 29);
    assert.strictEqual(leap[3].date, '2024-02-01');
    assert.strictEqual(leap.filter(function (cell) { return cell.selected; }).length, 1);
    const flat = calendar.buildMonthCells('2026-02', [], '2026-02-01');
    assert.strictEqual(flat.filter(function (cell) { return !cell.empty; }).length, 28);
});

test('月历：每日收支聚合与选中态', function () {
    const rows = [
        { date: '2026-11-14', type: 'expense', amount: 3850 },
        { date: '2026-11-14', type: 'income', amount: 12000 },
        { date: '2026-11-15', type: 'expense', amount: 200 },
    ];
    const cells = calendar.buildMonthCells('2026-11', rows, '2026-11-14');
    const day14 = cells.filter(function (cell) { return cell.date === '2026-11-14'; })[0];
    const day15 = cells.filter(function (cell) { return cell.date === '2026-11-15'; })[0];
    assert.strictEqual(day14.expenseText, fmt.formatAmount(3850));
    assert.strictEqual(day14.incomeText, fmt.formatAmount(12000));
    assert.strictEqual(day14.hasRecord, true);
    assert.strictEqual(day14.selected, true);
    assert.strictEqual(day15.incomeText, '');
    assert.strictEqual(day15.selected, false);
    assert.strictEqual(cells.filter(function (cell) { return cell.hasRecord; }).length, 2);
});

test('底部导航五格结构与中央凸起「记一笔」', function () {
    assert.strictEqual(C.TAB_BAR_ITEMS.length, 5);
    assert.strictEqual(C.TAB_BAR_ITEMS.map(function (item) { return item.text; }).join('/'),
        '流水/汇总/记一笔/账单/设置');
    assert.strictEqual(C.TAB_BAR_ITEMS[2].action, true);
    assert.strictEqual(C.TAB_BAR_ITEMS[2].pagePath, 'pages/record/record');
    assert.strictEqual(C.TAB_INDEX.bills, 3);
    assert.strictEqual(C.TAB_INDEX.settings, 4);
});

test('导出范围按账本有记录的月份倒序分批', function () {
    const rows = [
        { date: '2026-09-03' }, { date: '2026-11-15' }, { date: '2026-11-16' },
        { date: '2026-10-01' }, { date: 'bad' },
    ];
    assert.deepStrictEqual(fmt.monthsOfRecords(rows), ['2026-11', '2026-10', '2026-09']);
    assert.deepStrictEqual(fmt.monthsOfRecords(rows, 2), ['2026-11', '2026-10']);
    assert.deepStrictEqual(fmt.monthsOfRecords([]), []);
    assert.deepStrictEqual(fmt.monthBounds('2026-11'), { from: '2026-11-01', to: '2026-11-30' });
});

test('加入审批与账目改删权限的错误码齐备', function () {
    ['NO_RECORD_PERMISSION', 'NO_FAMILY_OWNER', 'ALREADY_IN_FAMILY',
        'JOIN_NOT_APPROVED', 'JOIN_REQUEST_PENDING', 'JOIN_REQUEST_REJECTED',
        'JOIN_REQUEST_NOT_FOUND'].forEach(function (code) {
        assert.ok(errors.DEFAULT_MESSAGES[code], '缺少错误码 ' + code);
        assert.strictEqual(errors.failure(code).error.code, code);
    });
});

test('一级分类图标齐备：孩子为婴儿、按稳定 key 绑定、二级不显示图标', function () {
    const fs = require('fs');
    const path = require('path');
    Object.keys(C.DEFAULT_CATEGORY_TREE).forEach(function (type) {
        C.DEFAULT_CATEGORY_TREE[type].forEach(function (primary, index) {
            const byName = C.categoryIcon(primary.name, type);
            const byKey = C.categoryIconByKey(type + ':' + (index + 1) + ':0');
            assert.ok(byName, '一级分类缺少图标：' + primary.name);
            assert.strictEqual(byName, byKey, '图标须按稳定 key 绑定：' + primary.name);
            const file = path.join(__dirname, '..', byName.replace(/^\//, ''));
            assert.ok(fs.existsSync(file), '图标文件不存在：' + byName);
            assert.strictEqual(fs.readFileSync(file).slice(0, 8).toString('hex'), '89504e470d0a1a0a',
                '图标必须是合法 PNG：' + byName);
        });
    });
    assert.ok(C.categoryIcon('孩子', C.TYPES.EXPENSE).endsWith('/baby.png'),
        '孩子必须使用小婴儿图标');
    assert.strictEqual(C.categoryIcon('瓜瓜', C.TYPES.EXPENSE),
        C.categoryIcon('孩子', C.TYPES.EXPENSE), '历史一级名「瓜瓜」仍兜底到同一婴儿图标');
    assert.strictEqual(C.categoryIconByKey('expense:4:0'),
        C.categoryIcon('孩子', C.TYPES.EXPENSE));
    const tree = categories.getTree(C.TYPES.EXPENSE);
    assert.strictEqual(tree.length, 8);
    assert.strictEqual(tree[0].icon, C.categoryIcon('餐饮', C.TYPES.EXPENSE));
    assert.ok(tree.every(function (primary) {
        return primary.children.every(function (child) { return child.icon === ''; });
    }), '两级树里所有二级标签都不应带图标');
    assert.strictEqual(categories.iconFor('餐饮', C.TYPES.EXPENSE), tree[0].icon,
        '一级标签仍使用自己的图标');
    assert.strictEqual(categories.iconFor('三餐', C.TYPES.EXPENSE), '',
        '二级标签不得继承一级图标');
    assert.strictEqual(C.categoryIcon('三餐', C.TYPES.EXPENSE), '',
        '默认树图标映射里不应出现二级标签');
    assert.strictEqual(categories.iconFor('自定义分类', C.TYPES.EXPENSE), '',
        '自定义一级分类无专属图标，应回退文字首字');
    assert.strictEqual(C.categoryIconByKey('expense:c:abc'), '');
    const secondaryRows = categories.defaultRows().filter(function (row) {
        return row.level === C.CATEGORY_LEVEL.SECONDARY;
    });
    assert.ok(secondaryRows.length > 0);
    assert.ok(secondaryRows.every(function (row) { return row.icon === ''; }),
        '播种的分类行不得给二级标签写图标');
    const loaded = categories.getAll().filter(function (row) {
        return row.level === C.CATEGORY_LEVEL.SECONDARY;
    });
    assert.ok(loaded.every(function (row) { return row.icon === ''; }),
        '读入的二级分类行不得解析出图标');
});

test('CSV 日期两种写法归一化入库，去重指纹一致', function () {
    const header = '日期,类型,金额,一级分类,二级分类,成员,备注';
    const line = function (date) {
        return date + ',支出,38.50,餐饮,三餐,我,日期格式';
    };
    const slash = validate.analyzeImport(
        csv.parseCSV([header, line('2026/10/13')].join('\r\n')), [], context);
    const dash = validate.analyzeImport(
        csv.parseCSV([header, line('2026-10-13')].join('\r\n')), [], context);
    assert.strictEqual(slash.invalid.length, 0, JSON.stringify(slash.invalid));
    assert.strictEqual(dash.invalid.length, 0, JSON.stringify(dash.invalid));
    assert.strictEqual(slash.valid[0].date, '2026-10-13', '入库必须归一化为横线格式');
    assert.strictEqual(slash.valid[0].signature, dash.valid[0].signature,
        '同一笔账用两种日期写法不应产生两条记录');

    const duplicated = validate.analyzeImport(csv.parseCSV(
        [header, line('2026/10/13'), line('2026-10-13')].join('\r\n')), [], context);
    assert.strictEqual(duplicated.valid.length, 1);
    assert.strictEqual(duplicated.duplicates.length, 1);
    const mixed = validate.analyzeImport(csv.parseCSV(
        [header, line('2026/10/13'), line('2026-10/13')].join('\r\n')), [], context);
    assert.strictEqual(mixed.invalid.length, 1, '混用分隔符应判为无效行');
});

test('CSV 编码识别：UTF-8 / BOM / UTF-16LE / GBK(ANSI)', function () {
    const encoding = require('../utils/csv-encoding');
    const text = '日期,类型,金额,一级分类,二级分类,成员,备注\r\n'
        + '2026/10/13,支出,38.50,餐饮,三餐,宏,编码测试\r\n';

    function bytesFrom(list) {
        return new Uint8Array(list).buffer;
    }
    function byteList(buffer) {
        return Array.prototype.slice.call(new Uint8Array(buffer));
    }
    function utf8Bytes(value) {
        return bytesFrom(byteList(Uint8Array.from(Buffer.from(value, 'utf8')).buffer));
    }
    function hexBytes(hex) {
        const list = [];
        for (let i = 0; i < hex.length; i += 2) {
            list.push(parseInt(hex.slice(i, i + 2), 16));
        }
        return bytesFrom(list);
    }
    function utf16leBytes(value) {
        const list = [0xFF, 0xFE];
        for (let i = 0; i < value.length; i += 1) {
            const unit = value.charCodeAt(i);
            list.push(unit & 0xFF, unit >> 8);
        }
        return bytesFrom(list);
    }

    const utf8 = encoding.decodeCsvFile(utf8Bytes(text));
    assert.strictEqual(utf8.encoding, 'utf8');
    assert.strictEqual(utf8.text, text);

    const bom = encoding.decodeCsvFile(bytesFrom(
        [0xEF, 0xBB, 0xBF].concat(byteList(utf8Bytes(text)))));
    assert.strictEqual(bom.encoding, 'utf8-bom');
    assert.strictEqual(bom.text, text);

    const utf16 = encoding.decodeCsvFile(utf16leBytes(text));
    assert.strictEqual(utf16.encoding, 'utf16le');
    assert.strictEqual(utf16.text, text);

    // 上面这段文本在 Excel(Windows 中文) 里另存为 CSV 时的 ANSI(GBK) 字节
    const gbkHex = 'c8d5c6da2cc0e0d0cd2cbdf0b6ee2cd2bbbcb6b7d6c0e02cb6febcb6b7d6c0e02cb3c9d4b12cb1b8d7a20d0a323032362f31302f31332cd6a7b3f62c33382e35302cb2cdd2fb2cc8fdb2cd2cbaea2cb1e0c2ebb2e2cad40d0a';
    const gbk = encoding.decodeCsvFile(hexBytes(gbkHex));
    assert.strictEqual(gbk.encoding, 'gbk');
    assert.strictEqual(gbk.text, text);
    assert.ok(gbk.label.indexOf('GBK') >= 0);

    // 少数工具会先写 UTF-8 BOM、正文却是 ANSI 字节，仍需按 GBK 兜底
    const bomGbk = encoding.decodeCsvFile(bytesFrom(
        [0xEF, 0xBB, 0xBF].concat(byteList(hexBytes(gbkHex)))));
    assert.strictEqual(bomGbk.encoding, 'gbk');
    assert.strictEqual(bomGbk.text, text);

    const parsed = csv.parseCSV(gbk.text);
    assert.strictEqual(parsed.error, null);
    assert.deepStrictEqual(parsed.headers, C.CSV_HEADERS);
    assert.strictEqual(parsed.rows.length, 1);
    assert.strictEqual(parsed.rows[0].cells[0], '2026/10/13');

    assert.strictEqual(encoding.decodeCsvFile(text).text, text, '已是文本时原样返回');
    assert.strictEqual(encoding.decodeCsvFile(bytesFrom([])).text, '');
});

test('三段总览：本月 / 本年 / 全部时间同屏统计互不干扰', function () {
    const rows = [
        { date: '2026-11-13', type: 'expense', amount: 3850, category: '三餐' },
        { date: '2026-11-20', type: 'income', amount: 100000, category: '工资' },
        { date: '2026-03-02', type: 'expense', amount: 2000, category: '打车' },
        { date: '2025-08-01', type: 'income', amount: 50000, category: '奖金' },
    ];
    const periods = summary.periodTotals(rows, '2026-11');
    assert.strictEqual(periods.month.count, 2);
    assert.strictEqual(periods.month.incomeText, '1,000.00');
    assert.strictEqual(periods.month.expenseText, '38.50');
    assert.strictEqual(periods.year.count, 3);
    assert.strictEqual(periods.year.expenseText, '58.50');
    assert.strictEqual(periods.all.count, 4);
    assert.strictEqual(periods.all.incomeText, '1,500.00');
    assert.ok(periods.month.balance > 0 && !periods.month.balanceNegative);
    assert.strictEqual(summary.periodTotals([], '2026-11').all.count, 0);
});

test('年度账单：12 个月齐全、零数据月份补 0、年度合计等于各月之和', function () {
    const rows = [
        { date: '2026-01-05', type: 'income', amount: 120000, category: '工资' },
        { date: '2026-01-08', type: 'expense', amount: 30000, category: '三餐' },
        { date: '2026-12-31', type: 'expense', amount: 5000, category: '打车' },
        { date: '2025-06-01', type: 'income', amount: 999999, category: '奖金' },
    ];
    const year = summary.monthlyBreakdown(rows, '2026');
    assert.strictEqual(year.rows.length, 12);
    assert.strictEqual(year.rows[0].name, '1月');
    assert.strictEqual(year.rows[0].incomeText, '1,200.00');
    assert.strictEqual(year.rows[0].balanceText, '900.00');
    assert.strictEqual(year.rows[1].hasData, false);
    assert.strictEqual(year.rows[1].incomeText, '0.00');
    assert.strictEqual(year.rows[11].expenseText, '50.00');
    assert.strictEqual(year.rows[11].balanceText, '-50.00');
    assert.strictEqual(year.rows[11].balanceNegative, true);
    assert.strictEqual(year.totals.count, 3);
    assert.strictEqual(year.totals.income, 120000);
    assert.strictEqual(year.totals.expense, 35000);

    const years = fmt.yearsOfRecords(rows, '2026', 2);
    assert.strictEqual(years[0], '2026');
    assert.ok(years.indexOf('2025') >= 0, '历史账目年份必须可切换');
    assert.ok(years.indexOf('2024') >= 0, '默认往前补若干年份');
});

test('汇总图表：柱状 / 折线双系列、饼图占比、时间升序与空数据兜底', function () {
    const chart = require('../utils/chart');
    const rows = [
        { key: '2026-02', name: '2026年2月', chartLabel: '2月', color: '#4C8BF5', income: 20000, expense: 5000, amount: 5000 },
        { key: '2026-01', name: '2026年1月', chartLabel: '1月', color: '#F0845A', income: 10000, expense: 4000, amount: 4000 },
    ];
    const options = { dimension: 'time', dimensionLabel: '按月' };
    const bar = chart.buildChartModel(rows, Object.assign({ mode: 'bar' }, options));
    assert.strictEqual(bar.series.length, 2, '成员 / 时间维度应有收入、支出两个系列');
    assert.strictEqual(bar.series[0].color, '#E23D34', '收入应为红色');
    assert.strictEqual(bar.series[1].color, '#2E9E6B', '支出应为绿色');
    assert.deepStrictEqual(bar.labels, ['1月', '2月'], '趋势图按时间升序');
    assert.strictEqual(bar.maxValue, 20000);

    const line = chart.buildChartModel(rows, Object.assign({ mode: 'line' }, options));
    assert.strictEqual(line.mode, 'line');
    assert.deepStrictEqual(line.series[0].values, [10000, 20000]);

    const pie = chart.buildChartModel(rows, {
        mode: 'pie', dimension: 'category', categoryType: 'expense', dimensionLabel: '按分类',
    });
    assert.strictEqual(pie.slices.length, 2);
    assert.strictEqual(pie.slices[0].percent + pie.slices[1].percent, 100);
    assert.strictEqual(pie.totalText, '90.00');
    assert.strictEqual(chart.buildChartModel([], { mode: 'pie', dimension: 'time' }).slices.length, 0);

    const fake = {};
    ['clearRect', 'beginPath', 'moveTo', 'lineTo', 'stroke', 'fill', 'fillRect',
        'arc', 'closePath', 'fillText'].forEach(function (name) {
        fake[name] = function () {};
    });
    assert.strictEqual(chart.render(fake, bar, 320, 200), true);
    assert.strictEqual(chart.render(fake, line, 320, 200), true);
    assert.strictEqual(chart.render(fake, pie, 320, 200), true);
    assert.strictEqual(chart.render(null, bar, 320, 200), false, '拿不到画布上下文时必须返回 false 供页面兜底');
});

test('时间范围具体流水：日期倒序、分页、展示字段与原始账目对应', function () {
    const rows = [
        { _id: 'r1', date: '2026-11-13', type: 'expense', amount: 3850, category: '午饭', memberId: 'm1', memberName: '我', note: '' },
        { _id: 'r2', date: '2026-11-20', type: 'income', amount: 100000, category: '工资', memberId: 'm2', memberName: '爸爸', note: '薪水' },
        { _id: 'r3', date: '2026-03-02', type: 'expense', amount: 2000, category: '打车', memberId: 'm1', memberName: '我', note: '' },
    ];
    const page1 = summary.flowRows(rows, { limit: 2 });
    assert.strictEqual(page1.total, 3);
    assert.strictEqual(page1.shown, 2);
    assert.strictEqual(page1.hasMore, true);
    assert.deepStrictEqual(page1.rows.map(function (row) { return row.id; }), ['r2', 'r1'], '流水按日期倒序');
    assert.strictEqual(page1.rows[0].amountText, '1,000.00');
    assert.strictEqual(page1.rows[0].isIncome, true);
    assert.strictEqual(page1.rows[1].displayNote, '午饭', '无备注时回退分类名');
    assert.strictEqual(page1.matched[0]._id, 'r2', '原始账目顺序须与展示行一致，供改删权限判定');
    const page2 = summary.flowRows(rows, { limit: 4 });
    assert.strictEqual(page2.rows.length, 3);
    assert.strictEqual(page2.hasMore, false);
    assert.deepStrictEqual(summary.flowRows([], { limit: 2 }).rows, []);
});

test('默认分类升级映射：旧名退场、新名在场、稳定 key 不漂移', function () {
    const names = C.CATEGORIES.expense;
    const upgrades = C.DEFAULT_CATEGORY_UPGRADES.expense;
    Object.keys(upgrades).forEach(function (oldName) {
        const target = upgrades[oldName];
        assert.strictEqual(names.indexOf(oldName), -1, oldName + ' 不应留在新默认树');
        assert.ok(names.indexOf(target) >= 0, target + ' 应存在于新默认树');
        assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense[oldName], target);
    });
    assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense['运动'], undefined,
        '「运动」已正式存在，不能再被别名映射到休闲其它');
    assert.strictEqual(upgrades['瓜瓜'], '孩子', '一级分类也必须整体改名');
    assert.strictEqual(upgrades['瓜瓜医疗'], '孩子医疗');
    assert.strictEqual(upgrades['瓜瓜其它'], '孩子其它');
    assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense['孩子医疗'], undefined,
        '「孩子医疗」已是当前合法名，不要再作为旧名映射走');
    assert.strictEqual(C.LEGACY_CATEGORY_ALIASES.expense['孩子其它'], undefined,
        '「孩子其它」已是当前合法名，不要再作为旧名映射走');
    const primaries = categories.defaultRows().filter(function (row) {
        return row.type === C.TYPES.EXPENSE && row.level === C.CATEGORY_LEVEL.PRIMARY;
    });
    assert.strictEqual(primaries.filter(function (row) { return row.name === '孩子'; })[0].key,
        'expense:4:0', '改名不能漂移稳定 key');
    const secondaries = categories.defaultRows().filter(function (row) {
        return row.type === C.TYPES.EXPENSE && row.level === C.CATEGORY_LEVEL.SECONDARY;
    });
    function keyOf(name) {
        return secondaries.filter(function (row) { return row.name === name; })[0].key;
    }
    assert.strictEqual(keyOf('休闲其它'), 'expense:7:7', '新增标签不得改变既有行的稳定 key');
    assert.strictEqual(keyOf('运动'), 'expense:7:8');
    assert.strictEqual(keyOf('孩子其它'), 'expense:4:8');
});

test('CSV 导入旧分类名按迁移口径归一，未升级账本仍可导入', function () {
    const names = C.CATEGORIES.expense;
    const parents = {};
    C.DEFAULT_CATEGORY_TREE.expense.forEach(function (primary) {
        primary.children.forEach(function (name) { parents[name] = primary.name; });
    });
    const parsed = csv.parseCSV([
        '日期,类型,金额,一级分类,二级分类,成员,备注',
        '2026-11-21,支出,12,瓜瓜,瓜瓜医疗,我,旧文件',
    ].join('\r\n'));
    const current = {
        familyId: 'f1', openid: 'u1', now: 1700000000000,
        members: [{ _id: 'm1', name: '我' }],
        categoryNames: { expense: names, income: C.CATEGORIES.income },
        categoryParents: { expense: parents, income: {} },
    };
    const upgraded = validate.analyzeImport(parsed, [], current);
    assert.strictEqual(upgraded.invalid.length, 0,
        upgraded.invalid.map(function (row) { return row.reason; }).join('；'));
    assert.strictEqual(upgraded.valid.length, 1);
    assert.strictEqual(upgraded.valid[0].category, '孩子医疗', '旧文件应归一到当前账本的新分类');
    assert.strictEqual(upgraded.valid[0].secondaryCategory, '孩子医疗');
    assert.strictEqual(upgraded.valid[0].primaryCategory, '孩子');

    // 账本尚未升级时旧名仍属合法分类，不能被强行改写成账本里不存在的名称
    const legacy = validate.analyzeImport(parsed, [], Object.assign({}, current, {
        categoryNames: { expense: ['瓜瓜', '瓜瓜医疗'], income: [] },
        categoryParents: { expense: { '瓜瓜医疗': '瓜瓜' }, income: {} },
    }));
    assert.strictEqual(legacy.invalid.length, 0);
    assert.strictEqual(legacy.valid[0].category, '瓜瓜医疗');
    assert.strictEqual(legacy.valid[0].primaryCategory, '瓜瓜');

    // 更早的 V1 文件写「瓜瓜 / 孩子医疗」：二级已是当前名，一级归一为「孩子」
    const older = csv.parseCSV([
        '日期,类型,金额,一级分类,二级分类,成员,备注',
        '2026-11-21,支出,12,瓜瓜,孩子医疗,我,更旧文件',
    ].join('\r\n'));
    const oldFile = validate.analyzeImport(older, [], current);
    assert.strictEqual(oldFile.invalid.length, 0,
        oldFile.invalid.map(function (row) { return row.reason; }).join('；'));
    assert.strictEqual(oldFile.valid[0].category, '孩子医疗');
    assert.strictEqual(oldFile.valid[0].primaryCategory, '孩子');
});

console.log('核心逻辑测试全部通过');
