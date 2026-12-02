'use strict';

/**
 * 钱途何在 · 月历生成
 *
 * 生成周一开头的 6×7 网格，并把账目按日期聚合为每日收入 / 支出小计。
 * 日期一律用字符串比较，避免时区导致跨日；星期与天数用 UTC 计算。
 */

const C = require('../constants/index');
const fmt = require('./format');

function buildMonthCells(month, records, selectedDate) {
    const year = Number(String(month).slice(0, 4));
    const mon = Number(String(month).slice(5, 7));
    const firstWeekday = (new Date(Date.UTC(year, mon - 1, 1)).getUTCDay() + 6) % 7;
    const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate();
    const todayText = fmt.today();
    const daily = {};

    (records || []).forEach(function (record) {
        if (!daily[record.date]) {
            daily[record.date] = { income: 0, expense: 0, count: 0 };
        }
        if (record.type === C.TYPES.INCOME) {
            daily[record.date].income += record.amount;
        } else {
            daily[record.date].expense += record.amount;
        }
        daily[record.date].count += 1;
    });

    const cells = [];
    for (let i = 0; i < 42; i += 1) {
        const day = i - firstWeekday + 1;
        if (day < 1 || day > daysInMonth) {
            cells.push({ key: 'blank-' + i, empty: true, date: '' });
            continue;
        }
        const date = year + '-' + fmt.pad2(mon) + '-' + fmt.pad2(day);
        const info = daily[date] || { income: 0, expense: 0, count: 0 };
        cells.push({
            key: date,
            empty: false,
            date: date,
            day: day,
            incomeText: info.income ? fmt.formatAmount(info.income) : '',
            expenseText: info.expense ? fmt.formatAmount(info.expense) : '',
            hasRecord: info.count > 0,
            isToday: date === todayText,
            selected: date === selectedDate,
        });
    }
    return cells;
}

module.exports = { buildMonthCells: buildMonthCells };
