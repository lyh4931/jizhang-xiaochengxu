"""钱途何在 · 工程一致性自检。

用法：python tools/validate_project.py
检查：严格 JSON、页面文件齐备、tabBar 资源、require 路径、WXML 事件处理函数、
      原生标签约束、产品命名与 CSV 表头一致性、托管云配置与 AppID、
      设置入口归并、两级分类层级与跳转关系。
"""

import glob
import json
import os
import re
import sys

ROOT = os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)), ".."))
errors = []
warnings = []


def read(path):
    with open(path, "r", encoding="utf-8") as handle:
        return handle.read()


def rel(path):
    return os.path.relpath(path, ROOT).replace("\\", "/")


def walk(extension, skip=()):
    result = []
    for dirpath, dirnames, filenames in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames
                       if d not in (".workbuddy", "node_modules", "miniprogram_npm")]
        if any(part in dirpath for part in skip):
            continue
        for name in filenames:
            if name.endswith(extension):
                result.append(os.path.join(dirpath, name))
    return result


# 1. 严格 JSON
json_files = walk(".json")
for path in json_files:
    try:
        json.loads(read(path))
    except Exception as exc:
        errors.append("JSON 解析失败 %s: %s" % (rel(path), exc))

# 2. app.json 页面与 tabBar
app_path = os.path.join(ROOT, "app.json")
app = json.loads(read(app_path))
pages = app.get("pages", [])
if not pages:
    errors.append("app.json pages 不能为空")
if app.get("lazyCodeLoading") != "requiredComponents":
    errors.append("app.json 缺少 lazyCodeLoading: requiredComponents")
for page in pages:
    for ext in (".js", ".wxml", ".json", ".wxss"):
        target = os.path.join(ROOT, page + ext)
        if not os.path.isfile(target):
            errors.append("页面缺少文件: %s%s" % (page, ext))
for item in app.get("tabBar", {}).get("list", []):
    if item.get("pagePath") not in pages:
        errors.append("tabBar pagePath 未在 pages 声明: %s" % item.get("pagePath"))
    for key in ("iconPath", "selectedIconPath"):
        if key in item and not os.path.isfile(os.path.join(ROOT, item[key])):
            errors.append("tabBar 图标不存在: %s" % item[key])

# 3. require 相对路径
for path in walk(".js"):
    source = read(path)
    for module in re.findall(r"require\(['\"](\.[^'\"]+)['\"]\)", source):
        base = os.path.normpath(os.path.join(os.path.dirname(path), module))
        if not (os.path.isfile(base + ".js") or os.path.isfile(os.path.join(base, "index.js"))):
            errors.append("require 路径不存在: %s -> %s" % (rel(path), module))

# 4. WXML 事件处理函数 + 原生约束
handler_pattern = re.compile(r"\b(?:bind|catch)(?:tap|change|input|confirm|blur)\s*=\s*\"([A-Za-z_$][\w$]*)\"")
for path in walk(".wxml"):
    source = read(path)
    js_path = path[:-5] + ".js"
    js_source = read(js_path) if os.path.isfile(js_path) else ""
    for name in set(handler_pattern.findall(source)):
        if not re.search(r"(?:^|\s)(?:async\s+)?" + re.escape(name) + r"\s*\(", js_source):
            errors.append("WXML 事件无对应方法: %s -> %s" % (rel(path), name))
    for tag in ("div", "span", "p", "a"):
        if re.search(r"<" + tag + r"[\s>]", source):
            errors.append("WXML 含非原生标签 <%s>: %s" % (tag, rel(path)))
    for brace in re.findall(r"\{\{([^}]*)\}\}", source):
        if re.search(r"\b[A-Za-z_$][\w$]*\s*\(", brace):
            errors.append("WXML 表达式中不允许函数调用: %s -> {{%s}}" % (rel(path), brace.strip()))
    for tag in ("view", "block", "picker", "textarea", "text", "button"):
        opens = len(re.findall(r"<" + tag + r"(?=[\s>])", source))
        closes = len(re.findall(r"</" + tag + r">", source))
        if opens != closes:
            errors.append("标签未配对 <%s> 开=%d 闭=%d: %s" % (tag, opens, closes, rel(path)))

# 5. 命名与格式一致性
all_text = "\n".join(read(path) for path in walk(".js") + walk(".wxml") + walk(".json"))
for stale in ("WorkBuddy 小程序", "workbuddy-native-basic", "开始构建你的小程序", "原生基础工程已就绪"):
    if stale in all_text:
        errors.append("残留模板文案: %s" % stale)
constants = read(os.path.join(ROOT, "constants", "index.js"))
headers = re.search(r"const CSV_HEADERS = \[([^\]]+)\]", constants)
if not headers or [x.strip().strip("'\"") for x in headers.group(1).split(",")] != [
    "日期", "类型", "金额", "一级分类", "二级分类", "成员", "备注"
]:
    errors.append("CSV_HEADERS 应为 7 列（一级分类 / 二级分类两列）")
legacy_headers = re.search(r"const CSV_LEGACY_HEADERS = \[([^\]]+)\]", constants)
if not legacy_headers or [x.strip().strip("'\"") for x in legacy_headers.group(1).split(",")] != [
    "日期", "类型", "金额", "分类", "成员", "备注"
]:
    errors.append("CSV_LEGACY_HEADERS 应为旧版 6 列，否则历史 CSV 无法导入")
if "const APP_NAME = '钱途何在';" not in constants:
    errors.append("constants.APP_NAME 应为「钱途何在」")
if "const CSV_FILE_PREFIX = '钱途何在_账目_';" not in constants:
    errors.append("CSV 导出文件名前缀未同步产品名")
# APP_SLUG 是本地存储 key 前缀，属内部技术标识，更名时改动会读不到既有本机账本
if "const APP_SLUG = 'yijiazhang';" not in constants:
    errors.append("APP_SLUG（本地存储前缀）被改动，将导致既有本机账本不可读")
if "CSV_HEADERS.join(',')" not in read(os.path.join(ROOT, "pages", "data", "data.js")):
    errors.append("数据页未使用统一 CSV_HEADERS 生成表头")

# 5b. 旧产品名残留扫描（拼接构造，避免本脚本自身命中）
# 产品名历经多次演进，历史名称不得再出现在工程源码中；下方以拼接方式构造旧名。
legacy_names = ("一" + "家" + "账", "前" + "途" + "何" + "在")
for legacy in legacy_names:
    stale = sorted({rel(path) for path in
                    walk(".js") + walk(".wxml") + walk(".json") + walk(".wxss") + walk(".py")
                    if legacy in read(path)})
    if stale:
        errors.append("残留旧产品名 %s: %s" % (legacy, ", ".join(stale)))

# 6. 工程 AppID 与显示名（IDE 要求真实 appid，touristappid 会被拒绝）
project_config = json.loads(read(os.path.join(ROOT, "project.config.json")))
appid = project_config.get("appid", "")
if not re.fullmatch(r"wx[0-9a-f]{16}", appid):
    errors.append("project.config.json appid 非法或仍为游客占位: %r" % appid)
if project_config.get("projectname") != "钱途何在":
    errors.append("project.config.json projectname 未同步产品名")
app_json = json.loads(read(os.path.join(ROOT, "app.json")))
if app_json.get("window", {}).get("navigationBarTitleText") != "钱途何在":
    errors.append("app.json 导航栏标题未同步产品名")
