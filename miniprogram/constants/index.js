'use strict';

/**
 * 钱途何在 · 全局常量
 *
 * 本文件是全项目唯一的名称、字段、入口与文件格式定义来源。
 * 页面、服务层、云端映射、CSV 导入导出均引用此处，避免名称与字段前后不一致。
 */

// ---------------------------------------------------------------------------
// 产品标识（全项目统一使用「钱途何在」）
// ---------------------------------------------------------------------------
const APP_NAME = '钱途何在';
const APP_SLOGAN = '记清每一笔，花着不烧心';
// 内部技术标识：本地存储 key 前缀。产品更名时保持不变，否则既有本机账本将不可读。
const APP_SLUG = 'yijiazhang';
// 家庭名不拼产品名前缀：设置页、家庭页统一显示为「我的家」。
const DEFAULT_FAMILY_NAME = '我的家';
const DEFAULT_MEMBER_NAME = '我';

// ---------------------------------------------------------------------------
// CSV 文件格式（表头顺序即导出顺序）
// 账目在数据库里就把分类拆成 primaryCategory / secondaryCategory 两个独立字段，
// 因此导出与导入模板统一使用 7 列；历史 6 列（单个「分类」列）文件仍可导入。
// category 仍保存实际记账的标签名（二级优先、一级次之），用于展示与去重指纹。
// ---------------------------------------------------------------------------
const CSV_HEADERS = ['日期', '类型', '金额', '一级分类', '二级分类', '成员', '备注'];
const CSV_LEGACY_HEADERS = ['日期', '类型', '金额', '分类', '成员', '备注'];
const CSV_FILE_PREFIX = '钱途何在_账目_';
const CSV_BOM = '\uFEFF';
const CSV_LINE_BREAK = '\r\n';

// ---------------------------------------------------------------------------
// 账目字段与取值
// ---------------------------------------------------------------------------

/** 内部数据模型字段名（金额单位：分，整数） */
const RECORD_FIELDS = {
    id: '_id',
    familyId: 'familyId',
    date: 'date',
    type: 'type',
    amount: 'amount',
    category: 'category',
    primaryCategory: 'primaryCategory',
    secondaryCategory: 'secondaryCategory',
    memberId: 'memberId',
    memberName: 'memberName',
    note: 'note',
    signature: 'signature',
    createdBy: 'createdBy',
    createdAt: 'createdAt',
    updatedAt: 'updatedAt',
};

const TYPES = {
    INCOME: 'income',
    EXPENSE: 'expense',
};

/** 内部值 -> CSV 文本值 */
const TYPE_LABELS = {
    income: '收入',
    expense: '支出',
};

/** CSV 文本值 -> 内部值（同时兼容英文写法，导出始终使用中文） */
const TYPE_LABEL_TO_VALUE = {
    '收入': 'income',
    income: 'income',
    '支出': 'expense',
    expense: 'expense',
};

// ---------------------------------------------------------------------------
// 分类标签：一级 / 二级层级
// ---------------------------------------------------------------------------
const CATEGORY_LEVEL = {
    PRIMARY: 1,
    SECONDARY: 2,
};

/**
 * 默认分类树。数组顺序即展示顺序；只有一级带 icon（图标 id，见 CATEGORY_ICON_FILES），
 * 二级标签不显示图标。一级 name 与二级 name 在同一收支类型内全局唯一，
 * 因此账目里的 category 名称可以无歧义地反查所属一级标签。
 *
 * 支出树按用户约定的 8 个一级标签维护。原清单中「服装」「保健品」分别出现在两个
 * 一级下、「游戏」在休闲里重复一次；为满足上述唯一性，孩子下的标签统一加「孩子」
 * 前缀，重复的「游戏」只保留一次。「其他」是允许直接记账、不带二级标签的一级分类。
 * 收入树未指定，沿用原有 7 类。所有默认分类与自建标签同权，均可改名 / 删除。
 *
 * 二级标签的稳定 key 由其在 children 中的位置决定，因此新增标签一律追加到数组末尾，
 * 避免已有账本里同 key 的行被重新解释成别的名称；展示顺序由 sortOrder 单独控制，
 * 「XX其它」恒排在该一级最后，新追加的标签会显示在它前面。
 */
