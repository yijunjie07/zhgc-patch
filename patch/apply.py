#!/usr/bin/env python3
"""把补丁打进 apktool 解包出来的目录。

用法：python3 patch/apply.py build/apktool_out

补丁分两部分（见 docs/NOTES.md「整体结构」）：

  核心 patch/core/：跟具体功能无关
    smali         我们的 Java 类（patch/core/smali/，由 dev/make-smali.sh 从 patch/core/java/ 生成）：
                  注入器 ZhgcInjector、补丁开关 ZhgcSwitch、增量更新 ZhgcDelta；
                  在 MyWebViewClient.onPageFinished 里调用 ZhgcInjector.inject
    关于页         只在设置了 UPDATE_URL 时：app-service.js 最前面插 patch/core/about.js，「我的 → 关于」页
                  接上补丁版本、检查更新、「补丁设置 ›」；注册补丁设置页（app-config-service.js 的路由、
                  __definePage、patch/core/settings.css）；这次打包的地址、版本号、打包编号写在 www/zhgc-patch.json
                  （PATCH_SEMVER / PATCH_PRE / PATCH_BUILD / PATCH_VER，build.sh 会设置）

  功能 patch/features/<功能>/：每个目录一个 feature.json
    page          网页脚本。所有功能的合成 assets/zhgc/pages.js（各包一层 try，一个出错不影响别的），
                  注入器注进 App 打开的每个网页，脚本自己判断是不是自己的页面
    webpage_title App 网页页（packagesWebpage/webPage/webPage.js）标题事件处理后面插的代码，
                  能用那里压缩后的变量（见 docs/NOTES.md「怎么加一个功能」）

重复执行没关系（已经打过的会先去掉再重打）。找不到插入位置（一般是 App 更新了）就报错退出，
见 docs/NOTES.md「App 更新以后」。
"""
import glob
import json
import os
import re
import shutil
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
CORE = os.path.join(HERE, "core")
FEATURES = os.path.join(HERE, "features")
TESTED_VERSION = "7.09.0202"  # 做补丁时用的 App 版本

# 注入器：MyWebViewClient.onPageFinished 开头的 invoke-super 后面调 ZhgcInjector.inject(view, url)
SMALI_ANCHOR = ("    invoke-super {p0, p1, p2}, Landroid/webkit/WebViewClient;"
                "->onPageFinished(Landroid/webkit/WebView;Ljava/lang/String;)V\n")
SMALI_CALL = ("\n    invoke-static {p1, p2}, Lcom/zhgc/patch/ZhgcInjector;"
              "->inject(Landroid/webkit/WebView;Ljava/lang/String;)V\n")
OLD_SMALI_CALLS = ["\n    invoke-static {p1, p2}, Luts/sdk/modules/appWebview/SchedulePatch;"
                   "->inject(Landroid/webkit/WebView;Ljava/lang/String;)V\n"]
# 网页选文件：MyWebChromeClient.onShowFileChooser 开头（注解后面）先问 ZhgcPicker.open，接管了就直接返回
CHOOSER_METHOD = (".method public onShowFileChooser(Landroid/webkit/WebView;Landroid/webkit/ValueCallback;"
                  "Landroid/webkit/WebChromeClient$FileChooserParams;)Z\n")
CHOOSER_CALL = ("\n    invoke-static {p1, p2, p3}, Lcom/zhgc/patch/ZhgcPicker;->open(Landroid/webkit/WebView;"
                "Landroid/webkit/ValueCallback;Landroid/webkit/WebChromeClient$FileChooserParams;)Z\n\n"
                "    move-result v0\n\n    if-eqz v0, :zhgc_picker_orig\n\n    const/4 v0, 0x1\n\n    return v0\n\n"
                "    :zhgc_picker_orig\n")
# 网页组件注册 App 自己的 jsAndroid 接口那一句后面，再注册我们的 zhgcNative（系统触感）
BRIDGE_ANCHOR = ("    invoke-virtual {v3, v1, v4}, Landroid/webkit/WebView;->addJavascriptInterface("
                 "Ljava/lang/Object;Ljava/lang/String;)V\n")