if project_config.get("miniprogramRoot") != "./":
    errors.append("project.config.json miniprogramRoot 应为 ./")
if "cloudfunctionRoot" in project_config:
    errors.append("托管云模式不应保留 cloudfunctionRoot")

# 7. 托管云接入一致性
public_config_path = os.path.join(ROOT, "config", "public-config.js")
if not os.path.isfile(public_config_path):
    errors.append("缺少 config/public-config.js（托管云 publicConfig）")
else:
    public_config = read(public_config_path)
    for key in ("endpoint", "publishableKey"):
        if key + ":" not in public_config:
            errors.append("public-config.js 缺少 %s" % key)

cloud_path = os.path.join(ROOT, "utils", "cloud.js")
if not os.path.isfile(cloud_path):
    errors.append("缺少 utils/cloud.js")
else:
    cloud_source = read(cloud_path)
    for token in (
        "createMiniProgramWorkBuddyCloud",
        "endpoint: publicConfig.endpoint",
        "publishableKey: publicConfig.publishableKey",
        "createDiagnosticWx(wx)",
    ):
        if token not in cloud_source:
            errors.append("utils/cloud.js 缺少 %s" % token)

for required in (
    os.path.join(ROOT, "utils", "workbuddy-cloud-diagnostics.js"),
    os.path.join(ROOT, "miniprogram_npm", "@tencent-ai", "workbuddy-cloud-sdk", "miniprogram.js"),
    os.path.join(ROOT, "services", "hosted-backend.js"),
):
    if not os.path.isfile(required):
        errors.append("缺少托管云依赖文件: %s" % rel(required))

privacy_files = glob.glob(os.path.join(ROOT, ".wbapp_*.privacy.json"))
if not privacy_files:
    errors.append("缺少小程序隐私清单")
else:
    try:
        payload = json.loads(read(privacy_files[0]))
        if not isinstance(payload, list) or not all(isinstance(x, dict) for x in payload):
            errors.append("隐私清单格式应为对象数组")
    except Exception as exc:
        errors.append("隐私清单 JSON 解析失败: %s" % exc)

runtime_config = read(os.path.join(ROOT, "config", "index.js"))
if "MODE: 'hosted'" not in runtime_config:
    errors.append("config/index.js 默认模式应为 hosted")
if "CLOUD_ENV" in runtime_config:
    errors.append("config/index.js 仍残留微信云开发环境 ID 配置")

# 7b. 托管云 RLS：首行成员必须可插入（防止读策略退化为只认家庭码）
schema_path = os.path.join(ROOT, "tools", "cloud_schema.sql")
if not os.path.isfile(schema_path):
    errors.append("缺少 tools/cloud_schema.sql（云端表结构与 RLS 策略未固化）")
else:
    schema = read(schema_path)
    segments = schema.split("CREATE POLICY yjz_members_read", 1)
    if len(segments) < 2 or "owner_id = auth.uid()" not in segments[1].split(";", 1)[0]:
        errors.append("yjz_members_read 缺少 owner_id 分支，首行成员插入会被 RLS 拒绝")
    for table_name in ("yjz_families", "yjz_family_members", "yjz_ledger_records", "yjz_categories"):
        if ("CREATE TABLE IF NOT EXISTS public.%s" % table_name) not in schema:
            errors.append("cloud_schema.sql 缺少表 %s" % table_name)

hosted_source = read(os.path.join(ROOT, "services", "hosted-backend.js"))
if "row-level security" not in hosted_source:
    errors.append("hosted-backend.js 未把 RLS 错误映射为可操作的提示")
if "delete().eq('code', code)" not in hosted_source:
    errors.append("hosted-backend.js 创建家庭失败时未回滚孤儿家庭")
home_js = read(os.path.join(ROOT, "pages", "index", "index.js"))
home_wxml = read(os.path.join(ROOT, "pages", "index", "index.wxml"))
if "onSignIn" not in home_js or "needSignIn" not in home_wxml:
    errors.append("流水页缺少登录失败后的重试入口")

# 8. 底部导航与设置入口归并：自定义 tabBar、菜单命名、页面标题、跳转路径
tab_bar = app.get("tabBar", {})
if tab_bar.get("custom") is not True:
    errors.append("tabBar.custom 未开启，中央凸起「记一笔」按钮无法渲染")
tab_texts = [item.get("text") for item in tab_bar.get("list", [])]
if tab_texts != ["流水", "汇总", "账单", "设置"]:
    errors.append("tabBar 应为 流水/汇总/账单/设置 四项（中间按钮不在 list 中），实际: %r" % tab_texts)
tab_paths = [item.get("pagePath") for item in tab_bar.get("list", [])]
for removed in ("pages/family/family", "pages/data/data"):
    if removed in tab_paths:
        errors.append("家庭/数据仍单列 tab，未归入设置: %s" % removed)
for required_page in (
    "pages/index/index", "pages/stats/stats", "pages/settings/settings",
    "pages/record/record", "pages/family/family",
    "pages/categories/categories", "pages/data/data",
):
    if required_page not in pages:
        errors.append("app.json pages 缺少 %s" % required_page)

entry_labels = {
    "family": ("家庭设置", "/pages/family/family", "钱途何在 · 家庭设置"),
    "categories": ("分类管理", "/pages/categories/categories", "钱途何在 · 分类管理"),
    "data": ("数据传输", "/pages/data/data", "钱途何在 · 数据传输"),
}
settings_source = read(os.path.join(ROOT, "pages", "settings", "settings.js"))
constants_source = read(os.path.join(ROOT, "constants", "index.js"))
if "C.SETTINGS_ENTRIES" not in settings_source:
    errors.append("设置页未引用 constants.SETTINGS_ENTRIES（入口命名不是单点定义）")
for key, (title, path, page_title) in entry_labels.items():
    if ("title: '%s'" % title) not in constants_source:
        errors.append("constants.SETTINGS_ENTRIES 缺少菜单标题「%s」" % title)
    if ("path: '%s'" % path) not in constants_source:
        errors.append("constants.SETTINGS_ENTRIES 缺少跳转路径 %s" % path)
    page_json = os.path.join(ROOT, path.lstrip("/") + ".json")
    if not os.path.isfile(page_json):
        errors.append("入口页面配置缺失: %s.json" % path.lstrip("/"))
    elif json.loads(read(page_json)).get("navigationBarTitleText") != page_title:
        errors.append("页面标题与设置菜单不一致: %s.json 应为「%s」" % (path.lstrip("/"), page_title))

all_js = "\n".join(read(path) for path in walk(".js"))
if "switchTab({ url: '/pages/family/family'" in all_js or "switchTab({ url: '/pages/data/data'" in all_js:
    errors.append("仍有代码用 switchTab 跳转已移出 tabBar 的家庭/数据页")
for path in set(re.findall(r"(?:navigateTo|switchTab)\(\{\s*url:\s*'([^']+)'", all_js)):
    target = path.split("?")[0].lstrip("/")
    if target not in pages:
        errors.append("跳转目标未在 pages 声明: %s" % path)

# 8b. 自定义 tabBar：五格结构、中央凸起按钮、四个 tab 页选中态同步
for component_file in ("index.js", "index.json", "index.wxml", "index.wxss"):
    if not os.path.isfile(os.path.join(ROOT, "custom-tab-bar", component_file)):
        errors.append("缺少自定义 tabBar 组件文件: custom-tab-bar/%s" % component_file)
