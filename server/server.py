#!/usr/bin/env python3
"""zhgc-patch 更新服务器（在 Docker 里跑，见 server/README.md）。

做两件事：
1. 每隔 POLL_SECONDS 看一次 GitHub 仓库：main 分支（正式版）、test 分支（测试版）有新提交，
   就拉代码、用仓库里的 build.sh 打包签名，放到对外的目录里。
2. 提供 HTTP（只在 PUBLIC_URL 的路径下面）：
     latest.json / test/latest.json      App「我的 → 关于 → 检查更新」读这两个，装编号大的那个
     zhgc-patch-<编号>.apk               安装包
     patches/<旧版指纹前16位>-<编号>.zdelta 增量补丁：从旧版到这个版本（server/zdelta.py 生成，手机上 ZhgcDelta 还原）
     （首页）+ info.json                  普通用户的下载页：只有正式版的下载（第一次装用手机浏览器打开）
     admin/                              管理页（第一次打开网页时设置管理员账号，以后登录）：状态、测试版、打包日志、
                                         马上检查、用新版发正式版、学校接口地址、改用户名、改密码（要旧密码）；admin/ 下面别的地址都要先登录
学校接口地址可以换成另一台服务器上反向代理到学校的地址（SCHOOL_API_BASE，或者在管理页里改）：学校只认某些 IP 的时候用。

/data 里放：
  local-patch.keystore   签名文件（从 Mac 上拷过来，必须跟手机上装的是同一个）
  base.apk               学校原版 APK（没有就从学校官网的下载接口下载）
  repo/  www/  logs/  state.json   程序自己用
  settings.json          管理页里改的设置（学校接口地址）
  admin.json             管理员账号（第一次打开网页时设置，密码只存加盐哈希；忘了密码就删掉它，再打开网页重新设置）
  admin.key              管理页登录用的随机密钥（自己生成，删了大家要重新登录）
"""
import hashlib
import hmac
import html
import json
import os
import re
import shutil
import subprocess
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import quote, urlsplit

import zdelta

DATA = os.environ.get("DATA_DIR", "/data")
PUBLIC_URL = os.environ.get("PUBLIC_URL", "").strip()
REPO_URL = os.environ.get("REPO_URL", "https://github.com/yijunjie07/zhgc-patch.git").strip()
BRANCHES = {"stable": os.environ.get("STABLE_BRANCH", "main").strip(),
            "test": os.environ.get("TEST_BRANCH", "test").strip()}
POLL = max(30, int(os.environ.get("POLL_SECONDS", "180")))
PORT = int(os.environ.get("PORT", "8090"))
KS_PASS = os.environ.get("KS_PASS", "")
KS_ALIAS = os.environ.get("KS_ALIAS", "schedulepatch")
KEEP = max(1, int(os.environ.get("KEEP", "3")))
# 连 GitHub：每次最多试 GIT_TRIES 次；ls-remote / fetch 各自的超时（秒）
GIT_TRIES = max(1, int(os.environ.get("GIT_TRIES", "3")))
LS_TIMEOUT = int(os.environ.get("GIT_LS_TIMEOUT", "40"))
FETCH_TIMEOUT = int(os.environ.get("GIT_FETCH_TIMEOUT", "180"))
SCHOOL_ORIGIN = "https://i.cqpue.edu.cn"
SCHOOL_VERSION_PATH = "/business-center-front/cConfigInfo/getLatestVersion"
# 学校接口地址：学校只认某些 IP 的时候，换成另一台服务器上反向代理到 https://i.cqpue.edu.cn 的地址
# （比如 https://example.com/cqpue-proxy，nginx 配置见 server/README.md）。空着就直连学校。
# 管理页里改过以后以管理页的为准（存在 settings.json）
SCHOOL_API_BASE = os.environ.get("SCHOOL_API_BASE", "").strip().rstrip("/")
SESSION_DAYS = 30      # 管理页登录记住几天
PBKDF2_ITER = 200000   # 管理员密码哈希的迭代次数
BUILD_TOOLS = os.environ.get("BUILD_TOOLS", "/usr/bin")

KEYSTORE = os.path.join(DATA, "local-patch.keystore")
BASE_APK = os.path.join(DATA, "base.apk")        # 正式版用的学校原版 APK
NEXT_APK = os.path.join(DATA, "base-next.apk")   # 学校出的新版本：先用它打测试版，确认了再换成正式版用的
SCHOOL_CHECK = int(os.environ.get("SCHOOL_CHECK_SECONDS", "3600"))  # 多久问一次学校官网的版本
REPO = os.path.join(DATA, "repo")
WWW = os.path.join(DATA, "www")
LOGS = os.path.join(DATA, "logs")
STATE_FILE = os.path.join(DATA, "state.json")
SETTINGS_FILE = os.path.join(DATA, "settings.json")
ADMIN_KEY_FILE = os.path.join(DATA, "admin.key")
ACCOUNT_FILE = os.path.join(DATA, "admin.json")
CHANNEL_NAME = {"stable": "正式版", "test": "测试版"}
# 这些不会进 App：提交只改了它们，就不重新打包（也就不会让手机白更新一次）。
# 别的文件都算会影响 App，包括以后新加的：宁可多打一次，也不漏打。
NOT_IN_APP_DIRS = ("docs/", "dev/", "server/", ".github/")
NOT_IN_APP_FILES = ("LICENSE", ".gitignore", "local.conf.example")
APK_RE = re.compile(r"zhgc-(?:patch|kebiao)-\d+\.apk")  # zhgc-kebiao-* 是仓库改名（zhgc-kebiao → zhgc-patch）前打的
PATCH_RE = re.compile(r"[0-9a-f]{16}-\d+\.zdelta")
MAX_PATCH_SOURCES = 6  # 给最近几个旧安装包各做一个补丁

lock = threading.Lock()
wake = threading.Event()
STARTED = time.time()
# phase：""（空闲）/ "checking"（在看 GitHub）/ "building"（在打包 building 这个版本）
# net：连不上 GitHub 的情况 {count: 连续几次, since: 从什么时候开始}；last_ok_ts：上次连上 GitHub 的时间
state = {"channels": {}, "last_check": "", "last_check_ts": 0, "next_check": 0, "last_result": "", "error": "",
         "phase": "", "phase_since": 0, "building": "", "base_version": "", "school_version": "",
         "net": {}, "last_ok_ts": 0,
         "base_sha": "", "apk_versions": {}, "next_base": {}}
