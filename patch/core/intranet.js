// 深信服内网保护修复与后台预热：
//
// 背景：
// 1. 学校的内网状态探测接口（INTRANET_CONNECT_URL，https://atrust-i.cqpue.edu.cn/center-auth-server/connectstatus）
//    在部分外网环境下也能直连并返回 {"code":200,"msg":"ok","data":"<公网IP>"}（真内网或深信服隧道下为私网 IP）。
//    原版 App 只认 code=="200"，把外网误判为 NetworkStatus="YES"，点课表跳过深信服直连 8081 报 ERR_CONNECTION_REFUSED。
// 2. uni.request（底层 OkHttp）会复用开启深信服前建立的 HTTPS/HTTP2 长连接，所以深信服认证成功后如果只靠重复
//    请求 connectstatus 判断，可能依然拿到旧直连的公网 IP，导致 NetworkStatus 停在 "OTHER"、每次点课表都转圈重连。
//
// 做法：
// 1. 直接读深信服原生状态 SFUemSDK.getInstance().getAuthStatus() === "AuthStatusAuthOk"（零网络、不受连接池复用影响）。
// 2. isIntranet(resp)：code=="200" 时，若深信服已认证（AuthStatusAuthOk）或 data 是私网 IPv4，则判为内网（"YES"）；
//    未开深信服且拿到公网 IP 时判为外网（"OTHER"）。
// 3. onInit(opts)：启动初始化深信服后，若不在真内网且允许自动连（VIRTUAL_LINK_AUTO_ON_OFF_LINE==="YES"），
//    在后台静默预热深信服（不弹 loading / toast），认证成功后直接标 NetworkStatus="YES"，点课表 0ms 秒开。
// 4. auth(opts) / beforeOpen(opts)：已认证时直接秒开不转圈；预热在途时复用同一次认证不重复调 startPasswordAuth；
//    手动注销（onLogout）后后台不反抢；全程遵循「补丁功能」总开关（ZhgcSwitch.enabled）。
var __ZHGC_INTRANET__ = (function () {
  var IPV4_RE = /^\d{1,3}(?:\.\d{1,3}){3}$/;
  var PRIVATE_IP_RE = /^(?:10\.|127\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
  var POST_AUTH_SETTLE_MS = 150;
  var TICKET_POLL_INTERVAL_MS = 100;
  var TICKET_POLL_MAX_MS = 600;

  var manualOff = false;
  var sdkAuthed = false;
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

  // 读取深信服原生认证状态；返回 "AuthStatusAuthOk" 等字符串，不可用时返回 null
  function readSdkAuthStatus() {
    try {
      if (typeof plus !== "undefined" && plus && plus.android) {
        var cls = plus.android.importClass("com.sangfor.sdk.SFUemSDK");
        var inst = cls && cls.getInstance ? cls.getInstance() : null;
        var st = inst && inst.getAuthStatus ? inst.getAuthStatus() : null;
        if (st != null) return String(st.toString ? st.toString() : st);
      }
    } catch (e) {}
    return null;
  }

  function isSdkAuthOk() {
    var st = readSdkAuthStatus();
    if (st !== null) {
      var ok = st === "AuthStatusAuthOk";
      sdkAuthed = ok;
      return ok;
    }
    return sdkAuthed;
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

  // 判断 connectstatus 返回是否真的处于内网（或已连上深信服通道）
  function isIntranet(data) {
    if (!data || "200" != data.code) return false;
    if (!patchOn()) return true;
    if (isSdkAuthOk()) return true;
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

  function waitSdkAuthOk(maxMs) {
    return new Promise(function (resolve) {
      if (isSdkAuthOk()) return resolve(true);
      var elapsed = 0;
      function step() {
        if (isSdkAuthOk()) return resolve(true);
        elapsed += TICKET_POLL_INTERVAL_MS;
        if (elapsed >= maxMs) return resolve(false);
        setTimeout(step, TICKET_POLL_INTERVAL_MS);
      }
      setTimeout(step, TICKET_POLL_INTERVAL_MS);
    });
  }

  function onLogout() {
    manualOff = true;
    sdkAuthed = false;
    inFlight = null;
    hideWait();
  }

  // 统一认证入口：silent=true 用于启动后台静默预热；silent=false 用于用户点击内网应用或手动拨开关
  function auth(opts) {
    var silent = !!opts.silent;
    var on = patchOn();

    // 补丁关着：退回原版逻辑
    if (!on) {
      if (silent) return Promise.resolve(null);
      return origAuth(opts);
    }

    // 已经连上深信服了：直接更新状态返回，绝不转圈重复登录
    if (isSdkAuthOk()) {
      setNetStatus(opts.cfg, "YES");
      return Promise.resolve({ code: "40001" });
    }

    if (!silent) {
      manualOff = false;
      showWait();
    }

    // 已有进行中的认证（如启动预热还在跑，用户点了课表）：直接复用同一次请求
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
            sdkAuthed = true;
            n.SFUOpenStatus = "YES";
            n.NetworkStatus = "YES";
            store.changeSFUemSDKConfig(n);
            // mobile-tunnel 在 onAuthSuccess 前已初始化，仅留极短缓冲让路由表落地
            setTimeout(function () {
              if (manualOff && !state.wantToast) return finishErr(new Error("manual off"), false);
              finishOk(a);
            }, POST_AUTH_SETTLE_MS);
          } else {
            sdkAuthed = false;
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
      if (isSdkAuthOk()) {
        setNetStatus(opts.cfg, "YES");
        return;
      }
      var c = getCfg(opts.cfg);
      if ("YES" !== c.VIRTUAL_LINK_AUTO_ON_OFF_LINE || !c.VIRTUAL_LINK_SERVER_URL) return;
      var staffCode = "";
      try { staffCode = opts.user().userInfo.staffCode || ""; } catch (e) {}
      if (!staffCode) return;

      var hasTicket = false;
      try { hasTicket = !!opts.sdk.startAutoTicket(); } catch (e) {}
      if (hasTicket) {
        waitSdkAuthOk(TICKET_POLL_MAX_MS).then(function (ok) {
          if (manualOff || !patchOn()) return;
          if (ok) {
            setNetStatus(opts.cfg, "YES");
          } else {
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

    // 已经连上深信服：直接标 YES 并 0ms 秒开，绝不弹转圈
    if (isSdkAuthOk()) {
      setNetStatus(opts.cfg, "YES");
      opts.open();
      return Promise.resolve();
    }

    // 后台预热正在跑：直接复用，不再重复调 startAutoTicket
    if (inFlight && "YES" === r.VIRTUAL_LINK_AUTO_ON_OFF_LINE) {
      return opts.un().then(function () { opts.open(); }).catch(function () {});
    }

    return opts.fn().then(function (ok) {
      if (ok) {
        // startAutoTicket() 返回 true 说明深信服会话已在，直接标 YES 秒开
        sdkAuthed = true;
        setNetStatus(opts.cfg, "YES");
        opts.open();
        return;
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
      sdkAuthed = false;
      inFlight = null;
      loadingShown = false;
    }
  };
})();