if not os.path.isfile(os.path.join(ROOT, "tools", "test_navigation.js")):
    errors.append("缺少自定义底部导航冒烟测试 tools/test_navigation.js")
tab_component = read(os.path.join(ROOT, "custom-tab-bar", "index.js"))
if "C.TAB_BAR_ITEMS" not in tab_component or "item.action" not in tab_component:
    errors.append("自定义 tabBar 未使用单点导航结构或未处理中央按钮")
if "const TAB_INDEX = { index: 0, stats: 1, add: 2, bills: 3, settings: 4 };" not in constants_source:
    errors.append("constants.TAB_INDEX 与五格导航结构不一致")
declared_paths = re.findall(r"pagePath: '([^']+)'", constants_source)
if declared_paths != ["pages/index/index", "pages/stats/stats", "pages/record/record",
                      "pages/bills/bills", "pages/settings/settings"]:
    errors.append("constants.TAB_BAR_ITEMS 的 pagePath 顺序与导航结构不一致: %r" % declared_paths)
if tab_paths != ["pages/index/index", "pages/stats/stats", "pages/bills/bills", "pages/settings/settings"]:
    errors.append("app.json tabBar.list 与五格导航的非按钮项不一致: %r" % tab_paths)
if "action: true" not in constants_source or "BRAND_YELLOW" not in constants_source:
    errors.append("constants.TAB_BAR_ITEMS 缺少中央凸起「记一笔」按钮或品牌色")
for key, page in (
    ("index", "pages/index/index"), ("stats", "pages/stats/stats"),
    ("bills", "pages/bills/bills"), ("settings", "pages/settings/settings"),
):
    page_source = read(os.path.join(ROOT, page + ".js"))
    if "tabbar.sync(this, C.TAB_INDEX.%s)" % key not in page_source:
        errors.append("%s 未在 onShow 同步自定义 tabBar 选中态" % page)
if "yjz-fab" in home_wxml:
    errors.append("流水页仍保留右下角悬浮记账按钮，与中央凸起按钮重复")
if "pages/bills/bills" not in pages:
    errors.append("app.json pages 缺少账单页 pages/bills/bills")
bills_title_path = os.path.join(ROOT, "pages", "bills", "bills.json")
if os.path.isfile(bills_title_path):
    if json.loads(read(bills_title_path)).get("navigationBarTitleText") != "钱途何在 · 账单":
        errors.append("账单页标题与 tab 文案不一致")

# 9. 两级分类层级：集合映射、字段、页面使用点
if "categories: 'yjz_categories'" not in runtime_config:
    errors.append("config/index.js 未登记 yjz_categories 集合")
local_backend = read(os.path.join(ROOT, "services", "local-backend.js"))
hosted_backend = read(os.path.join(ROOT, "services", "hosted-backend.js"))
category_service = read(os.path.join(ROOT, "services", "categories.js"))
if "categories: config.STORAGE_PREFIX + 'categories'" not in local_backend:
    errors.append("本地后端缺少 categories 存储键")
for token in ("categoryFromRow", "parent_key", "sort_order", "'key', value: String(id)"):
    if token not in hosted_backend:
        errors.append("托管云后端缺少分类映射 %s" % token)
for token in ("CATEGORY_LEVEL.PRIMARY", "CATEGORY_LEVEL.SECONDARY", "parentKey",
              "getRemovalInfo", "reparented", "remove"):
    if token not in category_service:
        errors.append("分类服务缺少层级 / 迁移能力 %s" % token)
category_page = read(os.path.join(ROOT, "pages", "categories", "categories.js"))
category_wxml = read(os.path.join(ROOT, "pages", "categories", "categories.wxml"))
for token in ("addPrimaryCategory(", "addSecondaryCategory(", "renameCategory(",
              "removeCategory(", "getCategoryRemovalInfo(", "onDeleteConfirm"):
    if token not in category_page:
        errors.append("分类管理页缺少操作 %s" % token)
# 「归属更改」功能已移除：注意 removeCategory 字符串本身包含 moveCategory，必须用词边界判断
if re.search(r"\bmove\s*\(", category_service) or "openMove" in category_page:
    errors.append("分类服务 / 页面仍保留「归属更改」功能")
if 'catchtap="openMove"' in category_wxml or "变更二级标签归属" in category_page:
    errors.append("分类管理页仍有「归属」按钮或归属更改弹窗")
if "parentKey" not in hosted_backend and "parent_key" in hosted_backend:
    warnings.append("托管云使用 parent_key 列名，业务层使用 parentKey")

# 10. 便捷记账能力与 CSV 一致性
record_page = read(os.path.join(ROOT, "pages", "record", "record.js"))
index_page = read(os.path.join(ROOT, "pages", "index", "index.js"))
stats_page = read(os.path.join(ROOT, "pages", "stats", "stats.js"))
if "require('../../utils/amount')" not in record_page or "getCategoryTree" not in record_page:
    errors.append("记一笔页未接入数字键盘或两级分类")
if "onSubmitContinue" not in record_page:
    errors.append("记一笔页缺少「保存并继续」")
if "keyword: this.data.keyword" not in index_page or "onQuickCategoryTap" not in index_page:
    errors.append("流水页缺少搜索或常用分类快捷入口")
if "groupByCategoryLevel" not in stats_page:
    errors.append("汇总页缺少一级/二级标签口径切换")
if "getCategoryPathText" not in index_page:
    errors.append("流水页未展示分类层级路径")
if not os.path.isfile(os.path.join(ROOT, "tools", "test_integration.js")):
    errors.append("缺少业务链路集成测试 tools/test_integration.js")
if "row._id || createId('row')" not in local_backend:
    errors.append("本地批量插入未保留业务层稳定主键（会导致分类重命名失败）")

# 11. 记一笔：底部固定面板、实时试算、键位替换与成员自动归属
record_wxml = read(os.path.join(ROOT, "pages", "record", "record.wxml"))
record_wxss = read(os.path.join(ROOT, "pages", "record", "record.wxss"))
family_wxml = read(os.path.join(ROOT, "pages", "family", "family.wxml"))
if "position: fixed" not in record_wxss or ".dock {" not in record_wxss:
    errors.append("记一笔页缺少底部固定面板 .dock")
if 'class="dock"' not in record_wxml or "keypadMain" not in record_wxml or "keypadSide" not in record_wxml:
    errors.append("记一笔页固定区未包含分组数字键盘")
for token in ("备注", "日期", "amountDisplay", "amountExprText"):
    if token not in record_wxml:
        errors.append("记一笔页固定区缺少 %s" % token)
# 「保存并继续 / 保存」是键盘常量里的动态文案，不在 WXML 静态文本中
if "k: 'saveContinue'" not in record_page or "保存并继续" not in record_page:
    errors.append("数字键盘缺少「保存并继续」键位")
if "k: 'save'" not in record_page:
    errors.append("数字键盘缺少「保存」键位")
for stale_key in ("k: 'done'", "k: 'clear'", "onMemberChange", "memberNames"):
    if stale_key in record_page or stale_key in record_wxml:
        errors.append("记一笔页仍保留旧键位或成员录入: %s" % stale_key)
if "getMyMember" not in record_page or "getMyMember" not in read(os.path.join(ROOT, "services", "ledger.js")):
    errors.append("记一笔页未自动取当前账号成员")
