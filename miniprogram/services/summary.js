'use strict';

/**
 * 钱途何在 · 收支汇总计算
 *
 * 所有金额输入/输出单位均为「分」。本层同时生成页面可直接渲染的文本与百分比，
 * 避免在 WXML 中调用函数或写复杂表达式。
 */

const C = require('../constants/index');
const { formatAmount, dateLabel, monthOf, monthLabel, monthBounds, pad2 } = require('../utils/format');

function filterRecords(records, filters) {
    const f = filters || {};
    const keyword = String(f.keyword || '').trim().toLowerCase();
    return (records || []).filter(function (record) {
        if (f.from && record.date < f.from) {
            return false;
        }
        if (f.to && record.date > f.to) {
            return false;
        }
        if (f.memberId && record.memberId !== f.memberId) {
            return false;
        }
        if (f.type && record.type !== f.type) {
            return false;
        }
        if (f.category && record.category !== f.category) {
            return false;
        }
        if (keyword) {
            const haystack = ((record.note || '') + ' ' + (record.category || '') + ' ' + (record.memberName || '')).toLowerCase();
            if (haystack.indexOf(keyword) === -1) {
                return false;
            }
        }
        return true;
    });
}

function totals(records) {
    let income = 0;
    let expense = 0;
    (records || []).forEach(function (record) {
        if (record.type === C.TYPES.INCOME) {
            income += record.amount;
        } else {
            expense += record.amount;
        }
    });
    const balance = income - expense;
    return {
        income: income,
        expense: expense,
        balance: balance,
        count: (records || []).length,
        incomeText: formatAmount(income),
        expenseText: formatAmount(expense),
        balanceText: formatAmount(balance),
        balanceNegative: balance < 0,
    };
}

/** 按成员：家庭内每位成员各自记录，合并统计 */
function groupByMember(records, members) {
    const map = {};
    (members || []).forEach(function (member, index) {
        map[member._id] = {
            key: member._id,
            name: member.name,
            color: member.color || C.MEMBER_COLORS[index % C.MEMBER_COLORS.length],
            income: 0,
            expense: 0,
            balance: 0,
            count: 0,
        };
    });
    (records || []).forEach(function (record) {
        if (!map[record.memberId]) {
            map[record.memberId] = {
                key: record.memberId,
                name: record.memberName || '未知成员',
                color: C.CATEGORY_COLORS['其他'],
                income: 0,
                expense: 0,
                balance: 0,
                count: 0,
            };
        }
        const group = map[record.memberId];
        if (record.type === C.TYPES.INCOME) {
            group.income += record.amount;
        } else {
            group.expense += record.amount;
        }
        group.count += 1;
    });
    const list = Object.keys(map).map(function (key) {
        const group = map[key];
        group.balance = group.income - group.expense;
        group.incomeText = formatAmount(group.income);
        group.expenseText = formatAmount(group.expense);
        group.balanceText = formatAmount(group.balance);
        return group;
    });
    const max = list.reduce(function (acc, item) {
        return Math.max(acc, item.expense, item.income);
    }, 0);
    list.forEach(function (item) {
        item.percent = max > 0 ? Math.round(Math.max(item.expense, item.income) / max * 1000) / 10 : 0;
    });
    return list.sort(function (a, b) {
        return (b.expense + b.income) - (a.expense + a.income);
    });
}

/** 按分类：区分收入 / 支出 */
function groupByCategory(records, type) {
    const target = type || C.TYPES.EXPENSE;
    const map = {};
    (records || []).forEach(function (record) {
        if (record.type === target) {
            map[record.category] = (map[record.category] || 0) + record.amount;
        }
    });
    const keys = Object.keys(map);
    const total = keys.reduce(function (sum, key) { return sum + map[key]; }, 0);
    return keys.map(function (key) {
        return {
            key: key,
            name: key,
            color: C.categoryColor(key),
            amount: map[key],
            amountText: formatAmount(map[key]),
            percent: total > 0 ? Math.round(map[key] / total * 1000) / 10 : 0,
        };
    }).sort(function (a, b) { return b.amount - a.amount; });
}

/**
 * 按分类层级汇总：
 *   level = 1（一级标签）：把二级标签的金额归集到其所属一级标签；
 *   level = 2（二级标签）：与 groupByCategory 一致，按账目里的分类名称直接汇总。
 * nodes 为该收支类型下的扁平分类行（由 services/categories.js 提供）。
 */
