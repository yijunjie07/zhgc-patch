#!/usr/bin/env python3
"""测更新服务器 server/server.py：
- 连 GitHub：连不上时重试、显示成「连不上 GitHub」（橙色）、过 1 分钟、2 分钟……再试；地址写错这种才算出错（红色）；连上以后清掉
- 打包被打断（打包时服务器重启了）：下次还会再打；重启时清掉以前版本留下的「记了看过、其实没打完」；「马上检查」把每个版本重看一遍
- 学校出了新版本：下载下来先打测试版（正式版不动），首页点「用新版发正式版」才换；打包失败不能换
git 命令、打包都是假的，不联网。

用法：python3 dev/core/test-server.py
"""
import os
import subprocess
import sys
import tempfile
import time

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = tempfile.mkdtemp()
os.environ.update(DATA_DIR=DATA, KS_PASS="123456", SCHOOL_API_BASE="http://127.0.0.1:9", POLL_SECONDS="180", GIT_TRIES="3")
sys.path.insert(0, os.path.join(ROOT, "server"))
import server as sv  # noqa: E402

for name, data in (("local-patch.keystore", b"ks"), ("base.apk", b"PK base")):
    with open(os.path.join(DATA, name), "wb") as f:
        f.write(data)
sv.state["school_checked"] = time.time()  # 不去问学校的版本接口
sv.BRANCHES = {"stable": "main", "test": ""}
time.sleep = lambda s: None  # 重试之间不用真的等

failed = 0


def check(name, ok, info=""):
    global failed
    print(("✓ " if ok else "✗ ") + name + ("" if ok or not info else f"\n    {info}"))
    if not ok:
        failed += 1


ls_calls = []
ls_plan = []  # 每次 ls-remote 依次：("timeout",) / ("err", 输出) / ("ok", 输出)
HEADS = {}    # 分支 → 提交（checkout 以后 rev-parse 返回它）
FILES = {}    # 分支 → git ls-files -s 的输出（决定打包输入指纹）
fetched = {"branch": ""}


def fake_run(cmd, cwd=None, env=None, timeout=600):
    if cmd[:2] == ["git", "-C"]:
        sub = cmd[3]
        if sub == "fetch":
            fetched["branch"] = cmd[-1].rsplit("/", 1)[-1]
        elif sub == "rev-parse":
            return HEADS[fetched["branch"]] + "\n"
        elif sub == "ls-files":
            return FILES[fetched["branch"]]
        return ""
    if cmd[:2] == ["git", "ls-remote"]:
        ls_calls.append((cmd, env, timeout))
        kind, *rest = ls_plan.pop(0) if ls_plan else ("ok", "")
        if kind == "timeout":
            raise subprocess.TimeoutExpired(cmd, timeout)
        if kind == "err":
            raise RuntimeError(f"git ls-remote --heads 失败：{rest[0]}")
        return rest[0]
    if cmd[:1] == ["apktool"]:
        return "3.0.3"
    return ""


sv.run = fake_run

# 1. 三次都超时
ls_plan[:] = [("timeout",)] * 3
d = sv.check_round()
check("超时：一轮里试了 3 次", len(ls_calls) == 3, len(ls_calls))
check("超时：git 不会弹出要密码、卡住的连接会断开", ls_calls[0][1].get("GIT_TERMINAL_PROMPT") == "0" and ls_calls[0][1].get("GIT_HTTP_LOW_SPEED_TIME") == "30")
check("超时：算「连不上 GitHub」（橙色），不算出错（红色）", sv.state["net"].get("count") == 1 and sv.state["error"] == "", sv.state)
check("超时：上次检查写「连不上 GitHub」", sv.state["last_result"] == "连不上 GitHub", sv.state["last_result"])
check("超时：1 分钟后再试", d == 60, d)
view = sv.status_view()
check("页面能拿到「连续几次」", view["net"].get("count") == 1 and "last_ok_ts" in view, view["net"])

# 2. 网络报错（不是超时），第二次
ls_calls.clear()
ls_plan[:] = [("err", "fatal: unable to access 'https://github.com/x.git/': Could not resolve host: github.com")] * 3
d = sv.check_round()
check("解析不了域名：也算连不上，已连续 2 次，2 分钟后再试", sv.state["net"].get("count") == 2 and d == 120 and sv.state["error"] == "", (sv.state["net"], d))
for _ in range(5):
    ls_plan[:] = [("timeout",)] * 3
    d = sv.check_round()
check("一直连不上：最多隔 POLL（3 分钟）再试", d == 180, d)

# 3. 地址写错：不是网络问题，不重试，算出错（红色）
ls_calls.clear()
ls_plan[:] = [("err", "remote: Repository not found.\nfatal: repository 'https://github.com/x/nope.git/' not found")]
d = sv.check_round()
check("仓库不存在：只试 1 次，算出错（红色）", len(ls_calls) == 1 and "not found" in sv.state["error"], (len(ls_calls), sv.state["error"][:80]))

