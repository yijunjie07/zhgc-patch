// 测课表的 patch/features/schedule/page.js：无头 Chrome 打开模拟页 dev/schedule/mock.html，
// 验证首屏智能滚动、1:1 跟手滑轨换周、边缘阻尼、轻拂切周、非线性下拉刷新、
// 课程详情微型周次跳转、底部面板多级返回与下滑关闭、一键切换学期、自动找学期及原生触感调用。
// 用法：node dev/schedule/test-schedule.mjs
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(CHROME)) {
  console.log("- 没有 Google Chrome，跳过");
  process.exit(0);
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "application/javascript; charset=utf-8", ".json": "application/json; charset=utf-8" };
const server = http.createServer((req, res) => {
  const f = path.join(ROOT, decodeURIComponent(new URL(req.url, "http://x").pathname));
  if (!f.startsWith(ROOT + path.sep) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) {
    res.writeHead(404);
    res.end("not found");
    return;
  }
  const sleepMs = Math.min(Number(new URL(req.url, "http://x").searchParams.get("sleep") || 0), 30000);
  setTimeout(() => {
    res.writeHead(200, { "content-type": TYPES[path.extname(f)] || "application/octet-stream", "cache-control": "no-store" });
    fs.createReadStream(f).pipe(res);
  }, sleepMs);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "zhgc-kb-test-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run",
  "--no-default-browser-check", `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-proxy-server", "about:blank"
], { stdio: "ignore" });
const chromeExited = new Promise((r) => chrome.once("exit", r));

let bad = 0;
function check(name, ok, detail = "") {
  if (!ok) bad++;
  console.log(`${ok ? "✓" : "✗"} ${name}${ok || !detail ? "" : "\n    " + detail}`);
}

try {
  let devPort;
  for (let i = 0; i < 100 && !devPort; i++) {
    try { devPort = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n")[0]; } catch { await sleep(100); }
  }
  const targets = await (await fetch(`http://127.0.0.1:${devPort}/json/list`)).json();
  const ws = new WebSocket(targets.find((t) => t.type === "page").webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });

  let seq = 0;
  const pending = new Map();
  const pageErrors = [];
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (m.id && pending.has(m.id)) {
      const p = pending.get(m.id);
      pending.delete(m.id);
      m.error ? p.j(new Error(JSON.stringify(m.error))) : p.r(m.result);
    } else if (m.method === "Runtime.exceptionThrown") {
      const d = m.params.exceptionDetails;
      pageErrors.push((d.exception && d.exception.description) || d.text);
    }
  };
  const send = (method, params = {}) => new Promise((r, j) => {
    const id = ++seq;
    pending.set(id, { r, j });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const js = async (expr) => (await send("Runtime.evaluate", { expression: expr, returnByValue: true })).result.value;
  const SR = 'document.getElementById("yhkj-kb-host").shadowRoot';

  await send("Emulation.setDeviceMetricsOverride", { width: 357, height: 700, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: "window.__haptics = []; window.__locks = []; window.zhgcNative = { haptic(k){ window.__haptics.push(k); }, lockScroll(v){ window.__locks.push(v); }, keyboard(){}, version(){ return 3; } };"
  });

  // ---- 场景 1：下午打开智能定位、跟手换周、下拉刷新、详情与多级面板 ----
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/dev/schedule/mock.html?now=2026-12-03T14:20&app=14` });
  await sleep(1300);

  const initInfo = await js(`(() => {
    const sr = ${SR};
    const sc = sr.querySelector("#ykb-grid-scroll");
    const wk = sr.querySelector("#ykb-wk-txt").textContent;
    const sub = sr.querySelector("#ykb-sub-txt").textContent;
    const nowDisplay = sr.querySelector("#ykb-now-line") && sr.querySelector("#ykb-now-line").style.display;
    const doneToday = sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card.done-today').length;
    const secBands = sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-sec-band').length;
    const teachers = sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card .tc').length;
    const stackedShadow = sr.querySelector('[data-slot="c_1_0"]').style.boxShadow;
    return { wk, sub, scrollTop: sc.scrollTop, locks: window.__locks, nowDisplay, doneToday, secBands, teachers, stackedShadow };
  })()`);
  check("打开第14周并锁住外层滚动", initInfo.wk === "第14周" && initInfo.locks.includes(true), JSON.stringify(initInfo));
  check("下午 14:20 打开自动滚到下午/晚课视野且显示当前时间红线", initInfo.scrollTop > 100 && initInfo.nowDisplay === "block", JSON.stringify(initInfo));
  check("顶栏显示今日下一节课预告、已下课降调、叠课露彩边、卡片显示任课老师且无午间文字条",
    initInfo.sub === "17:30 Python程序设计 · 信息楼机房1" && initInfo.doneToday === 1 && initInfo.secBands === 0 && initInfo.teachers >= 7 && initInfo.stackedShadow.length > 0,
    JSON.stringify(initInfo));

  // 测试「滑出一小段但停顿犹豫超过 100ms 再松手」：瞬时速度归零，不应误翻周
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 260, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 210, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 175, y: 420 }] });
  await sleep(120);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(250);
  check("滑动未过半屏且手指停顿后再松手：速度归零自动回弹，不误翻周",
    (await js(`${SR}.querySelector("#ykb-wk-txt").textContent`)) === "第14周");

  // 点击顶部星期四（今）打开「单日大字课程流」，切日 & 点进课程详情查看同名课程其他时段
  await js(`${SR}.querySelector('.ykb-days-pane[data-pane="0"] [data-day="4"]').click()`);
  await sleep(120);
  const daySheetTxt = await js(`${SR}.querySelector("#yhkj-kb-modal").innerText`);
  check("点顶部日期打开「单日大字课程流」并标注已下课",
    daySheetTxt.includes("今天 · 星期四") && daySheetTxt.includes("数据结构") && daySheetTxt.includes("已下课") && daySheetTxt.includes("Python程序设计"),
    daySheetTxt);
  await js(`${SR}.querySelector('[data-day-idx="0"]').click()`);
  await sleep(120);
  const sibTxt = await js(`${SR}.querySelector("#yhkj-kb-modal").innerText`);
  check("从单日课程流点进详情自动聚合「同名课程其他时段」（周三理论课）且可返回",
    sibTxt.includes("同课") && sibTxt.includes("周三 第1–2节") && sibTxt.includes("信息楼210"),
    sibTxt);
  await js(`${SR}.querySelector("#ykb-sh-back").click()`);
  await sleep(100);
  await js(`${SR}.querySelector("#ykb-day-next").click()`);
  await sleep(100);
  check("单日课程流支持返回并切换到后一天（星期五）",
    (await js(`${SR}.querySelector("#yhkj-kb-modal").innerText`)).includes("星期五"));
  await js(`${SR}.querySelector(".ykb-sh-grip").click()`);
  await sleep(220);

  // 测试手指拖动中途 1:1 跟手位移（未松手时轨道已移动、侧边栏可见）
  const scrollElRef = await js(`(() => { window.__rootRef = ${SR}.querySelector("#ykb-grid-scroll"); return true; })()`);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 300, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 240, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 420 }] });
  const midDrag = await js(`(() => {
    const sr = ${SR};
    const tr = sr.querySelector("#ykb-panes-track").style.transform;
    const dtr = sr.querySelector("#ykb-days-track").style.transform;
    const sideVis = sr.querySelector('.ykb-pane[data-pane="1"]').style.visibility;
    return { tr, dtr, sideVis };
  })()`);
  check("左右滑动中途：日期栏与课程网格 1:1 实时跟手移动", /120px/.test(midDrag.tr) && midDrag.tr === midDrag.dtr && midDrag.sideVis === "visible", JSON.stringify(midDrag));

  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(320);
  const afterSwipe = await js(`(() => {
    const sr = ${SR};
    return {
      wk: sr.querySelector("#ykb-wk-txt").textContent,
      sub: sr.querySelector("#ykb-sub-txt").textContent,
      backShown: sr.querySelector("#ykb-back-cur").style.display !== "none",
      sideHidden: sr.querySelector('.ykb-pane[data-pane="1"]').style.visibility === "hidden",
      sameScrollElem: window.__rootRef === sr.querySelector("#ykb-grid-scroll"),
      scrollTop: sr.querySelector("#ykb-grid-scroll").scrollTop,
      haptics: window.__haptics.length
    };
  })()`);
  check("松手丝滑切到第15周，DOM 持久不重建且保留纵向滚动位置", afterSwipe.wk === "第15周" && afterSwipe.sameScrollElem && afterSwipe.scrollTop === initInfo.scrollTop && afterSwipe.sideHidden, JSON.stringify(afterSwipe));
  check("非本周时副标题显示该周真实起止日期与「下周」，不混写今天日期", afterSwipe.sub === "12月7日–12月13日 · 下周" && afterSwipe.backShown && afterSwipe.haptics >= 1, JSON.stringify(afterSwipe));

  // 快速连点两次上一周（15 -> 14 -> 13），验证动画中途连点不丢点击
  await js(`(() => { const b = ${SR}.querySelector("#ykb-wk-prev"); b.click(); b.click(); })()`);
  await sleep(320);
  check("快速连点两次「上一周」不漏点（15 → 13）", await js(`${SR}.querySelector("#ykb-wk-txt").textContent`) === "第13周");

  // 点「回本周」回到第14周，再滚到顶部测下拉刷新
  await js(`${SR}.querySelector("#ykb-back-cur").click()`);
  await sleep(300);
  await js(`${SR}.querySelector("#ykb-grid-scroll").scrollTop = 0`);
  await sleep(50);

  const qBefore = await js("window.__queryCount");
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 260 }] });
  for (let k = 1; k <= 6; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 260 + k * 28 }] });
  }
  const midPull = await js(`${SR}.querySelector("#ykb-pull-mover").style.transform`);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(400);
  const qAfter = await js("window.__queryCount");
  check("顶部下拉用 GPU transform 阻尼跟手并在松手后触发刷新", midPull.startsWith("translate3d(0px,") && qAfter > qBefore, `${midPull} | ${qBefore}->${qAfter}`);

  // 课程详情：叠课显示双课 + 微型周次小格点选跳周
  await js(`${SR}.querySelector('[data-slot="c_1_0"]').click()`);
  await sleep(100);
  const clashTxt = await js(`${SR}.querySelector("#yhkj-kb-modal").innerText`);
  check("叠课详情同时列出两门本周课及具体日期", clashTxt.includes("高等数学A") && clashTxt.includes("形势与政策") && clashTxt.includes("11月30日"), clashTxt);
  await js(`${SR}.querySelector('#yhkj-kb-modal [data-jump-wk="9"]').click()`);
  await sleep(320);
  check("点击详情里的微型周次小格直接跳到对应周（第9周）并收起面板",
    (await js(`${SR}.querySelector("#ykb-wk-txt").textContent`)) === "第9周" && !(await js(`Boolean(${SR}.querySelector("#yhkj-kb-modal"))`)));

  // 底部面板跟手下滑关闭
  await js(`${SR}.querySelector("#ykb-wk-pick").click()`);
  await sleep(280);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 380 }] });
  for (let k = 1; k <= 5; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 380 + k * 26 }] });
  }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(260);
  check("底部面板支持按住向下拖拽关闭", !(await js(`Boolean(${SR}.querySelector("#yhkj-kb-modal"))`)));

  // 更多菜单：原位拨动开关不关面板 + 多级推入「切换学期」与「返回」+ 一键切学期
  await js(`${SR}.querySelector("#ykb-more").click()`);
  await sleep(150);
  await js(`${SR}.querySelector("#ykb-m-noncur").click()`);
  const toggleRes = await js(`(() => {
    const sr = ${SR};
    const modalStillOpen = Boolean(sr.querySelector("#yhkj-kb-modal"));
    const swOn = sr.querySelector("#ykb-m-noncur .ykb-sw").classList.contains("on");
    const offCards = sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card.off').length;
    return { modalStillOpen, swOn, offCards };
  })()`);
  check("菜单内拨动「显示非本周的课」实时生效且不强关菜单", toggleRes.modalStillOpen && toggleRes.swOn && toggleRes.offCards > 0, JSON.stringify(toggleRes));

  await js(`${SR}.querySelector("#ykb-m-calib").click()`);
  await sleep(100);
  check("从更多进入子面板带「返回」按钮", await js(`Boolean(${SR}.querySelector("#ykb-sh-back"))`));
  await js(`${SR}.querySelector("#ykb-sh-back").click()`);
  await sleep(100);
  check("点「返回」回到上一级更多菜单", await js(`Boolean(${SR}.querySelector("#ykb-m-sem"))`));

  await js(`${SR}.querySelector("#ykb-m-sem").click()`);
  await sleep(100);
  await js(`${SR}.querySelector('[data-sem="2025|12"]').click()`);
  await sleep(500);
  const semSwitched = await js(`(() => {
    const sr = ${SR};
    return { xnm: document.getElementById("xnm").value, xqm: document.getElementById("xqm").value, txt: sr.querySelector("#yhkj-kb-root").innerText };
  })()`);
  check("快捷学期列表一键切换到 2025-2026 第2学期", semSwitched.xnm === "2025" && semSwitched.xqm === "12", `${semSwitched.xnm}|${semSwitched.xqm}`);

  // ---- 场景 2：页面默认选了 2029-2030 错误学期且首轮请求在注入前发出，自动找回本学期 ----
  await send("Page.navigate", {
    url: `http://127.0.0.1:${PORT}/dev/schedule/mock.html?now=2026-12-03T14:20&app=14&term=2029-3&early=1&busy=1&delay0=600&delay=300&dom=1&domweeks=2-3周`
  });
  await sleep(2400);
  const autoRes = await js(`(() => {
    const sr = ${SR};
    return {
      xnm: document.getElementById("xnm").value,
      wk: sr.querySelector("#ykb-wk-txt").textContent,
      cards: sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card:not(.off)').length
    };
  })()`);
  check("默认学期错误时自动切回 2026-2027 第1学期并正确展示第14周课程", autoRes.xnm === "2026" && autoRes.wk === "第14周" && autoRes.cards >= 7, JSON.stringify(autoRes));

  // ---- 场景 3：本地缓存秒开（教务接口慢 3.5 秒未返回时，200ms 内已从本地缓存直接画出完整课表 + 上课中实时状态） ----
  const savedPrefs = await js('localStorage.getItem("yhkj_kb_prefs_v4")');
  await send("Page.navigate", {
    url: `http://127.0.0.1:${PORT}/dev/schedule/mock.html?now=2026-12-03T10:40&keepcache=1&delay0=3500&prefs=${encodeURIComponent(savedPrefs || "")}`
  });
  await sleep(250);
  const instantCache = await js(`(() => {
    const sr = ${SR};
    return {
      cards: sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card:not(.off)').length,
      nowOn: sr.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card.now-on').length,
      sub: sr.querySelector("#ykb-sub-txt").textContent
    };
  })()`);
  check("本地课程缓存秒开：教务慢 3.5s 未返回时已 0ms 渲染全部课程并高亮「上课中」卡片",
    instantCache.cards >= 7 && instantCache.nowOn === 1 && instantCache.sub.includes("上课中 · 数据结构"),
    JSON.stringify(instantCache));

  // ---- 场景 4：下拉途中后台同步重画网格（手指按住的格子被替换），手势不能断、松手不能卡在半空 ----
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/dev/schedule/mock.html?now=2026-12-03T10:40&app=14` });
  await sleep(1300);
  await js(`${SR}.querySelector("#ykb-grid-scroll").scrollTop = 0`);
  await sleep(50);
  const PM = `${SR}.querySelector("#ykb-pull-mover").style.transform`;
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 300 }] });
  for (let k = 1; k <= 3; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 300 + k * 12 }] });
  }
  const pullA = await js(PM);
  const qMid = await js("window.__queryCount");
  await js('document.getElementById("search_go").click()');
  await sleep(450);
  for (let k = 4; k <= 9; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 300 + k * 26 }] });
  }
  const pullB = await js(PM);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(450);
  const pullEnd = { a: pullA, b: pullB, q0: qMid, q1: await js("window.__queryCount"), end: await js(PM) };
  const pxOf = (s) => parseFloat(String(s).split(",")[1]) || 0;
  check("下拉途中后台重画网格：手势继续跟手，松手照常刷新而不是卡在半空",
    pxOf(pullB) > pxOf(pullA) + 10 && pullEnd.q1 >= pullEnd.q0 + 2, JSON.stringify(pullEnd));

  // 翻周动画还没播完就按下去再滑：这一下不能丢
  await js(`${SR}.querySelector("#ykb-wk-next").click()`);
  await sleep(40);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 300, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 250, y: 420 }] });
  await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 200, y: 420 }] });
  const midAnimDrag = await js(`${SR}.querySelector("#ykb-panes-track").style.transform`);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(350);
  check("翻周动画中途按下再滑仍然跟手", /100px/.test(midAnimDrag), midAnimDrag);

  // ---- 场景 5：刷新请求失败（断网/教务挂了）：转圈很快收起，不会一直卡着 ----
  await send("Page.navigate", { url: `http://127.0.0.1:${PORT}/dev/schedule/mock.html?now=2026-12-03T10:40&app=14&refail=1` });
  await sleep(1300);
  await js(`${SR}.querySelector("#ykb-grid-scroll").scrollTop = 0`);
  await sleep(50);
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 260 }] });
  for (let k = 1; k <= 6; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 260 + k * 28 }] });
  }
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(300);
  const failHold = await js(PM);
  await sleep(1500);
  const failInfo = {
    hold: failHold,
    end: await js(PM),
    cards: await js(`${SR}.querySelectorAll('.ykb-pane[data-pane="0"] .ykb-card:not(.off)').length`)
  };
  check("刷新失败时 2 秒内收起转圈且原有课程不丢",
    pxOf(failInfo.hold) > 20 && pxOf(failInfo.end) === 0 && failInfo.cards >= 7, JSON.stringify(failInfo));

  check("全程无页面 JS 异常", pageErrors.length === 0, pageErrors.join("; "));

  ws.close();
} finally {
  try { chrome.kill(); } catch {}
  await Promise.race([chromeExited, sleep(3000)]);
  server.close();
  fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

console.log(bad ? `\n${bad} 项失败` : "\n全部通过");
process.exit(bad ? 1 : 0);
