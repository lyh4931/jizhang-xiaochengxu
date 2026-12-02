'use strict';

/**
 * 钱途何在 · 托管云公开配置
 *
 * 由 workbuddy_cloud_service 激活托管云应用时返回的 publicConfig 原样落地。
 * 这里的端点是应用级凭据，小程序显示名变更不影响其值，无需随更名改动。
 * 仅含面向端侧的公开值，不含任何密钥；重新激活应用时以返回值更新本文件。
 * 小程序的 endpoint 是必填项（没有 location.origin 同源兜底），不可省略。
 */

module.exports = {
    resourceId: 'wbcs_ryLcwJc261QIm566PYYsLP',
    endpoint: 'https://mp-api.app.workbuddy.host',
    publishableKey: 'wbpk_x3087m6ajxpVOYHrScvyqF_KTJ1POGE6TLz5kXIkdMR789Zih08u5X6',
    workBuddyOAuthClientId: 'cb_jq6QyEPkOkJXPcpz0JxS_wbapp_x3087m6ajxpVOYHrScvyqF',
};