# 4. 连上了：清掉，记下上次连上的时间
sha = "a" * 40
c = sv.chan("stable")
c.update(head=sha, base=sv.sha256_file(sv.BASE_APK), env=sv.env_fp(), note="没变")  # 什么都不用做
ls_plan[:] = [("timeout",), ("ok", f"{sha}\trefs/heads/main\n")]
t0 = time.time()
d = sv.check_round()
check("第一次超时、第二次连上：这一轮成功，不算连不上", sv.state["net"] == {} and sv.state["error"] == "" and d == 180, (sv.state["net"], sv.state["error"], d))
check("连上了：记下上次连上的时间，上次检查写「没有新提交」", sv.state["last_ok_ts"] >= t0 and sv.state["last_result"] == "没有新提交", sv.state["last_result"])

# 5. 打包被打断（服务器在打包时重启）
import json  # noqa: E402

builds = []
interrupt = {"on": True}


def fake_build(ch, branch, sha, fp, done, base_file=None):
    builds.append(sha)
    if interrupt["on"]:
        return  # 进程被杀掉了：什么都没来得及记
    sv.chan(ch).update(done, commit=sha, fp=fp, error="", note="")


check("安装包名字：新的 zhgc-patch-*、仓库改名前的 zhgc-kebiao-* 都认（旧版照样做增量补丁、给手机下载）",
      bool(sv.APK_RE.fullmatch("zhgc-patch-20261204120000.apk") and sv.APK_RE.fullmatch("zhgc-kebiao-20261204120000.apk"))
      and not sv.APK_RE.fullmatch("other-1.apk"))
sv.build = fake_build
sv.state["channels"] = {}
os.makedirs(sv.WWW, exist_ok=True)
with open(os.path.join(sv.WWW, "latest.json"), "w") as f:
    f.write('{"build": 1, "apk": "zhgc-patch-1.apk"}')  # 正式版已经发布过一个
s1 = "b" * 40
HEADS["main"] = s1
FILES["main"] = "100644 1111 0\tpatch/features/schedule/page.js\n"
heads_out = lambda: f"{HEADS['main']}\trefs/heads/main\n"  # noqa: E731
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("打包被打断：没记下看过这个提交", len(builds) == 1 and sv.chan("stable").get("head", "") != s1, sv.chan("stable"))
interrupt["on"] = False
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("打包被打断：下一轮重新打", builds == [s1, s1] and sv.chan("stable")["head"] == s1 and sv.chan("stable")["commit"] == s1, builds)
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("打完了：下一轮不再打", len(builds) == 2, builds)

# 6. 「马上检查」：每个版本重看一遍，打包用的东西没变就不打，也不写「只改了不影响 App 的文件」
sv.force_recheck()
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("马上检查：重看一遍，没变就不打，不写多余的说明", len(builds) == 2 and sv.chan("stable")["head"] == s1 and not sv.chan("stable").get("note"), sv.chan("stable"))

# 7. 只改了文档的新提交：不打，写说明
s2 = "c" * 40
HEADS["main"] = s2
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("只改了文档的新提交：不打包，写说明", len(builds) == 2 and "只改了不影响 App 的文件" in sv.chan("stable").get("note", ""), sv.chan("stable"))
FILES["main"] = "100644 2222 0\tpatch/features/schedule/page.js\n"
s3 = "d" * 40
HEADS["main"] = s3
ls_plan[:] = [("ok", heads_out())]
sv.check_round()
check("改了 App 的新提交：打包", builds[-1] == s3 and len(builds) == 3, builds)

# 8. 重启时：以前版本留下的「记了看过、其实没打完」清掉；确定不用打（有说明）、失败过的不动
with open(sv.STATE_FILE, "w", encoding="utf-8") as f:
    json.dump({"channels": {
        "test": {"head": "x" * 40, "commit": "y" * 40, "error": "", "note": ""},
        "stable": {"head": "a" * 40, "commit": "z" * 40, "error": "", "note": "最新提交 aaaaaaa 只改了不影响 App 的文件"},
        "other": {"head": "e" * 40, "commit": "f" * 40, "error": "build.sh 失败", "note": ""},
    }}, f)
sv.state["channels"] = {}
sv.load_state()
ch = sv.state["channels"]
check("重启：没打完的清掉（会重新打），有说明的、失败过的不动",
      ch["test"]["head"] == "" and ch["stable"]["head"] == "a" * 40 and ch["other"]["head"] == "e" * 40, ch)

# 9. 学校出了新版本
school = {"version": "V7.09.0202"}
sv.fetch_json = lambda url: {"content": {"version": school["version"], "androidUrl": "http://school.example/app.apk"}}
downloads = []


def fake_download(url, dest):
    downloads.append(dest)
    with open(dest, "wb") as f:
        f.write(b"PK new " + school["version"].encode())


sv.download_apk = fake_download
built = []  # (版本, 代码分支, 用的原版 APK)
fail_next = {"on": False}