BRIDGE_CALL = "\n    invoke-static {v3}, Lcom/zhgc/patch/ZhgcBridge;->attach(Landroid/webkit/WebView;)V\n"
# 相册多选的中转页面，登记在 AndroidManifest.xml 的 </application> 前面
PICK_ACTIVITY = ('    <activity android:configChanges="keyboard|keyboardHidden|orientation|screenLayout|screenSize|'
                 'smallestScreenSize|uiMode" android:excludeFromRecents="true" android:exported="false" '
                 'android:name="com.zhgc.patch.ZhgcPickActivity" '
                 'android:theme="@android:style/Theme.Translucent.NoTitleBar"/>\n')
PAGES_ASSET = os.path.join("assets", "zhgc", "pages.js")

# App 网页页的标题事件：功能的 webpage_title 代码插在这后面
WEB_ANCHOR = 'i.name==="title"&&(uni.setNavigationBarTitle({title:i.data}),this.title=i.data'
WEB_MARKERS = [("/*ZHGC-WEBPAGE-TITLE-START*/", "/*ZHGC-WEBPAGE-TITLE-END*/"),
               ("/*YHKJ-WEEK-START*/", "/*YHKJ-WEEK-END*/")]  # 第一个是现在用的，后面是以前的

# 「我的 → 关于」页（packagesMy/my/aboutApp）：点「检查更新」、打开页面时设置版本号
ABOUT_CLICK = 'showModal:()=>{n.value.open("about")}'
ABOUT_CLICK_NEW = 'showModal:()=>{typeof __YHKJ_UPD__!=="undefined"?__YHKJ_UPD__.click(o):n.value.open("about")}'
ABOUT_MOUNT = 'o.versionName=e.appWgtVersion,'
ABOUT_MOUNT_NEW = 'o.versionName=e.appWgtVersion,typeof __YHKJ_UPD__!=="undefined"&&__YHKJ_UPD__.mount(o),'
# 「检查更新」那一行后面加一行「补丁设置 ›」（样子照抄「检查更新」那一行），点了进我们的设置页
SETTINGS_PATH = "packagesMy/my/zhgcSettings/zhgcSettings"
ABOUT_ROW = '"检查更新"),e.createElementVNode("view",{class:"iconfont icon-liebiaoyoujiantou-16",style:{color:"#D8D8D8"}})])'
ABOUT_ROW_NEW = (ABOUT_ROW + ',e.createElementVNode("view",{class:"flex flex-sb aboutApp-custom-box pointer"'
                 '+("YES"===o.NOT_IMPLEMENTS_ABILITY_ENABLE_STATUS?" aboutApp-custom-box-border":""),'
                 'onClick:()=>{uni.navigateTo({url:"/' + SETTINGS_PATH + '"})}},'
                 '[e.createElementVNode("view",{class:"aboutApp-custom-box-font"},"补丁设置"),'
                 'e.createElementVNode("view",{class:"iconfont icon-liebiaoyoujiantou-16",style:{color:"#D8D8D8"}})])')
# 设置页：app-service.js 里紧跟着关于页注册（__definePage），app-config-service.js 的路由表里紧跟着关于页加一条
DEFINE_ANCHOR = '__definePage("packagesMy/my/aboutApp/aboutApp",H6)'
DEFINE_NEW = (DEFINE_ANCHOR + ',typeof __YHKJ_UPD__!=="undefined"&&__definePage("' + SETTINGS_PATH
              + '",__YHKJ_UPD__.settingsPage())')
ROUTE_ANCHOR = '{"path":"packagesMy/my/aboutApp/aboutApp","meta":{"navigationBar":{"titleText":"关于App","type":"default"},"isNVue":false}}'
ROUTE_NEW = (ROUTE_ANCHOR + ',{"path":"' + SETTINGS_PATH
             + '","meta":{"navigationBar":{"titleText":"补丁设置","type":"default"},"isNVue":false}}')
ABOUT_MARKERS = [("/*ZHGC-ABOUT-START*/", "/*ZHGC-ABOUT-END*/\n"),
                 ("/*YHKJ-UPD-START*/", "/*YHKJ-UPD-END*/\n")]

