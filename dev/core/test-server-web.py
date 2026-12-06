#!/usr/bin/env python3
"""测更新服务器 server/server.py 的网页和接口：
- 普通用户的下载页（首页 + info.json）只有正式版的下载，看不到状态、测试版、日志
- 管理员账号：第一次打开网页时设置（只能设置一次，两个人同时设置只有一个成功；删掉 data/admin.json 才能重来）
- 管理页 admin/：账号密码登录（cookie），没登录什么都拿不到、做不了；输错太多次先不让试；重新设置账号以前的登录失效
- 管理页里改用户名（不用密码）、改密码（要输对旧密码），改完自己拿到新 cookie，别的地方的登录作废
- 学校接口地址：可以换成另一台服务器上的反向代理（假的学校服务器在本机），下载地址在学校域名下面的跟着换
不联网，不打包。

用法：python3 dev/core/test-server-web.py
"""
import http.client
import json
import os
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
DATA = tempfile.mkdtemp()
os.environ.update(DATA_DIR=DATA, KS_PASS="123456", SCHOOL_API_BASE="")
for k in ("http_proxy", "https_proxy", "all_proxy", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"):
    os.environ.pop(k, None)
os.environ["no_proxy"] = "*"  # 本机的代理会截走发给 127.0.0.1 的请求
sys.path.insert(0, os.path.join(ROOT, "server"))
import server as sv  # noqa: E402

sv.SCHOOL_ORIGIN = "http://127.0.0.1:9"  # 「学校」：本机不通的端口，直连学校马上失败，不联网
sv.PBKDF2_ITER = 1000  # 测试里哈希快一点

failed = 0


def check(name, ok, info=""):
    global failed
    print(("✓ " if ok else "✗ ") + name + ("" if ok or not info else f"\n    {info}"))
    if not ok:
        failed += 1


def serve(handler):
    srv = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv.server_address[1]


PORT = serve(sv.Handler)
sv.PREFIX = "/abc-def/"
sv.PUBLIC_URL = f"http://127.0.0.1:{PORT}/abc-def/"


def req(method, path, body=None, cookie="", ctype="application/json", port=None):
    c = http.client.HTTPConnection("127.0.0.1", port or PORT, timeout=10)
    headers = {}
    if cookie:
        headers["Cookie"] = cookie
    data = None
    if body is not None:
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        headers["Content-Type"] = ctype
    c.request(method, path, data, headers)
    r = c.getresponse()
    out = r.read()
    c.close()
    try:
        js = json.loads(out)
    except ValueError:
        js = None
    return r.status, r, out, js


# 正式版、测试版各发布过一个
os.makedirs(os.path.join(sv.WWW, "test"), exist_ok=True)
stable = {"version": "v1.6.1", "semver": "1.6.1", "build": 20261204, "apk": "zhgc-patch-20261204.apk", "size": 38000000,
          "time": "2026-12-04 23:10:00", "app_version": "7.09.0202", "message": "仓库改名 (#17)", "sha256": "ab" * 32,
          "update_url": sv.PUBLIC_URL, "commit": "2ea7196", "patches": {"x": {"file": "patches/x.zdelta", "size": 1}}}
with open(os.path.join(sv.WWW, "latest.json"), "w") as f:
    json.dump(stable, f)
with open(os.path.join(sv.WWW, "test", "latest.json"), "w") as f:
    json.dump(dict(stable, version="v1.7.0 测试版", apk="test/zhgc-patch-20261205.apk"), f)
os.makedirs(sv.LOGS, exist_ok=True)
with open(os.path.join(sv.LOGS, "20261204-120000-stable.log"), "w") as f:
    f.write("打包日志")

# 1. 普通用户
code, _, body, _ = req("GET", "/abc-def/")
check("首页是普通用户的下载页", code == 200 and "补丁下载".encode() in body and b"admin/" in body, code)
code, _, _, js = req("GET", "/abc-def/info.json")
st = (js or {}).get("stable") or {}
check("info.json：正式版的版本、安装包、大小", code == 200 and st.get("version") == "v1.6.1" and st.get("apk") == stable["apk"] and st.get("size") == 38000000, js)
check("info.json：没有测试版、状态、补丁、地址这些", set(js) == {"stable", "setup"} and not {"patches", "update_url", "sha256", "commit"} & set(st), js)
code, _, _, js = req("GET", "/abc-def/latest.json")
check("App 检查更新用的 latest.json 还是谁都能拿", code == 200 and js.get("build") == 20261204, code)
for path in ("/abc-def/status.json", "/abc-def/logs/20261204-120000-stable.log"):
    check(f"以前的 {path.split('/', 2)[2]} 没有了", req("GET", path)[0] == 404)
check("以前的 check（POST）没有了", req("POST", "/abc-def/check", {})[0] == 404)
check("路径不对：404", req("GET", "/other/info.json")[0] == 404 and req("GET", "/abc-def/../admin/")[0] == 404)

# 2. 还没有管理员账号：第一次打开网页时设置
code, _, _, js = req("GET", "/abc-def/info.json")
check("还没设置管理员账号：下载页叫先设置", js.get("setup") is True, js)
code, r, _, _ = req("GET", "/abc-def/admin")
check("admin 跳到 admin/（相对地址，短链接也跳得对）", code == 301 and r.getheader("Location") == "admin/", (code, r.getheader("Location")))
code, _, body, _ = req("GET", "/abc-def/admin/")
check("admin/ 页面谁都能打开（页面自己显示登录框 / 设置账号）", code == 200 and "管理登录".encode() in body, code)
code, _, _, js = req("GET", "/abc-def/admin/status.json")
check("没账号：拿不到状态，叫页面显示设置账号", code == 401 and js.get("setup") is True and not js.get("broken"), (code, js))
code, _, _, js = req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})
check("没账号：登录不了（409，说还没设置）", code == 409 and "还没设置" in js.get("error", ""), (code, js))
check("没账号：看不了打包日志", req("GET", "/abc-def/admin/logs/20261204-120000-stable.log")[0] == 401)
sv.wake.clear()
for path in ("check", "promote", "school"):
    check(f"没登录：POST admin/{path} 不行", req("POST", f"/abc-def/admin/{path}", {"base": "http://x"})[0] == 401)
