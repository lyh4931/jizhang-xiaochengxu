'use strict';

/**
 * 钱途何在 · 字段校验与重复记录识别
 *
 * 去重策略：CSV 中没有记录 ID，因此使用六个业务字段构成自然键：
 *   日期 | 类型 | 金额(分) | 分类 | 成员 | 备注
 * 生成稳定指纹 signature，导入时与账本已有记录及文件内其他行比对。
 * 一级 / 二级分类两列是 category 的层级展开视图，不参与指纹，改名或迁移不会让去重失效。
 * 金额先归一化为「分」，可避免 38.5 / 38.50 被误判为两条不同记录。
 */

const C = require('../constants/index');
const fmt = require('./format');
const { rowToRaw, resolveHeaders } = require('./csv');

function buildSignature(record) {
    return fmt.hashString([
        record.date,
        record.type,
        record.amount,
        record.category,
        record.memberName,
        record.note || '',
    ].join('\u0001'));
}

function findMemberByName(members, name) {
    for (let i = 0; i < members.length; i += 1) {
        if (members[i].name === name) {
            return members[i];
        }
    }
    return null;
}

function findMemberById(members, id) {
    for (let i = 0; i < members.length; i += 1) {
        if (members[i]._id === id) {
            return members[i];
        }
    }
    return null;
}

/**
 * 校验并规范化一条账目。
 * raw 使用 CSV 中文表头作为键，context = { familyId, openid, members, now }
 * 返回 { record, errors }；errors 非空时 record 为 null。
 */
function normalizeRow(raw, context) {
    const errors = [];
    const members = context.members || [];
    // 导入日期允许 YYYY-MM-DD / YYYY/MM/DD，统一归一化后再入库（含去重指纹）
    const rawDate = String(raw['日期'] === undefined ? '' : raw['日期']).trim();
    const date = fmt.normalizeDate(rawDate);
    const typeText = String(raw['类型'] === undefined ? '' : raw['类型']).trim();
    const amountText = String(raw['金额'] === undefined ? '' : raw['金额']).trim();
    const rawCategory = String(raw['分类'] === undefined ? '' : raw['分类']).trim();
    // 新版 7 列带两个分类列；旧版 6 列与页面表单只有一个「分类」键
    const hasLevelColumns = raw['一级分类'] !== undefined || raw['二级分类'] !== undefined;
    let primaryCategory = String(raw['一级分类'] === undefined ? '' : raw['一级分类']).trim();
    let secondaryCategory = String(raw['二级分类'] === undefined ? '' : raw['二级分类']).trim();
    let category = secondaryCategory || primaryCategory || rawCategory;
    const memberName = String(raw['成员'] === undefined ? '' : raw['成员']).trim();
    const note = String(raw['备注'] === undefined ? '' : raw['备注']).trim();

    if (!rawDate) {
        errors.push('日期不能为空');
    } else if (!date) {
        errors.push('日期应为有效日期 YYYY-MM-DD 或 YYYY/MM/DD');
    }

    const type = C.TYPE_LABEL_TO_VALUE[typeText];
    if (!typeText) {
        errors.push('类型不能为空');
    } else if (!type) {
        errors.push('类型只能是「收入」或「支出」');
    }

    const amount = fmt.yuanToFen(amountText);
    if (!amountText) {
        errors.push('金额不能为空');
    } else if (amount === null) {
        errors.push('金额应为大于 0 的数字，最多两位小数');
    }

    // categoryNames / categoryParents 由 ledger.getContext() 注入动态分类树；
    // 未提供时回退到 constants 中的默认清单，保证离线校验与单测行为不变。
    const allowed = (context.categoryNames && context.categoryNames[type]) || C.CATEGORIES[type] || [];
    const parents = (context.categoryParents && context.categoryParents[type]) || {};
    const typeLabel = C.TYPE_LABELS[type] || '该收支';

    // 仅 CSV 导入启用：历史文件里的旧默认分类名按迁移口径归一到当前账本的新名称。
    // 目标名必须确实存在于当前账本才替换，未升级的账本仍可正常导入旧名文件；
    // 表单校验不走这里，避免把用户自建的同名标签误改成系统标签。
    let legacyCategory = rawCategory;
    if (context.allowCategoryAliases) {
        const aliases = C.LEGACY_CATEGORY_ALIASES[type] || {};
        const aliasOf = function (name) {
            const target = aliases[name];
            return target && allowed.indexOf(target) >= 0 ? target : name;
        };
        primaryCategory = aliasOf(primaryCategory);
        secondaryCategory = aliasOf(secondaryCategory);
        legacyCategory = aliasOf(rawCategory);
        category = aliasOf(category);
    }

    if (hasLevelColumns) {
        // 只填一列时按分类树补齐另一列；把二级名误填进一级列时自动纠正
        if (!primaryCategory && secondaryCategory) {
            primaryCategory = parents[secondaryCategory] || '';
        } else if (primaryCategory && !secondaryCategory
            && parents[primaryCategory] && parents[primaryCategory] !== primaryCategory) {
            secondaryCategory = primaryCategory;
            primaryCategory = parents[primaryCategory];
        }
        if (!primaryCategory && !secondaryCategory) {
            errors.push('一级分类与二级分类至少填写一项');
        }
        if (primaryCategory && type && allowed.indexOf(primaryCategory) === -1) {
            errors.push('一级分类「' + primaryCategory + '」不属于' + typeLabel + '分类，请先在「设置 → 分类管理」中添加');
        }
        if (secondaryCategory && type && allowed.indexOf(secondaryCategory) === -1) {
            errors.push('二级分类「' + secondaryCategory + '」不属于' + typeLabel + '分类，请先在「设置 → 分类管理」中添加');
        }
        if (primaryCategory && secondaryCategory && parents[secondaryCategory]
            && parents[secondaryCategory] !== primaryCategory) {
            errors.push('二级分类「' + secondaryCategory + '」不属于一级分类「' + primaryCategory + '」');
        }
    } else {
        // 旧 6 列 CSV 与「记一笔」表单：按分类树把单个标签拆成两个独立字段
        category = legacyCategory;
        const parent = parents[category] || '';
        if (parent && parent !== category) {
            primaryCategory = parent;
            secondaryCategory = category;
        } else {
            primaryCategory = category;
            secondaryCategory = '';
        }
    }

    if (!category) {
        if (!hasLevelColumns) {
            errors.push('分类不能为空');
        }
    } else if (type && allowed.indexOf(category) === -1) {
        errors.push('分类「' + category + '」不属于' + typeLabel + '分类，请先在「设置 → 分类管理」中添加');
    }

    const member = memberName ? findMemberByName(members, memberName) : null;
    if (!memberName) {
        errors.push('成员不能为空');
    } else if (!member) {
        errors.push('成员「' + memberName + '」不在家庭中，请先在「设置 → 家庭设置」添加');
    }

    if (note.length > C.NOTE_MAX_LENGTH) {
        errors.push('备注不能超过 ' + C.NOTE_MAX_LENGTH + ' 字');
    }

    if (errors.length > 0) {
        return { record: null, errors: errors };
    }

    const now = context.now || Date.now();
    const record = {
        familyId: context.familyId || '',
        date: date,
        type: type,
        amount: amount,
        category: category,
        primaryCategory: primaryCategory,
        secondaryCategory: secondaryCategory,
        memberId: member._id,
        memberName: member.name,
        note: note,
        signature: '',
        createdBy: context.openid || '',
        createdAt: now,
        updatedAt: now,
    };
    record.signature = buildSignature(record);
    return { record: record, errors: [] };
}

