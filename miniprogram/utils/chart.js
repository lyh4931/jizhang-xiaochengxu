'use strict';

/**
 * 钱途何在 · 汇总图表
 *
 * 分两层，互不依赖微信运行时：
 *   1) buildChartModel(rows, mode, options) —— 纯函数，把汇总行转成图表数据模型；
 *   2) render(ctx, model, width, height) —— 用小程序 canvas 2d 上下文绘制。
 * 页面只负责取 canvas 节点并在 setData 之后调用，图表配色沿用全局约定：
 * 收入红 #E23D34、支出绿 #2E9E6B；无数据时画空网格 / 空环，不抛异常。
 *
 * 支持三种常见图表：柱状图（分组柱）、饼图（环形）、折线图（双系列趋势）。
 */

const fmt = require('./format');

const INCOME_COLOR = '#E23D34';
const EXPENSE_COLOR = '#2E9E6B';
const GRID_COLOR = '#EDF0F3';
const AXIS_COLOR = '#D8DCE2';
const LABEL_COLOR = '#8A9099';
const TEXT_COLOR = '#646A73';
const EMPTY_COLOR = '#E6E9ED';
const FALLBACK_COLORS = [
    '#F0845A', '#4C8BF5', '#59B57C', '#A977E0',
    '#E0A23C', '#4FA9B8', '#D96C86', '#7A8BA8',
];
const MAX_POINTS = 8;
const MAX_SLICES = 7;

const MODE_LABELS = { bar: '柱状图', pie: '饼图', line: '折线图' };

function safeNumber(value) {
    const number = Number(value);
    return isFinite(number) && number > 0 ? number : 0;
}

/** 坐标轴上的金额短文本：内部单位是分，展示按元 / 万元 */
function shortAmount(fen) {
    const yuan = safeNumber(fen) / 100;
    if (yuan >= 10000) {
        return (yuan / 10000).toFixed(yuan >= 100000 ? 0 : 1) + '万';
    }
    if (yuan >= 1000) {
        return String(Math.round(yuan));
    }
    return String(Math.round(yuan * 10) / 10);
}

function shortName(name, max) {
    const text = String(name || '');
    const chars = Array.from(text);
    const limit = max || 5;
    return chars.length > limit ? chars.slice(0, limit).join('') : text;
}