const DEFAULT_CATEGORY_TREE = {
    expense: [
        { name: '餐饮', icon: 'dining', children: ['三餐', '大餐', '零食', '饮品'] },
        { name: '日常', icon: 'daily', children: ['超市', '汽车相关', '房屋相关', '宠物', '话费', '房贷', '房租', '服装', '美发', '护肤', '烟酒', '大件', '进修', '日常其它'] },
        { name: '交通', icon: 'transport', children: ['公共交通', '停车费', '充电', '加油', '打车', '共享单车', '火车', '机票', '交通其它'] },
        { name: '孩子', icon: 'baby', children: ['孩子日用品', '孩子服装', '孩子食物', '孩子奶粉', '孩子玩具', '孩子保健品', '孩子医疗', '孩子其它'] },
        { name: '医疗', icon: 'medical', children: ['药品', '保健品', '治疗费', '医疗其它'] },
        { name: '人情', icon: 'social', children: ['请客', '礼金', '红包', '礼物', '孝敬家长', '人情其它'] },
        { name: '休闲', icon: 'leisure', children: ['按摩', '电影', '旅游', '酒店', '游戏', '电子产品', '休闲其它', '运动'] },
        { name: '其他', icon: 'misc', children: [] },
    ],
    income: [
        { name: '工资', icon: 'salary', children: ['基本工资', '绩效', '加班费'] },
        { name: '奖金', icon: 'bonus', children: ['年终奖', '项目奖'] },
        { name: '兼职', icon: 'parttime', children: ['稿费', '零工'] },
        { name: '理财', icon: 'invest', children: ['利息', '基金', '股息'] },
        { name: '红包', icon: 'gift', children: ['微信红包', '礼金', '转账'] },
        { name: '报销', icon: 'receipt', children: ['差旅', '餐补'] },
        { name: '其他', icon: 'misc', children: ['其他收入', '未分类收入'] },
    ],
};

/**
 * 已有账本的默认分类升级口径：历史默认名 -> 当前默认名（含一级标签）。
 * 2026-11-29 把「瓜瓜」一级及其 8 个二级统一改成「孩子」；这里同时列出更早的
 * V1 旧名（日用品 / 食物 / 奶粉 / 玩具等），让从未执行过上一轮升级的旧账本也能
 * 一次补齐。「孩子医疗」「孩子其它」既是 V1 旧名也是当前名，因此无需列入。
 * 只对「按稳定 key 找到、且名称仍是历史默认值」的系统分类生效；用户自行改名或
 * 自建的同名标签不会被覆盖。启动时幂等执行，保留全部自定义标签。
 * 注意：不能把「服装」「保健品」列入——它们是「日常」「医疗」下的合法标签。
 */
const DEFAULT_CATEGORY_UPGRADES = {
    expense: {
        '瓜瓜': '孩子',
        '日用品': '孩子日用品', '瓜瓜日用品': '孩子日用品',
        '瓜瓜服装': '孩子服装',
        '食物': '孩子食物', '瓜瓜食物': '孩子食物',
        '奶粉': '孩子奶粉', '瓜瓜奶粉': '孩子奶粉',
        '玩具': '孩子玩具', '瓜瓜玩具': '孩子玩具',
        '瓜瓜保健品': '孩子保健品',
        '瓜瓜医疗': '孩子医疗',
        '瓜瓜其它': '孩子其它',
    },
    income: {},
};

/**
 * 旧默认支出标签 -> 新默认标签的迁移口径。
 * 用于「恢复默认分类」时把历史账目改写到新树，也用于 CSV 导入兼容旧文件。
 * 未列出的名称统一归入该收支类型的「其他」一级分类。
 */