# 深信服内网探测修复与后台预热（app-service.js）：始终打入，不依赖 UPDATE_URL
INTRANET_MARKERS = [("/*ZHGC-INTRANET-START*/", "/*ZHGC-INTRANET-END*/\n")]
INTRANET_CHECK = 'n.data&&"200"==n.data.code?(N("log","at services/SFUemSDKFun.js:66","内网状态","YES")'
INTRANET_CHECK_NEW = '__ZHGC_INTRANET__.isIntranet(n.data)?(N("log","at services/SFUemSDKFun.js:66","内网状态","YES")'
INTRANET_LOGOUT = 'const zn=()=>{On.logout(),setTimeout((()=>{Hn()}),500)}'
INTRANET_LOGOUT_NEW = 'const zn=()=>{__ZHGC_INTRANET__.onLogout(),On.logout(),setTimeout((()=>{Hn()}),500)}'
INTRANET_AUTH = ('Un=()=>(uni.showLoading({title:"正在打开内网保护..."}),setTimeout((()=>{uni.hideLoading()}),2e3),'
                 'new Promise(((e,t)=>{let n=ce().SFUemSDKConfig;An(Pn.applyCasTicket,"POST",{applicationCode:"sxfApplicationCode"})'
                 '.then((o=>{let i={url:ce().SFUemSDKConfig.VIRTUAL_LINK_SERVER_URL,name:re().userInfo.staffCode+"@HTTPS",'
                 'ticket:o.content.ticket};On.startPasswordAuth(i,((o,i)=>{let a=JSON.parse(JSON.stringify(o));'
                 '"40001"===a.code?(n.SFUOpenStatus="YES",ce().changeSFUemSDKConfig(n),uni.hideLoading(),Hn(),e(a)):'
                 '(n.SFUOpenStatus="NO",ce().changeSFUemSDKConfig(n),uni.showToast({title:"登录失败",icon:"none"}),'
                 'uni.hideLoading(),Hn(),t(a))}))})).catch((e=>{uni.hideLoading(),t(e)}))})))')
INTRANET_AUTH_NEW = ('Un=()=>__ZHGC_INTRANET__.auth({cfg:ce,user:re,'
                     'req:()=>An(Pn.applyCasTicket,"POST",{applicationCode:"sxfApplicationCode"}),sdk:On,check:Hn,silent:!1})')
INTRANET_INIT = 'handleSFUemSDK(){N("log","at services/SFUemSDKFun.js:21","初始化VPN"),On.initSFUemSDK(),Hn()}'
INTRANET_INIT_NEW = ('handleSFUemSDK(){N("log","at services/SFUemSDKFun.js:21","初始化VPN"),On.initSFUemSDK(),'
                     '__ZHGC_INTRANET__.onInit({cfg:ce,user:re,'
                     'req:()=>An(Pn.applyCasTicket,"POST",{applicationCode:"sxfApplicationCode"}),sdk:On,check:Hn})}')
INTRANET_OPEN = ('Fn().then((o=>{o?to(e,t,n):"YES"===r.VIRTUAL_LINK_AUTO_ON_OFF_LINE?'
                 'Un().then((o=>{Hn(),to(e,t,n)})):uni.showToast({title:"当前未检测到内网连接通道，请打开内网保护访问！"})}))')
INTRANET_OPEN_NEW = '__ZHGC_INTRANET__.beforeOpen({cfg:ce,fn:Fn,un:Un,check:Hn,open:()=>to(e,t,n)})'
INTRANET_REPLACEMENTS = [
    ("内网探测 isIntranet", INTRANET_CHECK, INTRANET_CHECK_NEW),
    ("内网注销 onLogout", INTRANET_LOGOUT, INTRANET_LOGOUT_NEW),
    ("内网认证 auth", INTRANET_AUTH, INTRANET_AUTH_NEW),
    ("内网启动预热 onInit", INTRANET_INIT, INTRANET_INIT_NEW),
    ("内网打开前检查 beforeOpen", INTRANET_OPEN, INTRANET_OPEN_NEW),
]


def fail(msg):
    sys.exit("打补丁失败：" + msg)


def read(path):
    with open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def one(pattern, what):
    hits = glob.glob(pattern)
    if len(hits) != 1:
        fail(f"找到 {len(hits)} 个 {what}（应该正好 1 个）")
    return hits[0]


def strip_blocks(text, markers):
    for start, end in markers:
        text = re.sub(re.escape(start) + r".*?" + re.escape(end), "", text, flags=re.S)
    return text


def check_version(root):
    m = re.search(r"versionName:\s*'?([\w.]+)", read(os.path.join(root, "apktool.yml")))
    ver = m.group(1) if m else "?"
    if ver != TESTED_VERSION:
        print(f"注意：这个 APK 是 {ver}，补丁是按 {TESTED_VERSION} 做的。下面哪一步报错，就按 docs/NOTES.md 更新插入位置。")
    return ver