# base_sha：正式版用的原版 APK 的 SHA-256；apk_versions：原版 APK 的 SHA-256 → 版本号（打包时从解包结果读）；
# next_base：学校出的新版本 {version, sha, since}，有它的时候测试版用它打
results = []  # 这一轮检查做了什么，检查完写进 state["last_result"]
settings = {}  # 管理页里改的设置：school_api（有这个键就以它为准，空字符串 = 直连学校）


def set_phase(phase, building=""):
    state.update(phase=phase, building=building, phase_since=time.time())


def log(msg):
    print(time.strftime("%m-%d %H:%M:%S"), msg, flush=True)


def now():
    return time.strftime("%Y-%m-%d %H:%M:%S")


def chan(ch):
    # head：分支上最新的提交；commit / fp：上次打包（成功或失败）用的提交和输入指纹；
    # base / env：上次看的时候原版 APK、打包设置的指纹；note：没打包的原因
    return state["channels"].setdefault(ch, {"head": "", "commit": "", "fp": "", "base": "", "env": "", "error": "",
                                             "note": "", "log": "", "built_at": ""})


def save_state():
    with lock:
        tmp = STATE_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(state, f, ensure_ascii=False, indent=2)
        os.replace(tmp, STATE_FILE)


def load_state():
    try:
        with open(STATE_FILE, encoding="utf-8") as f:
            state.update(json.load(f))
    except (OSError, ValueError):
        pass
    state.update(building="", phase="")
    for c in state["channels"].values():
        # 记了看过这个提交、却没打完也没说不用打（以前的版本在打包前就记了，打包时重启了）：重新处理
        if c.get("head") and c.get("head") != c.get("commit") and not c.get("error") and not c.get("note"):
            c["head"] = ""


def load_settings():
    try:
        with open(SETTINGS_FILE, encoding="utf-8") as f:
            settings.update(json.load(f))
    except (OSError, ValueError):
        pass


def save_settings():
    with lock:
        tmp = SETTINGS_FILE + ".tmp"
        with open(tmp, "w", encoding="utf-8") as f:
            json.dump(settings, f, ensure_ascii=False, indent=2)
        os.replace(tmp, SETTINGS_FILE)


def www_dir(ch):
    return WWW if ch == "stable" else os.path.join(WWW, "test")


