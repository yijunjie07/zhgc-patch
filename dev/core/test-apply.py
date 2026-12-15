#!/usr/bin/env python3
"""测 patch/apply.py：拿 build/decoded（./build.sh 解包出来的原版）复制一份打补丁，检查每个插入点。

用法：python3 dev/core/test-apply.py（没有 build/decoded 就跳过，先运行一次 ./build.sh）
"""
import glob
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DECODED = os.path.join(ROOT, "build", "decoded")
sys.path.insert(0, os.path.join(ROOT, "patch"))
import apply as ap  # noqa: E402

failed = 0


def check(name, ok, info=""):
    global failed
    print(("✓ " if ok else "✗ ") + name + ("" if ok or not info else f"\n    {info}"))
    if not ok:
        failed += 1


def read(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def node_ok(path):
    if not shutil.which("node"):
        return True
    return subprocess.run(["node", "--check", path], capture_output=True).returncode == 0


def run_apply(root, env=None):
    e = {k: v for k, v in os.environ.items() if not k.startswith(("UPDATE_URL", "PATCH_"))}
    e.update(env or {})
    r = subprocess.run([sys.executable, os.path.join(ROOT, "patch", "apply.py"), root], env=e, capture_output=True, text=True)
    return r.returncode == 0, r.stdout + r.stderr


def digest(root, paths):
    return {p: hashlib.sha256(open(os.path.join(root, p), "rb").read()).hexdigest() for p in paths}


if not os.path.isfile(os.path.join(DECODED, "apktool.yml")):
    print("- 没有 build/decoded，跳过（先运行一次 ./build.sh）")
    sys.exit(0)

tmp = tempfile.mkdtemp()
root = os.path.join(tmp, "out")
try:
    shutil.copytree(DECODED, root, symlinks=True)
    www = glob.glob(os.path.join(root, "assets", "apps", "*", "www"))[0]
    client = glob.glob(os.path.join(root, "smali*", "uts", "sdk", "modules", "appWebview", "MyWebViewClient.smali"))[0]
    smali_root = os.path.join(root, os.path.relpath(client, root).split(os.sep)[0])
    rel = lambda p: os.path.relpath(p, root)  # noqa: E731
    files = [rel(os.path.join(www, "app-service.js")), rel(os.path.join(www, "packagesWebpage", "webPage", "webPage.js")),
             rel(client), ap.PAGES_ASSET]
    orig_service = read(os.path.join(www, "app-service.js"))
    orig_cfg = read(os.path.join(www, "app-config-service.js"))
    feats = ap.load_features()

    # ---- 没设置 UPDATE_URL ----
    ok, out = run_apply(root)
    svc = os.path.join(www, "app-service.js")
    st0 = read(svc)
    check("没设地址：apply.py 跑通", ok, out[-400:])
    check("没设地址：app-service.js 打进了内网修复、没打关于页，也没有 zhgc-patch.json",
          st0.startswith(ap.INTRANET_MARKERS[0][0]) and ap.ABOUT_MARKERS[0][0] not in st0
          and all(st0.count(new) == 1 for _, _, new in ap.INTRANET_REPLACEMENTS)
          and node_ok(svc) and not os.path.exists(os.path.join(www, "zhgc-patch.json")))

    pages = os.path.join(root, ap.PAGES_ASSET)
    text = read(pages) if os.path.exists(pages) else ""
    check("pages.js 生成了，语法正确", bool(text) and node_ok(pages))
    for f in feats:
        if "page" in f:
            src = read(os.path.join(ap.FEATURES, f["dir"], f["page"])).rstrip()
            check(f"pages.js 里有「{f['name']}」的网页脚本（原样，包一层 try）", f"try {{\n{src}\n}} catch (e) {{}}" in text)
    check("旧的 assets/schedule_beautify.js 不在了", not os.path.exists(os.path.join(root, "assets", "schedule_beautify.js")))

    ours = sorted(os.path.relpath(p, os.path.join(ap.CORE, "smali")) for p in glob.glob(os.path.join(ap.CORE, "smali", "**", "*.smali"), recursive=True))
    check(f"我们的 {len(ours)} 个 Java 类都放进了 {os.path.basename(smali_root)}",
          bool(ours) and all(os.path.isfile(os.path.join(smali_root, p)) for p in ours), ours)
    ct = read(client)
    check("onPageFinished 里调 ZhgcInjector.inject 一次，没有旧的 SchedulePatch",
          ct.count(ap.SMALI_CALL) == 1 and "SchedulePatch" not in ct and ct.index(ap.SMALI_ANCHOR) < ct.index(ap.SMALI_CALL))
    chrome = os.path.join(os.path.dirname(client), "MyWebChromeClient.smali")
    files.append(rel(chrome))
    files.append("AndroidManifest.xml")
    cht = read(chrome)
    m = cht.index(ap.CHOOSER_METHOD)
    body = cht[m:cht.index(".end method", m)]
    check("网页选文件：onShowFileChooser 开头先问 ZhgcPicker 一次（在 App 自己的代码前面）",
          cht.count(ap.CHOOSER_CALL) == 1 and ap.CHOOSER_CALL in body and body.index(ap.CHOOSER_CALL) < body.index('const-string v0, "webView"'))
    comp = os.path.join(os.path.dirname(client), "UtsWebviewComponent.smali")
    files.append(rel(comp))
    ct3 = read(comp)
    check("网页组件：注册 jsAndroid 后面接着注册 zhgcNative 一次", ct3.count(ap.BRIDGE_CALL) == 1 and ct3.index(ap.BRIDGE_ANCHOR) < ct3.index(ap.BRIDGE_CALL))
    mf = read(os.path.join(root, "AndroidManifest.xml"))
    check("AndroidManifest.xml 登记了相册多选的 ZhgcPickActivity 一次（不导出）",
          mf.count(ap.PICK_ACTIVITY) == 1 and 'android:exported="false"' in ap.PICK_ACTIVITY and mf.index(ap.PICK_ACTIVITY) < mf.index("</application>"))
    inj = read(os.path.join(smali_root, "com", "zhgc", "patch", "ZhgcInjector.smali"))
    check("注入器读的就是 pages.js", f'"{ap.PAGES_ASSET.replace(os.sep, "/").replace("assets/", "", 1)}"' in inj)

    web = os.path.join(www, "packagesWebpage", "webPage", "webPage.js")
    wt = read(web)
    start, end = ap.WEB_MARKERS[0]
    users = [f for f in feats if "webpage_title" in f]
    check("webPage.js：标题事件后面插了一次，语法正确", wt.count(start) == (1 if users else 0) and node_ok(web))
    for f in users:
        check(f"webPage.js 里有「{f['name']}」的标题事件代码", ap.webpage_title_snippet(f) in wt)

    first = digest(root, files)
    ok, out = run_apply(root)
    check("没设地址：再跑一遍，结果一模一样", ok and digest(root, files) == first)

    # ---- 设置了 UPDATE_URL ----
    env = {"UPDATE_URL": "http://203.0.113.10:8090/abc-def/", "PATCH_BUILD": "20261204120000", "PATCH_SEMVER": "1.2.3",
           "PATCH_PRE": "0", "PATCH_VER": "v1.2.3"}
    ok, out = run_apply(root, env)
    svc = os.path.join(www, "app-service.js")
    st = read(svc)
    check("设了地址：apply.py 跑通", ok, out[-400:])
    check("设了地址：about.js 插在 app-service.js 最前面，语法正确",
          st.startswith(ap.ABOUT_MARKERS[0][0]) and read(os.path.join(ap.CORE, "about.js")).rstrip() in st and node_ok(svc))
    check("设了地址：关于页和内网修复都接上了",
          all(st.count(x) == 1 for x in (ap.ABOUT_CLICK_NEW, ap.ABOUT_MOUNT_NEW, ap.ABOUT_ROW_NEW, ap.DEFINE_NEW))
          and st.count(ap.INTRANET_MARKERS[0][0]) == 1
          and all(st.count(new) == 1 for _, _, new in ap.INTRANET_REPLACEMENTS))
    cfgp = os.path.join(www, "app-config-service.js")
    ct2 = read(cfgp)
    check("设了地址：路由表里加了设置页一次，语法正确", ct2.count(ap.ROUTE_NEW) == 1 and node_ok(cfgp))
    css = os.path.join(www, *ap.SETTINGS_PATH.split("/")) + ".css"
    check("设了地址：设置页的样式文件在", os.path.isfile(css) and read(css) == read(os.path.join(ap.CORE, "settings.css")))
    info = json.loads(read(os.path.join(www, "zhgc-patch.json")))
    check("设了地址：zhgc-patch.json 写对了", info == {"url": env["UPDATE_URL"], "build": 20261204120000, "semver": "1.2.3", "pre": False, "ver": "v1.2.3"}, info)
    svc1 = st
    ok, out = run_apply(root, dict(env, PATCH_BUILD="20261205120000"))
    check("设了地址：只是打包编号变了，app-service.js 不变（增量补丁才小）",
          ok and read(svc) == svc1 and json.loads(read(os.path.join(www, "zhgc-patch.json")))["build"] == 20261205120000)
    ok, out = run_apply(root)
    check("再不设地址打一遍：app-service.js 回到仅内网修复、路由表变回原版，设置页的样式去掉",
          ok and read(svc) == st0 and read(cfgp) == orig_cfg and not os.path.exists(css))
finally:
    shutil.rmtree(tmp)

print(f"\n{failed} 项失败" if failed else "\n全部通过")
sys.exit(1 if failed else 0)