function groupByCategoryLevel(records, type, level, nodes) {
    const target = type || C.TYPES.EXPENSE;
    const byKey = {};
    const byName = {};
    (nodes || []).forEach(function (node) {
        byKey[node.key] = node;
        byName[node.name] = node;
    });
    const map = {};
    (records || []).forEach(function (record) {
        if (record.type !== target) {
            return;
        }
        let group = record.category;
        if (level === C.CATEGORY_LEVEL.PRIMARY) {
            const node = byName[record.category];
            if (node && node.level === C.CATEGORY_LEVEL.SECONDARY) {
                const parent = byKey[node.parentKey];
                if (parent) {
                    group = parent.name;
                }
            }
        }
        map[group] = (map[group] || 0) + record.amount;
    });
    const keys = Object.keys(map);
    const total = keys.reduce(function (sum, key) { return sum + map[key]; }, 0);
    return keys.map(function (key) {
        const node = byName[key];
        return {
            key: key,
            name: key,
            color: node ? node.color : C.categoryColor(key),
            amount: map[key],
            amountText: formatAmount(map[key]),
            percent: total > 0 ? Math.round(map[key] / total * 1000) / 10 : 0,
        };
    }).sort(function (a, b) { return b.amount - a.amount; });
}

/**
 * 某个一级标签下的二级标签汇总：把归集到该一级的账目按实际标签拆开。
 * 直接记在一级标签下（无二级）的账目保留为一级同名行，避免金额丢失。
 * nodes 为该收支类型下的扁平分类行，parentKey 指向所属一级标签 key。
 */
function groupBySecondaryUnderPrimary(records, type, primaryName, nodes) {
    const target = type || C.TYPES.EXPENSE;
    const name = String(primaryName || '');
    const children = {};
    const list = nodes || [];
    let parent = null;
    list.forEach(function (node) {
        if (node.level === C.CATEGORY_LEVEL.PRIMARY && node.name === name) {
            parent = node;
        }
    });
    if (parent) {
        list.forEach(function (node) {
            if (node.level === C.CATEGORY_LEVEL.SECONDARY && node.parentKey === parent.key) {
                children[node.name] = true;
            }
        });
    }
    const scoped = (records || []).filter(function (record) {
        if (record.type !== target) {
            return false;
        }
        if (children[record.category] || record.category === name) {
            return true;
        }
        return !!name && record.primaryCategory === name;
    });
    return groupByCategoryLevel(scoped, target, C.CATEGORY_LEVEL.SECONDARY, list);
}

/** 按时间：日 / 月 / 年 */
function groupByTime(records, granularity) {
    const map = {};
    (records || []).forEach(function (record) {
        let key;
        let label;
        if (granularity === 'day') {
            key = record.date;
            label = dateLabel(record.date);
        } else if (granularity === 'year') {
            key = record.date.slice(0, 4);
            label = key + '年';
        } else {
            key = monthOf(record.date);
            label = monthLabel(key);
        }
        if (!map[key]) {
            map[key] = { key: key, name: label, income: 0, expense: 0, balance: 0, count: 0 };
        }
        if (record.type === C.TYPES.INCOME) {
            map[key].income += record.amount;
        } else {
            map[key].expense += record.amount;
        }
        map[key].count += 1;
    });
    const list = Object.keys(map).sort().reverse().map(function (key) {
        const item = map[key];
        item.balance = item.income - item.expense;
        item.incomeText = formatAmount(item.income);
        item.expenseText = formatAmount(item.expense);
        item.balanceText = formatAmount(item.balance);
        item.color = C.CATEGORY_COLORS['其他'];
        return item;
    });
    const max = list.reduce(function (acc, item) {
        return Math.max(acc, item.expense, item.income);
    }, 0);
    list.forEach(function (item) {
        item.percent = max > 0 ? Math.round(Math.max(item.expense, item.income) / max * 1000) / 10 : 0;
    });
    return list;
}

/**
 * 三段总览：本月 / 本年 / 全部时间一次性算好，供汇总页同屏展示。
 * month 为 'YYYY-MM'；不传时本月与本年都退化为 0，不会抛错。
 */