/** 页面表单输入 -> 与 CSV 相同的中文键对象，复用同一套校验规则 */
function validateFormInput(input, context) {
    const form = input || {};
    const member = findMemberById(context.members || [], form.memberId);
    if (!member) {
        return { record: null, errors: ['请选择记录成员'] };
    }
    return normalizeRow({
        '日期': form.date,
        '类型': C.TYPE_LABELS[form.type] || '',
        '金额': form.amount,
        '分类': form.category,
        '成员': member.name,
        '备注': form.note,
    }, context);
}

/**
 * 解析并校验导入内容，返回可导入记录、重复记录与无效行明细。
 * parsed = csv.parseCSV(text) 的结果。
 */
function analyzeImport(parsed, existingRecords, context) {
    const layout = resolveHeaders(parsed.headers);
    if (layout.error) {
        return { headerError: layout.error, valid: [], duplicates: [], invalid: [], total: 0 };
    }
    const columnCount = layout.columnCount;

    const seen = Object.create(null);
    (existingRecords || []).forEach(function (item) {
        if (item && item.signature) {
            seen[item.signature] = true;
        }
    });

    const valid = [];
    const duplicates = [];
    const invalid = [];
    const baseTime = context.now || Date.now();

    parsed.rows.forEach(function (row) {
        const lineNo = row.lineNo;
        const cells = row.cells;
        if (cells.length !== columnCount) {
            invalid.push({
                lineNo: lineNo,
                reason: '字段数量应为 ' + columnCount + ' 列，实际 ' + cells.length + ' 列',
                raw: cells.join(' | '),
            });
            return;
        }

        const result = normalizeRow(rowToRaw(cells, parsed.headers),
            Object.assign({}, context, { allowCategoryAliases: true }));
        if (result.errors.length > 0) {
            invalid.push({
                lineNo: lineNo,
                reason: result.errors.join('；'),
                raw: cells.join(' | '),
            });
            return;
        }

        const record = result.record;
        if (seen[record.signature]) {
            duplicates.push({ lineNo: lineNo, record: record });
            return;
        }
        seen[record.signature] = true;
        record.createdAt = baseTime + valid.length;
        record.updatedAt = record.createdAt;
        valid.push(record);
    });

    return {
        headerError: null,
        valid: valid,
        duplicates: duplicates,
        invalid: invalid,
        total: parsed.rows.length,
    };
}

module.exports = {
    buildSignature,
    findMemberById,
    findMemberByName,
    normalizeRow,
    validateFormInput,
    analyzeImport,
};
