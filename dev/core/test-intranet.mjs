#!/usr/bin/env node
// 测 patch/core/intranet.js：
// 1. isIntranet：未开深信服时公网 IP 返回 false，私网 IP 返回 true；深信服已认证（AuthStatusAuthOk）时即使 OkHttp 复用旧连接拿到公网 IP 也返回 true
// 2. 启动静默预热（onInit）：外网自动后台认证且不弹 loading/toast，完成后 NetworkStatus="YES"
// 3. 并发合并（auth）：预热进行中点课表复用同一次 startPasswordAuth，认证完后直接放行，二次点课表 0 loading 秒开
// 4. 手动关闭（onLogout）：关闭后后台预热不反抢；后续主动点课表仍自动连接
// 5. 补丁总开关关闭（ZhgcSwitch.enabled=false）：完全退回原版行为
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SRC = fs.readFileSync(path.join(ROOT, "patch/core/intranet.js"), "utf8");

let failed = 0;
function check(name, ok, info = "") {
  console.log((ok ? "✓ " : "✗ ") + name + (ok || !info ? "" : `\n    ${info}`));
  if (!ok) failed++;
}

function makeEnv({ switchOn = true, sdkStatus = "AuthStatusNone", responses = [] } = {}) {
  const logs = { loading: 0, hideLoading: 0, toasts: [], reqs: 0, authCalls: 0, opens: 0 };
  let respIdx = 0;
  const envState = { sdkStatus };

  const storeObj = {
    VIRTUAL_LINK_FUN_STATUS: "YES",
    VIRTUAL_LINK_AUTO_ON_OFF_LINE: "YES",
    VIRTUAL_LINK_SERVER_URL: "https://zero.cqpue.edu.cn:443",
    INTRANET_CONNECT_URL: "https://atrust-i.cqpue.edu.cn/center-auth-server/connectstatus",
    NetworkStatus: "",
    SFUOpenStatus: ""
  };
  const cfg = () => ({
    SFUemSDKConfig: storeObj,
    changeSFUemSDKConfig(v) { Object.assign(storeObj, v); }
  });
  const user = () => ({ userInfo: { staffCode: "2623227024" } });

  const uni = {
    showLoading() { logs.loading++; },
    hideLoading() { logs.hideLoading++; },
    showToast(o) { logs.toasts.push(o && o.title); },
    request(opts) {
      logs.reqs++;
      const item = responses[Math.min(respIdx++, responses.length - 1)] || { data: { code: 200, data: "123.147.249.201" } };
      setTimeout(() => {
        if (item.fail) opts.fail && opts.fail({ errMsg: "fail" });
        else opts.success && opts.success({ data: item.data });
      }, item.delay || 10);
    }
  };

  const plus = {
    android: {
      importClass(name) {
        if (name === "com.zhgc.patch.ZhgcSwitch") return { enabled() { return switchOn; } };
        if (name === "com.sangfor.sdk.SFUemSDK") {
          return {
            getInstance() {
              return { getAuthStatus() { return { toString() { return envState.sdkStatus; } }; } };
            }
          };
        }
        return null;
      },
      runtimeMainActivity() { return {}; }
    }
  };

  const ctx = vm.createContext({ uni, plus, setTimeout, clearTimeout, Promise, Error, JSON, Number, String, Object });
  vm.runInContext(SRC, ctx);
  const mod = ctx.__ZHGC_INTRANET__;

  function checkFn(cb) {
    uni.request({
      url: storeObj.INTRANET_CONNECT_URL,
      timeout: 3000,
      success(res) {
        const ok = mod.isIntranet(res.data);
        storeObj.NetworkStatus = ok ? "YES" : "OTHER";
        cb && cb(storeObj.NetworkStatus);
      },
      fail() {
        storeObj.NetworkStatus = "OTHER";
        cb && cb("OTHER");
      }
    });
  }

  return { mod, storeObj, cfg, user, logs, checkFn, envState };
}