def fake_build2(ch, branch, sha, fp, done, base_file=None):
    base_file = base_file or sv.BASE_APK
    built.append((ch, branch, os.path.basename(base_file)))
    c = sv.chan(ch)
    if ch == "test" and fail_next["on"]:
        c.update(done, commit=sha, fp=fp, error="build.sh 失败：webPage.js 里标题事件处理出现 0 次", note="")
        return
    with open(base_file, "rb") as f:
        data = f.read()  # 假的 APK：b"PK base" 是 7.09.0202，b"PK new V7.10.0101" 是 7.10.0101
    sv.state.setdefault("apk_versions", {})[done["base"]] = data[len(b"PK new V"):].decode() if data.startswith(b"PK new V") else "7.09.0202"
    d = sv.www_dir(ch)
    os.makedirs(d, exist_ok=True)
    with open(os.path.join(d, "latest.json"), "w") as f:
        json.dump({"build": len(built), "apk": "zhgc-patch-1.apk"}, f)
    c.update(done, commit=sha, fp=fp, error="", note="")


sv.build = fake_build2
sv.BRANCHES = {"stable": "main", "test": "test"}
sv.state.update(channels={}, apk_versions={}, base_version="", next_base={}, school_checked=0)
for f in (os.path.join(sv.WWW, "latest.json"), os.path.join(sv.WWW, "test", "latest.json")):
    if os.path.exists(f):
        os.remove(f)
HEADS.clear(); FILES.clear()
HEADS["main"] = "1" * 40
FILES["main"] = "100644 aaaa 0\tpatch/features/schedule/page.js\n"
ls_plan[:] = [("ok", f"{HEADS['main']}\trefs/heads/main\n")]


def round_(heads_text=None):
    sv.state["school_checked"] = 0  # 每轮都去问学校
    ls_plan[:] = [("ok", heads_text or f"{HEADS['main']}\trefs/heads/main\n")]
    sv.check_round()


round_()
check("学校没出新版本：正式版照常打，不下载新版", built == [("stable", "main", "base.apk")] and not downloads and not sv.state["next_base"], (built, downloads))
check("打过一次包以后知道正式版用的学校 App 版本", sv.base_version() == "7.09.0202", sv.base_version())

school["version"] = "V7.10.0101"
built.clear()
round_()
check("学校出了新版本：下载成 base-next.apk", downloads == [sv.NEXT_APK] and os.path.isfile(sv.NEXT_APK) and sv.state["next_base"].get("version") == "V7.10.0101", (downloads, sv.state["next_base"]))
check("用它打测试版（没有 test 分支就用 main 的代码），正式版不动", built == [("test", "main", "base-next.apk")], built)
check("首页：新版本打好了，可以发正式版", sv.next_view().get("status") == "ready", sv.next_view())
round_()
check("下一轮：不重复下载、不重复打", len(downloads) == 1 and len(built) == 1, (downloads, built))

check("还没打好：不能发正式版", (sv.state.__setitem__("phase", "building") or sv.promote()) == "正在打包，等打完再点")
sv.state["phase"] = "checking"
check("正在检查：不能发正式版", sv.promote() == "正在检查，等一下再点")
sv.state["phase"] = ""
why = sv.promote()
check("点「用新版发正式版」：新版换成正式版用的", why == "" and open(sv.BASE_APK, "rb").read().startswith(b"PK new V7.10") and not os.path.exists(sv.NEXT_APK) and sv.state["next_base"] == {}, why)
sv.wake.clear()
built.clear()
round_()
check("换了以后：正式版用新版重新打，测试版撤下（没有单独的测试代码），不再下载",
      built == [("stable", "main", "base.apk")] and not sv.published("test") and sv.base_version() == "7.10.0101" and len(downloads) == 1,
      (built, sv.base_version(), downloads))

school["version"] = "V7.08.0100"
built.clear()
round_()
check("官网的版本反而更旧：不理", len(downloads) == 1 and not sv.state["next_base"] and not built, (downloads, sv.state["next_base"], built))

school["version"] = "V7.11.0001"
fail_next["on"] = True
built.clear()
round_()
check("新版本打包失败：首页写打包失败，正式版不动", built == [("test", "main", "base-next.apk")] and sv.next_view().get("status") == "failed", (built, sv.next_view()))
check("打包失败：不能发正式版", sv.promote() == "测试版还没用新版打好" and os.path.isfile(sv.NEXT_APK))

fail_next["on"] = False
sv.force_recheck()
HEADS["test"] = "2" * 40
FILES["test"] = "100644 bbbb 0\tpatch/features/schedule/page.js\n"
built.clear()
round_(f"{HEADS['main']}\trefs/heads/main\n{HEADS['test']}\trefs/heads/test\n")
check("有 test 分支的改动：测试版用 test 的代码 + 新版的学校 App", ("test", "test", "base-next.apk") in built and ("stable", "main", "base.apk") not in built, built)

print(f"\n{failed} 项失败" if failed else "\n全部通过")
sys.exit(1 if failed else 0)