if "onMemberTap" in family_wxml or "默认记录成员" in family_wxml:
    errors.append("家庭设置仍允许切换默认记录成员，与「一个账号一个成员」冲突")

# 12. 记一笔不展示成员；记录金额无符号且收入红、支出绿
if "tool-member" in record_wxml or "myMemberName" in record_page:
    errors.append("记一笔页仍展示成员，应默认绑定当前账号成员而不显示")
for page_path in ("pages/index/index.js", "pages/bills/bills.js"):
    if "(isIncome ? '+' : '-')" in read(os.path.join(ROOT, page_path)):
        errors.append("记录金额仍拼接正负号: %s" % page_path)
app_wxss = read(os.path.join(ROOT, "app.wxss"))
bills_wxss = read(os.path.join(ROOT, "pages", "bills", "bills.wxss"))
if not re.search(r"\.yjz-in\s*\{\s*color:\s*#E23D34\s*;", app_wxss):
    errors.append("全局收入色应为红色 #E23D34")
if not re.search(r"\.yjz-out\s*\{\s*color:\s*#2E9E6B\s*;", app_wxss):
    errors.append("全局支出色应为绿色 #2E9E6B")
if not re.search(r"\.cal-in\s*\{\s*color:\s*#E23D34\s*;", bills_wxss):
    errors.append("月历收入小计应为红色")
if not re.search(r"\.cal-out\s*\{\s*color:\s*#2E9E6B\s*;", bills_wxss):
    errors.append("月历支出小计应为绿色")
data_wxml = read(os.path.join(ROOT, "pages", "data", "data.wxml"))
stats_wxml = read(os.path.join(ROOT, "pages", "stats", "stats.wxml"))
if "report-value yjz-ok" not in data_wxml or "report-value yjz-bad" not in data_wxml:
    errors.append("CSV 导入报告误用收支语义色，应使用 yjz-ok / yjz-bad")
if "balanceNegative ? 'yjz-bad' : 'yjz-ok'" not in stats_wxml:
    errors.append("结余误用收支语义色，应使用 yjz-ok / yjz-bad")

# 13. 分类删除：系统分类同权、迁移目标选择、记录不丢失
ledger_src = read(os.path.join(ROOT, "services", "ledger.js"))
if "该分类下已有记录" not in category_wxml or "该分类下已有 " not in category_page:
    errors.append("删除弹窗缺少「该分类下已有记录」提示")
if "deleteTargets" not in category_wxml or "range-key=\"label\"" not in category_wxml:
    errors.append("删除弹窗缺少目标分类 / 分组选择器")
if "excluded[key] = true" not in category_service:
    errors.append("迁移目标未排除当前分类")
if "childCount" not in category_service or "reparented" not in category_service:
    errors.append("删除一级标签时未迁移其二级标签")
if "signature: validate.buildSignature" not in ledger_src:
    errors.append("迁移账目时未重算去重指纹")
if "recents.replaceCategory" not in ledger_src:
    errors.append("分类改名 / 删除后未同步常用分类快捷入口")
if "state.ready ? state.rows.slice() : defaultRows()" not in category_service:
    errors.append("分类缓存仍会在空表时回退默认树，删除的系统分类会「复活」")
if "key.indexOf" in category_service or "isSystem" in category_service:
    errors.append("分类服务仍按 key 判定系统分类并做只读保护")
if "CATEGORY_NEEDS_TRANSFER" not in read(os.path.join(ROOT, "utils", "errors.js")):
    errors.append("缺少「需要选择转移目标」错误码")
if "系统分类与自建分类均可重命名、删除" not in category_wxml:
    errors.append("分类管理页未说明系统分类与自建分类同权")

# 14. 历史账本兼容：旧版播种的分类行 _id 是随机 id，业务层却用稳定 key 定位
if "String(row._id) !== String(row.key)" not in local_backend:
    errors.append("本地后端未自愈历史分类行的 _id，系统分类改名 / 删除会报无权修改")
if "indexOfId(rows, payload.id, payload.collection)" not in local_backend:
    errors.append("本地后端未按 collection 回退用 key 定位分类行")
if "const synced = await refreshData()" not in ledger_src:
    errors.append("分类改名 / 删除前未刷新账目快照，可能使用过期或跨模式的记录 id")
for token in ("迁移账目失败：", "删除分类失败：", "修改分类失败："):
    if token not in ledger_src:
        errors.append("分类操作缺少分步错误上下文 %s" % token)

# 15. CSV 与数据库：一级 / 二级分类必须分成两列，且旧版 6 列仍可导入
csv_src = read(os.path.join(ROOT, "utils", "csv.js"))
validate_src = read(os.path.join(ROOT, "utils", "validate.js"))
hosted_src = read(os.path.join(ROOT, "services", "hosted-backend.js"))
cloud_sql = read(os.path.join(ROOT, "tools", "cloud_schema.sql"))
data_js = read(os.path.join(ROOT, "pages", "data", "data.js"))
if "level.primary" not in csv_src or "level.secondary" not in csv_src:
    errors.append("CSV 导出未分别写入一级 / 二级分类两列")
if "CSV_LEGACY_HEADERS" not in csv_src or "resolveHeaders" not in csv_src:
    errors.append("CSV 导入未兼容旧版 6 列表头")
for token in ("primaryCategory", "secondaryCategory"):
    if token not in validate_src or token not in ledger_src:
        errors.append("账目模型缺少两级分类字段 %s" % token)
if "primary_category" not in cloud_sql or "secondary_category" not in cloud_sql:
    errors.append("云端记录表未拆成 primary_category / secondary_category 两列")
if "primary_category" not in hosted_src or "secondary_category" not in hosted_src:
    errors.append("托管云后端未映射一级 / 二级分类两列")
if "repairCategoryLevels" not in ledger_src:
    errors.append("历史账目缺两级分类列时未自动补齐并写回")
if "categoryParents" not in ledger_src:
    errors.append("表单与旧版 CSV 缺少把单个分类拆成两级的父名映射")
if "primaryCategory: targetLevel.primary" not in ledger_src:
    errors.append("删除分类迁移账目时未同步两级分类列")

# 16. 导入模板：仍发送 .csv 文件，但失败静默降级为复制，不再弹报错框
if re.search(r"onTemplate\(\)\s*\{\s*this\.sendFile\(", data_js):
    errors.append("模板下载仍复用导出发送链路，失败会弹「文件发送未完成」报错框")
if "copyTemplate" not in data_js or "onTemplateCopy" not in data_js:
    errors.append("模板下载缺少静默复制降级入口")
if 'bindtap="onTemplateCopy"' not in data_wxml or "下载导入模板" not in data_wxml:
    errors.append("数据页缺少模板发送 / 复制两个入口")
if "/cancel/i.test(message)" not in data_js:
    errors.append("导出文件发送失败未区分用户取消")

# 17. 顶部文案与家庭名约定：口号后半句、去掉顶部家庭胶囊、家庭名不带产品名前缀
if "const APP_SLOGAN = '记清每一笔，花着不烧心';" not in constants:
    errors.append("APP_SLOGAN 未按约定改为「记清每一笔，花着不烧心」")
if "const DEFAULT_FAMILY_NAME = '我的家';" not in constants:
    errors.append("默认家庭名仍带产品名前缀，应为「我的家」")
if "function normalizeFamilyName" not in constants:
    errors.append("constants 缺少家庭名归一函数")