const LEGACY_CATEGORY_ALIASES = {
    expense: Object.assign({
        '早餐': '三餐', '午餐': '三餐', '晚餐': '三餐', '外卖': '三餐', '饮料': '饮品',
        '清洁': '日常其它', '快递': '日常其它',
        '公交地铁': '公共交通', '停车': '停车费', '车票': '火车',
        '水电': '房屋相关', '物业': '房屋相关', '维修': '房屋相关',
        // 「运动」已成为休闲下的正式二级标签，历史「运动」账目按同名保留处理
        '挂号': '治疗费', '体检': '治疗费',
        '学费': '进修', '书籍': '进修', '培训': '进修',
        '衣服': '服装', '鞋包': '服装', '美妆': '护肤',
        '日用': '日常', '居住': '日常', '娱乐': '休闲', '教育': '日常', '服饰': '日常',
        '其他支出': '其他', '未分类': '其他',
    }, DEFAULT_CATEGORY_UPGRADES.expense),
    income: Object.assign({}, DEFAULT_CATEGORY_UPGRADES.income),
};

const CATEGORY_COLORS = {
    // 支出：8 个一级标签
    '餐饮': '#F0845A', '日常': '#4C8BF5', '交通': '#59B57C', '孩子': '#E0A23C',
    '医疗': '#4FA9B8', '人情': '#D96C86', '休闲': '#A977E0', '其他': '#8A9099',
    // 收入 / 历史标签沿用原配色，避免旧账目头像颜色变化
    '瓜瓜': '#E0A23C', '日用': '#4C8BF5', '居住': '#A977E0', '娱乐': '#E0A23C', '教育': '#7A8BA8',
    '服饰': '#B07BD6', '工资': '#2E9E6B', '奖金': '#E0A23C', '兼职': '#4C8BF5',
    '理财': '#A977E0', '红包': '#D96C86', '报销': '#4FA9B8',
};

/** 新增自定义标签时循环取色 */
const CATEGORY_PALETTE = [
    '#F0845A', '#4C8BF5', '#59B57C', '#A977E0', '#E0A23C',
    '#4FA9B8', '#D96C86', '#7A8BA8', '#2E9E6B', '#B07BD6',
];

/**
 * 由默认树生成扁平名称清单。
 * C.CATEGORIES 保留给「尚未加载自定义分类」时的校验回退（如离线单测、CSV 预检兜底）。
 */
const CATEGORIES = { income: [], expense: [] };
Object.keys(DEFAULT_CATEGORY_TREE).forEach(function (type) {
    DEFAULT_CATEGORY_TREE[type].forEach(function (primary) {
        CATEGORIES[type].push(primary.name);
        primary.children.forEach(function (name) {
            CATEGORIES[type].push(name);
        });
    });
});

/** 一级分类的稳定字形，用于分类宫格与流水头像；未登记时取名称首字 */
const CATEGORY_GLYPHS = {
    // 支出：8 个一级标签
    '餐饮': '食', '日常': '日', '交通': '行', '孩子': '孩',
    '医疗': '医', '人情': '礼', '休闲': '闲', '其他': '其',
    // 收入 / 历史标签
    '瓜瓜': '瓜', '日用': '用', '居住': '住', '娱乐': '乐', '教育': '学', '服饰': '衣',
    '工资': '薪', '奖金': '奖', '兼职': '兼', '理财': '财',
    '红包': '包', '报销': '报',
};

function categoryGlyph(name) {
    const text = String(name || '').trim();
    if (CATEGORY_GLYPHS[text]) {
        return CATEGORY_GLYPHS[text];
    }
    return text ? Array.from(text)[0] : '·';
}

// ---------------------------------------------------------------------------
// 一级分类图标：白色线性 PNG（透明底），放进页面的彩色圆底里显示
// ---------------------------------------------------------------------------
/**
 * 只给一级分类设计图标；二级标签在任何页面都不显示图标
 * （记一笔 / 流水 / 账单回退名称首字，汇总 / 分类管理回退纯色圆点）。
 * 图标绑定在默认树的稳定位置（key = type:序号:0）上，所以用户把系统分类改名后
 * 图标不会丢；自定义一级分类没有专属图标，页面回退显示名称首字。
 * 图片由 tools/gen_category_icons.py 生成，改样式请改脚本后重跑，不要手改 PNG。
 */
const CATEGORY_ICON_FILES = {
    dining: '/assets/category/dining.png',
    daily: '/assets/category/daily.png',
    transport: '/assets/category/transport.png',
    baby: '/assets/category/baby.png',
    medical: '/assets/category/medical.png',
    social: '/assets/category/social.png',
    leisure: '/assets/category/leisure.png',
    misc: '/assets/category/misc.png',
    salary: '/assets/category/salary.png',
    bonus: '/assets/category/bonus.png',
    parttime: '/assets/category/parttime.png',
    invest: '/assets/category/invest.png',
    gift: '/assets/category/gift.png',
    receipt: '/assets/category/receipt.png',
};

