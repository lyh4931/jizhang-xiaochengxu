'use strict';

/**
 * 钱途何在 · 账单
 *
 * 两个视图共用同一份家庭合并账本：
 *   - 年度（默认）：顶部选年份，展示全年结余与 12 个月的「月收入 / 月支出 / 月结余」；
 *   - 月历：按月看每日收支，点某天看当日明细（原有能力，点年度表格的月份可直接进入）。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const summary = require('../../services/summary');
const fmt = require('../../utils/format');
const tabbar = require('../../utils/tabbar');
const calendar = require('../../utils/calendar');

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日'];
const VIEW_OPTIONS = [
    { key: 'year', label: '年度' },
    { key: 'month', label: '月历' },
];

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        appName: C.APP_NAME,
        viewMode: 'year',
        viewOptions: VIEW_OPTIONS,
        heroSubText: '',
        year: '',
        yearText: '',
        yearOptions: [],
        yearIndex: 0,
        yearTotals: {
            incomeText: '0.00',
            expenseText: '0.00',
            balanceText: '0.00',
            count: 0,
        },
        yearRows: [],
        month: '',
        monthText: '',
        selectedDate: '',
        selectedDateText: '',
        weekLabels: WEEK_LABELS,
        totals: {
            incomeText: '0.00',
            expenseText: '0.00',
            balanceText: '0.00',
            count: 0,
        },
        cells: [],
        dayRecords: [],
        dayCount: 0,
        dayIncomeText: '0.00',
        dayExpenseText: '0.00',
    },

    onLoad() {
        const month = fmt.currentMonth();
        const date = fmt.today();
        this.setData({
            month: month,
            monthText: fmt.monthLabel(month),
            selectedDate: date,
            selectedDateText: fmt.dateLabel(date),
            year: month.slice(0, 4),
        });
    },

    onShow() {
        tabbar.sync(this, C.TAB_INDEX.bills);
        this.load();
    },

    goFamily() {
        wx.navigateTo({ url: '/pages/family/family' });
    },

    async load() {
        this.setData(ledger.isReady()
            ? { errorText: '', needFamily: false }
            : { viewState: 'loading', errorText: '', needFamily: false });
        const result = await ledger.refresh();
        if (result.error) {
            this.setData({
                viewState: 'error',
                errorText: result.error.message,
                needFamily: result.error.code === 'NO_FAMILY',
            });
            return;
        }
        this.render();
    },

    render() {
        const records = ledger.getRecords();
        const currentYear = fmt.today().slice(0, 4);
        const year = this.data.year || currentYear;
        const yearOptions = fmt.yearsOfRecords(records, currentYear, 5);
        if (yearOptions.indexOf(year) === -1) {
            yearOptions.push(year);
            yearOptions.sort(function (a, b) { return Number(b) - Number(a); });
        }
        const yearIndex = Math.max(0, yearOptions.indexOf(year));
        const breakdown = summary.monthlyBreakdown(records, year);
        const yearRows = breakdown.rows.slice().reverse().map(function (row) {
            return Object.assign({}, row, {
                balanceClass: row.balance < 0 ? 'yjz-bad' : (row.balance > 0 ? 'yjz-ok' : ''),
            });
        });

        const month = this.data.month;
        const bounds = fmt.monthBounds(month);
        const filtered = summary.filterRecords(records, {
            from: bounds.from,
            to: bounds.to,
        });
        const totals = summary.totals(filtered);
        const selectedDate = this.data.selectedDate;
        const colorMap = ledger.getCategoryColorMap();
        const dayRecords = filtered.filter(function (record) {
            return record.date === selectedDate;
        }).map(function (record) {
            const isIncome = record.type === C.TYPES.INCOME;
            return {
                id: record._id,
                categoryPath: ledger.getCategoryPathText(record.category, record.type),
                categoryShort: C.categoryGlyph(record.category),
                categoryIcon: ledger.getCategoryIcon(record.category, record.type),
                color: colorMap[record.category] || C.categoryColor(record.category),
                note: record.note || record.category,
                memberName: record.memberName,
                isIncome: isIncome,
                amountText: fmt.formatAmount(record.amount),
                readOnly: !ledger.canModifyRecord(record),
            };
        });
        let dayIncome = 0;
        let dayExpense = 0;
        filtered.forEach(function (record) {
            if (record.date !== selectedDate) return;
            if (record.type === C.TYPES.INCOME) dayIncome += record.amount;
            else dayExpense += record.amount;
        });

        this.setData({
            viewState: 'ready',
            heroSubText: this.data.viewMode === 'year'
                ? year + '年 · 全年汇总' : fmt.monthLabel(month) + ' · 月历',
            year: year,
            yearText: year + '年',
            yearOptions: yearOptions,
            yearIndex: yearIndex,
            yearTotals: breakdown.totals,
            yearRows: yearRows,
            monthText: fmt.monthLabel(month),
            selectedDateText: fmt.dateLabel(selectedDate),
            totals: totals,
            cells: calendar.buildMonthCells(month, filtered, selectedDate),
            dayRecords: dayRecords,
            dayIncomeText: fmt.formatAmount(dayIncome),
            dayExpenseText: fmt.formatAmount(dayExpense),
            dayCount: dayRecords.length,
        });
    },

    onViewModeTap(event) {
        this.setData({ viewMode: event.currentTarget.dataset.mode }, () => this.render());
    },

    onYearChange(event) {
        const index = Number(event.detail.value);
        const year = this.data.yearOptions[index];
        if (year) this.setYear(year);
    },

    onPrevYear() {
        const index = this.data.yearIndex + 1;
        if (index < this.data.yearOptions.length) {
            this.setYear(this.data.yearOptions[index]);
        }
    },

    onNextYear() {
        const index = this.data.yearIndex - 1;
        if (index >= 0) {
            this.setYear(this.data.yearOptions[index]);
        }
    },

    setYear(year) {
        this.setData({ year: year }, () => this.render());
    },

    /** 年度表格点某个月：切到月历并定位该月 */
    onYearMonthTap(event) {
        const month = event.currentTarget.dataset.month;
        if (!month) return;
        const current = fmt.currentMonth();
        const date = month === current ? fmt.today() : month + '-01';
        this.setData({
            viewMode: 'month',
            month: month,
            selectedDate: date,
            year: month.slice(0, 4),
        }, () => this.render());
    },

    onPrevMonth() {
        this.shiftTo(fmt.shiftMonth(this.data.month, -1));
    },

    onNextMonth() {
        this.shiftTo(fmt.shiftMonth(this.data.month, 1));
    },

    onMonthChange(event) {
        this.shiftTo(String(event.detail.value).slice(0, 7));
    },

    shiftTo(month) {
        const current = fmt.currentMonth();
        const date = month === current ? fmt.today() : month + '-01';
        this.setData({ month: month, selectedDate: date, year: month.slice(0, 4) }, () => this.render());
    },

    onDayTap(event) {
        const date = event.currentTarget.dataset.date;
        if (!date || date === this.data.selectedDate) return;
        this.setData({ selectedDate: date }, () => this.render());
    },

    onRecordTap(event) {
        wx.navigateTo({ url: '/pages/record/record?id=' + event.currentTarget.dataset.id });
    }
});