check("没登录：「马上检查」没被触发", not sv.wake.is_set())
check("没登录：学校接口地址没被改", "school_api" not in sv.settings, sv.settings)
for body, word in (({"user": "boss", "password": "short"}, "至少 8 位"), ({"user": "my boss", "password": "correct-horse"}, "空格"),
                   ({"user": "", "password": "correct-horse"}, "空着")):
    code, _, _, js = req("POST", "/abc-def/admin/setup", body)
    check(f"设置账号：{word} 不行（400）", code == 400 and word in js.get("error", ""), (code, js))
check("表单（不是 JSON）设置不了（挡跨站请求）", req("POST", "/abc-def/admin/setup", b"user=a&password=12345678", ctype="application/x-www-form-urlencoded")[0] == 415)
check("没设置成功：还是没有 admin.json", not os.path.exists(sv.ACCOUNT_FILE))
code, r, _, js = req("POST", "/abc-def/admin/setup", {"user": "boss", "password": "correct-horse"})
sc = r.getheader("Set-Cookie") or ""
check("设置账号：成功，顺便登录（给 cookie）", code == 200 and js.get("ok") and sc.startswith("zhgc_admin="), (code, js, sc))
check("cookie：HttpOnly、SameSite=Strict；不写 Path（浏览器按实际打开的地址存，短链接也能用）；http 打开不带 Secure",
      "HttpOnly" in sc and "SameSite=Strict" in sc and "Path=" not in sc and "Secure" not in sc, sc)
raw = open(sv.ACCOUNT_FILE, encoding="utf-8").read()
check("admin.json：只有自己能读，不存明文密码", oct(os.stat(sv.ACCOUNT_FILE).st_mode & 0o777) == "0o600" and "correct-horse" not in raw and '"hash"' in raw, raw)
cookie = sc.split(";", 1)[0]
code, _, _, js = req("GET", "/abc-def/admin/status.json", cookie=cookie)
check("设置完直接进得了管理页", code == 200 and "channels" in js, code)
check("设置完：下载页不再叫设置", req("GET", "/abc-def/info.json")[3].get("setup") is False)
code, _, _, js = req("POST", "/abc-def/admin/setup", {"user": "evil", "password": "evil-pass-123"})
check("已经有账号：别人不能再设置（409）", code == 409 and json.load(open(sv.ACCOUNT_FILE))["user"] == "boss", (code, js))
code, _, _, js = req("POST", "/abc-def/admin/setup", {"user": "evil", "password": "evil-pass-123"}, cookie=cookie)
check("登录了也不能用「设置」改账号", code == 409, code)