/** 历史默认一级标签的图标兜底，避免旧账目头像退回成文字 */
const LEGACY_CATEGORY_ICONS = {
    '瓜瓜': 'baby', // 改名为「孩子」前的历史一级名，旧账目仍取小婴儿图标
    '日用': 'daily', '居住': 'daily', '娱乐': 'leisure',
    '教育': 'misc', '服饰': 'daily',
};

/** 一级分类名 -> 图标路径；自定义标签与二级标签返回空串，由页面回退文字 */
function categoryIcon(name, type) {
    const text = String(name || '').trim();
    if (!text) return '';
    const types = type ? [type] : Object.keys(DEFAULT_CATEGORY_TREE);
    for (let i = 0; i < types.length; i += 1) {
        const list = DEFAULT_CATEGORY_TREE[types[i]] || [];
        for (let j = 0; j < list.length; j += 1) {
            if (list[j].name === text) {
                return CATEGORY_ICON_FILES[list[j].icon] || '';
            }
        }
    }
    return CATEGORY_ICON_FILES[LEGACY_CATEGORY_ICONS[text]] || '';
}

/** 稳定 key（type:序号:0）-> 图标路径；改名后仍取到同一图标 */
function categoryIconByKey(key) {
    const parts = String(key || '').split(':');
    if (parts.length !== 3 || parts[2] !== '0' || !/^\d+$/.test(parts[1])) {
        return '';
    }
    const list = DEFAULT_CATEGORY_TREE[parts[0]] || [];
    const node = list[Number(parts[1]) - 1];
    return node ? (CATEGORY_ICON_FILES[node.icon] || '') : '';
}

/** 名称 -> 颜色；未登记的名称按稳定哈希落到调色板，保证自定义标签也有稳定颜色 */
function categoryColor(name) {
    const text = String(name || '');
    if (CATEGORY_COLORS[text]) {
        return CATEGORY_COLORS[text];
    }
    let hash = 0;
    for (let i = 0; i < text.length; i += 1) {
        hash = (Math.imul(hash, 31) + text.charCodeAt(i)) >>> 0;
    }
    return CATEGORY_PALETTE[hash % CATEGORY_PALETTE.length];
}

const MEMBER_COLORS = [
    '#F0845A', '#4C8BF5', '#59B57C', '#A977E0',
    '#E0A23C', '#4FA9B8', '#D96C86', '#7A8BA8',
];

// ---------------------------------------------------------------------------
// 设置入口（唯一命名来源：tab 文案、菜单标题、页面标题、跳转路径）
// ---------------------------------------------------------------------------
const SETTINGS_TAB_TEXT = '设置';
const SETTINGS_TITLE = '设置';
const SETTINGS_ENTRIES = {
    family: {
        key: 'family',
        title: '家庭设置',
        desc: '家庭码、成员管理、云端共享',
        path: '/pages/family/family',
        pageTitle: '钱途何在 · 家庭设置',
    },
    categories: {
        key: 'categories',
        title: '分类管理',
        desc: '一级标签与二级标签的层级维护',
        path: '/pages/categories/categories',
        pageTitle: '钱途何在 · 分类管理',
    },
    data: {
        key: 'data',
        title: '数据传输',
        desc: 'CSV 导出、模板下载与导入',
        path: '/pages/data/data',
        pageTitle: '钱途何在 · 数据传输',
    },
};