for label, page_name in (("流水页", "index"), ("账单页", "bills")):
    markup = read(os.path.join(ROOT, "pages", page_name, page_name + ".wxml"))
    if "yjz-hero-chip" in markup or "familyName || '家庭账本'" in markup:
        errors.append("%s 顶部仍显示家庭名胶囊" % label)
for page_name in ("settings", "family"):
    page_js = read(os.path.join(ROOT, "pages", page_name, page_name + ".js"))
    if "C.normalizeFamilyName(" not in page_js:
        errors.append("%s 页未归一历史默认家庭名" % page_name)
if "C.normalizeFamilyName(row.name)" not in local_backend:
    errors.append("本机账本未自愈历史默认家庭名")

# 18. 文件分享必须在用户点击的同步调用栈内；大账本不能靠复制兜底
if "writeFileSync" not in data_js:
    errors.append("CSV 文件未同步写入，shareFileMessage 会丢失 TAP 手势")
if re.search(r"writeFile\s*\([^)]*\)\s*\.then", data_js):
    errors.append("仍在异步回调里发起文件分享，会报 can only be invoked by user TAP gesture")
if "shareCsvFile" not in data_js or "wx.shareFileMessage({" not in data_js:
    errors.append("导出 / 模板缺少同步文件分享链路")
if "MAX_COPY_ROWS" not in data_js or "handleExportFailure" not in data_js:
    errors.append("大账本缺少复制上限与分批导出引导")
format_js = read(os.path.join(ROOT, "utils", "format.js"))
if "monthsOfRecords" not in data_js or "monthsOfRecords" not in format_js:
    errors.append("导出范围缺少按月份分批能力")

# 19. 家庭切换：加入请求不得被恢复旧账本拦截，误创建的账本要能退出 / 删除
family_js = read(os.path.join(ROOT, "pages", "family", "family.js"))
family_wxml = read(os.path.join(ROOT, "pages", "family", "family.wxml"))
errors_src = read(os.path.join(ROOT, "utils", "errors.js"))
local_src = read(os.path.join(ROOT, "services", "local-backend.js"))
if "if (options.mode === 'join')" not in hosted_src or "prepareJoin(uid, options)" not in hosted_src:
    errors.append("云端 bootstrap 未优先处理加入请求，已有账本的账号将永远加不进别人的账本")
if re.search(r"if \(payload\.mode === 'join'\) return joinFamily", hosted_src):
    errors.append("加入请求仍排在恢复旧账本之后")
for token in ("currentFamilyInfo", "leaveFamily", "switchMode", "idle"):
    if token not in hosted_src:
        errors.append("云端缺少家庭切换能力 %s" % token)
leave_start = hosted_src.find("async function leaveFamily")
leave_body = hosted_src[leave_start:hosted_src.find("async function prepareJoin", leave_start)]
if not (0 <= leave_body.find("T.records") < leave_body.find("T.members")):
    errors.append("退出账本时未先删记录 / 分类再删成员行，RLS 会拒绝删除")
if "T.categories" not in leave_body:
    errors.append("删除账本时未清理分类表")
if "STORAGE_PENDING_JOIN" not in ledger_src:
    errors.append("缺少显式退出账本后的待加入状态标记")
for token in ("leaveCurrentFamily", "createNewFamily", "switchMode"):
    if token not in ledger_src:
        errors.append("业务层缺少家庭切换入口 %s" % token)
if "mode === 'leave'" not in local_src:
    errors.append("本机后端未处理退出账本请求")
if "FAMILY_NOT_EMPTY" not in errors_src:
    errors.append("缺少「原账本还有数据」错误码")
join_body = hosted_src[hosted_src.find("async function joinFamily"):
                       hosted_src.find("async function currentFamilyInfo")]
if not (join_body.find("T.members") < join_body.find("T.families") < join_body.find("leaveFamily(uid")):
    errors.append("加入流程顺序错误：必须先插入目标成员行、校验家庭存在，再离开旧账本")
prepare_body = hosted_src[hosted_src.find("async function prepareJoin"):
                          hosted_src.find("async function bootstrap")]
if "T.families" in prepare_body:
    errors.append("prepareJoin 不应查询目标家庭：加入前该家庭对本人 RLS 不可读")
if "viewState: 'joining'" not in family_js or "onLeaveFamily" not in family_js:
    errors.append("家庭页缺少未加入状态 / 删除账本入口")
for token in ('bindtap="onLeaveFamily"', 'bindtap="onCreateFamily"'):
    if token not in family_wxml:
        errors.append("家庭页缺少入口 %s" % token)

# 20. 加入审批与账目改删权限 -------------------------------------------------
join_sql = read(os.path.join(ROOT, "tools", "cloud_schema.sql"))
if "CREATE TABLE IF NOT EXISTS public.yjz_join_requests" not in join_sql:
    errors.append("云端缺少 yjz_join_requests 加入申请表")
if "REFERENCES public.yjz_families(code) ON DELETE CASCADE" not in join_sql:
    errors.append("加入申请缺少家庭码外键；无效家庭码无法在申请时被拦截")
for policy_name in ("yjz_join_requests_read", "yjz_join_requests_insert",
                    "yjz_join_requests_update", "yjz_join_requests_delete"):
    if ("CREATE POLICY %s" % policy_name) not in join_sql:
        errors.append("缺少加入申请 RLS 策略 %s" % policy_name)
update_segment = join_sql.split("CREATE POLICY yjz_join_requests_update", 1)
if len(update_segment) < 2 or "f.owner_id = auth.uid()" not in update_segment[1].split(";", 1)[0]:
    errors.append("加入申请 UPDATE 策略必须限定家庭创建者")
elif re.search(r"(?<!\.)owner_id = auth\.uid\(\)", update_segment[1].split(";", 1)[0]):
    errors.append("加入申请 UPDATE 策略放行了申请人，申请人可自我审批")
if "yjz_records_permission_guard" not in join_sql or "YJZ_NO_RECORD_PERMISSION" not in join_sql:
    errors.append("云端缺少账目改删权限护栏（触发器）")
if "joinRequests: 'yjz_join_requests'" not in runtime_config:
    errors.append("运行配置未登记加入申请集合")
for action in ("applyJoin", "myJoinRequests", "listJoinRequests", "reviewJoin", "cancelJoin"):
    if ("case '%s'" % action) not in hosted_src or ("case '%s'" % action) not in local_src:
        errors.append("两种后端缺少加入申请 action %s" % action)
if "JOIN_NOT_APPROVED" not in hosted_src:
    errors.append("云端 joinFamily 未校验创建者同意，可直接绕过审批插入成员")
if "23503" not in hosted_src:
    errors.append("托管云后端未把无效家庭码的外键错误映射为可操作提示")
for token in ("applyJoinFamily", "resolveJoinApplication", "cancelJoinApplication",
              "listJoinRequests", "reviewJoinRequest", "isFamilyOwner", "canModifyRecord"):
    if token not in ledger_src:
        errors.append("业务层缺少加入申请 / 改删权限能力 %s" % token)
if "if (application.joined)" not in ledger_src:
    errors.append("启动流程未自动完成已获同意的加入申请")
for code in ("NO_RECORD_PERMISSION", "JOIN_NOT_APPROVED", "JOIN_REQUEST_NOT_FOUND",
             "NO_FAMILY_OWNER", "ALREADY_IN_FAMILY"):
    if ("%s:" % code) not in errors_src:
        errors.append("缺少错误码 %s" % code)