# 2b. Secure 看实际怎么打开的；同名 cookie 有好几个
def login_hdr(headers):
    c = http.client.HTTPConnection("127.0.0.1", PORT, timeout=10)
    c.request("POST", "/abc-def/admin/login", json.dumps({"user": "boss", "password": "correct-horse"}),
              dict({"Content-Type": "application/json"}, **headers))
    r = c.getresponse()
    r.read()
    c.close()
    return r.getheader("Set-Cookie") or ""


check("页面是 https 打开的（Origin）：cookie 带 Secure", "Secure" in login_hdr({"Origin": "https://dl.example.com"}))
check("反向代理说是 https（X-Forwarded-Proto）：cookie 带 Secure", "Secure" in login_hdr({"X-Forwarded-Proto": "https"}))
check("页面是 http 打开的：不带 Secure（不然浏览器存不下）", "Secure" not in login_hdr({"Origin": "http://dl.example.com:8090"}))
good_ck = login_hdr({}).split(";", 1)[0]
check("带着好几个同名 cookie（旧的、坏的在前面）：有一个对就算登录了",
      req("GET", "/abc-def/admin/status.json", cookie=f"zhgc_admin=1.bad; {good_ck}; other=x")[0] == 200)

# 3. 登录
code, _, _, js = req("POST", "/abc-def/admin/login", {"user": "boss", "password": "wrong-pass"})
check("密码不对：401", code == 401 and "不对" in js.get("error", ""), (code, js))
check("账号不对：401", req("POST", "/abc-def/admin/login", {"user": "bos", "password": "correct-horse"})[0] == 401)
code, _, _, js = req("POST", "/abc-def/admin/login", b"user=boss&password=correct-horse", ctype="application/x-www-form-urlencoded")
check("表单（不是 JSON）：不收（挡跨站请求）", code == 415, code)
code, r, _, js = req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})
sc = r.getheader("Set-Cookie") or ""
check("账号密码对：登录成功，给 cookie", code == 200 and js.get("ok") and sc.startswith("zhgc_admin="), (code, sc))
cookie = sc.split(";", 1)[0]
code, _, _, js = req("GET", "/abc-def/admin/status.json", cookie=cookie)
check("登录后：拿得到完整状态（含学校接口地址）", code == 200 and "channels" in js and js["school"]["base"] == sv.SCHOOL_ORIGIN, (code, js and js.get("school")))
code, _, body, _ = req("GET", "/abc-def/admin/logs/20261204-120000-stable.log", cookie=cookie)
check("登录后：看得了打包日志", code == 200 and "打包日志".encode() in body, code)
code, _, _, _ = req("POST", "/abc-def/admin/check", b"x=1", cookie=cookie, ctype="application/x-www-form-urlencoded")
check("登录了也只收 JSON 的 POST（别的网站的表单发不了）", code == 415 and not sv.wake.is_set(), code)
code, _, _, js = req("POST", "/abc-def/admin/check", {}, cookie=cookie)
check("登录后：「马上检查」", code == 200 and sv.wake.is_set(), code)
sv.wake.clear()
code, _, _, js = req("POST", "/abc-def/admin/promote", {}, cookie=cookie)
check("登录后：「用新版发正式版」照常判断（没有新版就说没有）", code == 409 and js.get("error") == "没有新版的学校 App", (code, js))

