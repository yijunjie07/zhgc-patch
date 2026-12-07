// 测学习空间的 patch/features/studyspace/page.js：无头 Chrome 打开模拟页 dev/studyspace/mock.html，
// 用 --host-resolver-rules 把 ijx.cqpue.edu.cn 指到本机假服务器，验证：
// 1. 首页「未提交/打回」「应提交」入口高亮与点击打开；
// 2. 跨课程、跨业务类型汇总未提交/已打回/已保存未交作业（过滤掉讨论、未开始、非组长仅组长交等无关活动）；
// 3. 打回项自动拉取并展示老师的打回原因，支持「批改/重交 ›」直跳批改页或点行进活动详情；
// 4. 详情页交完返回自动回到列表并静默刷新列表和首页统计数字；
// 5. 下拉刷新、Tab 切换、本地缓存秒开，以及返回键关闭后不残留多余历史记录。
// 用法：node dev/studyspace/test-studyspace.mjs   （SHOT=/tmp/ss 额外导出 357×700 截图）
import { spawn } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CHROME = process.env.CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const PAGE_JS = fs.readFileSync(path.join(ROOT, "patch/features/studyspace/page.js"), "utf8");
const MOCK = fs.readFileSync(path.join(ROOT, "dev/studyspace/mock.html"));
const SHOT = process.env.SHOT || "";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!fs.existsSync(CHROME)) {
  console.log("- 没有 Google Chrome，跳过");
  process.exit(0);
}

// ---- 模拟学校后端数据 ----
let apiDelay = 0;
let activityReqCount = 0;

function createDataset() {
  return {
    courses: [
      { teachingClassCode: "TC_LABOR", courseName: "劳动教育", teacherUserName: "洪琳茹" },
      { teachingClassCode: "TC_IT", courseName: "新一代信息技术导论", teacherUserName: "郑和" },
      { teachingClassCode: "TC_MUSIC", courseName: "大学生音乐素养", teacherUserName: "叶子" },
      { teachingClassCode: "TC_PE", courseName: "公共体育I", teacherUserName: "吴老师" }
    ],
    activities: {
      "TC_LABOR|HOMEWORK": [
        {
          tchTeachingActivityCode: "ACT_RET_1",
          tchTeachingActivityName: "第3次劳动实践报告",
          tchTeachingActivityType: "HOMEWORK",
          activityState: "IN_PROCESS",
          activityStateStr: "进行中",
          submitState: "RETURN",
          submitPreviewState: "SUBMIT_CONTENT",
          endDate: "2026-12-09 23:59:00",
          score: null
        },
        {
          tchTeachingActivityCode: "ACT_DONE_1",
          tchTeachingActivityName: "第1次校园保洁心得",
          tchTeachingActivityType: "HOMEWORK",
          activityState: "HAS_ENDED",
          activityStateStr: "已结束",
          submitState: "SUBMITTED",
          score: 92,
          scoreEvalType: "SCORE_EVAL",
          endDate: "2026-10-20 23:59:00"
        }
      ],
      "TC_IT|HOMEWORK": [
        {
          tchTeachingActivityCode: "ACT_TODO_1",
          tchTeachingActivityName: "进制转换与计算机组成课后作业",
          tchTeachingActivityType: "HOMEWORK",
          activityState: "IN_PROCESS",
          activityStateStr: "进行中",
          submitState: "NOT_SUBMITTED",
          submitPreviewState: "SUBMIT_CONTENT",
          endDate: "2026-12-07 20:00:00",
          score: null
        },
        {
          tchTeachingActivityCode: "ACT_DISCUSS_IGNORE",
          tchTeachingActivityName: "AI发展趋势课堂讨论",
          tchTeachingActivityType: "DISCUSS",
          activityState: "IN_PROCESS",
          submitState: "NOT_SUBMITTED"
        },
        {
          tchTeachingActivityCode: "ACT_NOT_STARTED_IGNORE",
          tchTeachingActivityName: "期末综合报告（未开始）",
          tchTeachingActivityType: "HOMEWORK",
          activityState: "NOT_STARTED",
          submitState: "NOT_SUBMITTED"
        }
      ],
      "TC_MUSIC|PRACTICAL": [
        {
          tchTeachingActivityCode: "ACT_SAVE_1",
          tchTeachingActivityName: "学唱《立春》实践录制",
          tchTeachingActivityType: "PRACTICAL_ASSESSMENT",
          scoreModelType: "STUDENT",
          activityState: "IN_PROCESS",
          activityStateStr: "进行中",
          submitState: "SAVE",
          submitPreviewState: "SUBMIT_CONTENT",
          endDate: "2026-12-12 22:00:00",
          score: null
        },
        {
          tchTeachingActivityCode: "ACT_TEAM_MEMBER_IGNORE",
          tchTeachingActivityName: "合唱排练小组汇报（组长交）",
          tchTeachingActivityType: "TEAM_TASK",
          resultSubmitType: "LEADER_SUBMIT",
          inGroup: "YES",
          captainTag: "NO",
          activityState: "IN_PROCESS",
          submitState: "NOT_SUBMITTED"
        }
      ],
      "TC_PE|HOMEWORK": [
        {
          tchTeachingActivityCode: "ACT_DONE_2",
          tchTeachingActivityName: "体质健康测试反思",
          tchTeachingActivityType: "HOMEWORK",
          activityState: "HAS_ENDED",
          activityStateStr: "已结束",
          submitState: "SUBMITTED",
          score: null,
          endDate: "2026-11-15 23:59:00"
        }
      ]
    }
  };
}