for handler in ("onApproveJoin", "onRejectJoin", "onCancelApplication", "onRefreshApplication"):
    bound = ('bindtap="%s"' % handler) in family_wxml or ('catchtap="%s"' % handler) in family_wxml
    if handler not in family_js or not bound:
        errors.append("家庭页缺少加入申请操作 %s" % handler)
if "readOnly" not in record_page or "readOnly" not in record_wxml:
    errors.append("记一笔页缺少无权改删记录的只读态")
if "canModifyRecord" not in index_page or "canModifyRecord" not in read(os.path.join(ROOT, "pages", "bills", "bills.js")):
    errors.append("流水 / 账单列表未标注无权改删的记录")
if "getPendingApplication" not in read(os.path.join(ROOT, "app.js")):
    errors.append("回前台时未检查加入申请是否已获同意")

# 21. 默认分类树：支出 8 个一级、重名消歧、收入保持、恢复默认迁移历史账目
expense_block = re.search(r"expense:\s*\[(.*?)\n\s*\],\s*\n\s*income:", constants, re.S)
if not expense_block or len(re.findall(r"\{\s*name:", expense_block.group(1))) != 8:
    errors.append("默认支出分类树应为 8 个一级标签，且紧随其后是收入树")
for name in ("餐饮", "日常", "交通", "孩子", "医疗", "人情", "休闲", "其他"):
    if ("{ name: '%s'" % name) not in constants:
        errors.append("默认支出分类缺少一级标签「%s」" % name)
for token in ("'孩子服装'", "'孩子保健品'", "'公共交通'", "'日常其它'", "children: []"):
    if token not in constants:
        errors.append("默认支出分类缺少约定项 %s" % token)
if constants.count("'游戏'") != 1:
    errors.append("休闲下的「游戏」应去重为 1 个，否则同类型内名称不唯一")
if "LEGACY_CATEGORY_ALIASES" not in constants or "LEGACY_CATEGORY_ALIASES" not in ledger_src:
    errors.append("缺少旧默认分类 -> 新分类的迁移口径")
if "levelsFromRows" not in ledger_src or "recents.replaceCategory(current, target)" not in ledger_src:
    errors.append("恢复默认分类未迁移历史账目 / 未同步常用分类")
if "已有账目会自动迁移到新分类" not in category_page:
    errors.append("恢复默认分类弹窗未说明账目自动迁移")
if "系统分类与自建分类均可重命名、删除" not in category_wxml:
    errors.append("分类管理页未说明默认分类仍可编辑")

# 2026-11-29 默认分类升级：一级与二级统一「孩子」、休闲新增运动、已有账本幂等自愈
baby_children = re.search(r"name: '孩子'.*?children: \[(.*?)\]", constants, re.S)
if not baby_children:
    errors.append("未找到「孩子」一级分类的二级标签清单")
else:
    baby_names = re.findall(r"'([^']+)'", baby_children.group(1))
    if not baby_names or not all(name.startswith("孩子") for name in baby_names):
        errors.append("孩子下的二级分类必须全部以「孩子」开头")
    for name in ("孩子日用品", "孩子服装", "孩子食物", "孩子奶粉", "孩子玩具",
                 "孩子保健品", "孩子医疗", "孩子其它"):
        if ("'%s'" % name) not in baby_children.group(1):
            errors.append("孩子二级缺少约定项「%s」" % name)
for old in ("日用品", "食物", "奶粉", "玩具",
            "瓜瓜", "瓜瓜日用品", "瓜瓜服装", "瓜瓜食物", "瓜瓜奶粉",
            "瓜瓜玩具", "瓜瓜保健品", "瓜瓜医疗", "瓜瓜其它"):
    if expense_block and ("'%s'" % old) in expense_block.group(1):
        errors.append("旧默认分类名「%s」仍留在默认支出树里" % old)
if "'瓜瓜': '孩子'" not in constants:
    errors.append("缺少「瓜瓜」一级改名为「孩子」的升级口径")
for old, new in (("瓜瓜日用品", "孩子日用品"), ("瓜瓜服装", "孩子服装"),
                 ("瓜瓜医疗", "孩子医疗"), ("瓜瓜其它", "孩子其它")):
    if ("'%s': '%s'" % (old, new)) not in constants:
        errors.append("缺少「%s」->「%s」的升级口径" % (old, new))
if "'孩子医疗':" in constants or "'孩子其它':" in constants:
    errors.append("「孩子医疗 / 孩子其它」已是当前合法名，不能再作为旧名被映射走")
if "categoryUpgradeV3" not in ledger_src:
    errors.append("本次改名必须换用 V3 升级标记，已完成 V2 的账本才会执行")
if constants.count("'运动'") != 1:
    errors.append("休闲下应新增且只新增一个「运动」二级分类")
if "DEFAULT_CATEGORY_UPGRADES" not in constants:
    errors.append("缺少已有账本默认分类的升级口径")
if "upgradeDefaultCategories" not in ledger_src or "STORAGE_CATEGORY_UPGRADE" not in ledger_src:
    errors.append("缺少已有账本默认分类的幂等自愈逻辑")
if "isTail" not in category_service:
    errors.append("新增默认标签缺少「XX其它」恒排最后的展示顺序保障")
if "allowCategoryAliases" not in validate_src:
    errors.append("CSV 导入未兼容历史分类名，旧文件会导入失败")

# 22. 一级分类图标：资源齐备、按稳定 key 绑定、孩子为婴儿、页面图形渲染 + 文字兜底；二级无图标
icon_dir = os.path.join(ROOT, "assets", "category")
icon_ids = re.findall(r"^\s*(\w+): '/assets/category/\1\.png',", constants, re.M)
if len(icon_ids) != 14:
    errors.append("一级分类图标映射应为 14 个，实际 %d 个" % len(icon_ids))
for icon_id in icon_ids:
    icon_path = os.path.join(icon_dir, icon_id + ".png")
    if not os.path.isfile(icon_path) or os.path.getsize(icon_path) < 200:
        errors.append("一级分类图标缺失或过小: assets/category/%s.png" % icon_id)
        continue
    with open(icon_path, "rb") as handle:
        if handle.read(8) != b"\x89PNG\r\n\x1a\n":
            errors.append("一级分类图标不是合法 PNG: %s.png" % icon_id)
if not os.path.isfile(os.path.join(ROOT, "tools", "gen_category_icons.py")):
    errors.append("缺少可复现的一级分类图标生成脚本")
tree_icons = re.findall(r"\{\s*name:\s*'[^']+',\s*icon:\s*'(\w+)'", constants)
if len(tree_icons) != 15:
    errors.append("默认分类树应有 15 个一级标签各带图标，实际 %d 个" % len(tree_icons))
for icon_id in tree_icons:
    if icon_id not in icon_ids:
        errors.append("默认分类树引用了未定义的图标 %s" % icon_id)
if not re.search(r"\{\s*name:\s*'孩子',\s*icon:\s*'baby'", constants):
    errors.append("「孩子」一级分类必须使用婴儿图标 baby.png")
if "'瓜瓜': 'baby'" not in constants:
    errors.append("历史一级名「瓜瓜」仍需兜底到婴儿图标，旧账目不会退回文字")
