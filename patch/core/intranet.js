// 深信服内网保护修复与后台预热：
//
// 背景：学校的内网状态探测接口（INTRANET_CONNECT_URL，https://atrust-i.cqpue.edu.cn/center-auth-server/connectstatus）
// 在部分外网环境下也会直接返回 {"code":200,"msg":"ok","data":"<公网IP>"}，而真正走内网或深信服隧道时
// 返回的 data 是私网 IP（如 172.30.x.x）。原版 App 只判断 code=="200"，导致外网下把 NetworkStatus 误判为
// "YES"，点课表等内网应用时跳过深信服自动认证、直接裸连教务 8081 端口报 ERR_CONNECTION_REFUSED。
// 另外，深信服认证回调 onAuthSuccess（code==="40001"）触发时底层 TCP 隧道与路由规则可能尚未完全切好，
// 立刻打开网页容易再次撞上连接拒绝。
//
// 做法：
// 1. isIntranet(resp)：code=="200" 且当 data 为 IPv4 时，必须是 RFC1918/CGNAT/回环私网地址才判为内网（"YES"）。
// 2. onInit(opts)：App 启动初始化深信服后，若探测不在真内网且允许自动连（VIRTUAL_LINK_AUTO_ON_OFF_LINE==="YES"），
//    就在后台静默预热深信服通道（不弹窗、不报 toast），用户点开课表时隧道通常已就绪，实现秒开。
// 3. auth(opts)：合并并发认证（用户火速点课表时复用正在进行的预热请求，不重复调 startPasswordAuth），
//    认证成功后轮询探测直到真正切出内网 IP（零盲等、有超时兜底、不污染状态）再放行打开网页。
// 4. beforeOpen(opts)：打开内网应用前若预热在途则直接复用；若 startAutoTicket() 返回 true 但隧道尚未就绪，
//    先等就绪（超时仍未就绪再回退到重新认证）。
// 5. 尊重「补丁功能」总开关（ZhgcSwitch.enabled）：关掉时完全退回学校原版行为。
var __ZHGC_INTRANET__ = (function () {
  var IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  var PRIVATE_IP_RE = /^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
  var WAIT_INTERVAL_MS = 150;
  var PROBE_TIMEOUT_MS = 700;
  var WAIT_MAX_MS = 2500;
  var TICKET_WAIT_MAX_MS = 1200;

  var manualOff = false;
  var inFlight = null;
  var loadingShown = false;

  function patchOn() {
    try {
      if (typeof plus !== "undefined" && plus && plus.android) {
        var sw = plus.android.importClass("com.zhgc.patch.ZhgcSwitch");
        if (sw && !sw.enabled(plus.android.runtimeMainActivity())) return false;
      }
    } catch (e) {}
    return true;
  }

  function isValidIpv4(ip) {
    if (!IPV4_RE.test(ip)) return false;
    var parts = ip.split(".");
    for (var i = 0; i < 4; i++) {
      var n = Number(parts[i]);
      if (n < 0 || n > 255) return false;
    }
    return true;
  }

  // 判断 connectstatus 返回是否真的处于内网（或已走通深信服内网隧道）
  function isIntranet(data) {
    if (!data || "200" != data.code) return false;
    if (!patchOn()) return true;
    var raw = typeof data.data === "string" ? data.data.trim() : "";
    if (raw && isValidIpv4(raw)) {
      return PRIVATE_IP_RE.test(raw);
    }
    return true;
  }

  function showWait() {
    if (loadingShown) return;
    loadingShown = true;
    try { uni.showLoading({ title: "\u6B63\u5728\u6253\u5F00\u5185\u7F51\u4FDD\u62A4..." }); } catch (e) {}
  }

  function hideWait() {
    if (!loadingShown) return;
    loadingShown = false;
    try { uni.hideLoading(); } catch (e) {}
  }

  function getCfg(cfgFn) {
    try {
      var store = cfgFn && cfgFn();
      return (store && store.SFUemSDKConfig) || {};
    } catch (e) {
      return {};
    }
  }

  function setNetStatus(cfgFn, status) {
    try {
      var store = cfgFn && cfgFn();
      if (!store || !store.SFUemSDKConfig) return;
      var t = store.SFUemSDKConfig;
      t.NetworkStatus = status;
      store.changeSFUemSDKConfig(t);
    } catch (e) {}
  }

  // 轮询探测接口，直到真正返回内网 IP（"YES"）或超时；每次探测独立超时并可中止，避免慢请求回写旧状态
  function waitReady(check, cfgFn, maxMs) {
    var limit = typeof maxMs === "number" ? maxMs : WAIT_MAX_MS;
    return new Promise(function (resolve) {
      var c = getCfg(cfgFn);
      var url = c.INTRANET_CONNECT_URL;
      if (!url) return resolve(c.NetworkStatus || "OTHER");
      var done = false;
      var timer = null;
      var curTask = null;
      var deadline = setTimeout(function () { finish(getCfg(cfgFn).NetworkStatus || "OTHER"); }, limit);

      function abortCur() {
        var t = curTask;
        curTask = null;
        if (t && typeof t.abort === "function") {
          try { t.abort(); } catch (e) {}
        }
      }

      function finish(st) {
        if (done) return;
        done = true;
        clearTimeout(deadline);
        if (timer) clearTimeout(timer);
        abortCur();
        resolve(st);
      }

      function scheduleNext() {
        if (done) return;
        timer = setTimeout(probe, WAIT_INTERVAL_MS);
      }

      function probe() {
        if (done) return;
        abortCur();
        var reqDone = false;
        var guard = setTimeout(function () {
          if (done || reqDone) return;
          reqDone = true;
          abortCur();
          scheduleNext();
        }, PROBE_TIMEOUT_MS);

        try {
          curTask = uni.request({
            url: url,
            timeout: PROBE_TIMEOUT_MS,
            success: function (res) {
              if (done || reqDone) return;
              reqDone = true;
              clearTimeout(guard);
              curTask = null;
              if (isIntranet(res && res.data)) {
                setNetStatus(cfgFn, "YES");
                return finish("YES");
              }
              scheduleNext();
            },
            fail: function () {
              if (done || reqDone) return;
              reqDone = true;
              clearTimeout(guard);
              curTask = null;
              scheduleNext();
            }
          });
        } catch (e) {
          clearTimeout(guard);
          finish("OTHER");
        }
      }
      probe();
    });
  }

  function onLogout() {
    manualOff = true;
    inFlight = null;
    hideWait();
  }

  // 统一认证入口：silent=true 用于启动后台静默预热；silent=false 用于用户点击内网应用或手动拨开关
  function auth(opts) {
    var silent = !!opts.silent;
    var on = patchOn();

    // 补丁关着：走原版逻辑（不预热、不等隧道就绪）
    if (!on) {
      if (silent) return Promise.resolve(null);
      return origAuth(opts);
    }

    if (!silent) {
      manualOff = false;
      showWait();
    }

    // 已有进行中的认证（比如启动静默预热还没结束，用户就点了课表）：直接复用同一次请求
    if (inFlight) {
      var shared = inFlight;
      if (!silent) {
        shared.wantToast = true;
        return shared.promise.then(function (r) {
          hideWait();
          return r;
        }, function (err) {
          hideWait();
          throw err;
        });
      }
      return shared.promise;
    }

    var state = { wantToast: !silent, promise: null };
    state.promise = new Promise(function (resolve, reject) {
      var store = opts.cfg();
      var n = store.SFUemSDKConfig;
      var settled = false;

      function finishOk(res) {
        if (settled) return;
        settled = true;
        if (inFlight === state) inFlight = null;
        if (state.wantToast) hideWait();
        resolve(res);
      }

      function finishErr(err, showFailToast) {
        if (settled) return;
        settled = true;
        if (inFlight === state) inFlight = null;
        if (state.wantToast) {
          if (showFailToast) {
            try { uni.showToast({ title: "\u767B\u5F55\u5931\u8D25", icon: "none" }); } catch (e) {}
          }
          hideWait();
        }
        reject(err);
      }

      var staffCode = "";
      try { staffCode = opts.user().userInfo.staffCode || ""; } catch (e) {}
      if (!n.VIRTUAL_LINK_SERVER_URL || !staffCode) {
        return finishErr(new Error("missing sfu config or staffCode"), false);
      }

      opts.req().then(function (o) {
        if (settled) return;
        if (manualOff && !state.wantToast) return finishErr(new Error("manual off"), false);
        var ticket = o && o.content && o.content.ticket;
        if (!ticket) return finishErr(o || new Error("no ticket"), true);
        var params = {
          url: getCfg(opts.cfg).VIRTUAL_LINK_SERVER_URL,
          name: staffCode + "@HTTPS",
          ticket: ticket
        };
        opts.sdk.startPasswordAuth(params, function (res) {
          if (settled) return;
          if (manualOff && !state.wantToast) return finishErr(new Error("manual off"), false);
          var a = {};
          try { a = JSON.parse(JSON.stringify(res || {})); } catch (e) {}
          if ("40001" === a.code) {
            n.SFUOpenStatus = "YES";
            store.changeSFUemSDKConfig(n);
            waitReady(opts.check, opts.cfg, WAIT_MAX_MS).then(function () {
              if (manualOff && !state.wantToast) return finishErr(new Error("manual off"), false);
              finishOk(a);
            });
          } else {
            n.SFUOpenStatus = "NO";
            store.changeSFUemSDKConfig(n);
            try { opts.check && opts.check(); } catch (e) {}
            finishErr(a, true);
          }
        });
      }).catch(function (err) {
        finishErr(err, false);
      });
    });

    inFlight = state;
    return state.promise;
  }

  function origAuth(opts) {
    try { uni.showLoading({ title: "\u6B63\u5728\u6253\u5F00\u5185\u7F51\u4FDD\u62A4..." }); } catch (e) {}
    setTimeout(function () { try { uni.hideLoading(); } catch (e) {} }, 2000);
    return new Promise(function (resolve, reject) {
      var store = opts.cfg();
      var n = store.SFUemSDKConfig;
      opts.req().then(function (o) {
        var params = {
          url: getCfg(opts.cfg).VIRTUAL_LINK_SERVER_URL,
          name: opts.user().userInfo.staffCode + "@HTTPS",
          ticket: o.content.ticket
        };
        opts.sdk.startPasswordAuth(params, function (res) {
          var a = JSON.parse(JSON.stringify(res));
          if ("40001" === a.code) {
            n.SFUOpenStatus = "YES";
            store.changeSFUemSDKConfig(n);
            try { uni.hideLoading(); } catch (e) {}
            opts.check();
            resolve(a);
          } else {
            n.SFUOpenStatus = "NO";
            store.changeSFUemSDKConfig(n);
            try { uni.showToast({ title: "\u767B\u5F55\u5931\u8D25", icon: "none" }); } catch (e) {}
            try { uni.hideLoading(); } catch (e) {}
            opts.check();
            reject(a);
          }
        });
      }).catch(function (err) {
        try { uni.hideLoading(); } catch (e) {}
        reject(err);
      });
    });
  }

  // App 启动初始化深信服后：先探测真内网；不在真内网则后台静默预热
  function onInit(opts) {
    if (!opts.check) return;
    opts.check(function (st) {
      if ("YES" === st || !patchOn() || manualOff) return;
      var c = getCfg(opts.cfg);
      if ("YES" !== c.VIRTUAL_LINK_AUTO_ON_OFF_LINE || !c.VIRTUAL_LINK_SERVER_URL) return;
      var staffCode = "";
      try { staffCode = opts.user().userInfo.staffCode || ""; } catch (e) {}
      if (!staffCode) return;

      var hasTicket = false;
      try { hasTicket = !!opts.sdk.startAutoTicket(); } catch (e) {}
      if (hasTicket) {
        waitReady(opts.check, opts.cfg, TICKET_WAIT_MAX_MS).then(function (st2) {
          if ("YES" !== st2 && !manualOff && patchOn()) {
            auth({
              cfg: opts.cfg, user: opts.user, req: opts.req, sdk: opts.sdk, check: opts.check, silent: true
            }).catch(function () {});
          }
        });
      } else {
        auth({
          cfg: opts.cfg, user: opts.user, req: opts.req, sdk: opts.sdk, check: opts.check, silent: true
        }).catch(function () {});
      }
    });
  }

  // 打开带 INTRANET 标记的应用前（例如课表）
  function beforeOpen(opts) {
    var r = getCfg(opts.cfg);
    if (!patchOn()) {
      return opts.fn().then(function (ok) {
        if (ok) opts.open();
        else if ("YES" === r.VIRTUAL_LINK_AUTO_ON_OFF_LINE) opts.un().then(function () { opts.check(); opts.open(); });
        else try { uni.showToast({ title: "\u5F53\u524D\u672A\u68C0\u6D4B\u5230\u5185\u7F51\u8FDE\u63A5\u901A\u9053\uFF0C\u8BF7\u6253\u5F00\u5185\u7F51\u4FDD\u62A4\u8BBF\u95EE\uFF01" }); } catch (e) {}
      });
    }

    // 后台预热正在跑：直接复用，不再重复调 startAutoTicket
    if (inFlight && "YES" === r.VIRTUAL_LINK_AUTO_ON_OFF_LINE) {
      return opts.un().then(function () { opts.open(); }).catch(function () {});
    }

    return opts.fn().then(function (ok) {
      if (ok) {
        if ("YES" === getCfg(opts.cfg).NetworkStatus) return opts.open();
        showWait();
        return waitReady(opts.check, opts.cfg, TICKET_WAIT_MAX_MS).then(function (st) {
          hideWait();
          if ("YES" === st) return opts.open();
          if ("YES" === getCfg(opts.cfg).VIRTUAL_LINK_AUTO_ON_OFF_LINE) {
            return opts.un().then(function () { opts.open(); }).catch(function () {});
          }
          opts.open();
        });
      }
      if ("YES" === r.VIRTUAL_LINK_AUTO_ON_OFF_LINE) {
        return opts.un().then(function () { opts.open(); }).catch(function () {});
      }
      try { uni.showToast({ title: "\u5F53\u524D\u672A\u68C0\u6D4B\u5230\u5185\u7F51\u8FDE\u63A5\u901A\u9053\uFF0C\u8BF7\u6253\u5F00\u5185\u7F51\u4FDD\u62A4\u8BBF\u95EE\uFF01" }); } catch (e) {}
    });
  }

  return {
    isIntranet: isIntranet,
    onLogout: onLogout,
    auth: auth,
    onInit: onInit,
    beforeOpen: beforeOpen,
    // 仅供单元测试使用
    _resetForTest: function () {
      manualOff = false;
      inFlight = null;
      loadingShown = false;
    }
  };
})();