function colorOf(row, index) {
    return row && row.color ? row.color : FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

/**
 * rows 为页面统一汇总行：至少包含 name / color / income / expense / amount。
 * options: { mode, dimension: 'member'|'category'|'time', categoryType, dimensionLabel }
 * - 成员 / 时间维度：收入、支出两个系列；
 * - 分类维度：只统计当前收支类型，用单系列金额，颜色为支出绿 / 收入红。
 */
function buildChartModel(rows, options) {
    const config = options || {};
    const mode = MODE_LABELS[config.mode] ? config.mode : 'bar';
    const dimension = config.dimension || 'member';
    const source = (rows || []).filter(Boolean).slice();
    // 时间维度是倒序返回的，画趋势图时改为按 key 升序，并只看最近 MAX_POINTS 个时间点
    const chronological = dimension === 'time'
        ? source.slice().sort(function (a, b) { return String(a.key).localeCompare(String(b.key)); })
        : source;
    const ordered = dimension === 'time' && mode !== 'pie'
        ? chronological.slice(-MAX_POINTS) : chronological;
    const points = ordered.slice(0, MAX_POINTS);
    const truncated = chronological.length > MAX_POINTS;
    const title = MODE_LABELS[mode] + ' · ' + (config.dimensionLabel || '汇总');
    const model = {
        mode: mode,
        title: title,
        note: '',
        labels: [],
        series: [],
        slices: [],
        legend: [],
        totalText: '0.00',
        totalShort: '0',
        maxValue: 0,
        truncated: truncated,
        empty: points.length === 0,
    };

    if (mode === 'pie') {
        // 分类维度用分类金额；成员 / 时间维度用支出金额，支出全为 0 时改用收入
        const useIncome = dimension !== 'category'
            && points.every(function (row) { return safeNumber(row.expense) === 0; })
            && points.some(function (row) { return safeNumber(row.income) > 0; });
        const valueOf = function (row) {
            if (dimension === 'category') return safeNumber(row.amount);
            return safeNumber(useIncome ? row.income : row.expense);
        };
        const ranked = chronological.map(function (row, index) {
            return {
                name: row.chartLabel || shortName(row.name, 6),
                value: valueOf(row),
                color: colorOf(row, index),
            };
        }).filter(function (slice) { return slice.value > 0; });
        const total = ranked.reduce(function (sum, slice) { return sum + slice.value; }, 0);
        const slices = ranked.slice(0, MAX_SLICES);
        const rest = ranked.slice(MAX_SLICES);
        if (rest.length) {
            slices.push({
                name: '其余',
                value: rest.reduce(function (sum, slice) { return sum + slice.value; }, 0),
                color: '#8A9099',
            });
        }
        slices.forEach(function (slice) {
            slice.percent = total > 0 ? Math.round(slice.value / total * 1000) / 10 : 0;
            slice.text = fmt.formatAmount(slice.value);
        });
        model.slices = slices;
        model.totalText = fmt.formatAmount(total);
        model.totalShort = shortAmount(total);
        model.note = (useIncome ? '按收入金额占比' : (dimension === 'category'
            ? '按' + (config.categoryType === 'income' ? '收入' : '支出') + '金额占比'
            : '按支出金额占比')) + ' · 单位：元';
        model.legend = slices.map(function (slice) {
            return {
                name: slice.name,
                color: slice.color,
                primary: slice.text,
                secondary: slice.percent + '%',
            };
        });
        return model;
    }

    const labels = points.map(function (row) {
        return row.chartLabel || shortName(row.name, 5);
    });
    let series;
    if (dimension === 'category') {
        const isIncome = config.categoryType === 'income';
        series = [{
            name: isIncome ? '收入金额' : '支出金额',
            color: isIncome ? INCOME_COLOR : EXPENSE_COLOR,
            values: points.map(function (row) { return safeNumber(row.amount); }),
        }];
        model.note = (isIncome ? '收入' : '支出') + '金额 · 单位：元';
    } else {
        series = [
            {
                name: '收入', color: INCOME_COLOR,
                values: points.map(function (row) { return safeNumber(row.income); }),
            },
            {
                name: '支出', color: EXPENSE_COLOR,
                values: points.map(function (row) { return safeNumber(row.expense); }),
            },
        ];
        model.note = '收入红 / 支出绿 · 单位：元';
    }
    const maxValue = series.reduce(function (acc, item) {
        return item.values.reduce(function (max, value) { return Math.max(max, value); }, acc);
    }, 0);
    model.labels = labels;
    model.series = series;
    model.maxValue = maxValue > 0 ? maxValue : 1;
    model.empty = points.length === 0 || maxValue === 0;
    model.legend = points.map(function (row, index) {
        if (dimension === 'category') {
            return {
                name: labels[index],
                color: colorOf(row, index),
                primary: fmt.formatAmount(safeNumber(row.amount)),
                secondary: '',
            };
        }
        return {
            name: labels[index],
            color: series[0].color,
            primary: '收 ' + fmt.formatAmount(safeNumber(row.income)),
            secondary: '支 ' + fmt.formatAmount(safeNumber(row.expense)),
        };
    });
    if (truncated) {
        model.note += ' · 仅显示前 ' + MAX_POINTS + ' 项';
    }
    return model;
}

function plotArea(width, height) {
    return {
        left: 46,
        right: width - 12,
        top: 16,
        bottom: height - 34,
    };
}

function drawGrid(ctx, area, maxValue) {
    const plotWidth = area.right - area.left;
    const plotHeight = area.bottom - area.top;
    ctx.lineWidth = 1;
    ctx.font = '10px sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (let index = 0; index <= 4; index += 1) {
        const y = area.top + plotHeight * index / 4;
        ctx.strokeStyle = GRID_COLOR;
        ctx.beginPath();
        ctx.moveTo(area.left, y);
        ctx.lineTo(area.right, y);
        ctx.stroke();
        ctx.fillStyle = LABEL_COLOR;
        ctx.fillText(shortAmount(maxValue * (4 - index) / 4), area.left - 8, y);
    }
    return { width: plotWidth, height: plotHeight };
}

function drawXLabels(ctx, labels, area) {
    if (!labels.length) return;
    const step = (area.right - area.left) / labels.length;
    ctx.font = '10px sans-serif';
    ctx.fillStyle = LABEL_COLOR;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    labels.forEach(function (label, index) {
        ctx.fillText(shortName(label, 5), area.left + step * (index + 0.5), area.bottom + 8);
    });
}