if "categoryIconByKey" not in constants or "getCategoryIcon" not in ledger_src:
    errors.append("图标未按稳定 key 绑定，或业务层未提供 getCategoryIcon")
categories_src = read(os.path.join(ROOT, "services", "categories.js"))
if "function iconFor" not in categories_src:
    errors.append("分类服务缺少解析一级分类图标的 iconFor")
# 二级分类在任何页面都不显示图标：默认行、云端读入、两级树、按名称解析逐层守住
if "icon: '', // 二级标签不显示图标" not in categories_src:
    errors.append("默认分类行不得给二级标签写入图标")
if "C.CATEGORY_LEVEL.SECONDARY ? ''" not in categories_src:
    errors.append("normalize 读取云端分类时必须强制二级标签无图标")
if "Object.assign({}, child, { icon: '' })" not in categories_src:
    errors.append("getTree 仍在让二级标签继承一级图标")
if not re.search(r"node\.level === C\.CATEGORY_LEVEL\.SECONDARY\)\s*\{\s*return '';", categories_src):
    errors.append("iconFor 必须让二级标签返回空图标")
if "icon: child.icon || active.icon" in read(os.path.join(ROOT, "pages", "record", "record.js")):
    errors.append("记一笔页仍在给二级分类渲染图标")
if "level === C.CATEGORY_LEVEL.PRIMARY" not in read(os.path.join(ROOT, "pages", "stats", "stats.js")):
    errors.append("汇总页未限制只有一级标签才显示图标")
for relpath, cls in (
        ("pages/record/record.wxml", "cat-icon"),
        ("pages/index/index.wxml", "rec-icon"),
        ("pages/bills/bills.wxml", "bill-rec-icon"),
        ("pages/categories/categories.wxml", "tag-icon"),
        ("pages/stats/stats.wxml", "stat-icon")):
    markup = read(os.path.join(ROOT, relpath))
    if "<image" not in markup or ('class="%s"' % cls) not in markup or "wx:else" not in markup:
        errors.append("%s 未渲染分类图标或未保留文字首字兜底" % relpath)
for relpath in ("pages/index/index.js", "pages/bills/bills.js", "pages/stats/stats.js"):
    if "getCategoryIcon" not in read(os.path.join(ROOT, relpath)) and \
            "primary.icon" not in read(os.path.join(ROOT, relpath)):
        errors.append("%s 未向视图传递分类图标" % relpath)

# 23. CSV 导入：编码自动识别（Excel 另存的 ANSI/GBK）与日期两种写法归一化
encoding_path = os.path.join(ROOT, "utils", "csv-encoding.js")
csv_encoding = read(encoding_path) if os.path.isfile(encoding_path) else ""
gbk_table_path = os.path.join(ROOT, "utils", "gbk-table.js")
data_js = read(os.path.join(ROOT, "pages", "data", "data.js"))
format_js = read(os.path.join(ROOT, "utils", "format.js"))
validate_js = read(os.path.join(ROOT, "utils", "validate.js"))
if not csv_encoding:
    errors.append("缺少 utils/csv-encoding.js，无法识别 Excel 另存的 ANSI(GBK) 编码 CSV")
else:
    for token in ("decodeCsvFile", "decodeUtf8", "decodeGbk", "decodeUtf16", "gbk-table"):
        if token not in csv_encoding:
            errors.append("CSV 编码识别缺少 %s" % token)
if not os.path.isfile(gbk_table_path) or os.path.getsize(gbk_table_path) < 50000:
    errors.append("GBK 码位表缺失或不完整，请用 tools/gen_gbk_table.py 重新生成")
if not os.path.isfile(os.path.join(ROOT, "tools", "gen_gbk_table.py")):
    errors.append("缺少可复现的 GBK 码位表生成脚本")
if "csvEncoding.decodeCsvFile" not in data_js:
    errors.append("数据页未调用编码识别，GBK 文件仍会被读成空内容")
if re.search(r"readFile\(\{[^}]{0,300}?encoding:\s*'utf8'", data_js, re.S):
    errors.append("导入仍按 utf8 读取原始字节，Excel 的 GBK 文件会报「文件内容为空」")
if "encodingLabel" not in data_js or "encodingLabel" not in data_wxml:
    errors.append("未向用户展示识别到的文件编码")
if "function normalizeDate" not in format_js or "fmt.normalizeDate(rawDate)" not in validate_js:
    errors.append("导入日期未归一化，斜杠格式会破坏月份筛选与去重指纹")
if "YYYY-MM-DD 或 YYYY/MM/DD" not in validate_js:
    errors.append("日期校验错误文案未说明支持的两种格式")
if "2026/10/13" not in data_wxml or "ANSI(GBK)" not in data_wxml:
    errors.append("数据页说明未标注斜杠日期与 GBK 编码兼容")

# 24. 汇总页三段总览 + 列表展示；账单页年度视图 -----------------------------
summary_src = read(os.path.join(ROOT, "services", "summary.js"))
bills_src = read(os.path.join(ROOT, "pages", "bills", "bills.js"))
bills_markup = read(os.path.join(ROOT, "pages", "bills", "bills.wxml"))
for token in ("function periodTotals", "function monthlyBreakdown"):
    if token not in summary_src:
        errors.append("统计服务缺少 %s（三段总览 / 年度账单会失效）" % token)
if "yearsOfRecords" not in format_js:
    errors.append("utils/format.js 缺少年份列表生成，账单页无法选择历史年份")
if "summary.periodTotals" not in stats_page or "periods: periods" not in stats_page:
    errors.append("汇总页未同屏计算本月 / 本年 / 全部时间三段总览")
if 'wx:for="{{periods}}"' not in stats_wxml or 'bindtap="onPeriodTap"' not in stats_wxml:
    errors.append("汇总页缺少三段时间范围卡片或点击入口")
# 点时间范围要展开该范围的具体流水，且流水可点进记一笔编辑/删除
if "function flowRows" not in summary_src:
    errors.append("统计服务缺少具体流水构造（点时间范围看不到流水）")
if "summary.flowRows" not in stats_page or "flowOpen: true" not in stats_page:
    errors.append("汇总页点击时间范围后未展开具体流水")
if "canModifyRecord" not in stats_page:
    errors.append("汇总页流水未判定改删权限，无权账目会误标为可编辑")
for handler in ("onFlowClose", "onFlowMore", "onFlowRecordTap"):
    if handler + "(" not in stats_page:
        errors.append("汇总页缺少具体流水交互 %s" % handler)
if 'bindtap="onFlowRecordTap"' not in stats_wxml or "/pages/record/record?id=" not in stats_page:
    errors.append("汇总页具体流水行未绑定记一笔编辑入口")
if 'bindtap="onFlowMore"' not in stats_wxml:
    errors.append("汇总页流水缺少加载更多入口，全部时间几千行会一次渲染")
# 用户明确要求移除的三处标题文案，不得再出现在汇总页上
for stale in ("收支汇总", "三段总览", "同时显示"):
    if stale in stats_wxml:
        errors.append("汇总页仍展示用户要求移除的文案「%s」" % stale)
# 用户明确要求展示方式只保留列表：图表切换、canvas 与旧图表文案不得回到汇总页
for stale in ("展示方式", "chart-switch", "chart-mode", "yjzChart", "onChartModeTap",
              "chartMode", "chartFallback", "chart.buildChartModel", "柱状图", "饼图", "折线图"):
    if stale in stats_wxml or stale in stats_page:
        errors.append("汇总页仍保留图表展示方式或文案「%s」" % stale)