def load_features():
    """patch/features/<功能>/feature.json：{"name": 名字, "page": 网页脚本（可选）, "webpage_title": 标题事件代码（可选）}"""
    feats = []
    for d in sorted(os.listdir(FEATURES)):
        path = os.path.join(FEATURES, d, "feature.json")
        if not os.path.isfile(path):
            continue
        try:
            f = json.loads(read(path))
        except ValueError as e:
            fail(f"features/{d}/feature.json 不是合法的 JSON：{e}")
        unknown = set(f) - {"name", "page", "webpage_title"}
        if unknown or not isinstance(f.get("name"), str):
            fail(f"features/{d}/feature.json 要有 name，只认 name / page / webpage_title（多了 {sorted(unknown)}）")
        for k in ("page", "webpage_title"):
            if k in f and not os.path.isfile(os.path.join(FEATURES, d, f[k])):
                fail(f"features/{d}/feature.json 里的 {k} 文件 {f[k]} 不存在")
        f["dir"] = d
        feats.append(f)
    if not feats:
        fail("patch/features/ 里一个功能都没有")
    return feats


def patch_pages(root, feats):
    """所有功能的网页脚本合成 assets/zhgc/pages.js。"""
    parts = ["/* 智慧重工程补丁：功能补丁的网页脚本，patch/apply.py 生成。注入器 ZhgcInjector 注进 App 打开的每个网页，"
             "每个脚本自己判断是不是自己的页面；各包一层 try，一个出错不影响别的。 */"]
    names = []
    for f in feats:
        if "page" in f:
            src = read(os.path.join(FEATURES, f["dir"], f["page"])).rstrip()
            parts.append(f"/* ---- {f['name']}：patch/features/{f['dir']}/{f['page']} ---- */\ntry {{\n{src}\n}} catch (e) {{}}")
            names.append(f["name"])
    dst = os.path.join(root, PAGES_ASSET)
    os.makedirs(os.path.dirname(dst), exist_ok=True)
    write(dst, "\n".join(parts) + "\n")
    old = os.path.join(root, "assets", "schedule_beautify.js")  # 以前的位置
    if os.path.exists(old):
        os.remove(old)
    print(f"  ✓ {PAGES_ASSET}（{'、'.join(names) or '没有'}）")


def patch_smali(root):
    """我们的 Java 类放进 MyWebViewClient 所在的 smali 目录（classes3，离 dex 上限还远），onPageFinished 里调注入器。"""
    client = one(os.path.join(root, "smali*", "uts", "sdk", "modules", "appWebview", "MyWebViewClient.smali"),
                 "MyWebViewClient.smali")
    smali_root = os.path.join(root, os.path.relpath(client, root).split(os.sep)[0])
    src = os.path.join(CORE, "smali")
    n = 0
    for dirpath, _, files in os.walk(src):
        for name in files:
            if name.endswith(".smali"):
                dst = os.path.join(smali_root, os.path.relpath(os.path.join(dirpath, name), src))
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                shutil.copyfile(os.path.join(dirpath, name), dst)
                n += 1
    if n == 0:
        fail("patch/core/smali/ 里没有 smali（先运行 dev/make-smali.sh）")
    old = os.path.join(os.path.dirname(client), "SchedulePatch.smali")  # 以前的注入器
    if os.path.exists(old):
        os.remove(old)
    text = read(client).replace(SMALI_CALL, "")
    for call in OLD_SMALI_CALLS:
        text = text.replace(call, "")
    if text.count(SMALI_ANCHOR) != 1:
        fail(f"MyWebViewClient.smali 里 onPageFinished 的 invoke-super 出现 {text.count(SMALI_ANCHOR)} 次（应该 1 次）")
    write(client, text.replace(SMALI_ANCHOR, SMALI_ANCHOR + SMALI_CALL))
    print(f"  ✓ {os.path.basename(smali_root)}/com/zhgc/patch/（{n} 个类），"
          f"{os.path.relpath(client, root)} 的 onPageFinished 调 ZhgcInjector.inject")

    # 网页选文件：多选图片时打开系统相册（ZhgcPicker）
    chrome = os.path.join(os.path.dirname(client), "MyWebChromeClient.smali")
    text = read(chrome).replace(CHOOSER_CALL, "")
    if text.count(CHOOSER_METHOD) != 1:
        fail(f"MyWebChromeClient.smali 里 onShowFileChooser 出现 {text.count(CHOOSER_METHOD)} 次（应该 1 次）")
    start = text.index(CHOOSER_METHOD)
    body = text[start:text.index(".end method", start)]
    if not re.search(r"\n    \.locals [1-9]", body) or "\n    .end annotation\n" not in body:
        fail("MyWebChromeClient.onShowFileChooser 的开头跟做补丁时不一样（.locals / 注解），要看一下")
    at = start + body.index("\n    .end annotation\n") + len("\n    .end annotation\n")
    write(chrome, text[:at] + CHOOSER_CALL + text[at:])
    comp = os.path.join(os.path.dirname(client), "UtsWebviewComponent.smali")
    text = read(comp).replace(BRIDGE_CALL, "")
    if text.count(BRIDGE_ANCHOR) != 1:
        fail(f"UtsWebviewComponent.smali 里注册 jsAndroid 那一句出现 {text.count(BRIDGE_ANCHOR)} 次（应该 1 次）")
    write(comp, text.replace(BRIDGE_ANCHOR, BRIDGE_ANCHOR + BRIDGE_CALL))
    manifest = os.path.join(root, "AndroidManifest.xml")
    text = read(manifest).replace(PICK_ACTIVITY, "")
    if text.count("\n    </application>") != 1:
        fail("AndroidManifest.xml 里 </application> 跟做补丁时不一样，要看一下")
    write(manifest, text.replace("\n    </application>", "\n" + PICK_ACTIVITY + "    </application>"))
    print(f"  ✓ {os.path.relpath(chrome, root)} 的 onShowFileChooser 先问 ZhgcPicker（多选图片走系统相册），"
          "AndroidManifest.xml 登记 ZhgcPickActivity，UtsWebviewComponent 注册 zhgcNative（系统触感）")


