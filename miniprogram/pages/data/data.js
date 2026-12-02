'use strict';

/**
 * 钱途何在 · CSV 导入导出
 *
 * 统一表头：日期,类型,金额,一级分类,二级分类,成员,备注（兼容旧版 6 列）
 * 导出 / 模板：同步写 UTF-8 BOM 的 .csv，并在同一个点击调用栈内立即发到微信聊天。
 *   分享接口必须在用户 TAP 手势的同步栈里调用；放进 writeFile 的异步回调会报
 *   "shareFileMessage:fail can only be invoked by user TAP gesture"，导致只能降级复制。
 *   大账本可按月份分批导出；复制只作为少量账目的兜底，超过上限会明确提示。
 * 导入：从微信聊天文件选择 CSV -> 按字节自动识别编码 -> 预检（表头/字段完整性/重复）-> 确认后写入。
 *   Excel 在 Windows 中文环境另存的 .csv 常为 ANSI(GBK)，不能按 utf8 读，否则会报「文件内容为空」。
 */

const C = require('../../constants/index');
const ledger = require('../../services/ledger');
const summary = require('../../services/summary');
const fmt = require('../../utils/format');
const csvEncoding = require('../../utils/csv-encoding');

// 剪贴板不适合承载大账本：超过这个行数不再提供「复制内容」兜底，
// 引导用户改用文件发送或按月份分批导出。
const MAX_COPY_ROWS = 500;
const MAX_SCOPE_MONTHS = 24;