def published(ch):
    try:
        with open(os.path.join(www_dir(ch), "latest.json"), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def run(cmd, cwd=None, env=None, timeout=600):
    p = subprocess.run(cmd, cwd=cwd, env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                       text=True, timeout=timeout)
    if p.returncode != 0:
        raise RuntimeError(f"{' '.join(cmd[:3])} 失败：{p.stdout.strip()[-600:]}")
    return p.stdout


class NetError(RuntimeError):
    """连不上 GitHub（网络问题，不是配置错了）：页面上显示成橙色，过一会儿自己再试。"""


# git 报这些就是网络问题
NET_WORDS = ("timed out", "Could not resolve", "Failed to connect", "Couldn't connect", "Connection reset",
             "Connection refused", "Connection timed out", "Operation timed out", "unable to access", "SSL",
             "TLS", "gnutls", "early EOF", "RPC failed", "Recv failure", "Empty reply", "Network is unreachable",
             "transfer closed", "unexpected disconnect", "HTTP2 framing")
# 卡住不动（30 秒内平均每秒不到 1 KB）就断开重试；不要弹出要密码的提示，没有就直接失败
GIT_ENV = dict(os.environ, GIT_TERMINAL_PROMPT="0", GIT_HTTP_LOW_SPEED_LIMIT="1000", GIT_HTTP_LOW_SPEED_TIME="30")


def git_net(cmd, timeout, cwd=None):
    """要连 GitHub 的 git 命令：网络问题最多试 GIT_TRIES 次，都不行抛 NetError；别的错误（比如地址写错）直接抛。"""
    why = ""
    for i in range(GIT_TRIES):
        if i:
            time.sleep(3 * i)
        try:
            return run(cmd, cwd=cwd, env=GIT_ENV, timeout=timeout)
        except subprocess.TimeoutExpired:
            why = f"等了 {timeout} 秒没反应"
        except RuntimeError as e:
            if not any(w.lower() in str(e).lower() for w in NET_WORDS):
                raise
            why = str(e).split("失败：", 1)[-1][-200:]
        log(f"连 GitHub 第 {i + 1} 次没成功：{why}")
    raise NetError(why)


def fetch_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": "zhgc-update"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def ver_tuple(v):
    """'V7.09.0202' / '7.09.0202' → (7, 9, 202)，比新旧用。"""
    nums = re.findall(r"\d+", str(v or ""))
    return tuple(int(n) for n in nums)


def base_version():
    """正式版用的学校 App 版本（打过包才知道）。"""
    return state.get("apk_versions", {}).get(state.get("base_sha", ""), "") or state.get("base_version", "")


def school_base():
    """学校接口地址（结尾没有 /）：管理页改过的、.env 里的 SCHOOL_API_BASE，都没有就是学校自己的。"""
    base = settings["school_api"] if "school_api" in settings else SCHOOL_API_BASE
    return base or SCHOOL_ORIGIN


def check_base(url):
    """管理页填的学校接口地址对不对：返回错误（空 = 没问题）。空着 = 直连学校。"""
    if not url:
        return ""
    u = urlsplit(url)
    if u.scheme not in ("http", "https") or not u.hostname or u.query or u.fragment:
        return "要填完整的 http(s):// 地址，比如 https://example.com/cqpue-proxy"
    return ""


def school_latest():
    """问学校最新的版本：返回接口里的 content（version、androidUrl……）。
    学校接口地址换过的话，下载地址在学校域名下面的也换成经过它的（在别的域名上就直接下载）。"""
    base = school_base()
    info = fetch_json(base + SCHOOL_VERSION_PATH).get("content") or {}
    url = str(info.get("androidUrl") or "")
    if base != SCHOOL_ORIGIN and url.startswith(SCHOOL_ORIGIN + "/"):
        info = dict(info, androidUrl=base + url[len(SCHOOL_ORIGIN):])
    return info


def download_apk(url, dest):
    tmp = dest + ".tmp"
    url = quote(url, safe=":/?#[]@!$&'()*+,;=%~")  # 文件名里有中文的话转成 %XX（已经转过的不动）
    req = urllib.request.Request(url, headers={"User-Agent": "zhgc-update"})
    with urllib.request.urlopen(req, timeout=300) as r, open(tmp, "wb") as f:
        shutil.copyfileobj(r, f)
    with open(tmp, "rb") as f:
        if f.read(2) != b"PK":
            os.remove(tmp)
            raise RuntimeError("下载的原版 APK 不对（不是 zip 文件）")
    os.replace(tmp, dest)


def ensure_base():
    """没有 base.apk 就从学校官网的下载接口下载。每 SCHOOL_CHECK 秒问一次学校最新的版本：
    比正式版用的新，就下载成 base-next.apk，测试版用它打；在首页点「用新版发正式版」才换成正式版用的。"""
    have = os.path.isfile(BASE_APK)
    if have and time.time() - state.get("school_checked", 0) < SCHOOL_CHECK:
        return
    state["school_checked"] = time.time()  # 成功失败都隔一会儿再问，别老去敲学校的服务器
    try:
        info = school_latest()
        state["school_version"] = str(info.get("version") or "")
        state["school_error"] = ""
    except Exception as e:  # 学校接口连不上不影响打包
        info = {}
        state["school_error"] = str(e)[-300:]
        log(f"学校版本接口（{school_base()}）：{e}")
    state["school_ts"] = time.time()
    url = info.get("androidUrl")
    if not have:
        if not url:
            why = f"（{state['school_error']}）" if state.get("school_error") else ""
            raise RuntimeError(f"没有 /data/base.apk，学校官网接口也没拿到下载地址{why}。"
                               "把原版 APK 放到 data/base.apk，或者在管理页改学校接口地址")
        log(f"下载学校原版 APK {state['school_version']}：{url}")
        download_apk(url, BASE_APK)
        return
    school, cur = ver_tuple(state.get("school_version")), ver_tuple(base_version())
    nb = state.get("next_base") or {}
    if not school or not cur:
        return  # 还不知道正式版用的是哪个版本（还没打过包），先不动
    if school <= cur:
        if nb:
            clear_next()  # 官网又不比正式版新了（比如已经换过了）
        return
    if nb and ver_tuple(nb.get("version")) == school and os.path.isfile(NEXT_APK):
        return  # 这个新版本已经下过了
    if not url:
        return
    log(f"学校 App 出了新版本 {state['school_version']}（正式版用的是 {base_version()}），下载下来打测试版")
    try:
        download_apk(url, NEXT_APK)
    except Exception as e:
        log(f"下载学校 App 新版本失败，过一会儿再试：{e}")
        state["school_error"] = f"下载新版本失败：{str(e)[-260:]}"
        state["school_checked"] = 0
        return
    state["next_base"] = {"version": state["school_version"], "sha": sha256_file(NEXT_APK), "since": time.time()}
    results.append(f"学校 App 出了新版本 {state['school_version']}，用它打测试版")


def clear_next():
    if os.path.exists(NEXT_APK):
        os.remove(NEXT_APK)
    state["next_base"] = {}


def promote():
    """首页点了「用新版发正式版」：新版的学校 App 换成正式版用的，下一轮正式版用它重新打。返回出错的原因（空 = 好了）。"""
    nb = state.get("next_base") or {}
    c = state["channels"].get("test", {})
    if not nb or not os.path.isfile(NEXT_APK):
        return "没有新版的学校 App"
    if state.get("phase") == "building":
        return "正在打包，等打完再点"
    if state.get("phase"):
        return "正在检查，等一下再点"  # 检查的时候可能马上要用 base-next.apk 打包，别在这时候挪走
    if c.get("base") != nb.get("sha") or c.get("error") or not published("test"):
        return "测试版还没用新版打好"
    os.replace(NEXT_APK, BASE_APK)
    state["base_sha"] = nb["sha"]  # 马上记上，不然下一轮问学校时还以为正式版是旧版本，又下载一遍
    state.setdefault("apk_versions", {}).setdefault(nb["sha"], nb.get("version", ""))
    state["next_base"] = {}
    log(f"学校 App {nb.get('version')} 换成正式版用的了")
    force_recheck()
    save_state()
    wake.set()
    return ""


def try_school():
    """管理页改了学校接口以后马上试一次：返回 (学校最新的版本, 错误)。"""
    state["school_ts"] = time.time()
    try:
        info = school_latest()
    except Exception as e:
        state["school_error"] = str(e)[-300:]
        return "", state["school_error"]
    v = str(info.get("version") or "")
    state.update(school_version=v, school_error="" if v else "学校接口的返回里没有版本号")
    return v, state["school_error"]


def remote_heads():
    out = git_net(["git", "ls-remote", "--heads", REPO_URL], LS_TIMEOUT)
    state["net"] = {}
    state["last_ok_ts"] = time.time()
    heads = {}
    for line in out.splitlines():
        sha, _, ref = line.partition("\t")
        if ref.startswith("refs/heads/"):
            heads[ref[len("refs/heads/"):]] = sha
    return heads


def in_app(path):
    return not (path.startswith(NOT_IN_APP_DIRS) or path in NOT_IN_APP_FILES or path.endswith(".md"))


_apktool_ver = None


def env_fp():
    """打包设置的指纹：地址、签名文件、别名、apktool 版本。改了任何一样都要重新打包。"""
    global _apktool_ver
    if _apktool_ver is None:
        try:
            _apktool_ver = run(["apktool", "--version"], timeout=60).strip()
        except Exception:
            _apktool_ver = ""
    raw = json.dumps([PUBLIC_URL, KS_ALIAS, sha256_file(KEYSTORE), _apktool_ver])
    return hashlib.sha256(raw.encode()).hexdigest()


def input_fp(base_sha, env):
    """这次打包会用到的东西的指纹：会进 App 的代码文件（git 里的内容哈希）+ 原版 APK + 打包设置。"""
    files = []
    for line in run(["git", "-C", REPO, "ls-files", "-s"]).splitlines():
        meta, _, path = line.partition("\t")
        if in_app(path):
            files.append(meta.split()[1] + " " + path)
    raw = "\n".join(sorted(files) + [base_sha, env])
    return hashlib.sha256(raw.encode()).hexdigest()


def checkout(branch):
    if not os.path.isdir(os.path.join(REPO, ".git")):
        shutil.rmtree(REPO, ignore_errors=True)
        run(["git", "init", "-q", REPO])
        run(["git", "-C", REPO, "remote", "add", "origin", REPO_URL])
    run(["git", "-C", REPO, "remote", "set-url", "origin", REPO_URL])
    git_net(["git", "-C", REPO, "fetch", "-q", "--depth", "1", "origin", f"refs/heads/{branch}"], FETCH_TIMEOUT)
    run(["git", "-C", REPO, "checkout", "-q", "-f", "--detach", "FETCH_HEAD"])
    # 删掉没被跟踪的文件，但留着 build/（解包缓存，省时间）这类被忽略的
    run(["git", "-C", REPO, "clean", "-q", "-f", "-d"])
    return run(["git", "-C", REPO, "rev-parse", "HEAD"]).strip()


def short_error(out):
    """打包日志里最后几行有用的（去掉进度和 ✓ 那些），给页面上显示；完整的看日志文件。"""
    keep = []
    for line in out.strip().splitlines():
        t = line.strip()
        if not t or t.startswith(("✓", "[", "打补丁（", "WARNING", "- 没设置")):
            continue
        keep.append(t)
    return "\n".join(keep[-3:]) or "（没有输出）"


def build(ch, branch, sha, fp, done, base_file=None):
    """打包已经 checkout 好的 sha。打完（成功或失败）才把 done（head、base、env）记下来：
    打包时服务器重启了，下次还会再打。"""
    c = chan(ch)
    set_phase("building", CHANNEL_NAME[ch])
    save_state()
    os.makedirs(LOGS, exist_ok=True)
    logfile = os.path.join(LOGS, f"{time.strftime('%Y%m%d-%H%M%S')}-{ch}.log")
    try:
        log(f"打包 {CHANNEL_NAME[ch]}：{branch} {sha[:7]}")
        env = dict(os.environ, UPDATE_URL=PUBLIC_URL, KEYSTORE=KEYSTORE, KS_ALIAS=KS_ALIAS, KS_PASS=KS_PASS,
                   BUILD_TOOLS=BUILD_TOOLS, ZHGC_CONF="/nonexistent",
                   PATCH_LABEL="测试版" if ch == "test" else "")
        p = subprocess.run(["bash", "build.sh", base_file or BASE_APK], cwd=REPO, env=env, stdout=subprocess.PIPE,
                           stderr=subprocess.STDOUT, text=True, timeout=1800)
        with open(logfile, "w", encoding="utf-8") as f:
            f.write(p.stdout)
        if p.returncode != 0:
            raise RuntimeError("build.sh 失败：" + short_error(p.stdout))
        info_path = os.path.join(REPO, "dist", "latest.json")
        # 改名前的代码（比如还没跟上的 test 分支）打出来叫 zhgc-kebiao.apk；两个都在就用刚打出来的那个
        cands = [os.path.join(REPO, "dist", n) for n in ("zhgc-patch.apk", "zhgc-kebiao.apk")]
        apk = max((x for x in cands if os.path.isfile(x)), key=os.path.getmtime, default=cands[0])
        if not os.path.isfile(info_path):
            raise RuntimeError("这个版本的代码还没有一键更新（build.sh 没生成 dist/latest.json），不发布")
        with open(info_path, encoding="utf-8") as f:
            info = json.load(f)
        if info.get("update_url") != PUBLIC_URL or info.get("sha256") != sha256_file(apk) or not APK_RE.fullmatch(info.get("apk", "")):
            raise RuntimeError("打出来的 latest.json 跟 APK / PUBLIC_URL 对不上，不发布")
        try:
            with open(os.path.join(REPO, "build", "decoded", "apktool.yml"), encoding="utf-8") as f:
                m = re.search(r"versionName:\s*'?([\w.]+)", f.read())
            if m:
                state.setdefault("apk_versions", {})[done["base"]] = m.group(1)
                info["app_version"] = m.group(1)
        except OSError:
            pass
        publish(ch, info, apk, branch, sha)
        c.update(done, commit=sha, fp=fp, error="", note="", log=os.path.basename(logfile), built_at=now())
        log(f"✓ 发布 {CHANNEL_NAME[ch]} {info['version']}（{info['build']}）")
        results.append(f"打包了{CHANNEL_NAME[ch]}")
    except Exception as e:
        # 记下失败时的指纹：打包用的东西没变就不反复打包；有会影响 App 的新提交，或者点「马上检查」会再试
        c.update(done, commit=sha, fp=fp, error=str(e)[-1500:], note="", log=os.path.basename(logfile), built_at=now())
        log(f"✗ {CHANNEL_NAME[ch]}：{e}")
        results.append(f"{CHANNEL_NAME[ch]}打包失败")
    finally:
        set_phase("checking")
        prune_logs()
        save_state()


def patch_sources(target):
    """手机上可能装着的旧版：正式版、测试版目录里留着的安装包，最新的几个。"""
    files = []
    for d in (WWW, os.path.join(WWW, "test")):
        if os.path.isdir(d):
            files += [os.path.join(d, n) for n in os.listdir(d) if APK_RE.fullmatch(n) and os.path.join(d, n) != target]
    files.sort(key=lambda f: int(re.search(r"\d+", os.path.basename(f)).group()), reverse=True)
    return files[:MAX_PATCH_SOURCES]


def make_patches(ch, target, info):
    """给新版做增量补丁：每个旧版一个，生成后自己还原一遍核对；返回 {旧版 SHA-256: {file, size}} 和补丁文件名。"""
    pdir = os.path.join(www_dir(ch), "patches")
    os.makedirs(pdir, exist_ok=True)
    with open(target, "rb") as f:
        new = f.read()
    patches, names = {}, set()
    for src in patch_sources(target):
        try:
            with open(src, "rb") as f:
                old = f.read()
            key = hashlib.sha256(old).hexdigest()
            if key in patches or key == info["sha256"]:
                continue
            data = zdelta.make(old, new)
            zdelta.apply(old, data)  # 对不上会抛错，不发布这个补丁
            if len(data) > len(new) // 2:
                continue  # 差太多了，不如直接下完整的
            name = f"{key[:16]}-{info['build']}.zdelta"
            with open(os.path.join(pdir, name + ".tmp"), "wb") as f:
                f.write(data)
            os.replace(os.path.join(pdir, name + ".tmp"), os.path.join(pdir, name))
            patches[key] = {"file": ("test/" if ch == "test" else "") + "patches/" + name, "size": len(data)}
            names.add(name)
        except Exception as e:
            log(f"做补丁（{os.path.basename(src)}）失败：{e}")
    return patches, names


def publish(ch, info, apk, branch, sha):
    d = www_dir(ch)
    os.makedirs(d, exist_ok=True)
    name = info["apk"]
    shutil.copyfile(apk, os.path.join(d, name + ".tmp"))
    os.replace(os.path.join(d, name + ".tmp"), os.path.join(d, name))
    patches, patch_names = make_patches(ch, os.path.join(d, name), info)
    try:
        message = run(["git", "-C", REPO, "log", "-1", "--format=%s"]).strip()[:120]
    except Exception:
        message = ""
    info = dict(info, channel=ch, branch=branch, commit=sha[:7], message=message, patches=patches)
    if ch == "test":
        info["apk"] = "test/" + name  # 地址相对 PUBLIC_URL
    tmp = os.path.join(d, "latest.json.tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(info, f, ensure_ascii=False, indent=2)
    os.replace(tmp, os.path.join(d, "latest.json"))
    # 指向旧版本的补丁没用了（新的 latest.json 已经不提它们）
    pdir = os.path.join(d, "patches")
    for old in os.listdir(pdir):
        if old not in patch_names:
            os.remove(os.path.join(pdir, old))
    # 只留最近 KEEP 个安装包
    apks = sorted((n for n in os.listdir(d) if APK_RE.fullmatch(n)), reverse=True)
    for old in apks[KEEP:]:
        if old != name:
            os.remove(os.path.join(d, old))


def unpublish(ch, why):
    path = os.path.join(www_dir(ch), "latest.json")
    if os.path.exists(path):
        os.remove(path)
        log(f"撤下{CHANNEL_NAME[ch]}：{why}")
        results.append(f"撤下了{CHANNEL_NAME[ch]}（{why}）")


def prune_logs():
    try:
        logs = sorted(os.listdir(LOGS), reverse=True)
        for old in logs[20:]:
            os.remove(os.path.join(LOGS, old))
    except OSError:
        pass


def check_once():
    if not os.path.isfile(KEYSTORE):
        raise RuntimeError("没有签名文件：把 Mac 上仓库里的 local-patch.keystore 拷到 data/local-patch.keystore（必须是同一个，不然手机装不上）")
    if not KS_PASS:
        raise RuntimeError("没设置 KS_PASS（签名文件密码）")
    ensure_base()
    heads = remote_heads()
    base_sha = sha256_file(BASE_APK)
    state["base_sha"] = base_sha
    nb = state.get("next_base") or {}
    next_sha = nb.get("sha", "") if os.path.isfile(NEXT_APK) else ""
    env = env_fp()
    for ch, branch in BRANCHES.items():
        if not branch:
            continue
        c = chan(ch)
        sha = heads.get(branch)
        ch_base, ch_file = base_sha, BASE_APK
        if ch == "test" and next_sha:
            # 学校出了新版本：测试版用它打；没有单独的测试代码（没有 test 分支，或者跟 main 一样）就用正式版的代码
            ch_base, ch_file = next_sha, NEXT_APK
            if not sha or sha == heads.get(BRANCHES["stable"]):
                branch = BRANCHES["stable"]
                sha = heads.get(branch)
        if not sha:
            if ch == "test":
                unpublish(ch, f"仓库里没有 {branch} 分支了")
                c.update(head="", fp="", error="", note="")
            else:
                c["error"] = f"仓库里没有 {branch} 分支"
            continue
        if ch == "test" and sha == heads.get(BRANCHES["stable"]) and not next_sha:
            # test 跟 main 是同一个提交（已经合并了）：不用单独的测试版
            unpublish(ch, "已经合并进正式版")
            c.update(head=sha, fp="", error="", note="跟正式版是同一个提交，不单独出测试版")
            continue
        # 分支、原版 APK、打包设置都没变：什么都不用做
        if (c.get("head") == sha and c.get("base") == ch_base and c.get("env") == env
                and (published(ch) or c.get("error") or c.get("note"))):
            continue
        sha = checkout(branch)
        fp = input_fp(ch_base, env)
        done = {"head": sha, "base": ch_base, "env": env}  # 处理完（打完包、或者确定不用打）才记下来
        if ch == "test":
            st = chan("stable")
            if fp == st.get("fp") and not st.get("error") and published("stable"):
                # test 只比 main 多改了文档之类：打出来跟正式版一样，不单独出测试版
                unpublish(ch, "跟正式版一样")
                c.update(done, fp=fp, error="", note=f"{sha[:7]} 打包用的东西跟正式版一样，不单独出测试版")
                log(f"{CHANNEL_NAME[ch]}：{c['note']}")
                results.append("测试版跟正式版一样，不单独出")
                continue
        if fp == c.get("fp") and (published(ch) or c.get("error")):
            if sha == c.get("commit"):
                c.update(done)  # 就是上次打的那个提交（点了「马上检查」重新看了一遍）
                continue
            c.update(done, note=f"最新提交 {sha[:7]} 只改了不影响 App 的文件，没重新打包")
            log(f"{CHANNEL_NAME[ch]}：{c['note']}")
            results.append(f"{CHANNEL_NAME[ch]}的新提交只改了文档之类，没重新打包")
            continue
        build(ch, branch, sha, fp, done, ch_file)


def check_round():
    """检查一轮；返回过多久再检查（秒）。连不上 GitHub 时 1 分钟、2 分钟……之后再试，最多 POLL。"""
    results.clear()
    set_phase("checking")
    state["error"] = ""
    delay = POLL
    try:
        check_once()
    except NetError as e:
        net = state.get("net") or {}
        n = net.get("count", 0) + 1
        state["net"] = {"count": n, "since": net.get("since") or time.time()}
        delay = min(POLL, 60 * n)
        log(f"连不上 GitHub（连续第 {n} 次），{delay} 秒后再试：{e}")
    except Exception as e:
        state["error"] = str(e)[-800:]
        log(f"✗ {e}")
    t = time.time()
    done = results + (["后面连不上 GitHub"] if results and state.get("net") else [])
    state.update(last_check=now(), last_check_ts=t, next_check=t + delay,
                 last_result="出错了" if state["error"] else ("，".join(done) or ("连不上 GitHub" if state.get("net") else "没有新提交")))
    set_phase("")
    save_state()
    return delay


def loop():
    while True:
        delay = check_round()
        wake.wait(delay)
        if wake.is_set():
            force_recheck()
        wake.clear()


def force_recheck():
    """点了「马上检查」：每个版本都重新看一遍（打包用的东西没变就还是不打）；打包失败过的重试一次。"""
    for c in state["channels"].values():
        c["head"] = ""
        if c.get("error"):
            c["fp"] = ""


# ---------------- HTTP ----------------
HERE = os.path.dirname(os.path.abspath(__file__))
PAGE_FILE = os.path.join(HERE, "page.html")    # 普通用户的下载页
ADMIN_PAGE = os.path.join(HERE, "admin.html")  # 管理页
ICON_FILE = os.path.join(HERE, "icon.png")     # 官方 App 图标（下载页展示）
LOG_RE = re.compile(r"logs/(\d{8}-\d{6}-(?:stable|test)\.log)")
COOKIE = "zhgc_admin"
LOGIN_MAX, LOGIN_WINDOW = 5, 900  # 同一个 IP 15 分钟里输错 5 次，先不让试了
login_fails = {}  # IP → [输错几次, 第一次输错的时间]
_admin_secret = None


def safe_repo():
    """仓库地址去掉里面可能带的账号密码再给页面看。"""
    u = urlsplit(REPO_URL)
    if u.scheme and u.netloc:
        return u.hostname + (f":{u.port}" if u.port else "") + u.path
    return REPO_URL


def semver_tuple(v):
    try:
        return tuple(int(x) for x in str(v).split("."))
    except ValueError:
        return (0, 0, 0)


def next_view():
    """学校出的新版本给页面看：{version, status}，status = building / ready（可以发正式版）/ failed / waiting。"""
    nb = state.get("next_base") or {}
    if not nb or not os.path.isfile(NEXT_APK):
        return {}
    c = state["channels"].get("test", {})
    if state.get("phase") == "building" and state.get("building") == CHANNEL_NAME["test"]:
        status = "building"
    elif c.get("base") == nb.get("sha") and c.get("error"):
        status = "failed"
    elif c.get("base") == nb.get("sha") and published("test"):
        status = "ready"
    else:
        status = "waiting"
    return {"version": nb.get("version", ""), "status": status, "since": nb.get("since", 0)}


def status_view():
    """给页面用的状态（不含签名、指纹这些）。"""
    chans = []
    stable_info = published("stable")
    for ch in ("stable", "test"):
        if not BRANCHES.get(ch):
            continue
        c = state["channels"].get(ch, {})
        info = published(ch)
        chans.append({
            "id": ch, "name": CHANNEL_NAME[ch], "branch": BRANCHES[ch],
            "published": dict({k: info.get(k) for k in ("version", "semver", "prerelease", "build", "commit", "message",
                                                         "size", "time", "apk", "app_version")},
                              patch_sizes=sorted(p["size"] for p in (info.get("patches") or {}).values())) if info else None,
            "note": c.get("note", ""), "error": c.get("error", ""), "built_at": c.get("built_at", ""),
            "log": c.get("log", ""), "warn": "",
        })
        # 测试版的版本号不比正式版大：装了正式版的手机不会更新到这个测试版
        if ch == "test" and info and stable_info and info.get("semver") and stable_info.get("semver") \
                and semver_tuple(info["semver"]) <= semver_tuple(stable_info["semver"]):
            chans[-1]["warn"] = (f"测试版的版本号 v{info['semver']} 不比正式版 v{stable_info['semver']} 大，"
                                 "装了正式版的手机不会更新到它。测试的时候先把 VERSION 里的版本号加一。")
    try:
        du = shutil.disk_usage(DATA)
        free, total = du.free, du.total
    except OSError:
        free = total = 0
    try:
        logs = sorted((n for n in os.listdir(LOGS) if LOG_RE.fullmatch("logs/" + n)), reverse=True)[:20]
    except OSError:
        logs = []
    return {
        "now": time.time(), "started": STARTED, "phase": state.get("phase", ""), "phase_since": state.get("phase_since", 0),
        "building": state.get("building", ""), "last_check_ts": state.get("last_check_ts", 0),
        "next_check": state.get("next_check", 0), "last_result": state.get("last_result", ""),
        "error": state.get("error", ""), "net": state.get("net") or {}, "last_ok_ts": state.get("last_ok_ts", 0),
        "poll": POLL, "repo": safe_repo(), "base_version": base_version(),
        "school_version": state.get("school_version", ""), "disk_free": free, "disk_total": total,
        "logs": logs, "channels": chans,
        "next_base": next_view(),
        "school": {"base": school_base(), "origin": SCHOOL_ORIGIN, "error": state.get("school_error", ""),
                   "ts": state.get("school_ts", 0)},
        "admin_user": (load_account()[0] or {}).get("user", ""),
    }


def public_view():
    """普通用户的下载页用：只有正式版的下载信息（测试版、状态、日志这些在管理页）。
    setup：还没设置管理员账号，下载页上先让设置。"""
    acct, broken = load_account()
    info = published("stable")
    stable = {k: info.get(k) for k in ("version", "semver", "time", "size", "apk", "app_version", "message")} if info else None
    return {"stable": stable, "setup": not acct and not broken}


def load_account():
    """管理员账号：返回 (账号, 出错原因)。没有 admin.json = 还没设置（第一次打开网页时设置）。"""
    try:
        with open(ACCOUNT_FILE, encoding="utf-8") as f:
            a = json.load(f)
        if not (isinstance(a, dict) and a.get("user") and a.get("salt") and a.get("hash")):
            raise ValueError("里面缺东西")
        return a, ""
    except FileNotFoundError:
        return None, ""
    except (OSError, ValueError) as e:
        return None, f"服务器上的 data/admin.json 坏了（{e}）：删掉它，再打开网页重新设置管理员账号"


def hash_password(password, salt, iters):
    return hashlib.pbkdf2_hmac("sha256", str(password).encode(), bytes.fromhex(salt), int(iters)).hex()


def bad_user(user):
    if not user or len(user) > 32 or any(c.isspace() for c in user):
        return "用户名不能空着、不能有空格，最多 32 个字"
    return ""


def bad_password(password):
    return "" if 8 <= len(password) <= 200 else "密码至少 8 位"


def new_hash(password):
    salt = os.urandom(16).hex()
    return {"salt": salt, "iter": PBKDF2_ITER, "hash": hash_password(password, salt, PBKDF2_ITER)}


def setup_account(user, password):
    """第一次设置管理员账号：返回 (HTTP 状态码, 错误)。已经有账号就不让设置（要重来只能删掉 data/admin.json）。"""
    user, password = str(user).strip(), str(password)
    acct, broken = load_account()
    if acct or broken:
        return 409, broken or "已经设置过管理员账号了，直接登录"
    why = bad_user(user) or bad_password(password)
    if why:
        return 400, why
    data = json.dumps(dict(user=user, created=now(), **new_hash(password)), ensure_ascii=False)
    tmp = f"{ACCOUNT_FILE}.{os.getpid()}-{threading.get_ident()}.tmp"
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(data)
    try:
        os.link(tmp, ACCOUNT_FILE)  # 已经有了就失败：两个人同时设置，只有一个能成
    except FileExistsError:
        return 409, "已经设置过管理员账号了，直接登录"
    except OSError:  # 不支持硬链接的文件系统：直接独占创建
        try:
            fd = os.open(ACCOUNT_FILE, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        except FileExistsError:
            return 409, "已经设置过管理员账号了，直接登录"
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(data)
    finally:
        os.remove(tmp)
    log(f"设置了管理员账号 {user}")
    return 200, ""


def session_key(acct):
    """签登录 cookie 的密钥：data/admin.key（第一次自己生成）+ 账号和密码哈希。改了账号密码，以前的登录全部失效。"""
    global _admin_secret
    if _admin_secret is None:
        try:
            with open(ADMIN_KEY_FILE, "rb") as f:
                secret = f.read()
        except OSError:
            secret = b""
        if len(secret) < 32:
            secret = os.urandom(32)
            fd = os.open(ADMIN_KEY_FILE, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
            with os.fdopen(fd, "wb") as f:
                f.write(secret)
        _admin_secret = secret
    return hmac.new(_admin_secret, (acct["user"] + "\0" + acct["hash"]).encode(), hashlib.sha256).digest()


def make_token(acct):
    exp = str(int(time.time()) + SESSION_DAYS * 86400)
    return exp + "." + hmac.new(session_key(acct), exp.encode(), hashlib.sha256).hexdigest()


def token_ok(token, acct):
    exp, _, sig = (token or "").partition(".")
    if not acct or not exp.isdigit() or int(exp) < time.time():
        return False
    return hmac.compare_digest(sig, hmac.new(session_key(acct), exp.encode(), hashlib.sha256).hexdigest())


def too_many_fails(ip):
    """同一个 IP 输错太多次：返回提示（空 = 还能试）。登录、改账号时输旧密码共用这个次数。"""
    t = time.time()
    f = login_fails.get(ip)
    if f and t - f[1] >= LOGIN_WINDOW:
        login_fails.pop(ip, None)
        return ""
    if f and f[0] >= LOGIN_MAX:
        return f"输错太多次了，{max(1, round((LOGIN_WINDOW - (t - f[1])) / 60))} 分钟后再试"
    return ""


def note_fail(ip):
    f = login_fails.get(ip)
    if f:
        f[0] += 1
    else:
        if len(login_fails) > 1000:
            login_fails.clear()
        login_fails[ip] = [1, time.time()]


def password_ok(acct, password):
    return hmac.compare_digest(hash_password(password, acct["salt"], acct.get("iter", PBKDF2_ITER)), acct["hash"])


def login_check(ip, user, password):
    """登录：返回 (HTTP 状态码, 错误)，(200, "") 就是登录成功。"""
    acct, broken = load_account()
    if not acct:
        return 409, broken or "还没设置管理员账号"
    why = too_many_fails(ip)
    if why:
        return 429, why
    ok_user = hmac.compare_digest(str(user).strip().encode(), acct["user"].encode())
    if password_ok(acct, password) and ok_user:
        login_fails.pop(ip, None)
        return 200, ""
    note_fail(ip)
    log(f"管理页登录失败：{ip}")
    return 401, "用户名或密码不对"


def change_account(ip, old_password, user, password):
    """管理页里改用户名、密码（已经登录了）：改用户名直接改，改密码要输对旧密码。返回 (HTTP 状态码, 错误)。
    改完以前的登录全部失效（调用的人另外发新 cookie）。"""
    acct, broken = load_account()
    if not acct:
        return 409, broken or "还没设置管理员账号"
    user = str(user).strip() or acct["user"]
    password = str(password)
    if password:
        why = too_many_fails(ip)
        if why:
            return 429, why
        if not password_ok(acct, str(old_password)):
            note_fail(ip)
            log(f"改管理员密码时旧密码不对：{ip}")
            return 403, "旧密码不对"
        login_fails.pop(ip, None)
    why = bad_user(user) or (bad_password(password) if password else "")
    if why:
        return 400, why
    if user == acct["user"] and not password:
        return 400, "没有要改的"
    new = dict(acct, user=user, changed=now())
    if password:
        new.update(new_hash(password))
    with lock:
        tmp = f"{ACCOUNT_FILE}.{os.getpid()}-{threading.get_ident()}.tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            json.dump(new, f, ensure_ascii=False)
        os.replace(tmp, ACCOUNT_FILE)
    log("管理员" + ("用户名改成 " + user if user != acct["user"] else "") + ("、" if user != acct["user"] and password else "")
        + ("密码改了" if password else ""))
    return 200, ""


class Handler(BaseHTTPRequestHandler):
    server_version = "zhgc-update"

    def log_message(self, fmt, *args):
        pass

    def rel(self):
        path = urlsplit(self.path).path
        return path[len(PREFIX):] if path.startswith(PREFIX) else None

    def send(self, code, body=b"", ctype="text/plain; charset=utf-8", head=False, extra=None):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if not head:
            self.wfile.write(body)

    def send_json(self, code, obj, head=False, extra=None):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        return self.send(code, body, "application/json; charset=utf-8", head, {"Cache-Control": "no-store", **(extra or {})})

    def send_page(self, path, head=False):
        with open(path, "rb") as f:
            return self.send(200, f.read(), "text/html; charset=utf-8", head, {"Cache-Control": "no-store"})

    def authed(self):
        acct = load_account()[0]
        if not acct:
            return False
        # 可能带着好几个同名 cookie（比如以前的版本按别的路径存过），有一个对就行
        for part in (self.headers.get("Cookie") or "").split(";"):
            name, _, value = part.strip().partition("=")
            if name == COOKIE and token_ok(value.strip().strip('"'), acct):
                return True
        return False

    def need_login(self, head=False):
        """没登录：401，告诉页面该显示登录框、设置账号，还是 admin.json 坏了。"""
        acct, broken = load_account()
        return self.send_json(401, {"login": True, "setup": not acct and not broken, "broken": broken}, head)

    def cookie(self, value, max_age):
        """登录 cookie。不写 Path：浏览器就按它实际打开的地址存（…/admin），前面换了短链接、反向代理改了路径也能用。
        Secure 看这次是不是 https 打开的（反向代理给的 X-Forwarded-Proto，或者页面的 Origin），不看 PUBLIC_URL：
        PUBLIC_URL 写 https、实际用 http 打开的话，带 Secure 的 cookie 会被浏览器扔掉。"""
        https = (self.headers.get("X-Forwarded-Proto") or "").lower() == "https" \
            or (self.headers.get("Origin") or "").lower().startswith("https://")
        return f"{COOKIE}={value}; Max-Age={max_age}; HttpOnly; SameSite=Strict" + ("; Secure" if https else "")

    def do_HEAD(self):
        self.do_GET(head=True)

    def do_GET(self, head=False):
        rel = self.rel()
        if rel is None:
            if urlsplit(self.path).path + "/" == PREFIX:
                return self.send(301, b"", head=head, extra={"Location": PREFIX})
            return self.send(404, b"not found", head=head)
        if rel in ("", "index.html"):
            return self.send_page(PAGE_FILE, head)
        if rel == "icon.png":
            with open(ICON_FILE, "rb") as f:
                return self.send(200, f.read(), "image/png", head, {"Cache-Control": "public, max-age=86400"})
        if rel == "info.json":
            return self.send_json(200, public_view(), head)
        if rel == "admin":
            return self.send(301, b"", head=head, extra={"Location": "admin/"})  # 相对地址：短链接 / 反向代理改了路径也跳得对
        if rel == "admin/":
            return self.send_page(ADMIN_PAGE, head)  # 没登录时页面自己显示登录框（还没有账号就显示设置账号）
        if rel.startswith("admin/"):
            if not self.authed():
                return self.need_login(head)
            sub = rel[len("admin/"):]
            if sub == "status.json":
                return self.send_json(200, status_view(), head)
            m = LOG_RE.fullmatch(sub)
            if m:
                path = os.path.join(LOGS, m.group(1))
                if not os.path.isfile(path):
                    return self.send(404, "日志已经清掉了".encode("utf-8"), head=head)
                with open(path, "rb") as f:
                    return self.send(200, f.read(), "text/plain; charset=utf-8", head, {"Cache-Control": "no-store"})
            return self.send(404, b"not found", head=head)
        m = re.fullmatch(r"(test/)?(latest\.json|zhgc-(?:patch|kebiao)-\d+\.apk|patches/[0-9a-f]{16}-\d+\.zdelta)", rel)
        if not m:
            return self.send(404, b"not found", head=head)
        path = os.path.join(WWW, rel)
        if not os.path.isfile(path):
            return self.send(404, b"not found", head=head)
        is_json = rel.endswith(".json")
        self.send_response(200)
        ctype = "application/json; charset=utf-8" if is_json else (
            "application/octet-stream" if rel.endswith(".zdelta") else "application/vnd.android.package-archive")
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(os.path.getsize(path)))
        self.send_header("Cache-Control", "no-store" if is_json else "public, max-age=86400")
        self.end_headers()
        if not head:
            with open(path, "rb") as f:
                shutil.copyfileobj(f, self.wfile)

    def read_json(self):
        """管理页的 POST 只收 JSON：别的网站上的表单发不了 JSON，挡住跨站请求。不对就返回 None。"""
        if "application/json" not in (self.headers.get("Content-Type") or ""):
            return None
        try:
            n = int(self.headers.get("Content-Length") or 0)
            data = json.loads(self.rfile.read(n) or b"{}") if 0 <= n <= 8192 else None
        except ValueError:
            return None
        return data if isinstance(data, dict) else None

    def do_POST(self):
        rel = self.rel()
        if not rel or not rel.startswith("admin/"):
            return self.send(404, b"not found")
        data = self.read_json()
        if data is None:
            return self.send_json(415, {"error": "只收 JSON"})
        sub = rel[len("admin/"):]
        if sub in ("login", "setup"):
            ip = self.client_address[0]
            if sub == "setup":
                code, why = setup_account(data.get("user", ""), data.get("password", ""))
            else:
                code, why = login_check(ip, data.get("user", ""), data.get("password", ""))
            if code != 200:
                return self.send_json(code, {"error": why})
            log(f"管理页登录：{ip}")
            token = make_token(load_account()[0])
            return self.send_json(200, {"ok": True}, extra={"Set-Cookie": self.cookie(token, SESSION_DAYS * 86400)})
        if sub == "logout":
            return self.send_json(200, {"ok": True}, extra={"Set-Cookie": self.cookie("", 0)})
        if not self.authed():
            return self.need_login()
        if sub == "check":
            wake.set()
            return self.send_json(200, {"ok": True})
        if sub == "account":
            code, why = change_account(self.client_address[0], data.get("old_password", ""), data.get("user", ""),
                                       data.get("password", ""))
            if code != 200:
                return self.send_json(code, {"error": why})
            acct = load_account()[0]  # 改完旧 cookie 失效了：给自己发一个新的，别的地方的登录作废
            return self.send_json(200, {"ok": True, "user": acct["user"]},
                                  extra={"Set-Cookie": self.cookie(make_token(acct), SESSION_DAYS * 86400)})
        if sub == "promote":
            why = promote()
            return self.send_json(200 if not why else 409, {"ok": not why, "error": why})
        if sub == "school":
            url = str(data.get("base", "")).strip().rstrip("/")
            why = check_base(url)
            if why:
                return self.send_json(400, {"error": why})
            settings["school_api"] = "" if url == SCHOOL_ORIGIN else url
            save_settings()
            log(f"学校接口地址改成 {school_base()}")
            version, err = try_school()
            state["school_checked"] = 0  # 下一轮检查用新地址再问一次（学校出了新版本就下载）
            save_state()
            return self.send_json(200, {"ok": True, "base": school_base(), "version": version, "error": err})
        return self.send(404, b"not found")


def main():
    global PREFIX
    u = urlsplit(PUBLIC_URL)
    if u.scheme not in ("http", "https") or not u.hostname or not PUBLIC_URL.endswith("/"):
        raise SystemExit("PUBLIC_URL 要像 http://1.2.3.4:8090/随机字母/ 这样，结尾要有 /")
    PREFIX = u.path or "/"
    for d in (WWW, LOGS):
        os.makedirs(d, exist_ok=True)
    load_state()
    load_settings()
    threading.Thread(target=loop, daemon=True).start()
    log(f"更新服务器：端口 {PORT}，对外地址 {PUBLIC_URL}，代码 {REPO_URL}（{BRANCHES}），每 {POLL} 秒检查")
    acct, broken = load_account()
    log(f"学校接口：{school_base()}；管理页：" + (f"账号 {acct['user']}" if acct else broken or "还没设置管理员账号，第一次打开网页时设置"))
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()


PREFIX = "/"
if __name__ == "__main__":
    main()