def webpage_title_snippet(f):
    # 去掉整行 // 注释；其余原样保留（插在压缩代码的逗号表达式中间，换行没问题）
    lines = [ln.rstrip() for ln in read(os.path.join(FEATURES, f["dir"], f["webpage_title"])).splitlines()]
    return "\n".join(ln for ln in lines if ln.strip() and not ln.lstrip().startswith("//"))


def patch_webpage(root, feats):
    """功能的 webpage_title 代码插在 App 网页页的标题事件处理后面（逗号表达式里，一段接一段）。"""
    path = one(os.path.join(root, "assets", "apps", "*", "www", "packagesWebpage", "webPage", "webPage.js"), "webPage.js")
    text = strip_blocks(read(path), WEB_MARKERS)
    users = [f for f in feats if "webpage_title" in f]
    if users:
        if text.count(WEB_ANCHOR) != 1:
            fail(f"webPage.js 里标题事件处理出现 {text.count(WEB_ANCHOR)} 次（应该 1 次）")
        start, end = WEB_MARKERS[0]
        block = start + "," + ",".join(webpage_title_snippet(f) for f in users) + end
        text = text.replace(WEB_ANCHOR, WEB_ANCHOR + block)
    write(path, text)
    print(f"  ✓ {os.path.relpath(path, root)}（标题事件：{'、'.join(f['name'] for f in users) or '没有'}）")


def patch_intranet(root):
    """修学校内网探测误判（外网也返回 code:200），并加启动后台预热与隧道就绪等待。"""
    path = one(os.path.join(root, "assets", "apps", "*", "www", "app-service.js"), "app-service.js")
    text = strip_blocks(read(path), INTRANET_MARKERS)
    for _, old, new in INTRANET_REPLACEMENTS:
        text = text.replace(new, old)
    for label, old, new in INTRANET_REPLACEMENTS:
        if text.count(old) != 1:
            fail(f"app-service.js 里{label}的插入点出现 {text.count(old)} 次（应该 1 次）")
        text = text.replace(old, new)
    start, end = INTRANET_MARKERS[0]
    write(path, start + read(os.path.join(CORE, "intranet.js")).rstrip() + "\n" + end + text)
    print(f"  ✓ {os.path.relpath(path, root)}（内网自动连接修复：私网 IP 校验、启动静默预热、隧道就绪等待）")