function periodTotals(records, month) {
    const list = records || [];
    const current = String(month || '').slice(0, 7);
    const year = current.slice(0, 4);
    const bounds = monthBounds(current);
    const monthRows = current ? list.filter(function (record) {
        return record.date >= bounds.from && record.date <= bounds.to;
    }) : [];
    const yearRows = year ? list.filter(function (record) {
        return String(record.date || '').slice(0, 4) === year;
    }) : [];

    function decorate(key, label, rangeText, rows) {
        const value = totals(rows);
        return {
            key: key,
            label: label,
            rangeText: rangeText,
            income: value.income,
            expense: value.expense,
            balance: value.balance,
            incomeText: value.incomeText,
            expenseText: value.expenseText,
            balanceText: value.balanceText,
            balanceNegative: value.balanceNegative,
            count: value.count,
        };
    }

    return {
        month: decorate('month', '本月', current ? monthLabel(current) : '本月', monthRows),
        year: decorate('year', '本年', year ? year + '年' : '本年', yearRows),
        all: decorate('all', '全部时间', '全部账目', list),
    };
}

/**
 * 年度账单：指定年份 1~12 月的收入 / 支出 / 结余 / 笔数。
 * 没有账目的月份也返回一行（金额全 0），与鲨鱼记账的年度表格一致。
 * 返回顺序固定为 1 月到 12 月，展示时由页面决定是否倒序。
 */
function monthlyBreakdown(records, year) {
    const target = String(year || '');
    const yearRows = (records || []).filter(function (record) {
        return String(record && record.date || '').slice(0, 4) === target;
    });
    const buckets = [];
    for (let index = 0; index < 12; index += 1) {
        buckets.push({ income: 0, expense: 0, count: 0 });
    }
    yearRows.forEach(function (record) {
        const date = String(record && record.date || '');
        const month = Number(date.slice(5, 7));
        if (month < 1 || month > 12) {
            return;
        }
        const bucket = buckets[month - 1];
        if (record.type === C.TYPES.INCOME) {
            bucket.income += record.amount;
        } else {
            bucket.expense += record.amount;
        }
        bucket.count += 1;
    });
    const rows = buckets.map(function (bucket, index) {
        const month = index + 1;
        const balance = bucket.income - bucket.expense;
        return {
            key: target + '-' + pad2(month),
            month: month,
            name: month + '月',
            income: bucket.income,
            expense: bucket.expense,
            balance: balance,
            incomeText: formatAmount(bucket.income),
            expenseText: formatAmount(bucket.expense),
            balanceText: formatAmount(balance),
            balanceNegative: balance < 0,
            hasData: bucket.count > 0,
            count: bucket.count,
        };
    });
    return { year: target, rows: rows, totals: totals(yearRows) };
}

/**
 * 时间范围内的具体流水：按日期倒序平铺，按页截取，
 * 避免「全部时间」一次渲染几千行拖慢 setData。
 * rows 用于页面渲染；matched 是同顺序的原始账目，供页面判定改删权限。
 */
function flowRows(records, options) {
    const opt = options || {};
    const limit = Math.max(1, Number(opt.limit) || 30);
    const sorted = (records || []).filter(Boolean).slice().sort(function (a, b) {
        const byDate = String(b.date || '').localeCompare(String(a.date || ''));
        if (byDate) {
            return byDate;
        }
        return String(b._id || '').localeCompare(String(a._id || ''));
    });
    const matched = sorted.slice(0, limit);
    const rows = matched.map(function (record) {
        return {
            id: record._id,
            date: record.date || '',
            type: record.type,
            isIncome: record.type === C.TYPES.INCOME,
            amount: record.amount,
            amountText: formatAmount(record.amount),
            category: record.category || '',
            primaryCategory: record.primaryCategory || '',
            secondaryCategory: record.secondaryCategory || '',
            memberId: record.memberId || '',
            memberName: record.memberName || '',
            note: record.note || '',
            displayNote: record.note || record.category || '未备注',
        };
    });
    return {
        rows: rows,
        matched: matched,
        total: sorted.length,
        shown: rows.length,
        hasMore: sorted.length > rows.length,
    };
}

module.exports = {
    filterRecords,
    totals,
    groupByMember,
    groupByCategory,
    groupByCategoryLevel,
    groupBySecondaryUnderPrimary,
    groupByTime,
    periodTotals,
    monthlyBreakdown,
    flowRows,
};