let db = createDataset();

function countStats() {
  const all = Object.values(db.activities).flat();
  const valid = all.filter((a) =>
    a.activityState !== "NOT_STARTED" &&
    a.tchTeachingActivityType !== "DISCUSS" &&
    !(a.resultSubmitType === "LEADER_SUBMIT" && a.inGroup === "YES" && a.captainTag !== "YES")
  );
  const notSub = valid.filter((a) => a.submitState === "RETURN" || a.submitState === "NOT_SUBMITTED" || a.submitState === "SAVE").length;
  return { needSub: valid.length, notSub };
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, "http://ijx.cqpue.edu.cn");
  const respondJson = (obj, status = 200) => {
    setTimeout(() => {
      res.writeHead(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
      res.end(JSON.stringify(obj));
    }, apiDelay);
  };

  if (u.pathname === "/integration_platform/studentApp.html") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" });
    return res.end(MOCK);
  }
  if (u.pathname === "/__mock_submit" && req.method === "POST") {
    const code = u.searchParams.get("code");
    for (const arr of Object.values(db.activities)) {
      for (const it of arr) {
        if (it.tchTeachingActivityCode === code) it.submitState = "SUBMITTED";
      }
    }
    return respondJson({ ok: true });
  }

  // 验证请求带上了登录凭证 Authorization
  if (req.headers.authorization !== "tok-ss-123") {
    return respondJson({ code: "41301", message: "未登录" });
  }

  if (u.pathname === "/educationFront/studySpace/getTeachingEventStatistics") {
    const st = countStats();
    return respondJson({ code: "40001", content: { vo: { commitRatio: 92.5, needSub: st.needSub, notSub: st.notSub } } });
  }
  if (u.pathname === "/educationFront/enums/ActivityBusinessTypeEnum") {
    return respondJson({
      code: "40001",
      content: [
        { code: "HOMEWORK", message: "作业" },
        { code: "PRACTICAL", message: "实践任务" }
      ]
    });
  }
  if (u.pathname === "/educationFront/studySpace/studySpaceMain") {
    return respondJson({ code: "40001", content: { list: db.courses } });
  }
  if (u.pathname === "/educationFront/studySpace/listStudentActivity") {
    activityReqCount++;
    const tc = u.searchParams.get("teachingClassCode") || "";
    const bt = u.searchParams.get("businessType") || "";
    const list = db.activities[`${tc}|${bt}`] || [];
    return respondJson({ code: "40001", content: { list } });
  }
  if (u.pathname === "/educationFront/studySpace/getStudentActivityCorrect") {
    const code = u.searchParams.get("tchTeachingActivityCode");
    if (code === "ACT_RET_1") {
      return respondJson({
        code: "40001",
        content: { vo: { stuTeachingEventCode: "EVT_RET_1", tchTeachingActivityCode: "ACT_RET_1", submitState: "RETURN" } }
      });
    }
    return respondJson({ code: "40001", content: { vo: null } });
  }
  if (u.pathname === "/educationFront/attendClass/listStuTeachingLog") {
    if (u.searchParams.get("stuTeachingEventCode") === "EVT_RET_1") {
      return respondJson({
        code: "40001",
        content: {
          list: [
            { submitDate: "2026-12-05 19:20:00", returnDate: "2026-12-06 09:15:00", content: "实践过程照片模糊，请补拍后重新提交" }
          ]
        }
      });
    }
    return respondJson({ code: "40001", content: { list: [] } });
  }

  res.writeHead(404);
  res.end("not found");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const PORT = server.address().port;