// ---------------------------------------------------------------------------
// 底部导航（自定义 tabBar 的唯一结构来源）
// 参考主流记账 App：两侧各两个 tab，中间为凸起的「记一笔」圆按钮。
// app.json 的 tabBar.list 必须与此处非 action 项的顺序与路径保持一致。
// ---------------------------------------------------------------------------
const BRAND_YELLOW = '#FFC933';
const TAB_INDEX = { index: 0, stats: 1, add: 2, bills: 3, settings: 4 };
const TAB_BAR_ITEMS = [
    {
        key: 'index', text: '流水', pagePath: 'pages/index/index',
        icon: 'assets/tab/list.png', activeIcon: 'assets/tab/list-on.png',
    },
    {
        key: 'stats', text: '汇总', pagePath: 'pages/stats/stats',
        icon: 'assets/tab/stats.png', activeIcon: 'assets/tab/stats-on.png',
    },
    {
        key: 'add', text: '记一笔', pagePath: 'pages/record/record', action: true,
    },
    {
        key: 'bills', text: '账单', pagePath: 'pages/bills/bills',
        icon: 'assets/tab/bills.png', activeIcon: 'assets/tab/bills-on.png',
    },
    {
        key: 'settings', text: SETTINGS_TAB_TEXT, pagePath: 'pages/settings/settings',
        icon: 'assets/tab/settings.png', activeIcon: 'assets/tab/settings-on.png',
    },
];

/** 记一笔页的快捷备注（纯文本提示，不绑定分类名），点击即填入 */
const QUICK_NOTES = ['三餐', '大餐', '超市', '打车', '加油', '话费', '房租', '奶粉'];

/**
 * 家庭名归一化：早期版本把产品名拼进默认家庭名（形如「产品名·我的家」），
 * 现在统一显示为「我的家」；用户自行改过的名称原样保留，不做任何替换。
 */
function normalizeFamilyName(name) {
    const text = String(name === undefined || name === null ? '' : name).trim();
    if (!text) {
        return DEFAULT_FAMILY_NAME;
    }
    const parts = text.split('·');
    if (parts.length === 2 && parts[0] && parts[1] === DEFAULT_FAMILY_NAME) {
        return DEFAULT_FAMILY_NAME;
    }
    return text;
}

// ---------------------------------------------------------------------------
// 约束
// ---------------------------------------------------------------------------
const NOTE_MAX_LENGTH = 100;
const MEMBER_NAME_MAX_LENGTH = 12;
const CATEGORY_NAME_MAX_LENGTH = 10;
// 单次导入行数上限放宽到 5000：账目读取改为分页拉全量后，
// 几千行的完整 CSV 可以直接一次导入，不必再手工拆成 1000 行一份。
// 写入时按 IMPORT_BATCH_SIZE 分批请求，避免单次请求体过大。
const MAX_IMPORT_ROWS = 5000;
const IMPORT_BATCH_SIZE = 400;
const MAX_IMPORT_FILE_SIZE = 2 * 1024 * 1024;
const INVITE_CODE_LENGTH = 6;
const RECENT_CATEGORY_LIMIT = 8;

module.exports = {
    APP_NAME,
    APP_SLOGAN,
    APP_SLUG,
    DEFAULT_FAMILY_NAME,
    DEFAULT_MEMBER_NAME,
    normalizeFamilyName,
    CSV_HEADERS,
    CSV_LEGACY_HEADERS,
    CSV_FILE_PREFIX,
    CSV_BOM,
    CSV_LINE_BREAK,
    RECORD_FIELDS,
    TYPES,
    TYPE_LABELS,
    TYPE_LABEL_TO_VALUE,
    CATEGORY_LEVEL,
    DEFAULT_CATEGORY_TREE,
    DEFAULT_CATEGORY_UPGRADES,
    LEGACY_CATEGORY_ALIASES,
    CATEGORIES,
    CATEGORY_COLORS,
    CATEGORY_PALETTE,
    CATEGORY_GLYPHS,
    CATEGORY_ICON_FILES,
    categoryColor,
    categoryGlyph,
    categoryIcon,
    categoryIconByKey,
    MEMBER_COLORS,
    SETTINGS_TAB_TEXT,
    SETTINGS_TITLE,
    SETTINGS_ENTRIES,
    BRAND_YELLOW,
    TAB_INDEX,
    TAB_BAR_ITEMS,
    QUICK_NOTES,
    NOTE_MAX_LENGTH,
    MEMBER_NAME_MAX_LENGTH,
    CATEGORY_NAME_MAX_LENGTH,
    MAX_IMPORT_ROWS,
    IMPORT_BATCH_SIZE,
    MAX_IMPORT_FILE_SIZE,
    INVITE_CODE_LENGTH,
    RECENT_CATEGORY_LIMIT,
};