Page({
    data: {
        viewState: 'loading',
        errorText: '',
        needFamily: false,
        appName: C.APP_NAME,
        headerText: C.CSV_HEADERS.join(','),
        sampleText: '2026-11-13,支出,38.50,餐饮,三餐,宏,晚餐买菜',
        scopeOptions: ['全部账目'],
        scopeMonths: [],
        scopeIndex: 0,
        recordCount: 0,
        exportCount: 0,
        previewText: '',
        importStage: 'idle',
        hasReport: false,
        report: null,
        fileName: '',
        encodingLabel: '',
        importing: false,
    },

    onShow() {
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

    getScopedRecords(scopeIndex, scopeMonths) {
        const records = ledger.getRecords();
        const index = scopeIndex === undefined ? this.data.scopeIndex : scopeIndex;
        if (index === 0) {
            return records;
        }
        const months = scopeMonths === undefined ? this.data.scopeMonths : scopeMonths;
        const month = months[index - 1];
        if (!month) {
            return records;
        }
        const bounds = fmt.monthBounds(month);
        return summary.filterRecords(records, { from: bounds.from, to: bounds.to });
    },

    render() {
        const records = ledger.getRecords();
        const months = fmt.monthsOfRecords(records, MAX_SCOPE_MONTHS);
        const scopeOptions = ['全部账目'].concat(months.map(fmt.monthLabel));
        const scopeIndex = this.data.scopeIndex < scopeOptions.length ? this.data.scopeIndex : 0;
        const scoped = this.getScopedRecords(scopeIndex, months);
        // 预览只需要 5 行。以前每次进页面都会把上万行账目拼成完整 CSV 文本，
        // 只为截取前 4 笔，白白做一遍全量字符串拼接。
        const payload = ledger.exportCSV(scoped.slice(0, 5));
        const lines = payload.csvText.split(C.CSV_LINE_BREAK).filter(function (line) {
            return line !== '';
        }).slice(0, 5);
        this.setData({
            viewState: 'ready',
            scopeOptions: scopeOptions,
            scopeMonths: months,
            scopeIndex: scopeIndex,
            recordCount: records.length,
            exportCount: scoped.length,
            previewText: lines.join('\n'),
        });
    },

    onScopeChange(event) {
        this.setData({ scopeIndex: Number(event.detail.value) }, () => this.render());
    },

    /** 同步写文件：分享接口必须在点击手势的同步栈内调用，不能用异步 writeFile 回调 */
    writeCsvFileSync(payload) {
        const filePath = wx.env.USER_DATA_PATH + '/' + payload.fileName;
        try {
            wx.getFileSystemManager().writeFileSync(filePath, payload.fileContent, 'utf8');
            return { ok: true, filePath: filePath };
        } catch (error) {
            return {
                ok: false,
                message: (error && (error.errMsg || error.message)) || '文件写入失败',
            };
        }
    },

    /**
     * 写文件与分享都在同一个同步调用栈里完成。
     * 早期版本在 writeFile 的 Promise.then 里调用 shareFileMessage，用户 TAP 手势已失效，
     * 微信会报 "can only be invoked by user TAP gesture"，导出与模板都只能降级复制。
     */
    shareCsvFile(payload, onFail, onSuccess) {
        const written = this.writeCsvFileSync(payload);
        if (!written.ok) {
            onFail(written.message);
            return;
        }
        if (typeof wx.shareFileMessage !== 'function') {
            onFail('当前微信版本不支持直接发送文件');
            return;
        }
        wx.shareFileMessage({
            filePath: written.filePath,
            fileName: payload.fileName,
            success: () => { if (onSuccess) onSuccess(); },
            fail: (error) => onFail((error && error.errMsg) || ''),
        });
    },

    fallbackCopy(text, reason) {
        wx.showModal({
            title: '改为复制内容',
            content: reason + '。本次账目较少，可复制到剪贴板后粘贴到表格软件另存为 .csv；账目较多请改用文件发送。',
            confirmText: '复制内容',
            success: function (res) {
                if (res.confirm) {
                    wx.setClipboardData({
                        data: text,
                        fail: () => wx.showToast({ title: '复制失败，请重试', icon: 'none' }),
                    });
                }
            },
        });
    },

    /** 大账本不提供复制兜底：剪贴板会截断，引导重试发送或按月份分批 */
    handleExportFailure(payload, reason) {
        const rows = payload.rowCount || 0;
        if (rows > MAX_COPY_ROWS) {
            wx.showModal({
                title: '文件发送失败',
                content: reason + '。本次共 ' + rows + ' 笔账目，内容过长不适合复制到剪贴板。请重新点击「导出并发送 CSV 文件」重试；若仍失败，可在上方把导出范围改成单个月份，分批导出。',
                showCancel: false,
                confirmText: '知道了',
            });
            return;
        }
        this.fallbackCopy(payload.csvText, reason);
    },

    sendFile(payload) {
        this.shareCsvFile(payload, (message) => {
            if (/cancel/i.test(message)) {
                wx.showToast({ title: '已取消发送', icon: 'none' });
                return;
            }
            this.handleExportFailure(payload,
                message ? '文件发送失败（' + message + '）' : '文件发送未完成');
        });
    },

    copyTemplate(text, title) {
        wx.setClipboardData({
            data: text,
            success: () => wx.showToast({ title: title || '导入模板已复制', icon: 'none' }),
            fail: () => wx.showToast({ title: '复制失败，请重试', icon: 'none' }),
        });
    },

    onExport() {
        const payload = ledger.exportCSV(this.getScopedRecords());
        if (payload.rowCount === 0) {
            wx.showToast({ title: '当前范围没有可导出的账目', icon: 'none' });
            return;
        }
        this.sendFile(payload);
    },

    /**
     * 下载导入模板：同步写文件并同步分享；模板只含表头，
     * 发送失败（含不支持、取消）时静默复制内容，不再弹报错框。
     */
    onTemplate() {
        const payload = ledger.templateCSV();
        this.shareCsvFile(payload,
            () => this.copyTemplate(payload.csvText, '发送未完成，模板已复制'),
            () => wx.showToast({ title: '模板文件已发送', icon: 'success' }));
    },

    onTemplateCopy() {
        this.copyTemplate(ledger.templateCSV().csvText, '导入模板已复制');
    },

    onCopyCSV() {
        const payload = ledger.exportCSV(this.getScopedRecords());
        if (payload.rowCount === 0) {
            wx.showToast({ title: '当前范围没有可导出的账目', icon: 'none' });
            return;
        }
        if (payload.rowCount > MAX_COPY_ROWS) {
            wx.showModal({
                title: '内容过长',
                content: '本次共 ' + payload.rowCount + ' 笔账目，复制到剪贴板可能被截断。请改用「导出并发送 CSV 文件」，或把导出范围改成单个月份分批导出。',
                showCancel: false,
                confirmText: '知道了',
            });
            return;
        }
        wx.setClipboardData({
            data: payload.csvText,
            fail: () => wx.showToast({ title: '复制失败，请重试', icon: 'none' }),
        });
    },

    onChooseFile() {
        wx.chooseMessageFile({
            count: 1,
            type: 'file',
            extension: ['csv'],
            success: (res) => {
                const file = res.tempFiles && res.tempFiles[0];
                if (!file) {
                    return;
                }
                if (file.size > C.MAX_IMPORT_FILE_SIZE) {
                    wx.showToast({ title: '文件过大，请拆分后导入', icon: 'none' });
                    return;
                }
                // 不指定 encoding，拿到原始字节后自行识别 UTF-8 / UTF-16 / ANSI(GBK)。
                // 微信底层按 utf8 解码 GBK 文件会返回空串，直接读文本会误报「文件内容为空」。
                wx.getFileSystemManager().readFile({
                    filePath: file.path,
                    success: (read) => {
                        const decoded = csvEncoding.decodeCsvFile(read.data);
                        const text = decoded.text;
                        if (!text) {
                            wx.showToast({ title: '文件内容为空或编码无法识别', icon: 'none' });
                            return;
                        }
                        const result = ledger.previewCSV(text);
                        if (result.error) {
                            wx.showToast({ title: result.error.message, icon: 'none' });
                            return;
                        }
                        this.pendingText = text;
                        this.setData({
                            importStage: 'preview',
                            hasReport: true,
                            report: result.data,
                            fileName: file.name,
                            encodingLabel: decoded.label,
                        });
                    },
                    fail: () => wx.showToast({ title: '文件读取失败', icon: 'none' }),
                });
            },
            fail: () => wx.showToast({ title: '未选择文件', icon: 'none' }),
        });
    },

    onCancelImport() {
        this.pendingText = '';
        this.setData({
            importStage: 'idle', hasReport: false, report: null,
            fileName: '', encodingLabel: '',
        });
    },

    onConfirmImport() {
        if (!this.pendingText || this.data.importing) {
            return;
        }
        this.setData({ importing: true });
        ledger.importFromCSV(this.pendingText).then((result) => {
            this.setData({ importing: false });
            if (result.error) {
                wx.showModal({
                    title: '导入未完成',
                    content: result.error.message,
                    showCancel: false,
                    confirmText: '知道了',
                });
                return;
            }
            const report = result.data;
            this.setData({ importStage: 'done', hasReport: true, report: report });
            this.render();
            const lines = [
                '本次新增 ' + report.added + ' 笔，重复跳过 ' + report.duplicated
                    + ' 笔，无效跳过 ' + report.invalid + ' 行。',
                '账本现有 ' + ledger.getRecords().length + ' 笔账目。',
            ];
            if (report.added === 0) {
                lines.push('没有新增账目：这些行账本里已存在，不需要重复导入。');
            } else {
                // 几千行历史账目导入后，流水页默认只显示当月，容易被误认为「没导进去」
                lines.push('历史账目请在「流水」切换月份，或到「账单」按年份 / 月份查看。');
            }
            wx.showModal({
                title: report.added > 0 ? '导入完成' : '没有新增账目',
                content: lines.join(''),
                showCancel: false,
                confirmText: '知道了',
            });
        });
    },
});