def patch_about(root):
    """「我的 → 关于」页：补丁版本、检查更新、「补丁设置 ›」和设置页（只在设置了 UPDATE_URL 时）。"""
    path = one(os.path.join(root, "assets", "apps", "*", "www", "app-service.js"), "app-service.js")
    www = os.path.dirname(path)
    cfg_path = os.path.join(www, "app-config-service.js")
    text = strip_blocks(read(path), ABOUT_MARKERS)
    text = (text.replace(ABOUT_CLICK_NEW, ABOUT_CLICK).replace(ABOUT_MOUNT_NEW, ABOUT_MOUNT)
            .replace(ABOUT_ROW_NEW, ABOUT_ROW).replace(DEFINE_NEW, DEFINE_ANCHOR))
    cfg = read(cfg_path).replace(ROUTE_NEW, ROUTE_ANCHOR)
    info_json = os.path.join(www, "zhgc-patch.json")
    settings_css = os.path.join(www, *SETTINGS_PATH.split("/")) + ".css"
    for f in (info_json, settings_css):
        if os.path.exists(f):
            os.remove(f)
    if os.path.isdir(os.path.dirname(settings_css)) and not os.listdir(os.path.dirname(settings_css)):
        os.rmdir(os.path.dirname(settings_css))

    url = os.environ.get("UPDATE_URL", "").strip()
    if not url:
        write(path, text)
        write(cfg_path, cfg)
        print("  - 没设置 UPDATE_URL，不加关于页的补丁版本、检查更新、补丁设置（见 local.conf.example）")
        return
    if not url.endswith("/"):
        url += "/"
    if not re.match(r"^https?://[A-Za-z0-9.\-]+(:\d+)?/[A-Za-z0-9._~/\-]*$", url):
        fail(f"UPDATE_URL 不对：{url}（要像 http://1.2.3.4:8090/ 这样）")
    build = os.environ.get("PATCH_BUILD", "").strip()
    if not build.isdigit():
        fail("没有 PATCH_BUILD（打包编号，build.sh 会按打包时间设置）")
    semver = os.environ.get("PATCH_SEMVER", "").strip()
    if not re.match(r"^\d+\.\d+\.\d+$", semver):
        fail(f"PATCH_SEMVER 不对：{semver!r}（版本号，build.sh 从 VERSION 读）")
    pre = os.environ.get("PATCH_PRE", "").strip() == "1"
    ver = os.environ.get("PATCH_VER", "").strip() or "v" + semver
    for anchor in (ABOUT_CLICK, ABOUT_MOUNT, ABOUT_ROW, DEFINE_ANCHOR):
        if text.count(anchor) != 1:
            fail(f"app-service.js 里「关于」页的 {anchor} 出现 {text.count(anchor)} 次（应该 1 次）")
    if cfg.count(ROUTE_ANCHOR) != 1:
        fail(f"app-config-service.js 里关于页的路由出现 {cfg.count(ROUTE_ANCHOR)} 次（应该 1 次）")

    write(info_json, json.dumps({"url": url, "build": int(build), "semver": semver, "pre": pre, "ver": ver},
                                ensure_ascii=False) + "\n")
    text = (text.replace(ABOUT_CLICK, ABOUT_CLICK_NEW).replace(ABOUT_MOUNT, ABOUT_MOUNT_NEW)
            .replace(ABOUT_ROW, ABOUT_ROW_NEW).replace(DEFINE_ANCHOR, DEFINE_NEW))
    start, end = ABOUT_MARKERS[0]
    write(path, start + read(os.path.join(CORE, "about.js")).rstrip() + "\n" + end + text)
    write(cfg_path, cfg.replace(ROUTE_ANCHOR, ROUTE_NEW))
    os.makedirs(os.path.dirname(settings_css), exist_ok=True)
    shutil.copyfile(os.path.join(CORE, "settings.css"), settings_css)
    print(f"  ✓ {os.path.relpath(path, root)}（关于页：补丁 {ver}，检查更新 {url}，补丁设置）")
    print(f"  ✓ 补丁设置页 {SETTINGS_PATH}（路由、页面、样式）")


def main():
    if len(sys.argv) != 2 or not os.path.isfile(os.path.join(sys.argv[1], "apktool.yml")):
        sys.exit("用法：python3 patch/apply.py <apktool 解包目录>")
    root = sys.argv[1]
    ver = check_version(root)
    feats = load_features()
    print(f"打补丁（App {ver}，功能：{'、'.join(f['name'] for f in feats)}）：")
    patch_smali(root)
    patch_pages(root, feats)
    patch_webpage(root, feats)
    patch_intranet(root)
    patch_about(root)


if __name__ == "__main__":
    main()