async function run() {
  // 1. isIntranet 校验（未开深信服）
  {
    const { mod } = makeEnv({ switchOn: true, sdkStatus: "AuthStatusNone" });
    check("未开深信服：公网 IP 123.147.249.201（code:200）判为非内网", !mod.isIntranet({ code: 200, msg: "ok", data: "123.147.249.201" }));
    check("未开深信服：公网 IP 183.230.42.76 判为非内网", !mod.isIntranet({ code: "200", data: "183.230.42.76" }));
    check("未开深信服：边界 172.15.0.1 / 172.32.0.1 判为非内网", !mod.isIntranet({ code: 200, data: "172.15.0.1" }) && !mod.isIntranet({ code: 200, data: "172.32.0.1" }));
    check("未开深信服：校园私网 172.30.131.14 / 10.x / 192.168.x / 100.64.x 判为内网",
      mod.isIntranet({ code: 200, data: "172.30.131.14" }) &&
      mod.isIntranet({ code: 200, data: "10.20.30.40" }) &&
      mod.isIntranet({ code: 200, data: "192.168.1.2" }) &&
      mod.isIntranet({ code: 200, data: "100.64.0.9" }));
    check("非 IP 字符串 data 兼容回退为内网", mod.isIntranet({ code: 200, data: "ok" }) && mod.isIntranet({ code: 200 }));
    check("非 200 返回非内网", !mod.isIntranet({ code: 500, data: "172.30.131.14" }) && !mod.isIntranet(null));
  }

  // 2. 回归：深信服已认证（AuthStatusAuthOk），即使 OkHttp 复用旧连接返回公网 IP 也绝不误判、点课表 0 转圈秒开
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
      switchOn: true,
      sdkStatus: "AuthStatusAuthOk",
      responses: [{ data: { code: 200, data: "123.147.249.201" }, delay: 10 }]
    });
    check("深信服已认证 + OkHttp 复用返回公网 IP：仍判为内网", mod.isIntranet({ code: 200, data: "123.147.249.201" }));
    storeObj.NetworkStatus = "OTHER"; // 模拟配置被清空或旧状态
    await mod.beforeOpen({
      cfg,
      fn: () => Promise.resolve(true),
      un: () => { logs.authCalls++; return Promise.resolve(); },
      check: checkFn,
      open: () => { logs.opens++; }
    });
    check("深信服已认证时点课表：0 loading、0 重连、直接秒开并纠正 NetworkStatus=YES",
      logs.loading === 0 && logs.authCalls === 0 && logs.opens === 1 && storeObj.NetworkStatus === "YES",
      JSON.stringify({ logs, net: storeObj.NetworkStatus }));
  }

  // 3. 补丁总开关关闭时退回原版判断
  {
    const { mod } = makeEnv({ switchOn: false, sdkStatus: "AuthStatusNone" });
    check("补丁关闭时公网 IP 也按原版 code==200 放行", mod.isIntranet({ code: 200, data: "123.147.249.201" }));
  }

  // 4. 启动静默预热 + 并发复用 + 认证完成后二次点课表 0 转圈秒开
  {
    const { mod, storeObj, cfg, user, logs, checkFn, envState } = makeEnv({
      sdkStatus: "AuthStatusNone",
      responses: [{ data: { code: 200, data: "123.147.249.201" }, delay: 10 }]
    });
    let authCb = null;
    const sdk = {
      startAutoTicket() { return envState.sdkStatus === "AuthStatusAuthOk"; },
      startPasswordAuth(params, cb) {
        logs.authCalls++;
        authCb = (res) => {
          if (res && res.code === "40001") envState.sdkStatus = "AuthStatusAuthOk";
          cb(res);
        };
      }
    };
    const req = () => new Promise(r => setTimeout(() => r({ content: { ticket: "ST-123" } }), 20));
    const un = () => mod.auth({ cfg, user, req, sdk, check: checkFn, silent: false });

    mod.onInit({ cfg, user, req, sdk, check: checkFn });
    await new Promise(r => setTimeout(r, 60));
    check("启动外网时静默触发预热，且不弹 loading/toast",
      logs.authCalls === 1 && logs.loading === 0 && logs.toasts.length === 0,
      JSON.stringify(logs));

    // 预热尚未完成时点课表：复用同一次认证
    const openP = mod.beforeOpen({
      cfg,
      fn: () => Promise.resolve(false),
      un,
      check: checkFn,
      open: () => { logs.opens++; }
    });
    await new Promise(r => setTimeout(r, 20));
    check("预热进行中点课表：复用在途请求（不重复认证）、且显示 loading",
      logs.authCalls === 1 && logs.loading === 1 && logs.opens === 0,
      JSON.stringify(logs));

    authCb({ code: "40001" });
    authCb({ code: "40001" });
    await openP;
    check("认证成功后关闭 loading、NetworkStatus=YES 并打开课表",
      logs.opens === 1 && logs.hideLoading === 1 && storeObj.NetworkStatus === "YES",
      JSON.stringify({ logs, net: storeObj.NetworkStatus }));

    // 第二次点课表：即使 Hn() 因连接复用拿到公网 IP，也 0 loading 秒开
    await new Promise(r => checkFn(r));
    check("认证后再调 Hn() 拿到公网 IP，NetworkStatus 依然保持 YES", storeObj.NetworkStatus === "YES");
    await mod.beforeOpen({
      cfg,
      fn: () => Promise.resolve(true),
      un,
      check: checkFn,
      open: () => { logs.opens++; }
    });
    check("第二次点课表：不弹 loading、不重复认证、直接打开",
      logs.opens === 2 && logs.loading === 1 && logs.authCalls === 1,
      JSON.stringify(logs));
  }

  // 5. 启动时若已在真内网，不触发预热
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
      sdkStatus: "AuthStatusNone",
      responses: [{ data: { code: 200, data: "10.10.1.5" }, delay: 10 }]
    });
    const sdk = {
      startAutoTicket() { return false; },
      startPasswordAuth() { logs.authCalls++; }
    };
    mod.onInit({ cfg, user, req: () => Promise.resolve({ content: { ticket: "T" } }), sdk, check: checkFn });
    await new Promise(r => setTimeout(r, 50));
    check("已在真内网（10.10.1.5）时：NetworkStatus=YES，不触发深信服预热",
      storeObj.NetworkStatus === "YES" && logs.authCalls === 0);
  }

  // 6. 手动关闭开关（onLogout）后后台不自动重连；主动点课表时仍自动拉起
  {
    const { mod, storeObj, cfg, user, logs, checkFn, envState } = makeEnv({
      sdkStatus: "AuthStatusAuthOk",
      responses: [{ data: { code: 200, data: "123.147.249.201" }, delay: 10 }]
    });
    const sdk = {
      startAutoTicket() { return false; },
      startPasswordAuth(p, cb) {
        logs.authCalls++;
        setTimeout(() => { envState.sdkStatus = "AuthStatusAuthOk"; cb({ code: "40001" }); }, 10);
      }
    };
    const req = () => Promise.resolve({ content: { ticket: "ST-456" } });
    mod.onLogout();
    envState.sdkStatus = "AuthStatusLogouted";
    mod.onInit({ cfg, user, req, sdk, check: checkFn });
    await new Promise(r => setTimeout(r, 50));
    check("手动注销后：NetworkStatus=OTHER，onInit 不会自动重连",
      storeObj.NetworkStatus === "OTHER" && logs.authCalls === 0);

    await mod.beforeOpen({
      cfg,
      fn: () => Promise.resolve(false),
      un: () => mod.auth({ cfg, user, req, sdk, check: checkFn, silent: false }),
      check: checkFn,
      open: () => { logs.opens++; }
    });
    check("手动注销后再主动点课表，仍能正常自动拉起内网并打开",
      logs.authCalls === 1 && logs.opens === 1 && storeObj.NetworkStatus === "YES");
  }

  console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
  process.exit(failed ? 1 : 0);
}

run();
