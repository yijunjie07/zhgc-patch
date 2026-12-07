// 学习空间：智慧学习（ijx.cqpue.edu.cn/integration_platform/studentApp.html）首页（#/index）的
// 「未提交/打回」（及「应提交」）统计格原本只是死数字、点了没反应。补丁把它变成可点击入口，
// 点开后跨课程汇总本学期所有未提交、已保存未交和被老师打回的作业（打回项直接附带打回原因），
// 点任意一条直接跳进对应课程的作业详情或批改重交页，交完返回自动刷新列表与首页计数。
(function () {
  "use strict";

  if (location.hostname !== "ijx.cqpue.edu.cn" || location.pathname.indexOf("/integration_platform/studentApp") !== 0) return;
  if (window.__ZHGC_STUDYSPACE__) return;
  window.__ZHGC_STUDYSPACE__ = true;

  var HOST_ID = "zhgc-ss-host";
  var ROOT_ID = "zhgc-ss-root";
  var PAGE_STYLE_ID = "zhgc-ss-page-css";
  var CACHE_KEY = "zhgc_ss_hw_v1";
  var PULL_TRIGGER = 46;
  var PULL_MAX = 86;
  var PULL_HOLD = 40;
  var EASE_OUT = "cubic-bezier(.22,1,.36,1)";
  var FONT = "-apple-system,'PingFang SC','HarmonyOS Sans SC','MiSans','Noto Sans CJK SC','Microsoft YaHei',sans-serif";

  // 不计入作业提交统计的课堂活动类型
  var SKIP_ACTIVITY_TYPES = {
    DISCUSS: true,
    TOPIC: true,
    CLASSROOM_QUESTIONS: true,
    ATTENDANCE: true,
    PREVIEW: true,
    TRAINING_ASSESSMENT: true
  };

  var ACTIVITY_TYPE_LABEL = {
    HOMEWORK: "作业",
    PRACTICAL_ASSESSMENT: "实践考核",
    TEAM_TASK: "小组任务",
    GROUP_TASK: "分组任务",
    PRE_CLASS_TOPIC: "课前测",
    IN_CLASS_TOPIC: "课堂练习",
    AFTER_CLASS_TOPIC: "课后练习"
  };

  var state = {
    open: false,
    tab: "pending", // pending | returned | all
    termCode: "",
    items: [],
    loadedOnce: false,
    loading: false,
    refreshing: false,
    error: "",
    progressText: "",
    reqSeq: 0,
    pushedHist: false,
    needRefreshOnBack: false,
    origTitle: "学习空间",
    lockApplied: false,
    gestureBusy: false,
    gestureAt: 0,
    renderPending: false,
    pendingRenderTimer: null,
    host: null,
    shadow: null,
    ui: null,
    cacheMap: {}
  };

  function mono() {
    return window.performance && performance.now ? performance.now() : Date.now();
  }

  function haptic(kind) {
    try {
      if (window.zhgcNative && window.zhgcNative.haptic) {
        window.zhgcNative.haptic(kind || "tick");
        return;
      }
    } catch (e) {}
  }

  function syncScrollLock(on) {
    var want = !!on;
    if (state.lockApplied === want) return;
    state.lockApplied = want;
    try {
      if (window.zhgcNative && window.zhgcNative.lockScroll) window.zhgcNative.lockScroll(want);
    } catch (e) {}
  }

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  // ---- 路由与 Vue 组件定位 ----
  function isIndexRoute() {
    var h = String(location.hash || "");
    return h === "" || h === "#" || h === "#/" || /^#\/index(\?|$)/.test(h);
  }

  function isBottomTabOtherRoute() {
    var h = String(location.hash || "");
    return /^#\/(applicationIndex|messageIndex|myIndex|auth)(\?|$)/.test(h);
  }

  function findIndexVm() {
    var box = document.querySelector(".lear-sapce-index-box");
    if (!box) return null;
    if (box.__vue__ && Array.isArray(box.__vue__.planData)) return box.__vue__;
    var appEl = document.getElementById("appMobile") || box;
    var any = (box && box.__vue__) || (appEl && appEl.__vue__);
    var root = any && any.$root;
    if (!root) return null;
    var q = [root];
    while (q.length) {
      var cur = q.shift();
      if (cur && Array.isArray(cur.planData) && typeof cur.studySpaceStudySpaceMain === "function") {
        return cur;
      }
      if (cur && cur.$children && cur.$children.length) {
        for (var i = 0; i < cur.$children.length; i++) q.push(cur.$children[i]);
      }
    }
    return null;
  }

  function currentTermCode(vm) {
    if (vm && vm.commonality && vm.commonality.termCode) return String(vm.commonality.termCode);
    if (vm && vm.termCode) return String(vm.termCode);
    try {
      var comm = JSON.parse(sessionStorage.getItem("commonality") || "{}");
      if (comm && comm.termCode) return String(comm.termCode);
    } catch (e) {}
    return "";
  }

  // ---- 静默请求学校接口（不走学校弹黑框 Toast 的拦截器） ----
  function readCookie(name) {
    var m = document.cookie.match(new RegExp("(?:^|;\\s*)" + name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=([^;]*)"));
    if (!m) return "";
    try { return decodeURIComponent(m[1]); } catch (e) { return unescape(m[1]); }
  }

  function getAccessToken(vm) {
    var iso = (vm && vm.$cookieIsolation) || "_yh_integration_stu";
    var cas = (vm && vm.$cookieCas) || "_yh_integration_cas";
    try {
      var s = sessionStorage.getItem(iso + "_AccessToken");
      if (s) return s;
    } catch (e) {}
    return readCookie(cas + "_AccessToken") || readCookie(iso + "_AccessToken") || "";
  }

  function silentGet(vm, path, params) {
    return new Promise(function (resolve) {
      var storeState = (vm && vm.$store && vm.$store.state) || {};
      var cfg = (storeState.app && storeState.app.config) || {};
      var usr = storeState.user || {};
      var base = cfg.restUrl ? String(cfg.restUrl).replace(/\/+$/, "") : location.origin;
      var merged = {
        universityId: cfg.universityId || undefined,
        userCode: usr.userCode || undefined,
        timestamp: Date.now(),
        clientCategory: cfg.clientCategory || "H5",
        needToAuthenticate: cfg.needToAuthenticate || undefined,
        appCode: cfg.appCode || undefined
      };
      if (params) {
        for (var k in params) {
          if (Object.prototype.hasOwnProperty.call(params, k)) merged[k] = params[k];
        }
      }
      var qs = [];
      for (var key in merged) {
        if (!Object.prototype.hasOwnProperty.call(merged, key)) continue;
        var val = merged[key];
        if (val === undefined || val === null) continue;
        qs.push(encodeURIComponent(key) + "=" + encodeURIComponent(String(val)));
      }
      var url = base + path + (path.indexOf("?") === -1 ? "?" : "&") + qs.join("&");
      var xhr = new XMLHttpRequest();
      xhr.open("GET", url, true);
      xhr.timeout = 12000;
      var tok = getAccessToken(vm);
      if (tok) xhr.setRequestHeader("Authorization", tok);
      xhr.onload = function () {
        if (xhr.status >= 200 && xhr.status < 300 && xhr.responseText) {
          try {
            var json = JSON.parse(xhr.responseText);
            if (json && json.code === "40001") {
              resolve({ ok: true, content: json.content, raw: json });
              return;
            }
          } catch (e) {}
        }
        resolve({ ok: false, content: null });
      };
      xhr.onerror = function () { resolve({ ok: false, content: null }); };
      xhr.ontimeout = function () { resolve({ ok: false, content: null }); };
      try {
        xhr.send();
      } catch (err) {
        resolve({ ok: false, content: null });
      }
    });
  }

  function mapPool(list, limit, worker) {
    return new Promise(function (resolve) {
      if (!list || !list.length) { resolve([]); return; }
      var out = new Array(list.length);
      var idx = 0;
      var done = 0;
      function next() {
        while (idx < list.length && (idx - done) < limit) {
          (function (cur) {
            idx++;
            Promise.resolve(worker(list[cur], cur)).then(function (res) {
              out[cur] = res;
              done++;
              if (done >= list.length) resolve(out);
              else next();
            }, function () {
              done++;
              if (done >= list.length) resolve(out);
              else next();
            });
          })(idx);
        }
      }
      next();
    });
  }

  // ---- 本地缓存（秒开，最多留 4 个学期） ----
  function loadCacheStore() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object") state.cacheMap = parsed;
      }
    } catch (e) {}
  }

  function readTermCache(term) {
    if (!term || !state.cacheMap[term]) return null;
    var entry = state.cacheMap[term];
    return Array.isArray(entry.items) ? entry.items : null;
  }

  function writeTermCache(term, items) {
    if (!term) return;
    state.cacheMap[term] = { at: Date.now(), items: items };
    try {
      var keys = Object.keys(state.cacheMap);
      if (keys.length > 4) {
        keys.sort(function (a, b) { return (state.cacheMap[b].at || 0) - (state.cacheMap[a].at || 0); });
        var trimmed = {};
        for (var i = 0; i < 4; i++) trimmed[keys[i]] = state.cacheMap[keys[i]];
        state.cacheMap = trimmed;
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(state.cacheMap));
    } catch (e) {}
  }

  // ---- 判定是否属于「应提交」及「未提交 / 打回」 ----
  function hasScore(it) {
    return it && it.score !== null && it.score !== undefined && it.score !== "";
  }

  function isSubmittableActivity(it) {
    if (!it || !it.tchTeachingActivityCode) return false;
    var tp = String(it.tchTeachingActivityType || "");
    if (SKIP_ACTIVITY_TYPES[tp]) return false;
    if (it.activityState === "NOT_STARTED") return false;
    // 实践考核：按小组打分且自己已在组里但不是组长时，不用个人提交
    if (tp === "PRACTICAL_ASSESSMENT") {
      if (it.scoreModelType === "TEAM" && it.inGroup === "YES" && it.captainTag !== "YES") return false;
    }
    // 小组/分组任务：仅组长提交且自己已在组里但不是组长时，不用个人提交
    if ((tp === "GROUP_TASK" || tp === "TEAM_TASK") && it.resultSubmitType === "LEADER_SUBMIT") {
      if (it.inGroup === "YES" && it.captainTag !== "YES") return false;
    }
    return true;
  }

  function isPendingItem(it) {
    if (!it) return false;
    var st = String(it.submitState || "NOT_SUBMITTED");
    if (st === "RETURN") return true;
    // 老师已直接打分且不是打回状态时，视为已评分完成
    if (hasScore(it)) return false;
    return st === "NOT_SUBMITTED" || st === "SAVE" || !it.submitState;
  }

  function parseEndMs(endDate) {
    if (!endDate) return 0;
    var t = Date.parse(String(endDate).replace(/-/g, "/"));
    return isNaN(t) ? 0 : t;
  }

  function sortActivities(list, forAllTab) {
    var copy = list.slice();
    copy.sort(function (a, b) {
      var ap = isPendingItem(a) ? 0 : 1;
      var bp = isPendingItem(b) ? 0 : 1;
      if (ap !== bp) return ap - bp;

      // 待处理内部：1) 已打回最优先；2) 进行中优先于已截止；3) 截止时间越近越靠前
      if (ap === 0) {
        var ar = a.submitState === "RETURN" ? 0 : (a.submitState === "SAVE" ? 1 : 2);
        var br = b.submitState === "RETURN" ? 0 : (b.submitState === "SAVE" ? 1 : 2);
        if (ar !== br) return ar - br;

        var aEnded = a.activityState === "HAS_ENDED" ? 1 : 0;
        var bEnded = b.activityState === "HAS_ENDED" ? 1 : 0;
        if (aEnded !== bEnded) return aEnded - bEnded;

        var ae = parseEndMs(a.endDate);
        var be = parseEndMs(b.endDate);
        if (ae && be && ae !== be) return aEnded ? (be - ae) : (ae - be);
        if (ae && !be) return -1;
        if (!ae && be) return 1;
      } else if (forAllTab) {
        var ae2 = parseEndMs(a.endDate);
        var be2 = parseEndMs(b.endDate);
        if (ae2 !== be2) return be2 - ae2;
      }
      return String(a._courseName || "").localeCompare(String(b._courseName || ""));
    });
    return copy;
  }

  // ---- 拉取跨课程作业列表 + 打回原因 ----
  function fetchReturnDetail(vm, it) {
    var code = it.tchTeachingActivityCode;
    var tp = it.tchTeachingActivityType;
    var isGrp = tp === "GROUP_TASK" || tp === "TEAM_TASK";
    var detailPath = isGrp ? "/educationFront/stuTaskEval/evalDetail" : "/educationFront/studySpace/getStudentActivityCorrect";
    return silentGet(vm, detailPath, { tchTeachingActivityCode: code }).then(function (res) {
      var vo = res.ok && res.content && res.content.vo;
      if (!vo || !vo.stuTeachingEventCode) return;
      return silentGet(vm, "/educationFront/attendClass/listStuTeachingLog", {
        stuTeachingEventCode: vo.stuTeachingEventCode,
        tchTeachingActivityCode: code
      }).then(function (logRes) {
        var logs = logRes.ok && logRes.content && logRes.content.list;
        if (Array.isArray(logs) && logs.length > 0) {
          var latest = logs[0];
          if (latest && latest.content) it._returnReason = String(latest.content).trim();
          if (latest && latest.returnDate) it._returnDate = String(latest.returnDate).trim();
        }
      });
    });
  }

  function loadTermData(isPullRefresh) {
    var vm = findIndexVm();
    if (!vm) return;
    var term = currentTermCode(vm);
    if (!term) return;

    if (state.termCode !== term) {
      state.termCode = term;
      var cached = readTermCache(term);
      state.items = cached ? cached : [];
      state.loadedOnce = !!cached;
    }

    var seq = ++state.reqSeq;
    state.loading = true;
    state.error = "";
    state.progressText = "";
    if (isPullRefresh) {
      state.refreshing = true;
      settlePullVisual(PULL_HOLD, true);
    }
    renderPanel();

    var cachedTypes = vm.commonality && Array.isArray(vm.commonality.homeworkActivityTypeList) && vm.commonality.homeworkActivityTypeList.length
      ? Promise.resolve({ ok: true, list: vm.commonality.homeworkActivityTypeList })
      : silentGet(vm, "/educationFront/enums/ActivityBusinessTypeEnum", { name: "ActivityBusinessTypeEnum" }).then(function (r) {
          return { ok: r.ok, list: (r.ok && Array.isArray(r.content)) ? r.content : [] };
        });

    var coursesPromise = silentGet(vm, "/educationFront/studySpace/studySpaceMain", {
      termCode: term,
      all: "YES",
      key: ""
    });

    Promise.all([coursesPromise, cachedTypes]).then(function (pair) {
      if (seq !== state.reqSeq) return;
      var cRes = pair[0];
      var tRes = pair[1];
      var courses = (cRes.ok && cRes.content && Array.isArray(cRes.content.list)) ? cRes.content.list : null;
      if (!courses && Array.isArray(vm.spaceList) && vm.activeName === "MyCourse" && !vm.key) {
        courses = vm.spaceList;
      }
      if (!courses) {
        finishLoad(seq, null, "没拿到课程列表，下拉或点右上角重试");
        return;
      }
      if (courses.length === 0) {
        finishLoad(seq, [], "");
        return;
      }

      var bTypes = ["HOMEWORK"];
      for (var i = 0; i < tRes.list.length; i++) {
        var code = String(tRes.list[i].code || tRes.list[i].value || "").trim();
        if (code && bTypes.indexOf(code) === -1 && !SKIP_ACTIVITY_TYPES[code]) {
          bTypes.push(code);
        }
      }

      var tasks = [];
      for (var bi = 0; bi < bTypes.length; bi++) {
        for (var ci = 0; ci < courses.length; ci++) {
          if (courses[ci] && courses[ci].teachingClassCode) {
            tasks.push({ course: courses[ci], businessType: bTypes[bi] });
          }
        }
      }

      var seen = {};
      var merged = [];
      var okCount = 0;

      return mapPool(tasks, 6, function (task) {
        return silentGet(vm, "/educationFront/studySpace/listStudentActivity", {
          pageSize: 0,
          pageNum: 0,
          businessType: task.businessType,
          submitState: "",
          teachingClassCode: task.course.teachingClassCode
        }).then(function (r) {
          if (seq !== state.reqSeq) return;
          if (!r.ok) return;
          okCount++;
          var arr = (r.content && Array.isArray(r.content.list)) ? r.content.list : [];
          for (var j = 0; j < arr.length; j++) {
            var it = arr[j];
            if (!it || !it.tchTeachingActivityCode) continue;
            if (seen[it.tchTeachingActivityCode]) continue;
            if (!isSubmittableActivity(it)) continue;
            seen[it.tchTeachingActivityCode] = true;
            var copy = {};
            for (var k in it) {
              if (Object.prototype.hasOwnProperty.call(it, k)) copy[k] = it[k];
            }
            copy._teachingClassCode = task.course.teachingClassCode;
            copy._courseName = task.course.courseName || "";
            copy._teacherName = task.course.teacherUserName || "";
            copy._courseVo = {
              teachingClassCode: task.course.teachingClassCode,
              courseName: task.course.courseName || "",
              teacherUserName: task.course.teacherUserName || "",
              termCode: term
            };
            merged.push(copy);
          }
        });
      }).then(function () {
        if (seq !== state.reqSeq) return;
        if (okCount === 0 && tasks.length > 0) {
          finishLoad(seq, null, "加载失败，下拉或点右上角重试");
          return;
        }
        var returnedItems = [];
        for (var m = 0; m < merged.length; m++) {
          if (merged[m].submitState === "RETURN") returnedItems.push(merged[m]);
        }
        if (!returnedItems.length) {
          finishLoad(seq, merged, "");
          return;
        }
        return mapPool(returnedItems, 4, function (rit) {
          return fetchReturnDetail(vm, rit);
        }).then(function () {
          if (seq !== state.reqSeq) return;
          finishLoad(seq, merged, "");
        });
      });
    });
  }

  function finishLoad(seq, newItems, errMsg) {
    if (seq !== state.reqSeq) return;
    state.loading = false;
    state.progressText = "";
    if (state.refreshing) {
      state.refreshing = false;
      settlePullVisual(0, false);
    }
    if (Array.isArray(newItems)) {
      state.items = newItems;
      state.loadedOnce = true;
      state.error = "";
      writeTermCache(state.termCode, newItems);
    } else {
      state.error = errMsg || "加载失败";
    }
    renderPanel();
  }

  // ---- 首页入口挂载（「未提交/打回」和「应提交」格子） ----
  function ensurePageStyle() {
    if (document.getElementById(PAGE_STYLE_ID)) return;
    var st = document.createElement("style");
    st.id = PAGE_STYLE_ID;
    st.textContent =
      ".zhgc-ss-trig { position:relative; cursor:pointer; border-radius:10px; -webkit-tap-highlight-color:transparent; transition:transform .14s " + EASE_OUT + ", background-color .14s; }" +
      ".zhgc-ss-trig.pressed { transform:scale(0.94); background:rgba(28,28,30,0.05); }" +
      ".zhgc-ss-trig .zhgc-ss-arr { display:inline-block; margin-left:2px; font-style:normal; font-weight:600; color:#98989E; font-size:13px; vertical-align:0; }" +
      ".zhgc-ss-trig.has-pending > span:first-child { color:#D93025 !important; }";
    (document.head || document.documentElement).appendChild(st);
  }

  function decorateIndexCells() {
    var box = document.querySelector(".lear-sapce-index-box .statistics-content");
    if (!box) return;
    ensurePageStyle();
    var cells = box.querySelectorAll(".cell");
    for (var i = 0; i < cells.length; i++) {
      var cell = cells[i];
      var spans = cell.querySelectorAll("span");
      if (spans.length < 2) continue;
      var valSpan = spans[0];
      var lbSpan = spans[spans.length - 1];
      var rawLb = (lbSpan.textContent || "").replace(/›/g, "").trim();
      if (rawLb !== "未提交/打回" && rawLb !== "应提交") continue;

      var targetTab = rawLb === "未提交/打回" ? "pending" : "all";
      if (!cell.classList.contains("zhgc-ss-trig")) {
        cell.classList.add("zhgc-ss-trig");
      }
      if (!lbSpan.querySelector(".zhgc-ss-arr")) {
        var arr = document.createElement("i");
        arr.className = "zhgc-ss-arr";
        arr.textContent = "›";
        lbSpan.appendChild(arr);
      }
      if (rawLb === "未提交/打回") {
        var num = parseInt(valSpan.textContent, 10);
        if (num > 0) cell.classList.add("has-pending");
        else cell.classList.remove("has-pending");
      }
      if (cell.__zhgcBoundTab !== targetTab) {
        cell.__zhgcBoundTab = targetTab;
        bindIndexTrigger(cell, targetTab);
      }
    }
  }

  function bindIndexTrigger(cell, targetTab) {
    var lastTap = -1000;
    cell.addEventListener("touchstart", function () {
      cell.classList.add("pressed");
    }, { passive: true });
    function clearPress() { cell.classList.remove("pressed"); }
    cell.addEventListener("touchend", clearPress, { passive: true });
    cell.addEventListener("touchcancel", clearPress, { passive: true });
    cell.addEventListener("click", function (e) {
      e.stopPropagation();
      var now = mono();
      if (now - lastTap < 280) return;
      lastTap = now;
      openPanel(targetTab);
    });
  }

  // ---- 打开 / 关闭页面 & 返回栈联动 ----
  function panelTitle() {
    return state.tab === "all" ? "全部应交作业" : "未提交 / 打回";
  }

  function syncDocTitle() {
    if (!state.open || !isIndexRoute()) return;
    var want = panelTitle();
    if (document.title !== want) document.title = want;
  }

  function openPanel(tab) {
    var vm = findIndexVm();
    if (!vm) return;
    if (!state.open) {
      var curTitle = String(document.title || "").trim();
      state.origTitle = (curTitle && curTitle !== "未提交 / 打回" && curTitle !== "全部应交作业") ? curTitle : "学习空间";
      if (!(history.state && history.state.__zhgcSsOpen)) {
        try {
          history.pushState({ __zhgcSsOpen: 1 }, "", location.href);
          state.pushedHist = true;
        } catch (e) {
          state.pushedHist = false;
        }
      }
    }
    state.open = true;
    state.needRefreshOnBack = false;
    state.tab = tab || "pending";

    var term = currentTermCode(vm);
    if (term && state.termCode !== term) {
      state.termCode = term;
      var cached = readTermCache(term);
      state.items = cached ? cached : [];
      state.loadedOnce = !!cached;
    }

    ensureShadowUi();
    state.host.style.display = "block";
    state.ui.root.classList.remove("leaving");
    syncScrollLock(true);
    syncDocTitle();
    renderPanel();
    loadTermData(false);
  }

  function closePanelInternal() {
    if (!state.open) return;
    state.open = false;
    state.pushedHist = false;
    state.needRefreshOnBack = false;
    state.refreshing = false;
    syncScrollLock(false);
    if (isIndexRoute() && state.origTitle) {
      document.title = state.origTitle;
    }
    if (state.host && state.ui) {
      state.ui.root.classList.add("leaving");
      var hostRef = state.host;
      setTimeout(function () {
        if (!state.open) hostRef.style.display = "none";
      }, 170);
    }
  }

  function requestClosePanel() {
    if (!state.open) return;
    if (state.pushedHist && history.state && history.state.__zhgcSsOpen) {
      history.back();
      setTimeout(function () {
        if (state.open && isIndexRoute() && !(history.state && history.state.__zhgcSsOpen)) {
          closePanelInternal();
        }
      }, 140);
      return;
    }
    closePanelInternal();
  }

  // ---- 点击某条作业跳转到学校详情页或批改重交页 ----
  function jumpToActivity(it, directCorrection) {
    var vm = findIndexVm();
    if (!vm || !it) return;
    var payload = {
      teachingClassCode: it._teachingClassCode,
      stuTeachingClassVo: it._courseVo || {
        teachingClassCode: it._teachingClassCode,
        courseName: it._courseName || "",
        teacherUserName: it._teacherName || "",
        termCode: state.termCode
      },
      stuPreviewActivity: it,
      tchTeachingActivityCode: it.tchTeachingActivityCode,
      tchTeachingActivityType: it.tchTeachingActivityType
    };
    if (typeof vm.set_commonality === "function") {
      vm.set_commonality(payload);
    } else if (vm.$store && vm.$store.dispatch) {
      vm.$store.dispatch("set_commonality", payload);
    }

    state.needRefreshOnBack = true;
    var tp = String(it.tchTeachingActivityType || "");

    if (directCorrection && it.submitState === "RETURN") {
      if (tp === "PRACTICAL_ASSESSMENT") {
        vm.$router.push({ path: "/practicalTraining", query: { tchTeachingActivityType: tp } });
      } else {
        vm.$router.push({ path: "/avtivityCorrection" });
      }
      return;
    }

    if (tp === "PRE_CLASS_TOPIC" || tp === "IN_CLASS_TOPIC" || tp === "AFTER_CLASS_TOPIC") {
      vm.$router.push({ path: "/classProgress" });
      return;
    }
    vm.$router.push({
      path: "/activityDetail",
      query: { tchTeachingActivityType: tp }
    });
  }

  // ---- Shadow DOM 界面与样式（克制干净、无 AI 味） ----
  var ICON_BACK = '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 5l-7 7 7 7"/></svg>';
  var ICON_REFRESH = '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20 11a8 8 0 1 0 2 5.3"/><path d="M20 4v7h-7"/></svg>';

  function buildCss() {
    return [
      ":host { all:initial; }",
      "* { box-sizing:border-box; margin:0; padding:0; -webkit-tap-highlight-color:transparent; }",
      "button { font:inherit; color:inherit; background:none; border:none; cursor:pointer; touch-action:manipulation; -webkit-user-select:none; user-select:none; transition:transform .14s " + EASE_OUT + ", background-color .14s, color .14s, opacity .14s; }",
      "@keyframes zss-in { from { opacity:0; transform:translate3d(18px,0,0); } to { opacity:1; transform:translate3d(0,0,0); } }",
      "@keyframes zss-rot { to { transform:rotate(360deg); } }",
      "#" + ROOT_ID + " { position:fixed; top:0; right:0; bottom:0; left:0; z-index:99999; background:#F5F6F8; color:#1C1C1E; font-family:" + FONT + "; -webkit-font-smoothing:antialiased; font-variant-numeric:tabular-nums; display:flex; flex-direction:column; overflow:hidden; animation:zss-in .2s " + EASE_OUT + "; }",
      "#" + ROOT_ID + ".leaving { transition:opacity .16s ease, transform .16s ease; opacity:0; transform:translate3d(18px,0,0); pointer-events:none; }",
      /* 顶部筛选条 */
      ".zss-bar { flex:none; display:flex; align-items:center; justify-content:space-between; padding:0 8px 0 4px; height:44px; background:#FFFFFF; border-bottom:1px solid #EAEAEF; z-index:4; }",
      ".zss-ib { width:36px; height:36px; display:inline-flex; align-items:center; justify-content:center; border-radius:9px; color:#1C1C1E; flex:none; }",
      ".zss-ib.pressed { transform:scale(0.88); background:#EFEFF4; }",
      ".zss-ib.spin svg { animation:zss-rot .72s linear infinite; color:#2D6AE3; }",
      ".zss-tabs { flex:1; min-width:0; display:flex; align-items:stretch; height:100%; gap:16px; padding:0 6px; }",
      ".zss-tab { position:relative; display:inline-flex; align-items:center; gap:4px; font-size:14px; font-weight:500; color:#8E8E93; white-space:nowrap; padding:0 2px; }",
      ".zss-tab.on { color:#1C1C1E; font-weight:600; }",
      ".zss-tab.on:after { content:''; position:absolute; left:2px; right:2px; bottom:0; height:2px; border-radius:1px; background:#2D6AE3; }",
      ".zss-tab .cnt { font-size:12px; font-weight:600; color:#8E8E93; }",
      ".zss-tab.on .cnt { color:#2D6AE3; }",
      ".zss-tab.on .cnt.danger { color:#D93025; }",
      /* 舞台与下拉刷新 */
      ".zss-stage { flex:1; min-height:0; position:relative; overflow:hidden; }",
      ".zss-pull { position:absolute; left:0; right:0; top:0; height:" + PULL_HOLD + "px; display:flex; align-items:center; justify-content:center; pointer-events:none; z-index:3; transform:translate3d(0,-" + PULL_HOLD + "px,0); opacity:0; will-change:transform,opacity; }",
      ".zss-pull.anim, .zss-mover.anim { transition:transform .22s " + EASE_OUT + ", opacity .2s ease; }",
      ".zss-spin { display:inline-block; width:15px; height:15px; border-radius:50%; border:2px solid #DFE0E6; border-top-color:#2D6AE3; }",
      ".zss-spin.go { animation:zss-rot .68s linear infinite; }",
      ".zss-spin.big { width:24px; height:24px; border-width:2.5px; }",
      ".zss-scroll { width:100%; height:100%; overflow-y:auto; overflow-x:hidden; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; }",
      ".zss-mover { min-height:100%; padding:10px 12px calc(20px + env(safe-area-inset-bottom)); will-change:transform; }",
      /* 列表卡片：白底干净圆角，无彩色竖条、无浓重阴影 */
      ".zss-list { background:#FFFFFF; border-radius:12px; overflow:hidden; }",
      ".zss-item { padding:13px 14px; border-bottom:1px solid #F0F0F4; cursor:pointer; transition:background-color .12s, transform .14s " + EASE_OUT + "; }",
      ".zss-item:last-child { border-bottom:none; }",
      ".zss-item.pressed { background:#ECECF2; }",
      ".zss-r1 { display:flex; align-items:flex-start; justify-content:space-between; gap:10px; }",
      ".zss-title { flex:1; min-width:0; font-size:15px; font-weight:600; line-height:20px; color:#1C1C1E; word-break:break-word; }",
      ".zss-st { flex:none; font-size:13px; font-weight:600; line-height:20px; white-space:nowrap; }",
      ".zss-st.ret { color:#D93025; }",
      ".zss-st.save { color:#C26B00; }",
      ".zss-st.todo { color:#2D6AE3; }",
      ".zss-st.expired { color:#8E8E93; font-weight:500; }",
      ".zss-st.done { color:#1E8E3E; }",
      ".zss-st.sub { color:#636366; font-weight:500; }",
      ".zss-r2 { margin-top:5px; font-size:12.5px; line-height:17px; color:#636366; display:flex; align-items:center; gap:6px; min-width:0; }",
      ".zss-course { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }",
      ".zss-r3 { margin-top:6px; display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:12px; line-height:16px; color:#8E8E93; }",
      ".zss-dl.soon { color:#D93025; font-weight:500; }",
      ".zss-act { flex:none; display:inline-flex; align-items:center; gap:2px; color:#2D6AE3; font-size:12.5px; font-weight:500; padding:2px 0 2px 8px; }",
      ".zss-act.ret { color:#D93025; }",
      ".zss-act.pressed { opacity:0.65; transform:scale(0.95); }",
      ".zss-arr { color:#C7C7CC; font-size:14px; font-weight:600; }",
      ".zss-reason { margin-top:8px; padding:7px 10px; border-radius:7px; background:#F7F7FA; color:#3A3A3C; font-size:12.5px; line-height:17px; word-break:break-word; }",
      ".zss-reason b { color:#D93025; font-weight:600; margin-right:4px; }",
      /* 空状态与错误提示 */
      ".zss-empty { padding:88px 24px 40px; text-align:center; }",
      ".zss-empty .t { font-size:14px; font-weight:500; color:#8E8E93; }",
      ".zss-empty .s { font-size:12px; color:#AEAEB4; margin-top:5px; }",
      ".zss-empty button { margin-top:10px; color:#2D6AE3; font-size:13px; font-weight:500; padding:6px 10px; }",
      ".zss-err { margin-bottom:8px; padding:8px 12px; border-radius:9px; background:#FFF8E6; color:#8A5A00; font-size:12px; display:flex; align-items:center; justify-content:space-between; gap:8px; }",
      ".zss-err button { color:#2D6AE3; font-weight:600; font-size:12.5px; white-space:nowrap; }"
    ].join("\n");
  }

  function ensureShadowUi() {
    if (state.ui && state.host && document.body.contains(state.host)) return state.ui;
    var host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.style.cssText = "position:fixed;top:0;left:0;right:0;bottom:0;z-index:99999;display:none;";
      document.body.appendChild(host);
    }
    var shadow = host.shadowRoot || host.attachShadow({ mode: "open" });
    shadow.innerHTML =
      "<style>" + buildCss() + "</style>" +
      '<div id="' + ROOT_ID + '">' +
        '<div class="zss-bar">' +
          '<button class="zss-ib" id="zss-back" aria-label="返回">' + ICON_BACK + "</button>" +
          '<div class="zss-tabs" id="zss-tabs"></div>' +
          '<button class="zss-ib" id="zss-refresh" aria-label="刷新">' + ICON_REFRESH + "</button>" +
        "</div>" +
        '<div class="zss-stage">' +
          '<div class="zss-pull" id="zss-pull"><i class="zss-spin" id="zss-pull-spin"></i></div>' +
          '<div class="zss-scroll" id="zss-scroll">' +
            '<div class="zss-mover" id="zss-mover"></div>' +
          "</div>" +
        "</div>" +
      "</div>";

    var ui = {
      root: shadow.getElementById(ROOT_ID),
      backBtn: shadow.getElementById("zss-back"),
      tabs: shadow.getElementById("zss-tabs"),
      refreshBtn: shadow.getElementById("zss-refresh"),
      pull: shadow.getElementById("zss-pull"),
      pullSpin: shadow.getElementById("zss-pull-spin"),
      scroll: shadow.getElementById("zss-scroll"),
      mover: shadow.getElementById("zss-mover")
    };
    state.host = host;
    state.shadow = shadow;
    state.ui = ui;

    ui.backBtn.onclick = function () { requestClosePanel(); };
    ui.refreshBtn.onclick = function () {
      if (!state.loading) loadTermData(false);
    };
    bindUiInteractions(ui);
    return ui;
  }

  // ---- 状态文案与截止时间格式化 ----
  function formatStatusInfo(it) {
    var st = String(it.submitState || "NOT_SUBMITTED");
    if (st === "RETURN") return { text: "已打回", cls: "ret" };
    if (hasScore(it)) {
      var unit = it.scoreEvalType === "SCORE_EVAL" ? " 分" : "";
      return { text: it.score + unit, cls: "done" };
    }
    if (st === "SAVE") {
      return { text: it.activityState === "HAS_ENDED" ? "已存草稿·已截止" : "已保存未交", cls: "save" };
    }
    if (st === "SUBMITTED") return { text: "已提交", cls: "sub" };
    if (st === "OVERTIME") return { text: "超时提交", cls: "sub" };
    if (it.activityState === "HAS_ENDED") return { text: "未交·已截止", cls: "expired" };
    return { text: "未提交", cls: "todo" };
  }

  function formatDeadline(it) {
    var ended = it.activityState === "HAS_ENDED";
    var raw = String(it.endDate || "").trim();
    if (!raw) {
      return { text: ended ? "已结束" : "待教师手动结束", soon: false };
    }
    var shortDt = raw.replace(/^\d{4}-/, "").replace(/:00$/, "");
    if (ended) return { text: "已截止 · " + shortDt, soon: false };
    var endMs = parseEndMs(raw);
    if (!endMs) return { text: "截止 " + shortDt, soon: false };
    var diff = endMs - Date.now();
    if (diff <= 0) return { text: "截止 " + shortDt, soon: isPendingItem(it) };
    var hours = Math.floor(diff / 3600000);
    if (hours < 1) {
      var mins = Math.max(1, Math.floor(diff / 60000));
      return { text: "截止 " + shortDt + " · 剩 " + mins + " 分钟", soon: isPendingItem(it) };
    }
    if (hours < 24) {
      return { text: "截止 " + shortDt + " · 剩 " + hours + " 小时", soon: isPendingItem(it) };
    }
    var days = Math.floor(hours / 24);
    if (days <= 7) {
      return { text: "截止 " + shortDt + " · 剩 " + days + " 天", soon: false };
    }
    return { text: "截止 " + shortDt, soon: false };
  }

  function gestureHolding() {
    return !!state.gestureBusy && mono() - (state.gestureAt || 0) < 2500;
  }

  function renderPanel() {
    if (!state.open || !state.ui) return;
    if (gestureHolding()) {
      state.renderPending = true;
      clearTimeout(state.pendingRenderTimer);
      state.pendingRenderTimer = setTimeout(function () {
        if (state.renderPending) { state.renderPending = false; renderPanel(); }
      }, 2600);
      return;
    }
    state.gestureBusy = false;
    state.renderPending = false;

    var ui = state.ui;
    if (state.loading && !state.refreshing) ui.refreshBtn.classList.add("spin");
    else ui.refreshBtn.classList.remove("spin");

    var pendingList = [];
    var returnedList = [];
    for (var i = 0; i < state.items.length; i++) {
      var it = state.items[i];
      if (isPendingItem(it)) pendingList.push(it);
      if (it.submitState === "RETURN") returnedList.push(it);
    }

    var tabsDef = [
      { id: "pending", label: "未提交/打回", count: state.loadedOnce ? pendingList.length : null, danger: pendingList.length > 0 },
      { id: "returned", label: "已打回", count: state.loadedOnce ? returnedList.length : null, danger: returnedList.length > 0 },
      { id: "all", label: "全部", count: state.loadedOnce ? state.items.length : null, danger: false }
    ];
    var tabsHtml = "";
    for (var ti = 0; ti < tabsDef.length; ti++) {
      var td = tabsDef[ti];
      tabsHtml += '<button class="zss-tab' + (state.tab === td.id ? " on" : "") + '" data-tab="' + td.id + '">' +
        esc(td.label) +
        (td.count !== null ? '<span class="cnt' + (td.danger ? " danger" : "") + '">' + td.count + "</span>" : "") +
        "</button>";
    }
    ui.tabs.innerHTML = tabsHtml;

    var rawShow = state.tab === "returned" ? returnedList : (state.tab === "all" ? state.items : pendingList);
    var list = sortActivities(rawShow, state.tab === "all");

    var bodyHtml = "";
    if (state.error) {
      bodyHtml += '<div class="zss-err"><span>' + esc(state.error) + '</span><button id="zss-retry-top">重试</button></div>';
    }

    if (!state.loadedOnce && state.loading && list.length === 0) {
      bodyHtml += '<div class="zss-empty"><i class="zss-spin big go"></i><div class="s" style="margin-top:10px">正在汇总本学期各门课作业…</div></div>';
    } else if (list.length === 0) {
      var emptyTxt = state.tab === "returned"
        ? "没有被打回的作业"
        : (state.tab === "all" ? "这学期暂无需要提交的作业" : "没有未提交或被打回的作业");
      bodyHtml += '<div class="zss-empty"><div class="t">' + esc(emptyTxt) + "</div>";
      if (state.error) {
        bodyHtml += '<button id="zss-retry-empty">重新加载</button>';
      } else if (state.tab !== "all" && state.items.length > 0) {
        bodyHtml += '<div class="s">本学期共 ' + state.items.length + " 项应交作业，均已完成</div>";
      }
      bodyHtml += "</div>";
    } else {
      bodyHtml += '<div class="zss-list">';
      for (var k = 0; k < list.length; k++) {
        var item = list[k];
        var stInfo = formatStatusInfo(item);
        var dlInfo = formatDeadline(item);
        var tpLabel = ACTIVITY_TYPE_LABEL[item.tchTeachingActivityType] || "";
        var metaParts = [];
        if (item._courseName) metaParts.push(item._courseName);
        if (item._teacherName) metaParts.push(item._teacherName);
        if (tpLabel && item.tchTeachingActivityType !== "HOMEWORK") metaParts.push(tpLabel);

        bodyHtml += '<div class="zss-item" data-idx="' + k + '">';
        bodyHtml += '<div class="zss-r1"><div class="zss-title">' + esc(item.tchTeachingActivityName || "未命名作业") + '</div><span class="zss-st ' + stInfo.cls + '">' + esc(stInfo.text) + "</span></div>";
        if (metaParts.length) {
          bodyHtml += '<div class="zss-r2"><span class="zss-course">' + esc(metaParts.join(" · ")) + "</span></div>";
        }
        bodyHtml += '<div class="zss-r3"><span class="zss-dl' + (dlInfo.soon ? " soon" : "") + '">' + esc(dlInfo.text) + "</span>";
        if (item.submitState === "RETURN") {
          bodyHtml += '<button class="zss-act ret" data-corr="' + k + '">批改/重交 ›</button>';
        } else {
          bodyHtml += '<span class="zss-arr">›</span>';
        }
        bodyHtml += "</div>";
        if (item.submitState === "RETURN" && item._returnReason) {
          bodyHtml += '<div class="zss-reason"><b>打回原因</b>' + esc(item._returnReason) + "</div>";
        }
        bodyHtml += "</div>";
      }
      bodyHtml += "</div>";
    }

    ui.mover.innerHTML = bodyHtml;
    ui.currentRenderedList = list;
  }

  // ---- 下拉刷新与点击委托 ----
  function pullDamp(rawDy) {
    if (rawDy <= 0) return 0;
    return PULL_MAX * (1 - Math.exp(-rawDy / 140));
  }

  function renderPullDrag(h, ready) {
    var ui = state.ui;
    if (!ui) return;
    ui.pull.className = "zss-pull";
    ui.mover.className = "zss-mover";
    var prog = Math.min(1, h / PULL_TRIGGER);
    ui.mover.style.transform = "translate3d(0," + h.toFixed(1) + "px,0)";
    ui.pull.style.transform = "translate3d(0," + Math.min(0, h - PULL_HOLD).toFixed(1) + "px,0)";
    ui.pull.style.opacity = Math.min(1, prog * 1.15).toFixed(2);
    ui.pullSpin.className = "zss-spin";
    ui.pullSpin.style.borderTopColor = ready ? "#2D6AE3" : "#B8B8C0";
    ui.pullSpin.style.transform = "scale(" + (0.72 + 0.28 * prog).toFixed(2) + ") rotate(" + Math.round(h * 6.5) + "deg)";
  }

  function settlePullVisual(holdPx, spinning) {
    var ui = state.ui;
    if (!ui) return;
    ui.pull.className = "zss-pull anim";
    ui.mover.className = "zss-mover anim";
    ui.mover.style.transform = holdPx > 0 ? "translate3d(0," + holdPx + "px,0)" : "translate3d(0,0,0)";
    ui.pull.style.transform = holdPx > 0 ? "translate3d(0,0,0)" : "translate3d(0,-" + PULL_HOLD + "px,0)";
    ui.pull.style.opacity = holdPx > 0 ? "1" : "0";
    ui.pullSpin.style.borderTopColor = "";
    ui.pullSpin.style.transform = "";
    ui.pullSpin.className = spinning ? "zss-spin go" : "zss-spin";
  }

  function bindUiInteractions(ui) {
    var pressedEl = null;
    function clearPressed() {
      if (pressedEl) {
        pressedEl.classList.remove("pressed");
        pressedEl = null;
      }
    }

    ui.tabs.addEventListener("click", function (e) {
      var btn = e.target && e.target.closest ? e.target.closest("[data-tab]") : null;
      if (!btn) return;
      var nextTab = btn.getAttribute("data-tab");
      if (nextTab && nextTab !== state.tab) {
        state.tab = nextTab;
        ui.scroll.scrollTop = 0;
        syncDocTitle();
        renderPanel();
      }
    });

    ui.mover.addEventListener("click", function (e) {
      var retryBtn = e.target && e.target.closest ? e.target.closest("#zss-retry-top, #zss-retry-empty") : null;
      if (retryBtn) {
        loadTermData(false);
        return;
      }
      var corrBtn = e.target && e.target.closest ? e.target.closest("[data-corr]") : null;
      if (corrBtn && ui.currentRenderedList) {
        e.stopPropagation();
        var ci = parseInt(corrBtn.getAttribute("data-corr"), 10);
        if (ui.currentRenderedList[ci]) jumpToActivity(ui.currentRenderedList[ci], true);
        return;
      }
      var row = e.target && e.target.closest ? e.target.closest("[data-idx]") : null;
      if (row && ui.currentRenderedList) {
        var idx = parseInt(row.getAttribute("data-idx"), 10);
        if (ui.currentRenderedList[idx]) jumpToActivity(ui.currentRenderedList[idx], false);
      }
    });

    // 按压反馈 + 防断触下拉刷新
    var g = { active: false, mode: "", x: 0, y: 0, pull: 0, pullReady: false, canPull: false, inBar: false };
    var watched = null;

    function onMove(e) {
      if (e.__zssSeen) return;
      e.__zssSeen = true;
      if (!g.active || !e.touches || e.touches.length !== 1) return;
      state.gestureAt = mono();
      var t = e.touches[0];
      var dx = t.clientX - g.x;
      var dy = t.clientY - g.y;
      if (Math.abs(dx) > 8 || Math.abs(dy) > 8) clearPressed();

      if (!g.mode) {
        if (Math.abs(dx) < 7 && Math.abs(dy) < 7) {
          if (g.canPull && dy > 0 && dy >= Math.abs(dx) && e.cancelable) e.preventDefault();
          return;
        }
        if (g.canPull && dy > 0 && dy > Math.abs(dx) * 1.15) {
          g.mode = "pull";
        } else {
          g.mode = "v";
        }
      }

      if (g.mode === "pull") {
        if (e.cancelable) e.preventDefault();
        g.pull = pullDamp(Math.max(0, dy));
        var nowReady = g.pull >= PULL_TRIGGER;
        if (nowReady && !g.pullReady) haptic("tick");
        if (!nowReady && g.pull < PULL_TRIGGER - 4) g.pullReady = false;
        else if (nowReady) g.pullReady = true;
        renderPullDrag(g.pull, nowReady);
        return;
      }

      if (g.mode === "v" && e.cancelable) {
        if (g.inBar) { e.preventDefault(); return; }
        var atTop = ui.scroll.scrollTop <= 0;
        var atBot = ui.scroll.scrollTop + ui.scroll.clientHeight >= ui.scroll.scrollHeight - 1;
        if ((dy > 0 && atTop) || (dy < 0 && atBot)) e.preventDefault();
      }
    }

    function finishGesture(cancelled) {
      clearPressed();
      if (!g.active) return;
      var mode = g.mode;
      g.active = false;
      g.mode = "";
      state.gestureBusy = false;
      if (mode === "pull") {
        if (!cancelled && g.pull >= PULL_TRIGGER) {
          loadTermData(true);
        } else {
          settlePullVisual(state.refreshing ? PULL_HOLD : 0, state.refreshing);
        }
      }
      if (state.renderPending) {
        state.renderPending = false;
        renderPanel();
      }
    }

    function onEnd(e) {
      if (e.__zssSeen) return;
      e.__zssSeen = true;
      finishGesture(false);
    }

    function onCancel(e) {
      if (e.__zssSeen) return;
      e.__zssSeen = true;
      finishGesture(true);
    }

    function watchTarget(el) {
      if (watched === el) return;
      if (watched) {
        watched.removeEventListener("touchmove", onMove, { passive: false });
        watched.removeEventListener("touchend", onEnd, { passive: true });
        watched.removeEventListener("touchcancel", onCancel, { passive: true });
      }
      watched = el && el !== ui.root && el.addEventListener ? el : null;
      if (watched) {
        watched.addEventListener("touchmove", onMove, { passive: false });
        watched.addEventListener("touchend", onEnd, { passive: true });
        watched.addEventListener("touchcancel", onCancel, { passive: true });
      }
    }

    ui.root.addEventListener("touchstart", function (e) {
      clearPressed();
      if (!e.touches || e.touches.length !== 1) {
        if (g.active) finishGesture(true);
        return;
      }
      if (g.active) finishGesture(true);
      watchTarget(e.target);
      var hit = e.target && e.target.closest ? e.target.closest(".zss-ib, .zss-act, .zss-item") : null;
      if (hit) {
        pressedEl = hit;
        pressedEl.classList.add("pressed");
      }
      var t = e.touches[0];
      g.active = true;
      state.gestureBusy = true;
      state.gestureAt = mono();
      g.mode = "";
      g.x = t.clientX;
      g.y = t.clientY;
      g.pull = 0;
      g.pullReady = false;
      g.inBar = !!(e.target && e.target.closest && e.target.closest(".zss-bar"));
      g.canPull = !state.refreshing && !g.inBar && ui.scroll.scrollTop <= 0;
    }, { passive: true });

    ui.root.addEventListener("touchmove", onMove, { passive: false });
    ui.root.addEventListener("touchend", onEnd, { passive: true });
    ui.root.addEventListener("touchcancel", onCancel, { passive: true });
  }

  // ---- 路由巡检与状态同步 ----
  function syncRouteState() {
    if (isIndexRoute()) {
      decorateIndexCells();
      if (state.open) {
        ensureShadowUi();
        if (state.host.style.display !== "block") {
          state.host.style.display = "block";
          state.ui.root.classList.remove("leaving");
        }
        syncScrollLock(true);
        setTimeout(syncDocTitle, 60);
        if (state.needRefreshOnBack) {
          state.needRefreshOnBack = false;
          var vm = findIndexVm();
          if (vm && typeof vm.getTeachingEventStatistics === "function") {
            try { vm.getTeachingEventStatistics(); } catch (e) {}
          }
          loadTermData(false);
        }
      }
      return;
    }

    // 离开 #/index（比如点进了作业详情，或切到了别的底部栏）
    syncScrollLock(false);
    if (state.host) state.host.style.display = "none";
    if (isBottomTabOtherRoute()) {
      state.open = false;
      state.pushedHist = false;
      state.needRefreshOnBack = false;
    }
  }

  window.addEventListener("popstate", function () {
    if (isIndexRoute() && state.open && !(history.state && history.state.__zhgcSsOpen)) {
      closePanelInternal();
      return;
    }
    syncRouteState();
  });

  window.addEventListener("hashchange", syncRouteState);

  loadCacheStore();
  syncRouteState();
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", syncRouteState);
  }
  var obsTimer = null;
  function installObserver() {
    if (!document.body || typeof MutationObserver === "undefined") return;
    var obs = new MutationObserver(function (muts) {
      for (var i = 0; i < muts.length; i++) {
        var tg = muts[i].target;
        if (tg && (tg.id === HOST_ID || (tg.closest && tg.closest("#" + HOST_ID)))) continue;
        clearTimeout(obsTimer);
        obsTimer = setTimeout(syncRouteState, 40);
        break;
      }
    });
    obs.observe(document.body, { childList: true, subtree: true });
  }
  if (document.body) installObserver();
  else document.addEventListener("DOMContentLoaded", installObserver);
  setInterval(syncRouteState, 400);
})();
