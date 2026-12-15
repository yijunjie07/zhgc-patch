#!/usr/bin/env node
// 测 patch/core/intranet.js：
// 1. isIntranet：公网 IP 返回 false（修学校外网误判），私网 IP 返回 true，非 IP 兼容返回 true
// 2. 启动静默预热（onInit）：外网自动后台认证且不弹 loading/toast；已在真内网不重复认证
// 3. 并发合并（auth）：预热进行中点课表复用同一次 startPasswordAuth，等隧道返回私网 IP 后立刻放行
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

function makeEnv({ switchOn = true, responses = [] } = {}) {
  const logs = { loading: 0, hideLoading: 0, toasts: [], reqs: 0, authCalls: 0, opens: 0, aborts: 0 };
  let respIdx = 0;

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
      let aborted = false;
      const t = setTimeout(() => {
        if (aborted) return;
        if (item.fail) opts.fail && opts.fail({ errMsg: "fail" });
        else opts.success && opts.success({ data: item.data });
      }, item.delay || 10);
      return { abort() { aborted = true; clearTimeout(t); logs.aborts++; } };
    }
  };

  const plus = {
    android: {
      importClass() { return { enabled() { return switchOn; } }; },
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

  return { mod, storeObj, cfg, user, logs, checkFn };
}

async function run() {
  // 1. isIntranet 校验
  {
    const { mod } = makeEnv({ switchOn: true });
    check("公网 IP 123.147.249.201（code:200）判为非内网", !mod.isIntranet({ code: 200, msg: "ok", data: "123.147.249.201" }));
    check("公网 IP 183.230.42.76 判为非内网", !mod.isIntranet({ code: "200", data: "183.230.42.76" }));
    check("边界 172.15.0.1 / 172.32.0.1 判为非内网", !mod.isIntranet({ code: 200, data: "172.15.0.1" }) && !mod.isIntranet({ code: 200, data: "172.32.0.1" }));
    check("深信服内网 IP 172.30.131.14 判为内网", mod.isIntranet({ code: 200, msg: "ok", data: "172.30.131.14" }));
    check("校园私网 10.x / 192.168.x / 100.64.x 判为内网",
      mod.isIntranet({ code: 200, data: "10.20.30.40" }) &&
      mod.isIntranet({ code: 200, data: "192.168.1.2" }) &&
      mod.isIntranet({ code: 200, data: "100.64.0.9" }));
    check("非 IP 字符串 data 兼容回退为内网", mod.isIntranet({ code: 200, data: "ok" }) && mod.isIntranet({ code: 200 }));
    check("非 200 返回非内网", !mod.isIntranet({ code: 500, data: "172.30.131.14" }) && !mod.isIntranet(null));
  }

  // 2. 补丁总开关关闭时退回原版判断
  {
    const { mod } = makeEnv({ switchOn: false });
    check("补丁关闭时公网 IP 也按原版 code==200 放行", mod.isIntranet({ code: 200, data: "123.147.249.201" }));
  }

  // 3. 启动静默预热 + 并发复用 + 等待隧道切出私网 IP 后再打开
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
      responses: [
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 }, // onInit 探测：外网
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 }, // auth 成功后的第 1 次探测：隧道还没切好
        { data: { code: 200, data: "172.30.131.14" }, delay: 10 }    // 第 2 次探测：隧道已就绪！
      ]
    });
    let authCb = null;
    const sdk = {
      startAutoTicket() { return false; },
      startPasswordAuth(params, cb) {
        logs.authCalls++;
        authCb = cb;
      }
    };
    const req = () => new Promise(r => setTimeout(() => r({ content: { ticket: "ST-123" } }), 20));
    const un = () => mod.auth({ cfg, user, req, sdk, check: checkFn, silent: false });

    // 启动静默预热
    mod.onInit({ cfg, user, req, sdk, check: checkFn });
    await new Promise(r => setTimeout(r, 60));
    check("启动外网时静默触发预热，且不弹 loading/toast",
      logs.authCalls === 1 && logs.loading === 0 && logs.toasts.length === 0,
      JSON.stringify(logs));

    // 预热尚未完成时用户点击课表：应复用同一次认证，绝不二次调 startPasswordAuth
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

    // 模拟深信服 onAuthSuccess 回调（含重复回调保护）
    authCb({ code: "40001" });
    authCb({ code: "40001" });
    await openP;
    check("隧道切出私网 IP 后自动关闭 loading 并打开课表，NetworkStatus=YES",
      logs.opens === 1 && logs.hideLoading === 1 && storeObj.NetworkStatus === "YES",
      JSON.stringify({ logs, net: storeObj.NetworkStatus }));
  }

  // 4. 启动时若已在真内网，不触发预热
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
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

  // 5. 手动关闭开关（onLogout）后后台不自动重连；主动点课表时仍自动拉起
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
      responses: [
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "172.30.131.14" }, delay: 10 }
      ]
    });
    const sdk = {
      startAutoTicket() { return false; },
      startPasswordAuth(p, cb) { logs.authCalls++; setTimeout(() => cb({ code: "40001" }), 10); }
    };
    const req = () => Promise.resolve({ content: { ticket: "ST-456" } });
    mod.onLogout();
    mod.onInit({ cfg, user, req, sdk, check: checkFn });
    await new Promise(r => setTimeout(r, 50));
    check("手动注销后，onInit 不会自动重连", logs.authCalls === 0);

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

  // 6. startAutoTicket 返回 true 但旧票据连不上隧道时，自动回退重新认证
  {
    const { mod, storeObj, cfg, user, logs, checkFn } = makeEnv({
      responses: [
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "123.147.249.201" }, delay: 10 },
        { data: { code: 200, data: "172.30.131.14" }, delay: 10 }
      ]
    });
    storeObj.NetworkStatus = "OTHER";
    const sdk = {
      startPasswordAuth(p, cb) { logs.authCalls++; setTimeout(() => cb({ code: "40001" }), 10); }
    };
    const req = () => Promise.resolve({ content: { ticket: "ST-789" } });
    await mod.beforeOpen({
      cfg,
      fn: () => Promise.resolve(true),
      un: () => mod.auth({ cfg, user, req, sdk, check: checkFn, silent: false }),
      check: checkFn,
      open: () => { logs.opens++; }
    });
    check("startAutoTicket=true 但隧道未就绪时，超时回退重新认证并打开",
      logs.authCalls === 1 && logs.opens === 1 && storeObj.NetworkStatus === "YES",
      JSON.stringify({ logs, net: storeObj.NetworkStatus }));
  }

  console.log(failed ? `\n${failed} 项失败` : "\n全部通过");
  process.exit(failed ? 1 : 0);
}

run();
