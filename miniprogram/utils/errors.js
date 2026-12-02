'use strict';

/**
 * 钱途何在 · 统一返回契约
 *
 * 所有数据层与业务层方法均返回 Promise<{ data, error }>，不会 reject。
 * error 形如 { code, message }，页面可直接展示 error.message。
 */

const DEFAULT_MESSAGES = {
    INVALID_PAYLOAD: '没有可提交的字段',
    INVALID_ID: '缺少记录编号',
    NOT_FOUND_OR_FORBIDDEN: '记录不存在或无权修改',
    CLIENT_EXCEPTION: '本地处理失败，请重试',
    CLOUD_UNAVAILABLE: '云端服务暂不可用，请稍后重试',
    NO_OPENID: '尚未登录微信账号，请在「设置 → 家庭设置」登录后使用共享账本',
    NO_FAMILY: '尚未加入家庭账本，请到「设置 → 家庭设置」创建或加入账本',
    NO_PERMISSION: '你不是该家庭成员，无权访问此账本',
    INVITE_CODE_INVALID: '家庭码无效，请输入 6 位数字并向家人确认',
    LOCAL_JOIN_UNSUPPORTED: '本机账本无法加入他人家庭，请切换为云端共享模式',
    FAMILY_NOT_EMPTY: '当前账本还有账目或其他成员，请先确认切换方式',
    NO_RECORD_PERMISSION: '只能修改或删除自己记录的账目；家庭创建者可以管理全部账目',
    NO_FAMILY_OWNER: '仅家庭创建者可以审核加入申请',
    ALREADY_IN_FAMILY: '你已经在这个账本里，无需重复申请',
    JOIN_NOT_APPROVED: '加入申请尚未得到家庭创建者同意，请等待或重新申请',
    JOIN_REQUEST_PENDING: '申请已提交，请等待家庭创建者同意',
    JOIN_REQUEST_REJECTED: '家庭创建者已拒绝本次申请，可重新提交',
    JOIN_REQUEST_NOT_FOUND: '加入申请不存在或已处理',
    MEMBER_HAS_RECORDS: '该成员已有账目，请先删除或转移其账目',
    DUPLICATE_MEMBER: '家庭中已存在同名成员',
    DUPLICATE_CATEGORY: '该收支类型下已存在同名分类',
    CATEGORY_IN_USE: '该分类已被账目使用，暂不能删除',
    CATEGORY_HAS_CHILDREN: '该一级标签下还有二级标签，暂不能删除',
    CATEGORY_NEEDS_TRANSFER: '该分类下已有记录，请选择要转移到的分类',
    CATEGORY_NO_TARGET: '没有可承接记录的其他分类，请先新增一个分类',
    CATEGORY_LAST_PRIMARY: '请至少保留一个一级标签，可先新增其它一级标签再删除',
    SERVER_EXCEPTION: '服务处理失败，请稍后重试',
};

function success(data) {
    return { data: data === undefined ? null : data, error: null };
}

function failure(code, message) {
    return {
        data: null,
        error: {
            code,
            message: message || DEFAULT_MESSAGES[code] || '操作失败',
        },
    };
}

/** 包装异步执行，任何异常都转换为标准错误对象 */
function guard(executor) {
    return Promise.resolve()
        .then(executor)
        .catch(function (error) {
            return failure('CLIENT_EXCEPTION', error && error.message ? error.message : String(error));
        });
}

/** 判断返回值是否成功 */
function isOk(result) {
    return !!(result && !result.error);
}

module.exports = { success, failure, guard, isOk, DEFAULT_MESSAGES };