# 4. cookie 被改、过期、重新设置账号
import hashlib  # noqa: E402
import hmac  # noqa: E402
name, _, tok = cookie.partition("=")
exp, _, sig = tok.partition(".")
check("cookie 被改过：401", req("GET", "/abc-def/admin/status.json", cookie=f"{name}={exp}.{'0' * len(sig)}")[0] == 401)
acct = sv.load_account()[0]
old_exp = str(int(time.time()) - 10)
expired = f"{name}={old_exp}.{hmac.new(sv.session_key(acct), old_exp.encode(), hashlib.sha256).hexdigest()}"
check("cookie 过期了：401", req("GET", "/abc-def/admin/status.json", cookie=expired)[0] == 401)
check("乱七八糟的 Cookie 头不会出错", req("GET", "/abc-def/admin/status.json", cookie='a="b; zhgc_admin=;;')[0] == 401)
code, r, _, _ = req("POST", "/abc-def/admin/logout", {}, cookie=cookie)
check("退出登录：清掉 cookie", code == 200 and "Max-Age=0" in (r.getheader("Set-Cookie") or ""), r.getheader("Set-Cookie"))
check("签名密钥存在 data/admin.key，只有自己能读", oct(os.stat(sv.ADMIN_KEY_FILE).st_mode & 0o777) == "0o600")
os.remove(sv.ACCOUNT_FILE)  # 忘了密码：删掉 admin.json
code, _, _, js = req("GET", "/abc-def/admin/status.json", cookie=cookie)
check("删掉 admin.json：以前的登录失效，又叫设置账号", code == 401 and js.get("setup") is True, (code, js))
code, r, _, _ = req("POST", "/abc-def/admin/setup", {"user": "boss", "password": "new-password-1"})
check("重新设置账号", code == 200)
check("重新设置（哪怕账号一样）：以前的 cookie 不能用", req("GET", "/abc-def/admin/status.json", cookie=cookie)[0] == 401)
check("旧密码登录不了，新密码可以", req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})[0] == 401
      and req("POST", "/abc-def/admin/login", {"user": "boss", "password": "new-password-1"})[0] == 200)
cookie = (req("POST", "/abc-def/admin/login", {"user": "boss", "password": "new-password-1"})[1].getheader("Set-Cookie") or "").split(";", 1)[0]

# 5. 两个人同时设置：只有一个成功
os.remove(sv.ACCOUNT_FILE)
codes = []
ts = [threading.Thread(target=lambda u=u: codes.append(req("POST", "/abc-def/admin/setup", {"user": u, "password": "race-pass-1"})[0]))
      for u in ("a1", "a2", "a3", "a4")]
[t.start() for t in ts]
[t.join() for t in ts]
check("四个人同时设置：只有一个成功，别的 409", sorted(codes) == [200, 409, 409, 409], codes)
check("没留下临时文件", not [n for n in os.listdir(DATA) if n.startswith("admin.json.")], os.listdir(DATA))
os.remove(sv.ACCOUNT_FILE)
req("POST", "/abc-def/admin/setup", {"user": "boss", "password": "correct-horse"})
sv.login_fails.clear()
cookie = (req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})[1].getheader("Set-Cookie") or "").split(";", 1)[0]

# 6. 输错太多次；admin.json 坏了
for i in range(5):
    req("POST", "/abc-def/admin/login", {"user": "boss", "password": f"guess-{i}"})
code, _, _, js = req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})
check("输错 5 次以后：密码对了也先不让试（429）", code == 429 and "分钟后再试" in js.get("error", ""), (code, js))
sv.login_fails.clear()
check("过了时间：又能登录", req("POST", "/abc-def/admin/login", {"user": "boss", "password": "correct-horse"})[0] == 200)
good = open(sv.ACCOUNT_FILE, encoding="utf-8").read()
with open(sv.ACCOUNT_FILE, "w") as f:
    f.write("{坏了")
code, _, _, js = req("GET", "/abc-def/admin/status.json", cookie=cookie)
check("admin.json 坏了：管理页写原因（删掉重设）", code == 401 and "admin.json 坏了" in js.get("broken", "") and not js.get("setup"), (code, js))
check("admin.json 坏了：下载页不叫设置，别人也不能趁机设置", req("GET", "/abc-def/info.json")[3].get("setup") is False
      and req("POST", "/abc-def/admin/setup", {"user": "evil", "password": "evil-pass-123"})[0] == 409)
with open(sv.ACCOUNT_FILE, "w") as f:
    f.write(good)
check("修好以后：那个 cookie 又能用", req("GET", "/abc-def/admin/status.json", cookie=cookie)[0] == 200)