# 按分类展示时，一级标签行可点开查看其二级标签
if "function groupBySecondaryUnderPrimary" not in summary_src:
    errors.append("统计服务缺少一级标签下钻汇总方法")
for token in ("groupBySecondaryUnderPrimary", "drillPrimary", "onStatRowTap(", "onDrillBack("):
    if token not in stats_page:
        errors.append("汇总页缺少一级标签下钻能力 %s" % token)
if 'bindtap="onStatRowTap"' not in stats_wxml or 'bindtap="onDrillBack"' not in stats_wxml:
    errors.append("汇总页缺少一级标签点开 / 返回入口")
if "monthlyBreakdown" not in bills_src or "yearsOfRecords" not in bills_src:
    errors.append("账单页未接入全年 12 个月汇总或年份选择器")
for label in ("月收入", "月支出", "月结余"):
    if label not in bills_markup:
        errors.append("账单年度表缺少「%s」列" % label)
if 'bindchange="onYearChange"' not in bills_markup:
    errors.append("账单页缺少年份 picker 的 onYearChange 绑定")
for handler in ("onViewModeTap", "onPrevYear", "onNextYear", "onYearChange", "onYearMonthTap"):
    if handler + "(" not in bills_src:
        errors.append("账单页缺少年度视图操作 %s" % handler)
if 'bindtap="onYearMonthTap"' not in bills_markup:
    errors.append("年度表月份行不能跳到该月月历")
if 'class="yjz-card cal-card"' not in bills_markup or 'bindtap="onDayTap"' not in bills_markup:
    errors.append("账单页缺少月历视图，原有按日明细能力会丢失")

# 25. 家庭码必须由用户显式创建：默认启动只恢复已有账本，不点「创建家庭」不生成家庭码。
#     各页面在 NO_FAMILY 时都要能直达家庭页，设置页错误态不得挡住唯一入口。
if "mode: waiting ? 'idle' : 'create'" in ledger_src:
    errors.append("启动仍会自动创建空账本：必须只有显式点击创建家庭才生成家庭码")
if "? 'create' : 'idle'" not in ledger_src or "bootstrap({ mode: 'create' })" not in ledger_src:
    errors.append("业务层缺少「默认 idle / 显式 create」的启动模式区分")
if "if (options.mode === 'create')" not in hosted_src:
    errors.append("托管云后端未把创建家庭限定在显式 create 模式")
if "if (payload.mode !== 'create')" not in local_src:
    errors.append("本机后端未把创建家庭限定在显式 create 模式")
cloud_fn = read(os.path.join(ROOT, "cloudfunctions", "yjzApi", "index.js"))
if "if (payload.mode !== 'create')" not in cloud_fn:
    errors.append("遗留云函数仍会在启动时自动创建家庭")
for page in ("index", "stats", "bills", "settings", "record", "categories", "data"):
    page_js = read(os.path.join(ROOT, "pages", page, page + ".js"))
    page_wxml = read(os.path.join(ROOT, "pages", page, page + ".wxml"))
    if "goFamily" not in page_js or "needFamily: result.error.code === 'NO_FAMILY'" not in page_js:
        errors.append("%s 页缺少 NO_FAMILY 判定或直达家庭页入口" % page)
    if 'bindtap="goFamily"' not in page_wxml:
        errors.append("%s 页缺少「创建 / 加入家庭账本」按钮" % page)
if ">创建家庭<" not in family_wxml or 'bindtap="onCreateFamily"' not in family_wxml:
    errors.append("家庭页未加入状态缺少「创建家庭」按钮")
if "isShared: backend.isSharedMode()" not in family_js:
    errors.append("家庭页未加入状态未区分云端 / 本机模式")
app_js_src = read(os.path.join(ROOT, "app.js"))
if "this.readyPromise || Promise.resolve()" not in app_js_src:
    errors.append("未加入账本时回前台不会检查已同意的加入申请")

# 26. 大账本：账目必须分页拉全量、导入分批写入、结果如实反馈。
#     单次 limit 截断曾导致旧账目不可见，且重复导入同一份 CSV 会不断写入重复行。
config_src = read(os.path.join(ROOT, "config", "index.js"))
constants_src = read(os.path.join(ROOT, "constants", "index.js"))
if ".limit(config.PAGE_SIZE)" in hosted_src:
    errors.append("账目读取仍被单次 limit 截断：旧账目会消失且导入去重失效")
if "listAllRecords" not in hosted_src or ".range(offset, offset + size - 1)" not in hosted_src:
    errors.append("托管云后端缺少账目分页拉全量")
if "MAX_RECORD_ROWS" not in hosted_src or "MAX_RECORD_ROWS" not in config_src:
    errors.append("账目分页缺少安全上限")
if "PAGE_SIZE: 5000" in config_src:
    errors.append("分页每页仍为 5000，单页响应过大")
if "MAX_IMPORT_ROWS = 1000" in constants_src:
    errors.append("单次导入仍限制 1000 行，用户被迫手工拆分 CSV")
if "C.IMPORT_BATCH_SIZE" not in ledger_src or "rows.slice(i, i + size)" not in ledger_src:
    errors.append("大批量导入未分批写入云端")
if "账本现有 " not in data_js or "没有新增账目" not in data_js:
    errors.append("导入完成提示未如实给出新增笔数与账本总数")
if "历史账目请在" not in data_js:
    errors.append("导入完成提示未引导用户到账单 / 流水查看历史月份")

# 27. 大账本加载性能：切 tab 不得每次重拉全量账目，分页请求要并发。
index_js_src = read(os.path.join(ROOT, "pages", "index", "index.js"))
if "SYNC_TTL" not in ledger_src or "const fresh = state.ready" not in ledger_src:
    errors.append("业务层缺少数据同步缓存窗口，切 tab 会重复拉全量账目")
if "state.upgradeChecked" not in ledger_src:
    errors.append("默认分类升级仍会在每次刷新时多读一次云端分类表")
if "Promise.all(batch)" not in hosted_src or "PARALLEL_PAGES" not in hosted_src:
    errors.append("云端账目分页仍是串行往返")
if "invalidateCache" not in app_js_src:
    errors.append("回前台未使缓存过期，家人新记的账可能长时间同步不到")
if "forceRefresh" not in index_js_src or "this.load(true)" not in index_js_src:
    errors.append("首页下拉刷新未绕过缓存窗口")
if "ledger.exportCSV(scoped.slice(0, 5))" not in data_js:
    errors.append("数据页预览仍会生成全量 CSV 文本")
for page in ("index", "stats", "bills", "settings", "data", "categories", "family"):
    page_js = read(os.path.join(ROOT, "pages", page, page + ".js"))
    if "ledger.isReady()" not in page_js:
        errors.append("%s 页有缓存时仍会显示全屏 loading" % page)

print("检查文件: %d 个 JS, %d 个 WXML, %d 个 JSON；AppID: %s；模式: 托管云" % (
    len(walk(".js")), len(walk(".wxml")), len(json_files), appid or "(未配置)"))
if warnings:
    for item in warnings:
        print("[WARN] " + item)
if errors:
    for item in errors:
        print("[ERROR] " + item)
    print("共 %d 项问题" % len(errors))
    sys.exit(1)
print("校验通过：结构、引用、事件、命名与托管云接入一致")
