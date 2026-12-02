'use strict';

/**
 * 钱途何在 · 微信一键登录
 * wx.login 取临时凭证 -> 托管云换取会话。端侧不接触 AppSecret、不保存 openid 作为凭据。
 * AppID 从运行时读取：试用版与正式版是不同小程序，不能硬编码。
 */

const { cloud } = require('./cloud');

function logFailure(stage, message) {
    console.error('[钱途何在] login failed', JSON.stringify({
        stage: stage,
        message: String(message || '微信登录失败').slice(0, 200),
    }));
}

function friendlyMessage(message) {
    const text = String(message || '').trim();
    if (text.indexOf('未授权') >= 0 || text.indexOf('绑定') >= 0 || /authoriz/i.test(text)) {
        return '当前小程序尚未授权给 WorkBuddy，请在预览面板「分享」中绑定已有小程序；或切换为本机账本。';
    }
    return text || '微信登录失败，请重试';
}

function runtimeAppid() {
    try {
        if (typeof wx.getAccountInfoSync === 'function') {
            const info = wx.getAccountInfoSync();
            if (info && info.miniProgram) {
                return info.miniProgram.appId || '';
            }
        }
    } catch (error) {
        logFailure('runtime-appid', '读取小程序 AppID 失败');
    }
    return '';
}

function fetchCode() {
    return new Promise(function (resolve, reject) {
        if (typeof wx.login !== 'function') {
            reject(new Error('请在微信中打开小程序后登录'));
            return;
        }
        wx.login({
            success: function (res) {
                if (res && res.code) {
                    resolve(res.code);
                } else {
                    logFailure('wx.login', '微信登录凭证为空');
                    reject(new Error('微信登录凭证获取失败，请重试'));
                }
            },
            fail: function (error) {
                logFailure('wx.login', (error && error.errMsg) || 'wx.login 调用失败');
                reject(new Error('微信登录失败，请重试'));
            },
        });
    });
}

async function signIn() {
    let code;
    try {
        code = await fetchCode();
    } catch (error) {
        return { data: null, error: { message: friendlyMessage(error && error.message) } };
    }

    const appid = runtimeAppid();
    if (!appid || appid === 'touristappid') {
        logFailure('runtime-appid', '未配置有效的小程序 AppID');
        return { data: null, error: { message: '请先绑定已授权的微信小程序 AppID，或切换为本机账本' } };
    }

    try {
        const result = await cloud.auth.signInWithWechat(code, appid);
        if (!result || result.error) {
            return {
                data: null,
                error: { message: friendlyMessage(result && result.error && result.error.message) },
            };
        }
        return { data: result.data, error: null };
    } catch (error) {
        logFailure('wechat-login-handler', (error && error.message) || '微信登录异常');
        return { data: null, error: { message: friendlyMessage(error && error.message) } };
    }
}

async function getSession() {
    try {
        return await cloud.auth.getSession();
    } catch (error) {
        return { data: null, error: error };
    }
}

async function signOut() {
    return cloud.auth.signOut();
}

module.exports = { signIn, getSession, signOut, runtimeAppid };