# 6b. 改用户名（不用密码）、改密码（要旧密码）；改完自己拿到新 cookie，别的地方的登录作废
sv.login_fails.clear()
LOGIN = lambda u, pw: req("POST", "/abc-def/admin/login", {"user": u, "password": pw})  # noqa: E731
ck = lambda r: (r.getheader("Set-Cookie") or "").split(";", 1)[0]  # noqa: E731
ACC = "/abc-def/admin/account"
check("没登录：改不了账号", req("POST", ACC, {"old_password": "correct-horse", "password": "brand-new-pass"})[0] == 401)
check("状态里有现在的用户名", req("GET", "/abc-def/admin/status.json", cookie=cookie)[3].get("admin_user") == "boss")
code, _, _, js = req("POST", ACC, {"old_password": "wrong-pass", "password": "brand-new-pass"}, cookie=cookie)
check("旧密码不对：403（不是 401，页面不会跳回登录框），没改", code == 403 and "旧密码不对" in js.get("error", "") and LOGIN("boss", "correct-horse")[0] == 200, (code, js))
for body, word in (({"old_password": "correct-horse", "password": "short"}, "至少 8 位"), ({"old_password": "correct-horse"}, "没有要改的"),
                   ({"old_password": "correct-horse", "user": "my boss"}, "空格"), ({"old_password": "correct-horse", "user": "boss"}, "没有要改的")):
    code, _, _, js = req("POST", ACC, body, cookie=cookie)
    check(f"改账号：{word}（400）", code == 400 and word in js.get("error", ""), (code, js))
cookie2 = ck(LOGIN("boss", "correct-horse")[1])  # 另一个地方的登录
code, r, _, js = req("POST", ACC, {"old_password": "correct-horse", "password": "brand-new-pass"}, cookie=cookie)
newck = ck(r)
check("改密码：成功，给自己发新 cookie", code == 200 and js.get("ok") and newck.startswith("zhgc_admin=") and newck != cookie, (code, js))
check("改密码：新 cookie 能用，旧的、别的地方的都失效",
      req("GET", "/abc-def/admin/status.json", cookie=newck)[0] == 200 and req("GET", "/abc-def/admin/status.json", cookie=cookie)[0] == 401
      and req("GET", "/abc-def/admin/status.json", cookie=cookie2)[0] == 401)
check("改密码：旧密码登录不了，新密码可以", LOGIN("boss", "correct-horse")[0] == 401 and LOGIN("boss", "brand-new-pass")[0] == 200)
raw = open(sv.ACCOUNT_FILE, encoding="utf-8").read()
check("改密码：admin.json 还是只有自己能读、没有明文", oct(os.stat(sv.ACCOUNT_FILE).st_mode & 0o777) == "0o600" and "brand-new-pass" not in raw)
check("没登录：改用户名也不行", req("POST", ACC, {"user": "chief"})[0] == 401)
code, r, _, js = req("POST", ACC, {"user": "chief"}, cookie=newck)
cookie = ck(r)
check("改用户名：不用输密码，成功，返回新用户名，状态里也是新的", code == 200 and js.get("user") == "chief"
      and req("GET", "/abc-def/admin/status.json", cookie=cookie)[3].get("admin_user") == "chief", (code, js))
check("改用户名：旧 cookie 失效，旧用户名登录不了，新用户名可以",
      req("GET", "/abc-def/admin/status.json", cookie=newck)[0] == 401 and LOGIN("boss", "brand-new-pass")[0] == 401
      and LOGIN("chief", "brand-new-pass")[0] == 200)
sv.login_fails.clear()
for i in range(5):
    req("POST", ACC, {"old_password": f"guess-{i}", "password": "hacked-pass-1"}, cookie=cookie)
code, _, _, js = req("POST", ACC, {"old_password": "brand-new-pass", "password": "hacked-pass-1"}, cookie=cookie)
check("改账号时旧密码输错 5 次：也先不让试（跟登录共用次数）", code == 429 and LOGIN("chief", "brand-new-pass")[0] == 429, (code, js))
sv.login_fails.clear()
code, _, _, js = req("POST", ACC, {"old_password": "wrong-pass", "user": "boss", "password": "correct-horse"}, cookie=cookie)
check("用户名、密码一起改，旧密码不对：403，用户名也没改", code == 403 and sv.load_account()[0]["user"] == "chief", (code, js))
sv.login_fails.clear()
code, r, _, _ = req("POST", ACC, {"old_password": "brand-new-pass", "user": "boss", "password": "correct-horse"}, cookie=cookie)
cookie = ck(r)
check("用户名、密码一起改", code == 200 and LOGIN("boss", "correct-horse")[0] == 200)