const profile = fs.mkdtempSync(path.join(os.tmpdir(), "zhgc-ss-test-"));
const chrome = spawn(CHROME, [
  "--headless=new", "--disable-gpu", "--hide-scrollbars", "--no-first-run", "--no-default-browser-check",
  `--user-data-dir=${profile}`, "--remote-debugging-port=0", "--no-proxy-server",
  "--host-resolver-rules=MAP ijx.cqpue.edu.cn 127.0.0.1", "about:blank"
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
  const shot = async (name) => {
    if (!SHOT) return;
    const { data } = await send("Page.captureScreenshot", { format: "png" });
    fs.writeFileSync(`${SHOT}-${name}.png`, Buffer.from(data, "base64"));
  };
  const SR = 'document.getElementById("zhgc-ss-host").shadowRoot';

  await send("Emulation.setDeviceMetricsOverride", { width: 357, height: 700, deviceScaleFactor: 2, mobile: true });
  await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 1 });
  await send("Page.enable");
  await send("Runtime.enable");
  await send("Page.addScriptToEvaluateOnNewDocument", {
    source: `window.__locks = []; window.zhgcNative = { haptic(){}, lockScroll(v){ window.__locks.push(v); }, keyboard(){}, version(){ return 3; } };\n${PAGE_JS}`
  });

  // ---- 场景 1：首页入口标记与点击打开 ----
  await send("Page.navigate", { url: `http://ijx.cqpue.edu.cn:${PORT}/integration_platform/studentApp.html#/index` });
  await sleep(450);
  await shot("index");

  const trigInfo = await js(`(() => {
    const cells = Array.from(document.querySelectorAll(".statistics-content .cell"));
    const pendingCell = cells[5];
    const allCell = cells[4];
    return {
      pendingCls: pendingCell.className,
      pendingTxt: pendingCell.textContent,
      allCls: allCell.className
    };
  })()`);
  check("首页「未提交/打回」和「应提交」自动变成可点击入口且有待办时标红提醒",
    trigInfo.pendingCls.includes("zhgc-ss-trig") && trigInfo.pendingCls.includes("has-pending") &&
    trigInfo.pendingTxt.includes("未提交/打回›") && trigInfo.allCls.includes("zhgc-ss-trig"),
    JSON.stringify(trigInfo));

  // 点击「未提交/打回」打开汇总页
  await js('document.querySelectorAll(".statistics-content .cell")[5].click()');
  await sleep(450);
  await shot("pending");

  const listState = await js(`(() => {
    const sr = ${SR};
    const titles = Array.from(sr.querySelectorAll(".zss-item .zss-title")).map((e) => e.textContent);
    const states = Array.from(sr.querySelectorAll(".zss-item .zss-st")).map((e) => e.textContent);
    const reason = sr.querySelector(".zss-reason") ? sr.querySelector(".zss-reason").innerText : "";
    const tabTxt = sr.querySelector(".zss-tabs").innerText.replace(/\\s+/g, " ");
    return { docTitle: document.title, titles, states, reason, tabTxt, locks: window.__locks };
  })()`);
  check("点击「未提交/打回」打开页面，标题同步且跨课程汇总未交/已打回/已保存未交 3 项（过滤讨论/未开始/非组长任务）",
    listState.docTitle === "未提交 / 打回" &&
    listState.titles.length === 3 &&
    listState.titles[0] === "第3次劳动实践报告" &&
    listState.states[0] === "已打回" &&
    listState.states.includes("已保存未交") &&
    listState.states.includes("未提交") &&
    listState.locks.includes(true),
    JSON.stringify(listState));

  check("被打回的作业直接展示老师打回原因",
    listState.reason.includes("实践过程照片模糊，请补拍后重新提交"),
    listState.reason);

  // 切到「已打回」与「全部应交」Tab
  await js(`${SR}.querySelector('[data-tab="returned"]').click()`);
  await sleep(80);
  const retCount = await js(`${SR}.querySelectorAll(".zss-item").length`);
  await js(`${SR}.querySelector('[data-tab="all"]').click()`);
  await sleep(80);
  await shot("all");
  const allInfo = await js(`(() => {
    const sr = ${SR};
    return {
      cnt: sr.querySelectorAll(".zss-item").length,
      docTitle: document.title,
      txt: sr.querySelector(".zss-list").innerText
    };
  })()`);
  check("支持切换「已打回」（1项）与「全部应交」（5项，含已评分 92 分与已提交）",
    retCount === 1 && allInfo.cnt === 5 && allInfo.docTitle === "全部应交作业" && allInfo.txt.includes("92 分"),
    JSON.stringify({ retCount, allInfo }));

  // 切回「未提交/打回」，测顶部下拉刷新
  await js(`${SR}.querySelector('[data-tab="pending"]').click()`);
  await sleep(80);
  const reqBeforePull = activityReqCount;
  await send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: 180, y: 200 }] });
  for (let k = 1; k <= 6; k++) {
    await send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: 180, y: 200 + k * 28 }] });
  }
  const midPull = await js(`${SR}.querySelector("#zss-mover").style.transform`);
  await send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await sleep(350);
  check("顶部下拉支持 GPU 阻尼跟手并重新拉取各课作业",
    midPull.startsWith("translate3d(0px,") && activityReqCount > reqBeforePull,
    `${midPull} | ${reqBeforePull}->${activityReqCount}`);

  // ---- 场景 2：点「批改/重交 ›」直达批改页，模拟重新提交后返回自动刷新 ----
  await js(`${SR}.querySelector('[data-corr="0"]').click()`);
  await sleep(150);
  const nav1 = await js(`(() => ({
    hash: location.hash,
    hostHidden: document.getElementById("zhgc-ss-host").style.display === "none",
    lastNav: window.__navLog[window.__navLog.length - 1]
  }))()`);
  check("点打回项的「批改/重交 ›」自动写入课程与活动上下文并跳到 /avtivityCorrection",
    nav1.hash === "#/avtivityCorrection" &&
    nav1.hostHidden &&
    nav1.lastNav.commonality.teachingClassCode === "TC_LABOR" &&
    nav1.lastNav.commonality.tchTeachingActivityCode === "ACT_RET_1",
    JSON.stringify(nav1));

  // 在批改页模拟交完作业并返回：应自动回到「未提交/打回」页，列表从 3 项刷新成 2 项，首页数字也同步刷新为 2
  await js('document.getElementById("btnMockSubmit").click()');
  await sleep(450);
  const afterSubmitBack = await js(`(() => {
    const sr = ${SR};
    return {
      hostShown: document.getElementById("zhgc-ss-host").style.display === "block",
      itemsLeft: sr.querySelectorAll(".zss-item").length,
      indexVal: document.querySelectorAll(".statistics-content .cell")[5].querySelector("span").textContent
    };
  })()`);
  check("交完作业返回后自动回到列表，列表与首页「未提交/打回」计数同步刷新（3 → 2）",
    afterSubmitBack.hostShown && afterSubmitBack.itemsLeft === 2 && afterSubmitBack.indexVal === "2",
    JSON.stringify(afterSubmitBack));

  // 点普通未交项整行跳进 /activityDetail
  await js(`${SR}.querySelector('[data-idx="0"]').click()`);
  await sleep(120);
  const nav2 = await js("location.hash");
  check("点未提交项整行跳进对应类型的 /activityDetail", nav2.startsWith("#/activityDetail?tchTeachingActivityType="), nav2);
  await js('document.getElementById("btnMockBack").click()');
  await sleep(250);

  // 点左上角返回关闭汇总页，检查标题恢复为「学习空间」
  await js(`${SR}.querySelector("#zss-back").click()`);
  await sleep(250);
  const closedInfo = await js(`(() => ({
    hostDisplay: document.getElementById("zhgc-ss-host").style.display,
    docTitle: document.title,
    hash: location.hash,
    histState: history.state
  }))()`);
  check("点返回收起页面，恢复「学习空间」标题且清除历史栈标记",
    closedInfo.hostDisplay === "none" && closedInfo.docTitle === "学习空间" && !(closedInfo.histState && closedInfo.histState.__zhgcSsOpen),
    JSON.stringify(closedInfo));

  // ---- 场景 3：本地缓存秒开（接口慢 2.5s 未返回时，打开瞬间直接渲染缓存列表） ----
  apiDelay = 2500;
  await send("Page.navigate", { url: `http://ijx.cqpue.edu.cn:${PORT}/integration_platform/studentApp.html?keepcache=1#/index` });
  await sleep(200);
  await js('document.querySelectorAll(".statistics-content .cell")[5].click()');
  await sleep(120);
  const cachedItems = await js(`${SR}.querySelectorAll(".zss-item").length`);
  check("本地缓存秒开：学校接口慢 2.5s 未回时已 0ms 渲染缓存的待交列表", cachedItems === 2, String(cachedItems));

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
