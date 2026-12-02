'use strict';

/**
 * 已停用 · 微信云开发后端（早期方案，仅供追溯）
 *
 * 「钱途何在」现在默认使用 WorkBuddy 托管云：services/hosted-backend.js。
 * 托管云由平台自动开通，不需要云开发环境 ID，也不需要部署云函数。
 * 本文件与 cloudfunctions/ 目录不再被 services/backend.js 引用，也不参与打包；
 * 保留文件名只是为了避免旧工程里的引用路径失效。
 */

module.exports = {
    mode: 'deprecated',
    call: function () {
        return Promise.resolve({
            data: null,
            error: { code: 'CLOUD_UNAVAILABLE', message: '该后端已停用，请使用托管云或本机账本' },
        });
    },
};