# 7. 学校接口地址：另一台服务器上的反向代理（这里是本机的假学校）
hits = []


class FakeSchool(BaseHTTPRequestHandler):
    """假的反向代理：/cqpue-proxy/... 就是学校的 /...。"""
    version = "V7.10.0101"

    def log_message(self, *a):
        pass

    def do_GET(self):
        hits.append(self.path)
        if self.path == "/cqpue-proxy" + sv.SCHOOL_VERSION_PATH:
            body = json.dumps({"code": 40001, "content": {"version": FakeSchool.version,
                                                          "androidUrl": sv.SCHOOL_ORIGIN + "/files/7.10%20app.apk"}}).encode()
        elif self.path == "/cqpue-proxy/files/7.10%20app.apk":
            body = b"PK fake school apk"
        else:
            self.send_response(404)
            self.end_headers()
            return
        self.send_response(200)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


SP = serve(FakeSchool)
proxy = f"http://127.0.0.1:{SP}/cqpue-proxy"
check("默认直连学校", sv.school_base() == sv.SCHOOL_ORIGIN)
code, _, _, js = req("POST", "/abc-def/admin/school", {"base": "ftp://x/y"}, cookie=cookie)
check("地址不对：400，不保存", code == 400 and "http" in js.get("error", "") and "school_api" not in sv.settings, (code, js))
code, _, _, js = req("POST", "/abc-def/admin/school", {"base": proxy + "/"}, cookie=cookie)
check("改成反向代理：保存（去掉结尾的 /），马上问到学校的版本", code == 200 and js.get("base") == proxy and js.get("version") == "V7.10.0101" and not js.get("error"), (code, js))
check("存进 data/settings.json（重启也在）", json.load(open(sv.SETTINGS_FILE)).get("school_api") == proxy)
check("问学校走的是反向代理", hits and hits[-1] == "/cqpue-proxy" + sv.SCHOOL_VERSION_PATH, hits)
info = sv.school_latest()
check("学校域名下面的下载地址：也换成经过反向代理的", info.get("androidUrl") == proxy + "/files/7.10%20app.apk", info)
dest = os.path.join(DATA, "dl.apk")
sv.download_apk(info["androidUrl"], dest)
check("经过反向代理下载原版 APK", open(dest, "rb").read() == b"PK fake school apk")
check("状态里：学校接口地址、问到的版本、没有错误", sv.status_view()["school"]["base"] == proxy and sv.state["school_version"] == "V7.10.0101" and not sv.status_view()["school"]["error"])
orig_fetch = sv.fetch_json
sv.fetch_json = lambda url: {"content": {"version": "V1", "androidUrl": "https://cdn.example.com/a.apk"}}
check("下载地址在别的域名上：不换，直接下载", sv.school_latest()["androidUrl"] == "https://cdn.example.com/a.apk")
sv.fetch_json = orig_fetch
code, _, _, js = req("POST", "/abc-def/admin/school", {"base": f"http://127.0.0.1:{SP}/wrong"}, cookie=cookie)
check("反向代理地址不通：照样保存，但说没问到", code == 200 and js.get("ok") and not js.get("version") and js.get("error"), (code, js))
check("没问到：状态里有错误，页面能显示", sv.status_view()["school"]["error"] != "")
code, _, _, js = req("POST", "/abc-def/admin/school", {"base": ""}, cookie=cookie)
check("清空：回到直连学校", code == 200 and js.get("base") == sv.SCHOOL_ORIGIN and sv.settings.get("school_api") == "", (code, js))
sv.settings.pop("school_api")
sv.SCHOOL_API_BASE = proxy
check(".env 里的 SCHOOL_API_BASE：管理页没改过就用它", sv.school_base() == proxy)
sv.settings["school_api"] = ""
check("管理页改过（哪怕是清空）：以管理页的为准", sv.school_base() == sv.SCHOOL_ORIGIN)

print(f"\n{failed} 项失败" if failed else "\n全部通过")
sys.exit(1 if failed else 0)
