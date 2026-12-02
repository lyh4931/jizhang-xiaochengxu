'use strict';

/**
 * 钱途何在 · 运行配置
 *
 * 运行模式：
 *   - 'hosted'：WorkBuddy 托管云（默认）。云端由平台自动开通，家人跨设备共用一个账本，
 *               无需用户填写微信云开发环境 ID，也无需部署云函数。
 *   - 'local' ：本机账本（wx.storage）。功能完整，但数据只保存在当前设备。
 *
 * 两种模式共用 call(action, payload) -> Promise<{ data, error }> 契约，
 * 数据字段、CSV 表头与业务规则完全一致，仅数据存放位置不同。
 */

const { APP_SLUG } = require('../constants/index');

module.exports = {
    MODE: 'hosted',

    // 托管云数据库表名（RLS 按 family_code + 成员关系隔离）
    // categories 保存两级分类标签：level=1 一级，level=2 二级并指向 parent_key
    COLLECTIONS: {
        families: 'yjz_families',
        members: 'yjz_family_members',
        records: 'yjz_ledger_records',
        categories: 'yjz_categories',
        // 加入申请：申请人提交，家庭创建者审批通过后才能成为成员
        joinRequests: 'yjz_join_requests',
    },

    STORAGE_PREFIX: APP_SLUG + ':',

    // 托管云账目分页：单页条数 + 全量拉取的安全上限。
    // 账目不能只取「按日期倒序的前 N 条」：账本一大，旧账目会既看不见，
    // 导入去重也会因快照不全而把它们当成新账目重复写入。
    PAGE_SIZE: 1000,
    MAX_RECORD_ROWS: 50000,
};