function drawBar(ctx, model, width, height) {
    const area = plotArea(width, height);
    drawGrid(ctx, area, model.maxValue);
    const labels = model.labels;
    const series = model.series;
    if (!labels.length || !series.length) return;
    const step = (area.right - area.left) / labels.length;
    const barWidth = Math.max(4, Math.min(20, step / (series.length + 1)));
    const plotHeight = area.bottom - area.top;
    series.forEach(function (item, seriesIndex) {
        ctx.fillStyle = item.color;
        item.values.forEach(function (value, index) {
            if (value <= 0) return;
            const barHeight = Math.max(2, value / model.maxValue * plotHeight);
            const center = area.left + step * (index + 0.5);
            const offset = (seriesIndex - (series.length - 1) / 2) * (barWidth + 3);
            ctx.fillRect(center + offset - barWidth / 2, area.bottom - barHeight, barWidth, barHeight);
        });
    });
    drawXLabels(ctx, labels, area);
}

function drawLine(ctx, model, width, height) {
    const area = plotArea(width, height);
    drawGrid(ctx, area, model.maxValue);
    const labels = model.labels;
    if (!labels.length) return;
    const step = (area.right - area.left) / labels.length;
    const plotHeight = area.bottom - area.top;
    model.series.forEach(function (item) {
        const points = item.values.map(function (value, index) {
            return {
                x: area.left + step * (index + 0.5),
                y: area.bottom - value / model.maxValue * plotHeight,
            };
        });
        if (!points.length) return;
        ctx.lineWidth = 2;
        ctx.strokeStyle = item.color;
        ctx.beginPath();
        points.forEach(function (point, index) {
            if (index === 0) ctx.moveTo(point.x, point.y);
            else ctx.lineTo(point.x, point.y);
        });
        ctx.stroke();
        ctx.fillStyle = item.color;
        points.forEach(function (point) {
            ctx.beginPath();
            ctx.arc(point.x, point.y, 3, 0, Math.PI * 2);
            ctx.fill();
        });
    });
    drawXLabels(ctx, labels, area);
}

function drawPie(ctx, model, width, height) {
    const cx = width / 2;
    const cy = height / 2;
    const radius = Math.max(40, Math.min(width, height) * 0.34);
    const inner = radius * 0.58;
    const total = model.slices.reduce(function (sum, slice) { return sum + slice.value; }, 0);
    if (total <= 0) {
        ctx.fillStyle = EMPTY_COLOR;
        ringPath(ctx, cx, cy, radius, inner, -Math.PI / 2, Math.PI * 1.5);
        ctx.fill();
    } else {
        let start = -Math.PI / 2;
        model.slices.forEach(function (slice) {
            const angle = slice.value / total * Math.PI * 2;
            ctx.fillStyle = slice.color;
            ringPath(ctx, cx, cy, radius, inner, start, start + angle);
            ctx.fill();
            start += angle;
        });
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = LABEL_COLOR;
    ctx.font = '11px sans-serif';
    ctx.fillText('合计', cx, cy - 12);
    ctx.fillStyle = TEXT_COLOR;
    ctx.font = 'bold 15px sans-serif';
    ctx.fillText(model.totalShort + ' 元', cx, cy + 10);
}

function ringPath(ctx, cx, cy, radius, inner, start, end) {
    ctx.beginPath();
    ctx.arc(cx, cy, radius, start, end);
    ctx.arc(cx, cy, inner, end, start, true);
    ctx.closePath();
}

/**
 * 在 canvas 2d 上下文里绘制图表。ctx / 尺寸由页面传入，绘制前会清空画布。
 * 返回 false 表示参数不完整（页面据此切到文字图例兜底）。
 */
function render(ctx, model, width, height) {
    if (!ctx || !model || !width || !height) {
        return false;
    }
    ctx.clearRect(0, 0, width, height);
    ctx.lineWidth = 1;
    ctx.strokeStyle = AXIS_COLOR;
    if (model.mode === 'pie') {
        drawPie(ctx, model, width, height);
    } else if (model.mode === 'line') {
        drawLine(ctx, model, width, height);
    } else {
        drawBar(ctx, model, width, height);
    }
    return true;
}

module.exports = {
    MODE_LABELS,
    MAX_POINTS,
    INCOME_COLOR,
    EXPENSE_COLOR,
    shortAmount,
    shortName,
    buildChartModel,
    render,
};
