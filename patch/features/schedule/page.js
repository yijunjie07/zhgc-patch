(function () {
  "use strict";

  var HOST_ID = "yhkj-kb-host";
  var ROOT_ID = "yhkj-kb-root";
  var FLOAT_ID = "yhkj-kb-float";
  var MODAL_ID = "yhkj-kb-modal";
  var STORAGE_KEY = "yhkj_kb_prefs_v4";
  var OLD_STORAGE_KEY = "yhkj_kb_prefs_v3";
  var CACHE_KEY = "yhkj_kb_cache_v1";
  var DAY_MS = 86400000;

  // 作息表：PERIOD_TIMES[第几节] = [上课, 下课]
  var PERIOD_TIMES = [
    null,
    ["08:30", "09:15"], ["09:20", "10:05"], ["10:25", "11:10"], ["11:15", "12:00"],
    ["12:10", "12:55"], ["13:00", "13:45"],
    ["14:00", "14:45"], ["14:50", "15:35"], ["15:45", "16:30"], ["16:35", "17:20"],
    ["17:30", "18:15"], ["18:30", "19:15"], ["19:20", "20:05"]
  ];
  var PERIOD_COUNT = PERIOD_TIMES.length - 1;
  // 这几节下面画分隔线，把上午(1-4) / 中午(5-6) / 下午(7-10) / 晚上(11-13) 轻轻分开
  var SECTION_ENDS = { 4: true, 6: true, 10: true };
  var ROW_PX = 58;
  var AXIS_PX = 32;
  var PULL_TRIGGER = 48; // 阻尼后下拉超过这么多（px）松手就刷新
  var PULL_MAX = 92;
  var PULL_HOLD = 42;
  var PAUSE_DECAY_MS = 85; // 手指停顿超过 85ms 后松手，瞬时速度归零，只看位移过半屏
  var EASE_OUT = "cubic-bezier(.22,1,.36,1)";
  var EASE_SHEET = "cubic-bezier(.32,.72,0,1)";
  var EASE_IN = "cubic-bezier(.32,0,.67,0)";
  var DAY_SHORT = ["", "一", "二", "三", "四", "五", "六", "日"];

  // 12 色实色块配白字：明度对比均衡，12 门课以内互不撞色，同名课程同色
  var PALETTE = [
    "#3B6FD4", "#26948B", "#D97724", "#7B5CC4",
    "#3D9456", "#CF5358", "#2885B8", "#B85285",
    "#8A6A3A", "#56748C", "#638C38", "#A8584C"
  ];

  var TYPE_MARKS = {
    "\u2605": "\u7406\u8BBA",
    "\u2606": "\u5B9E\u9A8C",
    "\u25C6": "\u4E0A\u673A",
    "\u25A0": "\u5B9E\u8DF5",
    "@": "\u7EBF\u4E0A",
    "&": "\u7EBF\u4E0B"
  };

  var DAY_NAMES = ["", "\u5468\u4E00", "\u5468\u4E8C", "\u5468\u4E09", "\u5468\u56DB", "\u5468\u4E94", "\u5468\u516D", "\u5468\u65E5"];
  var DAY_FULL = ["", "\u661F\u671F\u4E00", "\u661F\u671F\u4E8C", "\u661F\u671F\u4E09", "\u661F\u671F\u56DB", "\u661F\u671F\u4E94", "\u661F\u671F\u516D", "\u661F\u671F\u65E5"];

  // 周次来源的显示名
  var SRC_LABEL = { manual: "手动设置", app: "App 校历", cal: "课表日历", api: "课表接口", legacy: "旧版设置" };

  if (window.__YHKJ_KB_PATCH_INIT__) {
    if (typeof window.__YHKJ_KB_RESCAN__ === "function") {
      window.__YHKJ_KB_RESCAN__();
    }
    return;
  }
  window.__YHKJ_KB_PATCH_INIT__ = true;

  var state = {
    active: false,
    showOriginal: false,
    selectedWeek: 1,
    userPickedWeek: false,
    userPickedSem: false,
    homeSemKey: "",
    showNonCurrent: false,
    courses: [],
    xhrCourses: null,
    cachedCourses: null,
    cache: { terms: {}, lastSem: "" },
    xhrJsonMeta: "",
    rqazcSample: "",
    rqazcInfo: "",
    semesterText: "",
    // 第 1 周周一的日期（YYYY-MM-DD）
    anchors: { manual: {}, cal: {}, app: null, legacy: null },
    // 自动找学期（见 autoStep）
    auto: { done: false, queue: null, target: "", pageKey: "", probe: "", mode: "", since: 0, tries: 0, seen: false, waited: false, timer: null, relocs: 0, requeried: false, log: [] },
    kbPending: 0,
    semCount: {},
    maxPeriod: PERIOD_COUNT,
    maxWeek: 20,
    origViewport: null,
    observer: null,
    scanTimer: null,
    lastHash: "",
    lastDay: "",
    lastMinuteBucket: -1,
    lastDisplayCount: 0,
    appMsgLog: [],
    appDbgLog: [],
    xsxxSample: "",
    xqbzSample: "",
    lastRefresh: 0,
    refreshing: false,
    loading: false,
    loadingSince: 0,
    loadingTimer: null,
    sawXhr: false,
    startedAt: 0,
    colorMap: {},
    viewSemKey: "",
    pendingWeekReset: false,
    pingedApp: false,
    slotMap: {},
    shadow: null,
    ui: null,
    didAutoScroll: false,
    userScrolled: false,
    programmaticScroll: false,
    lockApplied: false,
    slideAnim: null,
    sheetStack: [],
    sheetClosing: null,
    gestureBusy: false,
    renderPending: false,
    kbSentTotal: 0,
    refreshAt: 0,
    refreshTimer: null
  };

  // ---- 原生桥接：触感 & 防外层容器抢滑动 ----
  function haptic(kind) {
    try {
      if (window.zhgcNative && window.zhgcNative.haptic) {
        window.zhgcNative.haptic(kind || "tick");
        return;
      }
    } catch (e) {}
    try {
      if (navigator.vibrate) navigator.vibrate(kind === "tick" ? 8 : 14);
    } catch (e2) {}
  }

  function syncScrollLock(on) {
    var want = !!on;
    if (state.lockApplied === want) return;
    state.lockApplied = want;
    try {
      if (window.zhgcNative && window.zhgcNative.lockScroll) window.zhgcNative.lockScroll(want);
    } catch (e) {}
  }

  // ---- 日期与时间工具 ----
  function pad2(n) {
    return n < 10 ? "0" + n : String(n);
  }

  function startOfDay(d) {
    return new Date(d.getFullYear(), d.getMonth(), d.getDate());
  }

  function addDays(d, n) {
    var x = startOfDay(d);
    x.setDate(x.getDate() + n);
    return x;
  }

  function mondayOf(d) {
    var wd = d.getDay();
    return addDays(d, wd === 0 ? -6 : 1 - wd);
  }

  function daysBetween(a, b) {
    return Math.round((startOfDay(b).getTime() - startOfDay(a).getTime()) / DAY_MS);
  }

  function ymd(d) {
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function parseYmd(s) {
    var m = String(s || "").match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
    return m ? new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)) : null;
  }

  function fmtMD(d) {
    return (d.getMonth() + 1) + "月" + d.getDate() + "日";
  }

  function fmtSlash(d) {
    return (d.getMonth() + 1) + "/" + d.getDate();
  }

  function getTodayWeekday() {
    var d = new Date().getDay();
    return d === 0 ? 7 : d;
  }

  function toMin(hhmm) {
    var p = String(hhmm).split(":");
    return parseInt(p[0], 10) * 60 + parseInt(p[1], 10);
  }

  function nowMinutes() {
    var d = new Date();
    return d.getHours() * 60 + d.getMinutes();
  }

  function courseStartMin(c) {
    var t = PERIOD_TIMES[c.start];
    return t ? toMin(t[0]) : 8 * 60;
  }

  function courseEndMin(c) {
    var t = PERIOD_TIMES[c.end] || PERIOD_TIMES[c.start];
    return t ? toMin(t[1]) : 21 * 60;
  }

  function startFromWeek(dateObj, week) {
    return ymd(addDays(mondayOf(dateObj), -7 * (week - 1)));
  }

  function weekOfDate(startYmd, dateObj) {
    var s = parseYmd(startYmd);
    if (!s) return null;
    return Math.floor(daysBetween(s, dateObj) / 7) + 1;
  }

  // 计算松手瞬时速度（px/ms）：若松手前手指已停顿超过 PAUSE_DECAY_MS，速度归零
  function releaseVelocity(samples, axisIdx) {
    if (!samples || samples.length < 2) return 0;
    var nowT = mono();
    var last = samples[samples.length - 1];
    if (nowT - last[0] > PAUSE_DECAY_MS) return 0;
    var base = samples[0];
    for (var i = samples.length - 2; i >= 0; i--) {
      var dt = last[0] - samples[i][0];
      base = samples[i];
      if (dt >= 24) break;
    }
    var spanT = last[0] - base[0];
    return spanT > 0 ? (last[axisIdx] - base[axisIdx]) / spanT : 0;
  }

  // ---- 本周与学期计算 ----
  function semKey() {
    return state.viewSemKey || selectSemKey();
  }

  function hasSemControls() {
    return !!(document.getElementById("xnm") && document.getElementById("xqm"));
  }

  function selectSemKey() {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (xnm && xqm && xnm.value && xqm.value) return String(xnm.value) + "|" + String(xqm.value);
    if (!xnm || !xqm) {
      if (state.directSemKey) return state.directSemKey;
      return termKey(currentTerm()) || "_";
    }
    return "_";
  }

  function isHomeTerm(k) {
    return !state.userPickedSem || k === state.homeSemKey;
  }

  function plausibleNow(startYmd) {
    var w = weekOfDate(startYmd, new Date());
    return w !== null && w >= -8 && w <= 30;
  }

  function termOfStart(startYmd) {
    var s = parseYmd(startYmd);
    if (!s) return null;
    return s.getMonth() >= 6 ? { y: s.getFullYear(), n: 1 } : { y: s.getFullYear() - 1, n: 2 };
  }

  function termOfDate(d) {
    var m = d.getMonth() + 1;
    var y = d.getFullYear();
    if (m >= 8) return { y: y, n: 1 };
    if (m === 1) return { y: y - 1, n: 1 };
    return { y: y - 1, n: 2 };
  }

  function prevTerm(t) {
    return t.n === 2 ? { y: t.y, n: 1 } : { y: t.y - 1, n: 2 };
  }

  function nextTerm(t) {
    return t.n === 1 ? { y: t.y, n: 2 } : { y: t.y + 1, n: 1 };
  }

  function currentTerm() {
    var app = state.anchors.app;
    if (app && app.start) {
      var w = weekOfDate(app.start, new Date());
      if (w !== null && w >= -6 && w <= 24) return termOfStart(app.start);
    }
    return termOfDate(new Date());
  }

  function termKey(t) {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (!t) return null;
    if (!xnm || !xqm) return String(t.y) + "|" + (t.n === 1 ? "3" : "12");
    var yv = null;
    var qv = null;
    for (var i = 0; i < xnm.options.length; i++) {
      var yo = xnm.options[i];
      var yov = String(yo.value || "").trim();
      if (yov && (yov === String(t.y) || String(yo.text || "").trim().indexOf(t.y + "-") === 0)) { yv = yov; break; }
    }
    for (var j = 0; j < xqm.options.length; j++) {
      var qo = xqm.options[j];
      var qt = String(qo.text || "").replace(/\s+/g, "");
      if (qo.value && (qt === String(t.n) || qt === "第" + t.n + "学期")) { qv = String(qo.value); break; }
    }
    var std = t.n === 1 ? "3" : "12";
    if (qv === null && hasOption(xqm, std)) qv = std;
    return yv && qv ? yv + "|" + qv : null;
  }

  function anchorFits(startYmd, k) {
    var tk = termKey(termOfStart(startYmd));
    if (tk) return tk === k;
    return isHomeTerm(k) && plausibleNow(startYmd);
  }

  function resolveAnchor() {
    var k = semKey();
    var a = state.anchors;
    if (a.manual[k]) return { start: a.manual[k], src: "manual" };
    if (a.app && a.app.start && anchorFits(a.app.start, k)) return { start: a.app.start, src: "app" };
    if (a.cal[k] && a.cal[k].start) return { start: a.cal[k].start, src: a.cal[k].src || "cal" };
    if (a.legacy && anchorFits(a.legacy, k)) return { start: a.legacy, src: "legacy" };
    return null;
  }

  function currentWeek() {
    var an = resolveAnchor();
    return an ? weekOfDate(an.start, new Date()) : null;
  }

  function weekMonday(w) {
    var an = resolveAnchor();
    var s = an ? parseYmd(an.start) : null;
    return s ? addDays(s, 7 * (w - 1)) : null;
  }

  function termPhase(cw) {
    if (cw === null || cw === undefined) return "unknown";
    if (cw < 1) return "before";
    if (cw > state.maxWeek) return "after";
    return "in";
  }

  function weekStatusText() {
    var an = resolveAnchor();
    var cw = currentWeek();
    var ph = termPhase(cw);
    if (ph === "unknown") return "还没设置本周";
    var s = ph === "in" ? "本周是第" + cw + "周" : (ph === "before" ? "还没开学" : "本学期已结束");
    return s + " · " + (SRC_LABEL[an.src] || an.src);
  }

  function countCoursesInWeek(w) {
    var n = 0;
    for (var i = 0; i < state.courses.length; i++) {
      if (isInWeek(state.courses[i], w)) n++;
    }
    return n;
  }

  function hasCoursesInWeek(w) {
    return countCoursesInWeek(w) > 0;
  }

  function firstCourseWeek(fromWeek) {
    for (var w = Math.max(1, fromWeek); w <= state.maxWeek; w++) {
      if (hasCoursesInWeek(w)) return w;
    }
    return null;
  }

  function lastCourseWeek() {
    for (var w = state.maxWeek; w >= 1; w--) {
      if (hasCoursesInWeek(w)) return w;
    }
    return null;
  }

  function autoWeek() {
    var cw = currentWeek();
    if (cw !== null && cw >= 1 && cw <= state.maxWeek) return cw;
    if (cw !== null && cw > state.maxWeek) return lastCourseWeek() || state.maxWeek;
    return firstCourseWeek(1) || 1;
  }

  function onAnchorChanged() {
    savePrefs();
    finishSlideNow();
    if (!state.userPickedWeek) state.selectedWeek = autoWeek();
    relocateIfNeeded();
    if (qShadow("#" + ROOT_ID)) render();
  }

  function setManualWeek(w) {
    state.anchors.manual[semKey()] = startFromWeek(new Date(), w);
    state.userPickedWeek = false;
    haptic("tick");
    onAnchorChanged();
  }

  function clearManualWeek() {
    delete state.anchors.manual[semKey()];
    state.userPickedWeek = false;
    haptic("tick");
    onAnchorChanged();
  }

  function goWeek(w, opts) {
    opts = opts || {};
    w = Math.max(1, Math.min(state.maxWeek, w));
    if (!opts.auto) state.userPickedWeek = true;
    finishSlideNow();
    var oldW = state.selectedWeek;
    if (w === oldW) {
      render();
      return;
    }
    if (opts.haptic !== false) haptic("tick");
    if (opts.animate === false || !state.ui || state.showOriginal) {
      state.selectedWeek = w;
      render();
      return;
    }
    animateToWeek(oldW, w, opts.fromDragDx || 0, opts.duration || 230);
  }

  function goCurrentWeek() {
    state.userPickedWeek = false;
    var target = autoWeek();
    if (target === state.selectedWeek) {
      scrollToNowIfHelpful(true);
      render();
      return;
    }
    goWeek(target, { auto: true, haptic: true });
  }

  // ---- 设置存储 & 本地课程秒开缓存 ----
  function loadPrefs() {
    var p = null;
    try { p = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (e) {}
    if (p && typeof p === "object") {
      if (p.manual && typeof p.manual === "object") state.anchors.manual = p.manual;
      if (p.cal && typeof p.cal === "object") state.anchors.cal = p.cal;
      if (p.app && p.app.start) state.anchors.app = p.app;
      if (p.legacy) state.anchors.legacy = String(p.legacy);
      if (typeof p.showNonCurrent === "boolean") state.showNonCurrent = p.showNonCurrent;
      if (p.lastRefresh) state.lastRefresh = Number(p.lastRefresh) || 0;
      return;
    }
    try {
      var old = JSON.parse(localStorage.getItem(OLD_STORAGE_KEY) || "null");
      if (old && typeof old === "object") {
        if (old.anchorMondayMs && old.anchorWeek) state.anchors.legacy = startFromWeek(new Date(old.anchorMondayMs), old.anchorWeek);
        if (typeof old.showNonCurrent === "boolean") state.showNonCurrent = old.showNonCurrent;
        savePrefs();
      }
    } catch (e) {}
  }

  function savePrefs() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        manual: state.anchors.manual,
        cal: state.anchors.cal,
        app: state.anchors.app,
        legacy: state.anchors.legacy,
        showNonCurrent: state.showNonCurrent,
        lastRefresh: state.lastRefresh
      }));
    } catch (e) {}
  }

  function packCourse(c) {
    return {
      n: c.name,
      rn: c.rawName,
      tp: c.types,
      d: c.day,
      s: c.start,
      e: c.end,
      w: c.weeksRaw,
      rm: c.room,
      tc: c.teacher,
      ex: c.extra
    };
  }

  function unpackCourse(o) {
    var weeksRaw = String(o.w || "");
    return {
      name: String(o.n || ""),
      rawName: String(o.rn || o.n || ""),
      types: Array.isArray(o.tp) ? o.tp : [],
      day: Number(o.d) || 1,
      start: Number(o.s) || 1,
      end: Number(o.e) || Number(o.s) || 1,
      weeksRaw: weeksRaw,
      weeksSet: parseWeeks(weeksRaw),
      room: String(o.rm || ""),
      teacher: String(o.tc || ""),
      extra: Array.isArray(o.ex) ? o.ex : []
    };
  }

  function loadCourseCache() {
    try {
      var raw = JSON.parse(localStorage.getItem(CACHE_KEY) || "null");
      if (raw && typeof raw === "object" && raw.terms && typeof raw.terms === "object") {
        state.cache = { terms: raw.terms, lastSem: String(raw.lastSem || "") };
      }
    } catch (e) {}
  }

  function saveCourseCache(k, courses, semText) {
    if (!k || k === "_") return;
    try {
      var terms = state.cache.terms || {};
      terms[k] = {
        at: Date.now(),
        semText: String(semText || ""),
        list: courses.map(packCourse)
      };
      // 最多保留最近访问的 4 个学期，控制体积在十余 KB 以内
      var keys = Object.keys(terms);
      if (keys.length > 4) {
        keys.sort(function (a, b) { return (terms[b].at || 0) - (terms[a].at || 0); });
        for (var i = 4; i < keys.length; i++) delete terms[keys[i]];
      }
      state.cache = { terms: terms, lastSem: courses.length > 0 ? k : state.cache.lastSem };
      localStorage.setItem(CACHE_KEY, JSON.stringify(state.cache));
    } catch (e) {}
  }

  function readCachedCourses(k) {
    var entry = k && state.cache.terms && state.cache.terms[k];
    if (!entry || !Array.isArray(entry.list) || !entry.list.length) return null;
    return { key: k, semText: entry.semText || "", courses: entry.list.map(unpackCourse) };
  }

  // 打开页面时立即从本地缓存恢复本学期课程（0ms 秒出课表，后台静默向教务核对更新）
  function hydrateFromCache() {
    if (state.xhrCourses !== null || state.cachedCourses !== null) return;
    var cur = currentTerm();
    var curK = termKey(cur);
    var prevK = termKey(prevTerm(cur));
    var tryKeys = [];
    if (curK) tryKeys.push(curK);
    if (prevK) tryKeys.push(prevK);
    if (state.cache.lastSem && tryKeys.indexOf(state.cache.lastSem) === -1) tryKeys.push(state.cache.lastSem);
    for (var i = 0; i < tryKeys.length; i++) {
      var hit = readCachedCourses(tryKeys[i]);
      if (hit) {
        state.cachedCourses = hit.courses;
        state.viewSemKey = hit.key;
        if (hit.semText && !state.semesterText) state.semesterText = hit.semText;
        return;
      }
    }
  }

  function installNativeMsgHook() {
    if (window.__YHKJ_NATIVE_MSG_HOOKED__) return;
    window.__YHKJ_NATIVE_MSG_HOOKED__ = true;
    var prev = window.receiveMsgFromNative;
    window.receiveMsgFromNative = function (msg) {
      try {
        var s = String(msg || "");
        if (s.indexOf("__YHKJ_DBG__:") === 0) {
          var dm = s.slice(13);
          if (state.appDbgLog.indexOf(dm) === -1) {
            state.appDbgLog.push(dm);
            if (state.appDbgLog.length > 6) state.appDbgLog.shift();
            if (qShadow("#" + ROOT_ID) && termPhase(currentWeek()) === "unknown") render();
          }
          return;
        }
        if (s.indexOf("__YHKJ_OFFICIAL_WK__:") === 0) {
          var nowD = new Date();
          state.appMsgLog.push(pad2(nowD.getHours()) + ":" + pad2(nowD.getMinutes()) + ":" + pad2(nowD.getSeconds()) + " " + s.slice(21));
          if (state.appMsgLog.length > 4) state.appMsgLog.shift();
          var parts = s.split(":");
          var wk = parseInt(parts[1], 10);
          var ts = parseInt(parts[2], 10);
          if (wk >= 1 && wk <= 30) {
            var at = ts > 0 ? new Date(ts) : new Date();
            state.anchors.app = { start: startFromWeek(at, wk), week: wk, at: ymd(at) };
            onAnchorChanged();
          }
          return;
        }
      } catch (e) {}
      if (typeof prev === "function") return prev.apply(this, arguments);
    };
  }

  function requestWeekFromApp(force) {
    if (state.pingedApp && !force) return;
    var app = state.anchors.app;
    if (!force && app && app.at === ymd(new Date())) return;
    state.pingedApp = true;
    try {
      var t = String(document.title || "");
      if (t.indexOf("课表") === -1) return;
      document.title = t.charAt(t.length - 1) === "\u200B" ? t.slice(0, -1) : t + "\u200B";
    } catch (e) {}
    setTimeout(function () {
      if (!state.appDbgLog.length && qShadow("#" + ROOT_ID) && termPhase(currentWeek()) === "unknown") render();
    }, 10000);
  }

  // ---- 刷新与加载状态 ----
  function markRefreshed() {
    state.lastRefresh = Date.now();
    savePrefs();
  }

  function refreshText() {
    if (!state.lastRefresh) return "";
    var d = new Date(state.lastRefresh);
    var hm = pad2(d.getHours()) + ":" + pad2(d.getMinutes());
    return (ymd(d) === ymd(new Date()) ? hm : pad2(d.getMonth() + 1) + "-" + pad2(d.getDate())) + " 更新";
  }

  function startLoading() {
    state.loading = true;
    state.loadingSince = Date.now();
    clearTimeout(state.loadingTimer);
    state.loadingTimer = setTimeout(function () { finishLoading(); }, 12000);
    if (qShadow("#" + ROOT_ID)) render();
  }

  function finishLoading(skipRender) {
    if (!state.loading && !state.refreshing) return;
    state.loading = false;
    clearTimeout(state.loadingTimer);
    clearTimeout(state.refreshTimer);
    var wasRefreshing = state.refreshing;
    state.refreshing = false;
    if (wasRefreshing) settlePullVisual(0, false);
    if (!skipRender && qShadow("#" + ROOT_ID)) render();
  }

  function doRefresh() {
    if (state.refreshing) return;
    state.refreshing = true;
    state.userPickedWeek = false;
    var target = autoWeek();
    if (target !== state.selectedWeek) {
      finishSlideNow();
      state.selectedWeek = target;
    }
    settlePullVisual(PULL_HOLD, true);
    state.refreshAt = mono();
    var sentBefore = state.kbSentTotal;
    requestWeekFromApp(true);
    clickOriginalQuery();
    // 兜底：点了查询却没发出请求（按钮被禁用/页面没反应）1.8 秒就收；最多转 8 秒
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(function () {
      if (!state.refreshing) return;
      if (state.kbSentTotal === sentBefore && !state.auto.probe) { finishLoading(); return; }
      state.refreshTimer = setTimeout(function () { if (state.refreshing) finishLoading(); }, 6200);
    }, 1800);
  }

  // 请求失败（断网、教务挂了、返回的不是课表）：手动刷新的转圈稍等一下就收，原有课程保留
  function onKbFail(k) {
    autoLog("请求失败 " + k);
    if (!state.refreshing || state.auto.probe) return;
    var wait = Math.max(0, 450 - (mono() - state.refreshAt));
    setTimeout(function () {
      if (state.refreshing && state.kbPending <= 0 && !state.auto.probe) finishLoading();
    }, wait);
  }

  function hasOption(sel, v) {
    for (var i = 0; i < sel.options.length; i++) {
      if (String(sel.options[i].value) === String(v)) return true;
    }
    return false;
  }

  function hashString(str) {
    var h = 0;
    for (var i = 0; i < str.length; i++) {
      h = ((h << 5) - h + str.charCodeAt(i)) | 0;
    }
    return Math.abs(h);
  }

  function getPaletteIndex(name) {
    return hashString(name || "course") % PALETTE.length;
  }

  function escapeHtml(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function parseWeeks(raw) {
    var set = {};
    var text = String(raw || "")
      .replace(/[（(]\s*\d+(?:\s*[-~—–至]\s*\d+)?\s*\u8282\s*[）)]/g, "")
      .replace(/\s+/g, "");
    if (!text) return set;
    var parts = text.split(/[,，、;；]/);
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i];
      if (!p) continue;
      var odd = p.indexOf("\u5355") !== -1;
      var even = p.indexOf("\u53CC") !== -1;
      var mRange = p.match(/(\d+)\s*[-~—–至]\s*(\d+)/);
      if (mRange) {
        var a = parseInt(mRange[1], 10);
        var b = parseInt(mRange[2], 10);
        if (a > b) { var tmp = a; a = b; b = tmp; }
        for (var w = a; w <= b && w <= 30; w++) {
          if (odd && w % 2 === 0) continue;
          if (even && w % 2 !== 0) continue;
          set[w] = true;
        }
      } else {
        var mSingle = p.match(/(\d+)/);
        if (mSingle) {
          var sw = parseInt(mSingle[1], 10);
          if (sw >= 1 && sw <= 30) set[sw] = true;
        }
      }
    }
    return set;
  }

  function getMaxWeekFromSet(set) {
    var mx = 0;
    for (var k in set) {
      if (Object.prototype.hasOwnProperty.call(set, k)) {
        var n = parseInt(k, 10);
        if (n > mx) mx = n;
      }
    }
    return mx;
  }

  function isInWeek(course, weekNum) {
    if (!weekNum || weekNum <= 0) return true;
    var keys = Object.keys(course.weeksSet || {});
    if (keys.length === 0) return true;
    return !!course.weeksSet[weekNum];
  }

  function splitTypeMarks(rawName) {
    var name = String(rawName || "").trim();
    var types = [];
    for (var sym in TYPE_MARKS) {
      if (Object.prototype.hasOwnProperty.call(TYPE_MARKS, sym)) {
        if (name.indexOf(sym) !== -1) {
          types.push(TYPE_MARKS[sym]);
          name = name.split(sym).join("");
        }
      }
    }
    name = name.replace(/\s+/g, " ").trim();
    return { cleanName: name || rawName, types: types };
  }

  // ---- 页面检测 ----
  function findScheduleTable(doc) {
    if (!doc) return null;
    var t = doc.getElementById("kbgrid_table_0") || doc.querySelector("table[id^='kbgrid_table']");
    if (t) return t;
    var tables = doc.querySelectorAll("table");
    for (var i = 0; i < tables.length; i++) {
      var txt = (tables[i].innerText || "").slice(0, 400);
      if (txt.indexOf("\u661F\u671F\u4E00") !== -1 && txt.indexOf("\u661F\u671F\u4E8C") !== -1 && (txt.indexOf("\u8282\u6B21") !== -1 || txt.indexOf("\u65F6\u95F4\u6BB5") !== -1)) {
        return tables[i];
      }
    }
    return null;
  }

  function isSchedulePage() {
    var href = String(location.href || "");
    var title = String(document.title || "");
    if (/xskbcx|kbcx|kbgrid/i.test(href)) return true;
    if (title.indexOf("\u8BFE\u8868") !== -1) return true;
    if (findScheduleTable(document)) return true;
    var bodyTxt = (document.body && document.body.innerText || "").slice(0, 800);
    if (bodyTxt.indexOf("\u5B66\u751F\u8BFE\u8868\u67E5\u8BE2") !== -1 || bodyTxt.indexOf("\u7684\u8BFE\u8868") !== -1) return true;
    return false;
  }

  // ---- 数据提取：XHR 钩子 ----
  function parseZfJsonKbList(kbList) {
    if (!Array.isArray(kbList)) return [];
    var out = [];
    for (var i = 0; i < kbList.length; i++) {
      var it = kbList[i];
      if (!it) continue;
      var day = parseInt(it.xqj, 10);
      if (!day || day < 1 || day > 7) continue;
      var jcs = String(it.jcs || it.jcor || "");
      var m = jcs.match(/(\d+)(?:\s*[-~]\s*(\d+))?/);
      var start = m ? parseInt(m[1], 10) : 1;
      var end = m && m[2] ? parseInt(m[2], 10) : start;
      var nameInfo = splitTypeMarks(it.kcmc || "\u672A\u547D\u540D\u8BFE\u7A0B");
      var weeksRaw = String(it.zcd || "").trim();
      var extra = [];
      if (it.jxbmc) extra.push("\u6559\u5B66\u73ED: " + it.jxbmc);
      if (it.kcxz) extra.push("\u6027\u8D28: " + it.kcxz);
      if (it.xf) extra.push("\u5B66\u5206: " + it.xf);
      if (it.khfsmc) extra.push("\u8003\u6838: " + it.khfsmc);
      if (it.xqmc) extra.push("\u6821\u533A: " + it.xqmc);
      out.push({
        name: nameInfo.cleanName,
        rawName: it.kcmc || "",
        types: nameInfo.types,
        day: day,
        start: start,
        end: end,
        weeksRaw: weeksRaw,
        weeksSet: parseWeeks(weeksRaw),
        room: String(it.cdmc || "").trim(),
        teacher: String(it.xm || "").trim(),
        extra: extra
      });
    }
    return out;
  }

  function startFromRqazcList(list) {
    if (!Array.isArray(list) || list.length === 0) return null;
    try { state.rqazcSample = JSON.stringify(list[0]).slice(0, 180); } catch (e) {}
    var votes = {};
    var best = null;
    for (var i = 0; i < list.length; i++) {
      var it = list[i];
      if (!it || typeof it !== "object") continue;
      var date = null;
      var wk = null;
      for (var k in it) {
        if (!Object.prototype.hasOwnProperty.call(it, k)) continue;
        var v = String(it[k] == null ? "" : it[k]).trim();
        if (!v) continue;
        var dm = v.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
        if (dm && !date) date = new Date(parseInt(dm[1], 10), parseInt(dm[2], 10) - 1, parseInt(dm[3], 10));
        if (wk === null && /zc/i.test(k)) {
          var wm = v.match(/^\D*(\d{1,2})\D*$/);
          if (wm) {
            var n = parseInt(wm[1], 10);
            if (n >= 1 && n <= 30) wk = n;
          }
        }
      }
      if (date && wk) {
        var s = startFromWeek(date, wk);
        votes[s] = (votes[s] || 0) + 1;
        if (!best || votes[s] > votes[best]) best = s;
      }
    }
    state.rqazcInfo = best ? best + "（" + votes[best] + "/" + list.length + " 条）" : "没认出日期和周次";
    return best;
  }

  function installXhrHook() {
    if (window.__YHKJ_XHR_HOOKED__) return;
    window.__YHKJ_XHR_HOOKED__ = true;
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      this.__yhkjUrl = String(url || "");
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function (body) {
      var xhr = this;
      if (xhr.__yhkjUrl && /kb|xskbcx|xsgrkb/i.test(xhr.__yhkjUrl)) {
        var key = reqSemKey(xhr.__yhkjUrl, body);
        var gotKb = false;
        xhr.addEventListener("load", function () {
          try {
            if (xhr.status >= 200 && xhr.status < 300 && xhr.responseText) {
              var json = JSON.parse(xhr.responseText);
              if (json && Array.isArray(json.kbList)) { gotKb = true; handleKbJson(json, key); }
            }
          } catch (e) {}
        });
        xhr.addEventListener("loadend", function () {
          state.kbPending--;
          if (!gotKb) onKbFail(key);
        });
        onKbSend(key);
        try {
          return origSend.apply(this, arguments);
        } catch (err) {
          state.kbPending--;
          throw err;
        }
      }
      return origSend.apply(this, arguments);
    };
  }

  function reqSemKey(url, body) {
    var s = String(url || "").split("?")[1] || "";
    try {
      if (typeof body === "string") s += "&" + body;
      else if (body && typeof URLSearchParams !== "undefined" && body instanceof URLSearchParams) s += "&" + body.toString();
      else if (body && typeof FormData !== "undefined" && body instanceof FormData) s += "&xnm=" + (body.get("xnm") || "") + "&xqm=" + (body.get("xqm") || "");
    } catch (e) {}
    var y = s.match(/(?:^|&)xnm=([^&]+)/);
    var q = s.match(/(?:^|&)xqm=([^&]+)/);
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (y && q && xnm && xqm) {
      try {
        var yv = decodeURIComponent(y[1]);
        var qv = decodeURIComponent(q[1]);
        if (hasOption(xnm, yv) && hasOption(xqm, qv)) return yv + "|" + qv;
      } catch (e) {}
    }
    return selectSemKey();
  }

  function handleKbJson(json, reqKey) {
    var courses = dedupeCourses(parseZfJsonKbList(json.kbList));
    var k = reqKey || selectSemKey();
    var semTxt = (json.xsxx && json.xsxx.XNMC) ? (json.xsxx.XNMC + " 第" + (json.xsxx.XQMMC || "") + "学期") : formatSemKeyLabel(k);
    saveCourseCache(k, courses, semTxt);
    state.sawXhr = true;
    if (k !== selectSemKey()) {
      autoLog("返回 " + k + " " + courses.length + " 门（不是当前学期，不显示）");
      onSemResult(k, courses.length);
      return;
    }
    autoLog("返回 " + k + " " + courses.length + " 门");
    state.xhrCourses = courses;
    state.cachedCourses = null;
    markRefreshed();
    try {
      var ks = Object.keys(json);
      var metaKs = [];
      for (var ki = 0; ki < ks.length; ki++) {
        if (ks[ki] !== "kbList" && ks[ki] !== "sjkList") metaKs.push(ks[ki]);
      }
      state.xhrJsonMeta = metaKs.join(",");
    } catch (e) {}
    try { state.xsxxSample = JSON.stringify(json.xsxx || null).slice(0, 400); } catch (e) {}
    try { state.xqbzSample = JSON.stringify(json.xqbzxxszList || null).slice(0, 300); } catch (e) {}
    state.semesterText = semTxt || "";
    var calStart = startFromRqazcList(json.rqazcList);
    if (calStart) {
      state.anchors.cal[k] = { start: calStart, src: "cal" };
      savePrefs();
    } else {
      var jwWk = parseInt(json.djz || json.dqzc || json.zc || (json.xsxx && (json.xsxx.DJZ || json.xsxx.DQZC)) || "", 10);
      var prev = state.anchors.cal[k];
      if (jwWk >= 1 && jwWk <= 25 && !(prev && prev.src === "cal")) {
        state.anchors.cal[k] = { start: startFromWeek(new Date(), jwWk), src: "api" };
        savePrefs();
      }
    }
    setTimeout(function () {
      onSemResult(k, courses.length);
      if (state.auto.probe && state.auto.mode !== "wait" && state.auto.probe !== k) return;
      finishLoading(true);
      state.viewSemKey = selectSemKey();
      if (state.pendingWeekReset) {
        state.pendingWeekReset = false;
        state.userPickedWeek = false;
      }
      state.lastHash = "";
      refreshFromPage();
    }, 80);
  }

  // ---- 数据提取：页面表格兜底解析 ----
  function parseCourseBlock(el, fallbackDay, fallbackPeriod) {
    var rawText = (el.innerText || el.textContent || "").trim();
    if (!rawText) return null;
    var rawLines = rawText.split(/\r?\n/);
    var lines = [];
    for (var li = 0; li < rawLines.length; li++) {
      var trimmed = rawLines[li].trim();
      if (trimmed) lines.push(trimmed);
    }
    if (lines.length === 0) return null;

    var titleEl = el.querySelector(".title, span.title, b, strong");
    var rawName = "";
    if (titleEl) {
      var tt = (titleEl.innerText || titleEl.textContent || "").trim();
      if (tt && tt.indexOf("\n") === -1 && tt.length <= 45) rawName = tt;
    }
    if (!rawName) rawName = lines[0];

    var start = fallbackPeriod || 1;
    var end = start;
    var weeksRaw = "";
    var room = "";
    var teacher = "";
    var extra = [];
    var periodLineIdx = -1;

    var pNodes = el.querySelectorAll("p");
    if (pNodes.length > 0) {
      for (var i = 0; i < pNodes.length; i++) {
        var p = pNodes[i];
        var pTxt = (p.innerText || p.textContent || "").replace(/\s+/g, " ").trim();
        if (!pTxt) continue;
        var spanIcon = p.querySelector("span[title], i[title], span[class*='glyphicon'], i[class*='glyphicon']");
        var iconTitle = spanIcon ? (spanIcon.getAttribute("title") || "") : "";
        var iconCls = spanIcon ? (spanIcon.className || "") : "";
        var mPeriod = pTxt.match(/[（(]\s*(\d+)(?:\s*[-~—–]\s*(\d+))?\s*\u8282\s*[）)]\s*([\s\S]*)/);
        if (mPeriod || iconTitle.indexOf("\u8282") !== -1 || iconTitle.indexOf("\u5468") !== -1 || iconCls.indexOf("time") !== -1) {
          if (mPeriod) {
            start = parseInt(mPeriod[1], 10);
            end = mPeriod[2] ? parseInt(mPeriod[2], 10) : start;
            weeksRaw = (mPeriod[3] || "").trim();
          } else {
            weeksRaw = pTxt;
          }
          continue;
        }
        if (iconTitle.indexOf("\u5730\u70B9") !== -1 || iconTitle.indexOf("\u6559\u5BA4") !== -1 || iconCls.indexOf("map-marker") !== -1) {
          room = pTxt;
          continue;
        }
        if (iconTitle.indexOf("\u6559\u5E08") !== -1 || iconTitle.indexOf("\u8001\u5E08") !== -1 || iconCls.indexOf("user") !== -1) {
          teacher = pTxt;
          continue;
        }
        if (pTxt !== rawName) extra.push(pTxt);
      }
    }

    var joinedFlat = rawText.replace(/\r?\n/g, " ");
    for (var j = 0; j < lines.length; j++) {
      var ln = lines[j];
      var mp = ln.match(/[（(]\s*(\d+)(?:\s*[-~—–]\s*(\d+))?\s*\u8282\s*[）)]\s*(.*)/);
      if (mp) {
        if (!weeksRaw) {
          start = parseInt(mp[1], 10);
          end = mp[2] ? parseInt(mp[2], 10) : start;
          weeksRaw = (mp[3] || "").trim();
        }
        periodLineIdx = j;
        break;
      }
    }
    if (!weeksRaw) {
      var mpFlat = joinedFlat.match(/[（(]\s*(\d+)(?:\s*[-~—–]\s*(\d+))?\s*\u8282\s*[）)]\s*([^\s]+(?:\u5468(?:\([单双]\)|\（[单双]\）)?(?:[,，][^\s]+)*)?)/);
      if (mpFlat) {
        start = parseInt(mpFlat[1], 10);
        end = mpFlat[2] ? parseInt(mpFlat[2], 10) : start;
        weeksRaw = (mpFlat[3] || "").trim();
      }
    }
    if (!room && periodLineIdx >= 0 && lines[periodLineIdx + 1]) room = lines[periodLineIdx + 1];
    if (!teacher && periodLineIdx >= 0 && lines[periodLineIdx + 2]) teacher = lines[periodLineIdx + 2];
    if (extra.length === 0 && periodLineIdx >= 0) {
      for (var k = periodLineIdx + 3; k < lines.length; k++) extra.push(lines[k]);
    }
    var cleanExtra = [];
    for (var ei = 0; ei < extra.length; ei++) {
      var ex = extra[ei];
      if (ex && ex !== room && ex !== teacher && ex !== rawName) cleanExtra.push(ex);
    }

    var nameInfo = splitTypeMarks(rawName);
    return {
      name: nameInfo.cleanName,
      rawName: rawName,
      types: nameInfo.types,
      day: fallbackDay,
      start: start,
      end: end >= start ? end : start,
      weeksRaw: weeksRaw,
      weeksSet: parseWeeks(weeksRaw),
      room: room,
      teacher: teacher,
      extra: cleanExtra
    };
  }

  function parseTableDom(table) {
    var courses = [];
    if (!table) return courses;

    var colToDay = {};
    var rows = table.querySelectorAll("tr");
    var headerRowIdx = 0;
    for (var hr = 0; hr < Math.min(rows.length, 6); hr++) {
      var hdrCells = rows[hr].querySelectorAll("th, td");
      var foundMap = {};
      var foundCount = 0;
      var colIdx = 0;
      for (var h = 0; h < hdrCells.length; h++) {
        var cTxt = (hdrCells[h].innerText || "").replace(/\s+/g, "");
        var cSpan = parseInt(hdrCells[h].getAttribute("colspan") || "1", 10) || 1;
        for (var d = 1; d <= 7; d++) {
          if (cTxt.indexOf(DAY_FULL[d]) !== -1 || cTxt.indexOf(DAY_NAMES[d]) !== -1) {
            foundMap[colIdx] = d;
            foundCount++;
            break;
          }
        }
        colIdx += cSpan;
      }
      if (foundCount >= 5) {
        colToDay = foundMap;
        headerRowIdx = hr;
        break;
      }
    }

    var occupied = [];
    for (var r = headerRowIdx + 1; r < rows.length; r++) {
      if (!occupied[r]) occupied[r] = {};
      var cells = rows[r].querySelectorAll("td, th");
      var cPtr = 0;
      var rowPeriod = null;

      for (var c = 0; c < cells.length; c++) {
        while (occupied[r][cPtr]) cPtr++;
        var cell = cells[c];
        var rs = parseInt(cell.getAttribute("rowspan") || "1", 10) || 1;
        var cs = parseInt(cell.getAttribute("colspan") || "1", 10) || 1;
        for (var rr = r; rr < r + rs; rr++) {
          if (!occupied[rr]) occupied[rr] = {};
          for (var cc = cPtr; cc < cPtr + cs; cc++) occupied[rr][cc] = true;
        }

        var cellId = cell.getAttribute("id") || "";
        var idMatch = cellId.match(/^([1-7])-(\d+)$/);
        var day = colToDay[cPtr] || (idMatch ? parseInt(idMatch[1], 10) : 0);
        var period = rowPeriod || (idMatch ? parseInt(idMatch[2], 10) : null);

        if (!day) {
          var plain = (cell.innerText || "").trim();
          if (/^\d{1,2}$/.test(plain)) rowPeriod = parseInt(plain, 10);
          cPtr += cs;
          continue;
        }

        var blocks = cell.querySelectorAll(".timetable_con");
        if (blocks.length > 0) {
          for (var b = 0; b < blocks.length; b++) {
            var parsed = parseCourseBlock(blocks[b], day, period || r);
            if (parsed) courses.push(parsed);
          }
        } else {
          var divs = cell.children;
          var foundChild = false;
          for (var dv = 0; dv < divs.length; dv++) {
            if ((divs[dv].innerText || "").trim().length > 2) {
              var p2 = parseCourseBlock(divs[dv], day, period || r);
              if (p2) { courses.push(p2); foundChild = true; }
            }
          }
          if (!foundChild && (cell.innerText || "").trim().length > 2) {
            var p3 = parseCourseBlock(cell, day, period || r);
            if (p3) courses.push(p3);
          }
        }
        cPtr += cs;
      }
    }
    return courses;
  }

  function dedupeCourses(list) {
    var seen = {};
    var res = [];
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      var key = [c.day, c.start, c.end, c.name, c.weeksRaw, c.room].join("|");
      if (!seen[key]) {
        seen[key] = true;
        res.push(c);
      }
    }
    return res;
  }

  function optionText(sel, v) {
    for (var i = 0; i < sel.options.length; i++) {
      if (String(sel.options[i].value) === v) return String(sel.options[i].text || "").trim();
    }
    return "";
  }

  function formatSemKeyLabel(k) {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (xnm && xqm && k && k !== "_") {
      var p = k.split("|");
      var yText = optionText(xnm, p[0]);
      var qText = optionText(xqm, p[1]);
      if (yText) {
        var qLabel = /^第/.test(qText) ? qText : ("第" + qText + "学期");
        return yText + " " + qLabel;
      }
    }
    return "";
  }

  function readSemesterInfo() {
    var lbl = formatSemKeyLabel(semKey());
    if (lbl) return lbl;
    if (state.semesterText) return state.semesterText;
    var m = (document.body && document.body.innerText || "").match(/20\d{2}-20\d{2}\u5B66\u5E74\u7B2C\d+\u5B66\u671F/);
    if (m) return m[0];
    return "\u6211\u7684\u8BFE\u8868";
  }

  function setSelectAndQuery(key) {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (!xnm || !xqm) {
      if (!key || key === "_") return false;
      state.directSemKey = key;
      state.pendingWeekReset = true;
      fetchKbDirect(key);
      return true;
    }
    var p = String(key).split("|");
    xnm.value = p[0];
    xqm.value = p[1];
    try {
      xnm.dispatchEvent(new Event("change", { bubbles: true }));
      xqm.dispatchEvent(new Event("change", { bubbles: true }));
      if (window.jQuery) {
        window.jQuery(xnm).trigger("chosen:updated").trigger("change");
        window.jQuery(xqm).trigger("chosen:updated").trigger("change");
      }
    } catch (e) {}
    state.pendingWeekReset = true;
    clickOriginalQuery();
    return true;
  }

  function switchUserSemester(key) {
    if (!state.userPickedSem) {
      state.userPickedSem = true;
      state.homeSemKey = semKey();
    }
    stopAuto();
    haptic("tick");
    // 若目标学期本地已有缓存，立即 0ms 切过去展示，同时后台向教务刷新最新数据
    var hit = readCachedCourses(key);
    if (hit) {
      state.xhrCourses = null;
      state.cachedCourses = hit.courses;
      state.viewSemKey = key;
      state.userPickedWeek = false;
      state.lastHash = "";
    }
    setSelectAndQuery(key);
  }

  // ---- 自动找学期 ----
  function autoStep() {
    var a = state.auto;
    if (a.done || a.probe || state.userPickedSem) return;
    if (!a.pageKey) a.pageKey = selectSemKey();
    if (!a.queue) {
      var cur = currentTerm();
      a.target = termKey(cur) || "";
      if (!a.target) { a.done = true; autoLog("认不出学期下拉框，用页面默认的"); return; }
      a.queue = [a.target];
      var pk = termKey(prevTerm(cur));
      if (pk) a.queue.push(pk);
      autoLog("本学期 " + a.target + "，页面默认 " + a.pageKey);
    }
    var sel = selectSemKey();
    while (a.queue.length) {
      var k = a.queue[0];
      var n = state.semCount[k];
      if (n === undefined) {
        startProbe(k, hasSemControls() && k === sel && !a.waited ? "wait" : "send");
        if (a.mode === "wait") a.waited = true;
        return;
      }
      if (n > 0) break;
      a.queue.shift();
    }
    var dest = a.queue.length ? a.queue[0] : a.target;
    if (dest !== sel) {
      startProbe(dest, "send");
      return;
    }
    a.done = true;
    autoLog("停在 " + sel);
  }

  function mono() {
    return window.performance && performance.now ? performance.now() : Date.now();
  }

  function startProbe(k, mode) {
    var a = state.auto;
    a.probe = k;
    a.mode = mode;
    a.since = mono();
    a.tries = 0;
    a.seen = false;
    if (!hasSemControls()) state.directSemKey = k;
    if (!state.courses.length) state.viewSemKey = k;
    if (mode === "wait") autoLog("等页面自己查 " + k);
    else startLoading();
    autoPump();
  }

  function autoPump() {
    var a = state.auto;
    clearTimeout(a.timer);
    if (!a.probe || a.done) return;
    var el = mono() - a.since;
    if (a.mode === "wait") {
      if (el > 3500 && (queryReady() || el > 12000)) {
        a.mode = "send";
        a.since = mono();
        el = 0;
      }
    }
    if (a.mode === "send") {
      if (queryReady()) {
        a.tries++;
        a.mode = "sent";
        a.since = mono();
        a.seen = false;
        autoLog("查 " + a.probe + (a.tries > 1 ? "（第 " + a.tries + " 次点）" : ""));
        setSelectAndQuery(a.probe);
      } else if (el > 12000) {
        autoGiveUp("查询按钮一直不能点");
        return;
      }
    } else if (a.mode === "sent") {
      if (!a.seen && el > 1500) {
        if (a.tries < 4) {
          a.mode = "send";
          a.since = mono();
        } else {
          autoGiveUp("点查询没反应");
          return;
        }
      } else if (a.seen && el > 12000) {
        autoGiveUp("等不到返回");
        return;
      }
    }
    a.timer = setTimeout(autoPump, 250);
  }

  function queryReady() {
    var b = findQueryButton();
    if (b && (b.disabled || /(^|\s)disabled(\s|$)/.test(b.className || ""))) return false;
    return state.kbPending <= 0;
  }

  function autoGiveUp(why) {
    var a = state.auto;
    clearTimeout(a.timer);
    autoLog("放弃 " + a.probe + "：" + why);
    a.probe = "";
    a.mode = "";
    a.done = true;
    finishLoading();
  }

  function onSemResult(k, n) {
    state.semCount[k] = n;
    var a = state.auto;
    if (a.probe !== k) return;
    clearTimeout(a.timer);
    a.probe = "";
    a.mode = "";
    autoStep();
  }

  function onKbSend(k) {
    state.kbPending++;
    state.kbSentTotal++;
    autoLog("请求 " + k);
    var a = state.auto;
    if (a.probe === k) a.seen = true;
  }

  function stopAuto() {
    var a = state.auto;
    clearTimeout(a.timer);
    a.probe = "";
    a.mode = "";
    a.done = true;
  }

  function relocateIfNeeded() {
    var a = state.auto;
    if (!a.queue || state.userPickedSem || a.relocs >= 2) return;
    var tk = termKey(currentTerm());
    if (!tk || tk === a.target) return;
    a.relocs++;
    a.done = false;
    a.queue = null;
    autoLog("本学期变成 " + tk + "，重新找");
    if (!a.probe) autoStep();
  }

  function autoLog(msg) {
    var t = (mono() / 1000).toFixed(1);
    state.auto.log.push(t + "s " + msg);
    if (state.auto.log.length > 24) state.auto.log.shift();
  }

  function domCourseCount() {
    var tbl = findScheduleTable(document);
    return tbl ? parseTableDom(tbl).length : 0;
  }

  function findQueryButton() {
    var qBtn = document.getElementById("search_go") || document.querySelector("button[id*='search'], #btn_cx");
    if (!qBtn) {
      var allBtns = document.querySelectorAll("button, input[type='button']");
      for (var k = 0; k < allBtns.length; k++) {
        if ((allBtns[k].innerText || allBtns[k].value || "").indexOf("\u67E5\u8BE2") !== -1) { qBtn = allBtns[k]; break; }
      }
    }
    return qBtn;
  }

  // 「其他课表」跳转页等没有学期下拉框的页面：直接 POST 教务课表接口，不等页面查询
  function fetchKbDirect(k) {
    if (state.directBusy || !k || k === "_") return;
    var p = String(k).split("|");
    var body = "xnm=" + encodeURIComponent(p[0] || "") + "&xqm=" + encodeURIComponent(p[1] || "") + "&kblx=2&doType=app";
    state.directBusy = true;
    onKbSend(k);
    autoLog("直连请求 " + k);
    fetch("/jwglxt/kbcx/xskbcxMobile_cxXsgrkb.html", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "X-Requested-With": "XMLHttpRequest" },
      body: body
    }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.json();
    }).then(function (json) {
      state.kbPending = Math.max(0, state.kbPending - 1);
      state.directBusy = false;
      if (!json || !Array.isArray(json.kbList)) {
        onKbFail(k);
        if (state.auto.probe === k) autoGiveUp("直连返回不是课表数据");
        return;
      }
      handleKbJson(json, k);
    }).catch(function () {
      state.kbPending = Math.max(0, state.kbPending - 1);
      state.directBusy = false;
      onKbFail(k);
      if (state.auto.probe === k) autoGiveUp("直连请求失败");
    });
  }

  function clickOriginalQuery() {
    if (!hasSemControls()) {
      state.pendingWeekReset = true;
      fetchKbDirect(selectSemKey());
      return;
    }
    startLoading();
    var qBtn = findQueryButton();
    if (qBtn) qBtn.click();
    setTimeout(refreshFromPage, 400);
    setTimeout(refreshFromPage, 1000);
    setTimeout(refreshFromPage, 2000);
  }

  function isServerNoSchedule() {
    var txt = (document.body && document.body.innerText) || "";
    return txt.indexOf("\u5C1A\u65E0\u60A8\u7684\u8BFE\u8868") !== -1 || txt.indexOf("\u6682\u65E0\u8BFE\u8868") !== -1;
  }

  function noSchedule() {
    return (state.xhrCourses !== null && state.xhrCourses.length === 0 && !state.loading) || isServerNoSchedule();
  }

  function applyMobileViewport(enable) {
    var meta = document.querySelector("meta[name='viewport']");
    if (enable) {
      if (!meta) {
        meta = document.createElement("meta");
        meta.name = "viewport";
        document.head.appendChild(meta);
        state.origViewport = "";
      } else if (state.origViewport === null) {
        state.origViewport = meta.getAttribute("content") || "";
      }
      meta.setAttribute("content", "width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover");
    } else if (meta && state.origViewport !== null) {
      meta.setAttribute("content", state.origViewport || "width=device-width, initial-scale=1.0");
    }
  }

  // ---- Shadow DOM 样式（无 AI 味，干净克制、原生顺滑） ----
  var FONT = "-apple-system,'PingFang SC','HarmonyOS Sans SC','MiSans','Noto Sans CJK SC','Microsoft YaHei',sans-serif";

  function buildCssText() {
    var lines = [
      ":host { all:initial; }",
      "* { box-sizing:border-box; margin:0; padding:0; -webkit-tap-highlight-color:transparent; }",
      "button { font:inherit; color:inherit; background:none; border:none; cursor:pointer; touch-action:manipulation; -webkit-user-select:none; user-select:none; transition:transform .14s " + EASE_OUT + ", background-color .14s, color .14s, opacity .14s; }",
      "#" + ROOT_ID + ", .ykb-mask, #" + FLOAT_ID + " { font-family:" + FONT + "; color:#1C1C1E; -webkit-font-smoothing:antialiased; font-variant-numeric:tabular-nums; }",
      "#" + ROOT_ID + " { position:fixed; top:0; right:0; bottom:0; left:0; background:#FFFFFF; display:flex; flex-direction:column; overflow:hidden; pointer-events:auto; -webkit-user-select:none; user-select:none; }",
      /* 转圈 */
      "@keyframes ykb-rot { to { transform:rotate(360deg); } }",
      ".ykb-spin { display:inline-block; width:14px; height:14px; border-radius:50%; border:2px solid #E3E3E8; border-top-color:#2D6AE3; vertical-align:-2px; flex-shrink:0; }",
      ".ykb-spin.go { animation:ykb-rot .68s linear infinite; }",
      ".ykb-spin.big { width:24px; height:24px; border-width:2.5px; }",
      /* 按压回弹反馈 */
      ".ykb-title.pressed { transform:scale(0.97); opacity:0.78; }",
      ".ykb-ib.pressed { transform:scale(0.88); background:#EFEFF4; }",
      ".ykb-back.pressed { transform:scale(0.93); background:rgba(45,106,227,0.1); }",
      ".ykb-day.pressed { transform:scale(0.92); background:#F3F4F8; }",
      ".ykb-card { transition:transform .14s " + EASE_OUT + ", filter .14s, opacity .2s; }",
      ".ykb-card.pressed { transform:scale(0.965); filter:brightness(0.92); }",
      ".ykb-wk-cell { transition:transform .14s " + EASE_OUT + ", background-color .14s, color .14s; }",
      ".ykb-wk-cell.pressed { transform:scale(0.92); }",
      ".ykb-row, .ykb-d-item { transition:background-color .12s, transform .14s " + EASE_OUT + "; }",
      ".ykb-row.pressed { background:#E7E7ED; }",
      ".ykb-d-item.pressed { transform:scale(0.985); background:#ECECF2; }",
      ".ykb-primary.pressed, .ykb-link.pressed, .ykb-sh-back.pressed, .ykb-sh-act.pressed, .ykb-sh-nav button.pressed, .ykb-center .btns button.pressed, .ykb-note button.pressed, .ykb-c-wk.pressed { transform:scale(0.94); opacity:0.78; }",
      /* 顶栏 */
      ".ykb-top { flex-shrink:0; background:#FFFFFF; border-bottom:1px solid #EAEAEF; z-index:5; }",
      ".ykb-bar { display:flex; align-items:center; justify-content:space-between; padding:6px 4px 2px 14px; min-height:48px; }",
      ".ykb-title { flex:1; min-width:0; display:flex; flex-direction:column; align-items:flex-start; text-align:left; padding:2px 4px 2px 0; transform-origin:left center; }",
      ".ykb-title-line { display:flex; align-items:center; gap:3px; }",
      ".ykb-wk { font-size:19px; font-weight:600; letter-spacing:-0.2px; }",
      ".ykb-title-line svg { color:#98989E; transition:transform .2s " + EASE_OUT + "; }",
      ".ykb-cur { font-size:12px; font-weight:500; color:#2D6AE3; margin-left:4px; }",
      ".ykb-sub { display:flex; align-items:center; gap:6px; font-size:11.5px; color:#8E8E93; margin-top:1px; white-space:nowrap; max-width:100%; overflow:hidden; }",
      ".ykb-sub.live { color:#2D6AE3; font-weight:500; }",
      ".ykb-sub-txt { overflow:hidden; text-overflow:ellipsis; }",
      ".ykb-actions { display:flex; align-items:center; flex-shrink:0; gap:1px; }",
      ".ykb-back { font-size:13px; font-weight:500; color:#2D6AE3; padding:6px 8px; border-radius:7px; white-space:nowrap; }",
      ".ykb-ib { width:36px; height:36px; display:inline-flex; align-items:center; justify-content:center; color:#1C1C1E; border-radius:9px; }",
      ".ykb-ib:disabled { color:#D1D1D6; }",
      /* 日期行（左角固定 + 7列三栏滑轨，点任意一天查看单日课程流） */
      ".ykb-days-row { display:flex; align-items:stretch; padding:1px 0 4px; }",
      ".ykb-corner { width:" + AXIS_PX + "px; flex:none; display:flex; flex-direction:column; align-items:center; justify-content:center; line-height:1.1; }",
      ".ykb-corner b { font-size:13.5px; font-weight:600; }",
      ".ykb-corner i { font-style:normal; font-size:10px; color:#8E8E93; }",
      ".ykb-days-vp { flex:1; min-width:0; overflow:hidden; }",
      ".ykb-days-track { width:300%; display:flex; transform:translate3d(-33.333333%,0,0); will-change:transform; }",
      ".ykb-days-pane { width:33.333333%; flex:none; display:grid; }",
      ".ykb-day { display:flex; flex-direction:column; align-items:center; gap:1px; min-width:0; padding:2px 0; border-radius:8px; }",
      ".ykb-day .dn { font-size:11px; color:#8E8E93; }",
      ".ykb-day .dd { font-size:13px; font-weight:600; width:24px; height:24px; line-height:24px; text-align:center; border-radius:50%; }",
      ".ykb-day.wkend .dn, .ykb-day.wkend .dd { color:#B4B4B9; }",
      ".ykb-day.today .dn { color:#2D6AE3; font-weight:500; }",
      ".ykb-day.today .dd { background:#2D6AE3; color:#FFFFFF; font-size:12px; }",
      /* 顶部提示条 */
      ".ykb-note-slot { flex-shrink:0; }",
      ".ykb-note { display:flex; align-items:center; justify-content:space-between; gap:8px; padding:6px 8px 6px 14px; background:#FFF8E6; color:#8A5A00; font-size:12px; border-bottom:1px solid #F5E8C8; }",
      ".ykb-note button { color:#2D6AE3; font-weight:600; font-size:13px; padding:4px 8px; border-radius:6px; }",
      /* 课表主舞台 & GPU 下拉刷新 */
      ".ykb-stage { flex:1; min-height:0; position:relative; overflow:hidden; }",
      ".ykb-pull { position:absolute; left:0; right:0; top:0; height:" + PULL_HOLD + "px; display:flex; align-items:center; justify-content:center; pointer-events:none; z-index:4; transform:translate3d(0,-" + PULL_HOLD + "px,0); opacity:0; will-change:transform,opacity; }",
      ".ykb-pull.anim, .ykb-pull-mover.anim { transition:transform .22s " + EASE_OUT + ", opacity .2s ease; }",
      ".ykb-scroll { width:100%; height:100%; overflow-y:auto; overflow-x:hidden; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; position:relative; }",
      ".ykb-pull-mover { min-height:100%; will-change:transform; }",
      ".ykb-body { display:flex; position:relative; }",
      /* 左侧固定节次栏 */
      ".ykb-axis-col { width:" + AXIS_PX + "px; flex:none; display:grid; background:#FFFFFF; z-index:3; }",
      ".ykb-axis { display:flex; flex-direction:column; align-items:center; justify-content:center; border-bottom:1px solid #F3F3F6; }",
      ".ykb-axis .pn { font-size:12.5px; font-weight:600; line-height:1.22; color:#2C2C2E; }",
      ".ykb-axis .pt { font-size:8.5px; color:#A1A1A6; line-height:1.18; }",
      ".ykb-axis.sec { border-bottom:2px solid #E6E6EC; }",
      /* 右侧 7 列三栏滑轨 */
      ".ykb-panes-vp { flex:1; min-width:0; overflow:hidden; position:relative; }",
      ".ykb-panes-track { width:300%; display:flex; transform:translate3d(-33.333333%,0,0); will-change:transform; }",
      ".ykb-pane { width:33.333333%; flex:none; position:relative; }",
      ".ykb-grid { display:grid; position:relative; }",
      ".ykb-slot { border-bottom:1px solid #F3F3F6; border-left:1px solid #F7F7F9; }",
      ".ykb-slot.col1 { border-left:none; }",
      ".ykb-slot.today { background:rgba(45,106,227,0.045); }",
      ".ykb-slot.sec { border-bottom:2px solid #E6E6EC; }",
      /* 课程卡片：精准适配 357px 窄屏 + 课名/教室/老师三层信息 + 叠课露彩边 + 正在上课高亮 + 已下课降调 */
      ".ykb-card { margin:1px 1px; padding:3.5px 3.5px; border-radius:6px; color:#FFFFFF; overflow:hidden; display:flex; flex-direction:column; justify-content:space-between; min-width:0; min-height:0; position:relative; z-index:2; cursor:pointer; }",
      ".ykb-card.stacked { margin-right:3px; margin-bottom:3px; }",
      ".ykb-card.done-today { opacity:0.56; filter:saturate(0.8); }",
      ".ykb-card.done-today.pressed { opacity:0.72; }",
      ".ykb-card.now-on { z-index:3; box-shadow:0 2px 8px rgba(0,0,0,0.16), inset 0 0 0 1.5px rgba(255,255,255,0.88); }",
      ".ykb-card .prog { position:absolute; left:0; right:0; top:0; background:rgba(255,255,255,0.18); pointer-events:none; }",
      ".ykb-card .nm { position:relative; z-index:1; font-size:11px; font-weight:600; line-height:13.5px; word-break:normal; overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; overflow:hidden; }",
      ".ykb-card .ft { position:relative; z-index:1; display:flex; flex-direction:column; gap:1px; margin-top:2px; min-width:0; }",
      ".ykb-card .rm { font-size:11.5px; line-height:13.5px; font-weight:600; letter-spacing:-0.1px; opacity:0.97; word-break:normal; overflow-wrap:anywhere; display:-webkit-box; -webkit-box-orient:vertical; overflow:hidden; }",
      ".ykb-card .tc { font-size:9.5px; line-height:12px; font-weight:400; opacity:0.86; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ykb-card.multi .ft > :last-child { padding-right:13px; }",
      ".ykb-card .more { position:absolute; z-index:2; right:2px; bottom:2px; font-size:9px; font-weight:600; line-height:12.5px; padding:0 3px; border-radius:3.5px; background:rgba(0,0,0,0.24); }",
      ".ykb-card .more.clash { background:rgba(255,255,255,0.94); color:#1C1C1E; }",
      ".ykb-card.off { background:#F1F1F4 !important; color:#9E9EA6; }",
      ".ykb-card.off .more { background:rgba(0,0,0,0.07); color:#8E8E93; }",
      /* 当前时间红线 */
      ".ykb-now { position:relative; pointer-events:none; z-index:4; }",
      ".ykb-now i { position:absolute; left:0; right:1px; height:2px; margin-top:-1px; background:#E5484D; border-radius:1px; box-shadow:0 0 0 0.5px rgba(255,255,255,0.85); }",
      ".ykb-now i:before { content:''; position:absolute; left:-3px; top:-2.5px; width:7px; height:7px; border-radius:50%; background:#E5484D; box-shadow:0 0 0 1.5px #FFFFFF; }",
      /* 空课表 / 加载中提示 */
      ".ykb-center { position:absolute; left:0; right:0; top:34%; text-align:center; padding:0 24px; pointer-events:none; z-index:3; }",
      ".ykb-center .t { font-size:14px; font-weight:500; color:#8E8E93; }",
      ".ykb-center .s { font-size:12px; color:#AEAEB4; margin-top:4px; }",
      ".ykb-center .btns { margin-top:8px; display:flex; justify-content:center; gap:14px; pointer-events:auto; }",
      ".ykb-center .btns button { color:#2D6AE3; font-size:13px; font-weight:500; padding:6px 6px; }",
      /* 底部弹窗（丝滑升起 + 跟手下滑关闭 + 多级导航） */
      "@keyframes ykb-mask-in { from { opacity:0; } to { opacity:1; } }",
      "@keyframes ykb-sheet-in { from { transform:translate3d(0,100%,0); } to { transform:translate3d(0,0,0); } }",
      "@keyframes ykb-view-in { from { opacity:0; transform:translate3d(14px,0,0); } to { opacity:1; transform:translate3d(0,0,0); } }",
      "@keyframes ykb-view-back { from { opacity:0; transform:translate3d(-14px,0,0); } to { opacity:1; transform:translate3d(0,0,0); } }",
      ".ykb-mask { position:fixed; top:0; right:0; bottom:0; left:0; z-index:50; background:rgba(0,0,0,0.34); display:flex; align-items:flex-end; justify-content:center; pointer-events:auto; animation:ykb-mask-in .2s ease; }",
      ".ykb-mask.closing { pointer-events:none; transition:opacity .18s ease; opacity:0; }",
      ".ykb-sheet { width:100%; max-width:520px; max-height:82vh; display:flex; flex-direction:column; background:#FFFFFF; border-radius:16px 16px 0 0; overflow:hidden; animation:ykb-sheet-in .25s " + EASE_SHEET + "; will-change:transform; }",
      ".ykb-mask.closing .ykb-sheet { animation:none; transition:transform .18s " + EASE_IN + "; transform:translate3d(0,100%,0) !important; }",
      ".ykb-sh-grip { flex:none; padding:8px 0 4px; cursor:pointer; touch-action:none; }",
      ".ykb-handle { width:34px; height:4px; border-radius:2px; background:#D8D8DE; margin:0 auto; }",
      ".ykb-sh-body { flex:1; min-height:0; overflow-y:auto; -webkit-overflow-scrolling:touch; overscroll-behavior:contain; padding:4px 16px calc(16px + env(safe-area-inset-bottom)); }",
      ".ykb-sh-body.push { animation:ykb-view-in .2s " + EASE_OUT + "; }",
      ".ykb-sh-body.pop { animation:ykb-view-back .2s " + EASE_OUT + "; }",
      ".ykb-sh-title { display:flex; align-items:center; justify-content:space-between; gap:10px; margin-bottom:12px; min-height:26px; }",
      ".ykb-sh-left { display:flex; align-items:center; gap:4px; min-width:0; }",
      ".ykb-sh-back { display:inline-flex; align-items:center; gap:1px; color:#2D6AE3; font-size:14px; font-weight:500; padding:4px 6px 4px 0; margin-left:-2px; }",
      ".ykb-sh-title b { font-size:16.5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }",
      ".ykb-sh-title span.sub { font-size:12px; color:#8E8E93; text-align:right; flex-shrink:0; }",
      ".ykb-sh-act { font-size:13px; font-weight:500; color:#2D6AE3; padding:4px 2px; flex-shrink:0; }",
      ".ykb-sh-nav { display:flex; align-items:center; gap:2px; flex-shrink:0; }",
      ".ykb-sh-nav span { font-size:12px; color:#8E8E93; margin-right:4px; }",
      ".ykb-sh-nav button { width:28px; height:28px; border-radius:7px; background:#F4F4F6; display:inline-flex; align-items:center; justify-content:center; color:#1C1C1E; }",
      ".ykb-sh-nav button:disabled { opacity:0.35; }",
      ".ykb-hint { font-size:12.5px; color:#6B6B70; line-height:1.55; margin:-4px 0 12px; }",
      /* 单日大字课程流弹层（统一列表分隔线 + 纯色圆角点，不用浅底描边竖条卡片） */
      ".ykb-d-list { border-radius:11px; background:#F4F4F6; overflow:hidden; }",
      ".ykb-d-item { width:100%; display:flex; align-items:center; gap:12px; padding:12px 14px; text-align:left; }",
      ".ykb-d-item + .ykb-d-item { border-top:1px solid #E8E8EC; }",
      ".ykb-d-item.done { opacity:0.55; }",
      ".ykb-d-time { width:42px; flex:none; display:flex; flex-direction:column; line-height:1.25; }",
      ".ykb-d-time b { font-size:13.5px; font-weight:600; color:#1C1C1E; }",
      ".ykb-d-time span { font-size:11px; color:#8E8E93; margin-top:1px; }",
      ".ykb-d-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:2px; }",
      ".ykb-d-head { display:flex; align-items:center; gap:6px; flex-wrap:wrap; }",
      ".ykb-d-dot { width:9px; height:9px; border-radius:2.5px; flex:none; }",
      ".ykb-d-name { font-size:15.5px; font-weight:600; color:#1C1C1E; line-height:1.3; }",
      ".ykb-d-tag { font-size:11.5px; font-weight:400; color:#8E8E93; }",
      ".ykb-d-tag.live { color:#2D6AE3; font-weight:600; }",
      ".ykb-d-meta { font-size:12.5px; color:#6E6E73; line-height:1.35; padding-left:15px; }",
      ".ykb-d-empty { padding:28px 0 22px; text-align:center; color:#8E8E93; font-size:14px; }",
      ".ykb-d-empty small { display:block; margin-top:4px; font-size:12px; color:#AEAEB4; }",
      /* 选择周次面板 */
      ".ykb-weeks { display:grid; grid-template-columns:repeat(5, 1fr); gap:6px; }",
      ".ykb-wk-cell { height:48px; border-radius:9px; background:#F4F4F6; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:1px; position:relative; }",
      ".ykb-wk-cell .n { font-size:15px; font-weight:600; line-height:1.15; }",
      ".ykb-wk-cell .d { font-size:10px; color:#98989E; min-height:12px; line-height:1.2; }",
      ".ykb-wk-cell.empty { background:#F8F8FA; }",
      ".ykb-wk-cell.empty .n { color:#C7C7CC; font-weight:500; }",
      ".ykb-wk-cell.empty .d { color:#D1D1D6; }",
      ".ykb-wk-cell.cur { background:rgba(45,106,227,0.09); }",
      ".ykb-wk-cell.cur .n, .ykb-wk-cell.cur .d { color:#2D6AE3; }",
      ".ykb-wk-cell.sel { background:#1C1C1E; }",
      ".ykb-wk-cell.sel .n, .ykb-wk-cell.sel .d { color:#FFFFFF; }",
      ".ykb-link { display:block; width:100%; text-align:center; color:#2D6AE3; font-size:14px; font-weight:500; padding:14px 0 2px; }",
      /* 菜单列表 & 拨动开关 */
      ".ykb-list { border-radius:11px; background:#F4F4F6; overflow:hidden; }",
      ".ykb-list + .ykb-list { margin-top:10px; }",
      ".ykb-row { width:100%; display:flex; align-items:center; justify-content:space-between; gap:12px; padding:13px 14px; font-size:15px; text-align:left; }",
      ".ykb-row + .ykb-row { border-top:1px solid #E8E8EC; }",
      ".ykb-row .r-main { display:flex; flex-direction:column; gap:1px; min-width:0; }",
      ".ykb-row .r-sub { font-size:11.5px; color:#8E8E93; }",
      ".ykb-row span.val { font-size:13px; color:#8E8E93; text-align:right; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:58%; display:inline-flex; align-items:center; gap:3px; }",
      ".ykb-row span.val svg { color:#C2C2C7; flex-shrink:0; }",
      ".ykb-row.sel-row b { color:#2D6AE3; font-weight:600; }",
      ".ykb-row .chk { color:#2D6AE3; display:inline-flex; align-items:center; }",
      ".ykb-sw { width:44px; height:26px; border-radius:13px; background:#DDDDE3; padding:2px; display:inline-flex; align-items:center; transition:background-color .18s ease; flex-shrink:0; }",
      ".ykb-sw i { width:22px; height:22px; border-radius:50%; background:#FFFFFF; box-shadow:0 1px 3px rgba(0,0,0,0.18); transition:transform .18s " + EASE_OUT + "; display:block; }",
      ".ykb-sw.on { background:#2D6AE3; }",
      ".ykb-sw.on i { transform:translate3d(18px,0,0); }",
      /* 课程详情与微型周次表 */
      ".ykb-course { padding:2px 0 12px; }",
      ".ykb-course + .ykb-course { border-top:1px solid #EDEDEF; padding-top:14px; }",
      ".ykb-course h3 { font-size:17px; font-weight:600; display:flex; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:9px; line-height:1.35; }",
      ".ykb-course h3 i { width:10px; height:10px; border-radius:3px; flex-shrink:0; }",
      ".ykb-course h3 small { font-size:11.5px; font-weight:500; color:#6E6E73; background:#F2F2F6; padding:1px 6px; border-radius:4px; }",
      ".ykb-course h3 small.off-tag { color:#98989E; }",
      ".ykb-kv { display:flex; align-items:baseline; gap:14px; font-size:14px; line-height:1.55; padding:2px 0; }",
      ".ykb-kv em { font-style:normal; color:#8E8E93; width:30px; flex-shrink:0; font-size:13.5px; }",
      ".ykb-kv > span { flex:1; min-width:0; }",
      ".ykb-sib { font-size:13px; color:#3A3A3C; line-height:1.5; }",
      ".ykb-sib + .ykb-sib { margin-top:2px; }",
      ".ykb-c-wks { display:grid; grid-template-columns:repeat(9, 1fr); gap:4px; margin-top:6px; }",
      ".ykb-c-wk { height:26px; border-radius:5px; font-size:11px; font-weight:500; line-height:1; background:#F4F4F6; color:#C2C2C7; display:flex; align-items:center; justify-content:center; position:relative; }",
      ".ykb-c-wk.cur { padding-bottom:3px; }",
      ".ykb-c-wk.on { color:#FFFFFF; font-weight:600; }",
      ".ykb-c-wk.cur:after { content:''; position:absolute; bottom:2.5px; width:3.5px; height:3.5px; border-radius:50%; background:currentColor; opacity:0.9; }",
      ".ykb-c-wk.sel { box-shadow:inset 0 0 0 1.5px #1C1C1E; }",
      ".ykb-c-wk.on.sel { box-shadow:inset 0 0 0 1.5px rgba(0,0,0,0.45); }",
      /* 学期折叠选择器与调试面板 */
      ".ykb-more-sem { margin-top:10px; }",
      ".ykb-more-sem.fold .ykb-sem-form { display:none; }",
      ".ykb-sem-toggle { width:100%; display:flex; align-items:center; justify-content:center; gap:4px; font-size:13px; color:#8E8E93; padding:10px 0 4px; }",
      ".ykb-sem-form { padding-top:8px; }",
      ".ykb-field { font-size:12px; color:#8E8E93; margin:2px 0 6px; }",
      ".ykb-select { width:100%; padding:11px 12px; font-size:15px; border-radius:10px; border:none; background:#F4F4F6; color:#1C1C1E; margin-bottom:10px; }",
      ".ykb-primary { width:100%; padding:12px; border-radius:10px; background:#2D6AE3; color:#FFFFFF; font-size:15px; font-weight:500; margin-top:2px; }",
      ".ykb-pre { background:#F4F4F6; border-radius:10px; padding:10px; font-size:11px; line-height:1.5; font-family:ui-monospace,Menlo,monospace; color:#3A3A3C; max-height:48vh; overflow:auto; overscroll-behavior:contain; white-space:pre-wrap; word-break:break-all; -webkit-user-select:text; user-select:text; }",
      ".ykb-diag-btns { display:flex; gap:10px; margin-top:10px; }",
      ".ykb-diag-btns button { flex:1; padding:11px; border-radius:10px; font-size:14px; font-weight:500; background:#F4F4F6; color:#1C1C1E; }",
      ".ykb-diag-btns button.pri { background:#2D6AE3; color:#FFFFFF; }",
      "#" + FLOAT_ID + " { position:fixed; right:16px; bottom:calc(24px + env(safe-area-inset-bottom)); z-index:40; background:#2D6AE3; color:#FFFFFF; font-size:14px; font-weight:500; padding:10px 16px; border-radius:20px; box-shadow:0 4px 12px rgba(0,0,0,0.18); pointer-events:auto; display:flex; }"
    ];
    for (var i = 0; i < PALETTE.length; i++) lines.push(".ykb-c" + i + " { background:" + PALETTE[i] + "; }");
    return lines.join("\n");
  }

  function ensureShadow() {
    var host = document.getElementById(HOST_ID);
    if (!host) {
      host = document.createElement("div");
      host.id = HOST_ID;
      host.setAttribute("style", "position:fixed;top:0;right:0;bottom:0;left:0;z-index:2147483000;pointer-events:none;");
      document.body.appendChild(host);
    }
    if (!state.shadow) {
      state.shadow = host.shadowRoot || (host.attachShadow ? host.attachShadow({ mode: "open" }) : host);
      var st = document.createElement("style");
      st.textContent = buildCssText();
      state.shadow.appendChild(st);
      bindPressFeedback(state.shadow);
    }
    return state.shadow;
  }

  function qShadow(sel) {
    return state.shadow ? state.shadow.querySelector(sel) : null;
  }

  // ---- 全局即时按压回弹手感 ----
  function bindPressFeedback(sh) {
    var p = null;
    function clearNow() {
      if (p && p.el) p.el.classList.remove("pressed");
      p = null;
    }
    sh.addEventListener("pointerdown", function (e) {
      var t = e.target && e.target.closest ? e.target.closest("button:not(:disabled), [data-slot]") : null;
      if (!t) return;
      clearNow();
      t.classList.add("pressed");
      p = { el: t, id: e.pointerId, x: e.clientX, y: e.clientY, at: mono() };
    }, true);
    sh.addEventListener("pointermove", function (e) {
      if (!p || e.pointerId !== p.id) return;
      if (Math.abs(e.clientX - p.x) > 7 || Math.abs(e.clientY - p.y) > 7) clearNow();
    }, true);
    function release(e) {
      if (!p || (e && e.pointerId !== undefined && e.pointerId !== p.id)) return;
      var el = p.el;
      var wait = Math.max(0, 80 - (mono() - p.at));
      p = null;
      if (wait > 0) setTimeout(function () { el.classList.remove("pressed"); }, wait);
      else el.classList.remove("pressed");
    }
    sh.addEventListener("pointerup", release, true);
    sh.addEventListener("pointercancel", clearNow, true);
  }

  var ICON = {
    left: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    right: '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    leftSm: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    rightSm: '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    more: '<svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor"><circle cx="5" cy="12" r="1.7"/><circle cx="12" cy="12" r="1.7"/><circle cx="19" cy="12" r="1.7"/></svg>',
    down: '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9l6 6 6-6"/></svg>',
    backSm: '<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
    chevR: '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 6l6 6-6 6"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>'
  };

  function bindIn(scope, sel, fn) {
    var el = scope.querySelector(sel);
    if (el) el.onclick = fn;
  }

  function periodTimeText(start, end) {
    var a = PERIOD_TIMES[start];
    var b = PERIOD_TIMES[end];
    return a && b ? a[0] + "–" + b[1] : "";
  }

  // ---- 底部面板（动画进出 + 跟手下滑关闭 + 多级面板栈） ----
  function closeModal(immediate) {
    clearTimeout(state.sheetClosing);
    state.sheetStack = [];
    var m = qShadow("#" + MODAL_ID);
    if (!m) return;
    if (immediate) {
      m.remove();
      return;
    }
    m.id = "";
    m.classList.add("closing");
    state.sheetClosing = setTimeout(function () {
      if (m.parentNode) m.parentNode.removeChild(m);
    }, 185);
  }

  function renderSheetTop(animDir) {
    var mask = qShadow("#" + MODAL_ID);
    if (!mask || !state.sheetStack.length) return;
    var body = mask.querySelector(".ykb-sh-body");
    var entry = state.sheetStack[state.sheetStack.length - 1];
    var spec = entry();
    body.className = "ykb-sh-body" + (animDir === "push" ? " push" : (animDir === "pop" ? " pop" : ""));
    body.innerHTML = spec.html;
    body.scrollTop = 0;
    if (state.sheetStack.length > 1) {
      bindIn(body, "#ykb-sh-back", function () { popSheet(); });
    }
    if (typeof spec.bind === "function") spec.bind(body);
  }

  function openSheet(factory) {
    var sh = ensureShadow();
    closeModal(true);
    state.sheetStack = [factory];
    var mask = document.createElement("div");
    mask.id = MODAL_ID;
    mask.className = "ykb-mask";
    mask.innerHTML = '<div class="ykb-sheet"><div class="ykb-sh-grip"><div class="ykb-handle"></div></div><div class="ykb-sh-body"></div></div>';
    mask.addEventListener("click", function (e) {
      if (e.target === mask) closeModal(false);
    });
    var sheet = mask.querySelector(".ykb-sheet");
    var grip = mask.querySelector(".ykb-sh-grip");
    grip.onclick = function () { closeModal(false); };
    bindSheetDrag(mask, sheet);
    sh.appendChild(mask);
    renderSheetTop("");
  }

  function pushSheet(factory) {
    if (!qShadow("#" + MODAL_ID)) {
      openSheet(factory);
      return;
    }
    state.sheetStack.push(factory);
    renderSheetTop("push");
  }

  function popSheet() {
    if (state.sheetStack.length <= 1) {
      closeModal(false);
      return;
    }
    state.sheetStack.pop();
    renderSheetTop("pop");
  }

  function bindSheetDrag(mask, sheet) {
    var d = { active: false, dragging: false, x: 0, y: 0, dy: 0, samples: [], fromGrip: false };
    sheet.addEventListener("touchstart", function (e) {
      if (!e.touches || e.touches.length !== 1) return;
      var t = e.target;
      var body = sheet.querySelector(".ykb-sh-body");
      var inPre = t && t.closest && t.closest(".ykb-pre");
      if (inPre) { d.active = false; return; }
      d.fromGrip = !!(t && t.closest && (t.closest(".ykb-sh-grip") || t.closest(".ykb-sh-title")));
      var atTop = !body || body.scrollTop <= 0;
      if (!d.fromGrip && !atTop) { d.active = false; return; }
      d.active = true;
      d.dragging = false;
      d.x = e.touches[0].clientX;
      d.y = e.touches[0].clientY;
      d.dy = 0;
      d.samples = [[mono(), 0, d.y]];
    }, { passive: true });
    sheet.addEventListener("touchmove", function (e) {
      if (!d.active || !e.touches || e.touches.length !== 1) return;
      var cx = e.touches[0].clientX;
      var cy = e.touches[0].clientY;
      var dx = cx - d.x;
      var dy = cy - d.y;
      var body = sheet.querySelector(".ykb-sh-body");
      if (!d.dragging) {
        if (Math.abs(dy) < 7) return;
        if (dy > 0 && dy > Math.abs(dx) && (d.fromGrip || !body || body.scrollTop <= 0)) {
          d.dragging = true;
          sheet.style.animation = "none";
          sheet.style.transition = "none";
          mask.style.transition = "none";
        } else {
          d.active = false;
          return;
        }
      }
      if (e.cancelable) e.preventDefault();
      d.dy = dy > 0 ? dy : dy * 0.12;
      d.samples.push([mono(), cx, cy]);
      if (d.samples.length > 8) d.samples.shift();
      sheet.style.transform = "translate3d(0," + d.dy.toFixed(1) + "px,0)";
      if (d.dy > 0) {
        var alpha = Math.max(0.05, 0.34 * (1 - Math.min(1, d.dy / 320)));
        mask.style.background = "rgba(0,0,0," + alpha.toFixed(3) + ")";
      }
    }, { passive: false });
    function endDrag() {
      if (!d.active) return;
      var wasDragging = d.dragging;
      d.active = false;
      d.dragging = false;
      if (!wasDragging) return;
      var vy = releaseVelocity(d.samples, 2);
      if (d.dy > 84 || (d.dy > 24 && vy > 0.42)) {
        mask.style.background = "";
        closeModal(false);
      } else {
        sheet.style.transition = "transform .22s " + EASE_SHEET;
        mask.style.transition = "background-color .22s ease";
        sheet.style.transform = "translate3d(0,0,0)";
        mask.style.background = "";
        setTimeout(function () {
          sheet.style.transition = "";
          mask.style.transition = "";
        }, 230);
      }
    }
    sheet.addEventListener("touchend", endDrag, { passive: true });
    sheet.addEventListener("touchcancel", endDrag, { passive: true });
  }

  function sheetHeader(title, sub, actionId, actionLabel, customRightHtml) {
    var hasBack = state.sheetStack.length > 1;
    var left = '<div class="ykb-sh-left">' +
      (hasBack ? '<button class="ykb-sh-back" id="ykb-sh-back">' + ICON.backSm + "返回</button>" : "") +
      "<b>" + escapeHtml(title) + "</b></div>";
    var right = customRightHtml !== undefined ? customRightHtml : (
      actionId
        ? '<button class="ykb-sh-act" id="' + actionId + '">' + escapeHtml(actionLabel) + "</button>"
        : (sub ? '<span class="sub">' + escapeHtml(sub) + "</span>" : "")
    );
    return '<div class="ykb-sh-title">' + left + right + "</div>";
  }

  function kv(label, valueHtml) {
    return '<div class="ykb-kv"><em>' + label + "</em><span>" + valueHtml + "</span></div>";
  }

  function colorIndex(name) {
    return Object.prototype.hasOwnProperty.call(state.colorMap, name) ? state.colorMap[name] : getPaletteIndex(name);
  }

  function buildColorMap(list) {
    var order = list.slice().sort(function (a, b) { return (a.day * 100 + a.start) - (b.day * 100 + b.start); });
    var map = {};
    var n = 0;
    for (var i = 0; i < order.length; i++) {
      if (!Object.prototype.hasOwnProperty.call(map, order[i].name)) map[order[i].name] = n++ % PALETTE.length;
    }
    state.colorMap = map;
  }

  // ---- 课程详情面板（支持聚合同名课程其他排课时段 & 微型周次矩阵跳周） ----
  function buildCourseDetailSpec(group) {
    var day = group[0].day;
    var sel = state.selectedWeek;
    var cw = currentWeek();
    var mon = weekMonday(sel);
    var subDate = (mon ? fmtMD(addDays(mon, day - 1)) + " · " : "") + "第" + sel + "周";
    var html = sheetHeader(DAY_FULL[day], subDate);
    for (var i = 0; i < group.length; i++) {
      var c = group[i];
      var col = PALETTE[colorIndex(c.name)];
      var inWk = isInWeek(c, sel);
      var tags = "";
      if (c.types && c.types.length) tags += "<small>" + escapeHtml(c.types.join(" / ")) + "</small>";
      if (!inWk) tags += '<small class="off-tag">第' + sel + "周不上</small>";
      else if (group.length > 1) tags += "<small>本周上课</small>";
      html += '<div class="ykb-course"><h3><i style="background:' + col + '"></i>' + escapeHtml(c.name) + tags + "</h3>";
      var tt = periodTimeText(c.start, c.end);
      html += kv("时间", "第" + c.start + (c.end > c.start ? "–" + c.end : "") + "节" + (tt ? "　" + tt : ""));
      if (c.room) html += kv("教室", escapeHtml(c.room));
      if (c.teacher) html += kv("老师", escapeHtml(c.teacher));
      if (c.weeksRaw) {
        var wGrid = '<div class="ykb-c-wks">';
        for (var w = 1; w <= state.maxWeek; w++) {
          var on = isInWeek(c, w);
          var wCls = "ykb-c-wk" + (on ? " on" : "") + (w === cw ? " cur" : "") + (w === sel ? " sel" : "");
          wGrid += '<button class="' + wCls + '" data-jump-wk="' + w + '"' + (on ? ' style="background:' + col + '"' : "") + ">" + w + "</button>";
        }
        wGrid += "</div>";
        html += kv("周次", escapeHtml(c.weeksRaw) + wGrid);
      }
      // 查找本学期同名课程的其他时段（例如理论课之外的实验课 / 另一天的排课）
      var siblings = [];
      for (var si = 0; si < state.courses.length; si++) {
        var sc = state.courses[si];
        if (sc !== c && sc.name === c.name && (sc.day !== c.day || sc.start !== c.start || sc.weeksRaw !== c.weeksRaw)) {
          var sParts = [DAY_NAMES[sc.day] + " 第" + sc.start + (sc.end > sc.start ? "–" + sc.end : "") + "节"];
          if (sc.types && sc.types.length) sParts.push(sc.types.join("/"));
          if (sc.room) sParts.push(sc.room);
          if (sc.weeksRaw && sc.weeksRaw !== c.weeksRaw) sParts.push(sc.weeksRaw);
          siblings.push('<div class="ykb-sib">' + escapeHtml(sParts.join(" · ")) + "</div>");
        }
      }
      if (siblings.length) html += kv("同课", siblings.join(""));
      if (c.extra && c.extra.length) html += kv("其他", escapeHtml(c.extra.join(" · ")));
      html += "</div>";
    }
    return {
      html: html,
      bind: function (body) {
        var wBtns = body.querySelectorAll("[data-jump-wk]");
        for (var j = 0; j < wBtns.length; j++) {
          wBtns[j].onclick = function () {
            var targetW = parseInt(this.getAttribute("data-jump-wk"), 10) || 1;
            closeModal(false);
            goWeek(targetW);
          };
        }
      }
    };
  }

  function openCourseDetail(group) {
    openSheet(function () { return buildCourseDetailSpec(group); });
  }

  // ---- 单日大字课程流弹层（点击顶栏星期/日期进入，支持左右切日与点进课程详情） ----
  function openDaySchedule(initialDay) {
    var view = { week: state.selectedWeek, day: initialDay };

    function buildDaySpec() {
      var wk = view.week;
      var dy = view.day;
      var cw = currentWeek();
      var phase = termPhase(cw);
      var mon = weekMonday(wk);
      var date = mon ? addDays(mon, dy - 1) : null;
      var todayStr = ymd(new Date());
      var isTd = !!date && ymd(date) === todayStr;
      var nowM = nowMinutes();

      var title = (isTd ? "今天 · " : "") + DAY_FULL[dy];
      var subLabel = (date ? fmtMD(date) + " · " : "") + "第" + wk + "周";
      var canPrev = !(wk <= 1 && dy <= 1);
      var canNext = !(wk >= state.maxWeek && dy >= 7);
      var navHtml = '<div class="ykb-sh-nav"><span>' + escapeHtml(subLabel) + "</span>" +
        '<button id="ykb-day-prev" aria-label="前一天"' + (canPrev ? "" : " disabled") + ">" + ICON.leftSm + "</button>" +
        '<button id="ykb-day-next" aria-label="后一天"' + (canNext ? "" : " disabled") + ">" + ICON.rightSm + "</button></div>";
      var html = sheetHeader(title, "", "", "", navHtml);

      var dayAct = [];
      var otherWeekCnt = 0;
      for (var i = 0; i < state.courses.length; i++) {
        var c = state.courses[i];
        if (c.day !== dy) continue;
        if (isInWeek(c, wk)) dayAct.push(c);
        else otherWeekCnt++;
      }
      dayAct.sort(function (a, b) { return a.start !== b.start ? a.start - b.start : a.end - b.end; });

      if (dayAct.length === 0) {
        html += '<div class="ykb-d-empty">' + (isTd ? "今天没有课" : "这天没有课") +
          (otherWeekCnt > 0 ? "<small>其他周在" + DAY_NAMES[dy] + "有 " + otherWeekCnt + " 门课</small>" : "") + "</div>";
      } else {
        html += '<div class="ykb-d-list">';
        for (var j = 0; j < dayAct.length; j++) {
          var it = dayAct[j];
          var col = PALETTE[colorIndex(it.name)];
          var stM = courseStartMin(it);
          var enM = courseEndMin(it);
          var stTxt = PERIOD_TIMES[it.start] ? PERIOD_TIMES[it.start][0] : "";
          var enTxt = PERIOD_TIMES[it.end] ? PERIOD_TIMES[it.end][1] : "";
          var isNow = phase === "in" && isTd && stM <= nowM && nowM < enM;
          var isDone = phase === "in" && isTd && enM <= nowM;
          var statusTag = "";
          if (isNow) statusTag = '<span class="ykb-d-tag live">上课中 · 剩' + (enM - nowM) + "分</span>";
          else if (phase === "in" && isTd && stM > nowM && stM - nowM <= 60) statusTag = '<span class="ykb-d-tag live">' + (stM - nowM) + "分后上课</span>";
          else if (isDone) statusTag = '<span class="ykb-d-tag">已下课</span>';
          else if (it.types && it.types.length) statusTag = '<span class="ykb-d-tag">' + escapeHtml(it.types.join("/")) + "</span>";

          var metaParts = ["第" + it.start + (it.end > it.start ? "–" + it.end : "") + "节"];
          if (it.room) metaParts.push(it.room);
          if (it.teacher) metaParts.push(it.teacher);

          html += '<button class="ykb-d-item' + (isDone ? " done" : "") + '" data-day-idx="' + j + '">' +
            '<div class="ykb-d-time"><b>' + stTxt + "</b><span>" + enTxt + "</span></div>" +
            '<div class="ykb-d-main"><div class="ykb-d-head"><i class="ykb-d-dot" style="background:' + col + '"></i><span class="ykb-d-name">' + escapeHtml(it.name) + "</span>" + statusTag + "</div>" +
            '<div class="ykb-d-meta">' + escapeHtml(metaParts.join(" · ")) + "</div></div>" + ICON.chevR + "</button>";
        }
        html += "</div>";
      }

      return {
        html: html,
        bind: function (body) {
          function stepDay(delta) {
            var nd = view.day + delta;
            var nw = view.week;
            if (nd > 7) { nd = 1; nw++; }
            else if (nd < 1) { nd = 7; nw--; }
            if (nw < 1 || nw > state.maxWeek) return;
            view.day = nd;
            if (nw !== view.week) {
              view.week = nw;
              state.selectedWeek = nw;
              state.userPickedWeek = true;
              render();
            }
            haptic("tick");
            renderSheetTop(delta > 0 ? "push" : "pop");
          }
          bindIn(body, "#ykb-day-prev", function () { stepDay(-1); });
          bindIn(body, "#ykb-day-next", function () { stepDay(1); });
          var items = body.querySelectorAll("[data-day-idx]");
          for (var m = 0; m < items.length; m++) {
            items[m].onclick = function () {
              var picked = dayAct[parseInt(this.getAttribute("data-day-idx"), 10)];
              if (picked) pushSheet(function () { return buildCourseDetailSpec([picked]); });
            };
          }
        }
      };
    }

    openSheet(buildDaySpec);
  }

  function buildCalibrateSpec() {
    var k = semKey();
    var an = resolveAnchor();
    var cw = currentWeek();
    var today = new Date();
    var hint;
    if (an) {
      var ph = termPhase(cw);
      var nowTxt = ph === "in" ? "第" + cw + "周" : (ph === "before" ? "还没开学，第1周从" + fmtMD(parseYmd(an.start)) + "开始" : "第" + cw + "周，学期已结束");
      hint = "现在认的是" + nowTxt + "（" + (SRC_LABEL[an.src] || an.src) + "）。不对的话点今天所在的周，只改这学期。";
    } else {
      hint = "没认出本周。点今天所在的周，设一次就行。";
    }
    var html = sheetHeader("今天是第几周", fmtMD(today) + " " + DAY_NAMES[getTodayWeekday()]);
    html += '<div class="ykb-hint">' + escapeHtml(hint) + "</div>";
    html += '<div class="ykb-weeks">';
    var total = Math.max(state.maxWeek, 20);
    for (var w = 1; w <= total; w++) {
      var mon = weekMonday(w);
      html += '<button class="ykb-wk-cell' + (w === cw ? " cur" : "") + '" data-cw="' + w + '"><span class="n">' + w + '</span><span class="d">' + (w === cw ? "本周" : (mon ? fmtSlash(mon) : "")) + "</span></button>";
    }
    html += "</div>";
    if (state.anchors.manual[k]) html += '<button class="ykb-link" id="ykb-calib-auto">恢复自动识别</button>';
    return {
      html: html,
      bind: function (body) {
        var btns = body.querySelectorAll("[data-cw]");
        for (var i = 0; i < btns.length; i++) {
          btns[i].onclick = function () {
            var w2 = parseInt(this.getAttribute("data-cw"), 10) || 1;
            closeModal(false);
            setManualWeek(w2);
          };
        }
        bindIn(body, "#ykb-calib-auto", function () {
          closeModal(false);
          clearManualWeek();
        });
      }
    };
  }

  function openCalibrate() {
    openSheet(buildCalibrateSpec);
  }

  function openWeekPicker() {
    openSheet(function () {
      var cw = currentWeek();
      var ph = termPhase(cw);
      var canBackCur = ph === "in" && state.selectedWeek !== cw;
      var html = sheetHeader("选择周", weekStatusText(), canBackCur ? "ykb-pick-cur" : "", "回本周");
      html += '<div class="ykb-weeks">';
      for (var w = 1; w <= state.maxWeek; w++) {
        var cls = "ykb-wk-cell";
        if (w === state.selectedWeek) cls += " sel";
        if (w === cw) cls += " cur";
        if (!hasCoursesInWeek(w)) cls += " empty";
        var mon = weekMonday(w);
        html += '<button class="' + cls + '" data-wk="' + w + '"><span class="n">' + w + '</span><span class="d">' + (w === cw ? "本周" : (mon ? fmtSlash(mon) : "")) + "</span></button>";
      }
      html += "</div>";
      html += '<button class="ykb-link" id="ykb-go-calib">' + (cw === null ? "设置今天是第几周" : "周次不对？校准一下") + "</button>";
      return {
        html: html,
        bind: function (body) {
          var btns = body.querySelectorAll("[data-wk]");
          for (var i = 0; i < btns.length; i++) {
            btns[i].onclick = function () {
              var w2 = parseInt(this.getAttribute("data-wk"), 10) || 1;
              closeModal(false);
              goWeek(w2);
            };
          }
          bindIn(body, "#ykb-pick-cur", function () {
            closeModal(false);
            goCurrentWeek();
          });
          bindIn(body, "#ykb-go-calib", function () {
            pushSheet(buildCalibrateSpec);
          });
        }
      };
    });
  }

  function buildQuickSemesterList() {
    var cur = currentTerm();
    var curK = termKey(cur);
    var curSel = semKey();
    var candidates = [nextTerm(cur), cur];
    var t = cur;
    for (var i = 0; i < 4; i++) {
      t = prevTerm(t);
      candidates.push(t);
    }
    var seen = {};
    var out = [];
    for (var j = 0; j < candidates.length; j++) {
      var k = termKey(candidates[j]);
      if (!k || seen[k]) continue;
      seen[k] = true;
      if (j === 0 && k !== curSel) continue;
      out.push({ key: k, label: formatSemKeyLabel(k), isCur: k === curK });
    }
    if (curSel && curSel !== "_" && !seen[curSel]) {
      out.unshift({ key: curSel, label: formatSemKeyLabel(curSel), isCur: curSel === curK });
    }
    return out;
  }

  function buildSemesterPickerSpec() {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (!xnm || !xqm) {
      return {
        html: sheetHeader("切换学期", ""),
        bind: function () {
          state.showOriginal = true;
          closeModal(true);
          render();
        }
      };
    }
    function options(sel) {
      var out = "";
      for (var i = 0; i < sel.options.length; i++) {
        var opt = sel.options[i];
        out += '<option value="' + escapeHtml(opt.value) + '"' + (opt.selected ? " selected" : "") + ">" + escapeHtml(opt.text) + "</option>";
      }
      return out;
    }
    var quickList = buildQuickSemesterList();
    var curSel = semKey();
    var html = sheetHeader("切换学期", "");
    if (quickList.length > 0) {
      html += '<div class="ykb-list">';
      for (var i = 0; i < quickList.length; i++) {
        var it = quickList[i];
        var isSel = it.key === curSel;
        var cnt = state.semCount[it.key];
        if (cnt === undefined && state.cache.terms[it.key] && Array.isArray(state.cache.terms[it.key].list)) {
          cnt = state.cache.terms[it.key].list.length;
        }
        var noteParts = [];
        if (it.isCur) noteParts.push("本学期");
        if (cnt !== undefined) noteParts.push(cnt > 0 ? cnt + " 门课" : "无课");
        html += '<button class="ykb-row' + (isSel ? " sel-row" : "") + '" data-sem="' + escapeHtml(it.key) + '">';
        html += '<div class="r-main"><b>' + escapeHtml(it.label) + "</b>" + (noteParts.length ? '<span class="r-sub">' + escapeHtml(noteParts.join(" · ")) + "</span>" : "") + "</div>";
        html += isSel ? '<span class="chk">' + ICON.check + "</span>" : '<span class="val"></span>';
        html += "</button>";
      }
      html += "</div>";
    }
    html += '<div class="ykb-more-sem' + (quickList.length ? " fold" : "") + '" id="ykb-more-sem">';
    if (quickList.length) {
      html += '<button class="ykb-sem-toggle" id="ykb-sem-expand">其他学年学期 ' + ICON.down + "</button>";
    }
    html += '<div class="ykb-sem-form">';
    html += '<div class="ykb-field">学年</div><select class="ykb-select" id="ykb-sel-xnm">' + options(xnm) + "</select>";
    html += '<div class="ykb-field">学期</div><select class="ykb-select" id="ykb-sel-xqm">' + options(xqm) + "</select>";
    html += '<button class="ykb-primary" id="ykb-do-query">查询</button>';
    html += "</div></div>";
    return {
      html: html,
      bind: function (body) {
        var rows = body.querySelectorAll("[data-sem]");
        for (var r = 0; r < rows.length; r++) {
          rows[r].onclick = function () {
            var targetKey = this.getAttribute("data-sem");
            closeModal(false);
            if (targetKey && targetKey !== semKey()) switchUserSemester(targetKey);
          };
        }
        bindIn(body, "#ykb-sem-expand", function () {
          var wrap = body.querySelector("#ykb-more-sem");
          if (wrap) wrap.classList.toggle("fold");
        });
        bindIn(body, "#ykb-do-query", function () {
          var nextK = body.querySelector("#ykb-sel-xnm").value + "|" + body.querySelector("#ykb-sel-xqm").value;
          closeModal(false);
          switchUserSemester(nextK);
        });
      }
    };
  }

  function openSemesterPicker() {
    var xnm = document.getElementById("xnm");
    var xqm = document.getElementById("xqm");
    if (!xnm || !xqm) {
      state.showOriginal = true;
      closeModal(true);
      render();
      return;
    }
    openSheet(buildSemesterPickerSpec);
  }

  function buildDiagnosticsSpec() {
    var k = semKey();
    var an = resolveAnchor();
    var a = state.anchors;
    var srcKind = state.xhrCourses ? "XHR(" + state.xhrCourses.length + ")" : (state.cachedCourses ? "缓存(" + state.cachedCourses.length + ")" : "DOM");
    var lines = [];
    lines.push("URL: " + location.href);
    lines.push("课程来源: " + srcKind + " | 总课程: " + state.courses.length + " | 第" + state.selectedWeek + "周: " + state.lastDisplayCount + " 门");
    lines.push("学期: " + k + (state.userPickedSem ? "（手动切换过，原学期 " + state.homeSemKey + "）" : ""));
    var au = state.auto;
    var xnmEl = document.getElementById("xnm");
    lines.push("  本学期: " + (termKey(currentTerm()) || "认不出") + " | 页面默认: " + (au.pageKey || "-") + " | 自动: " + (au.probe ? "在查 " + au.probe + "（" + au.mode + "）" : (au.done ? "完成" : "未开始")) + " | 已查: " + (JSON.stringify(state.semCount) || "-"));
    if (xnmEl && xnmEl.options.length) lines.push("  学年选项: " + xnmEl.options[0].text + " … " + xnmEl.options[xnmEl.options.length - 1].text + "（" + xnmEl.options.length + " 个）");
    for (var li = 0; li < au.log.length; li++) lines.push("  · " + au.log[li]);
    lines.push("本周: " + (an ? "第" + currentWeek() + "周 | 来源: " + (SRC_LABEL[an.src] || an.src) + " | 第1周周一: " + an.start : "未知"));
    lines.push("  手动: " + (a.manual[k] || "-") + " | 课表接口: " + (a.cal[k] ? a.cal[k].start + " (" + a.cal[k].src + ")" : "-"));
    lines.push("  App校历: " + (a.app ? a.app.start + "（" + a.app.at + " 是第" + a.app.week + "周）" : "-") + " | 旧版: " + (a.legacy || "-"));
    lines.push("上次刷新: " + (state.lastRefresh ? new Date(state.lastRefresh).toLocaleString() : "-"));
    lines.push("本地缓存学期: " + (Object.keys(state.cache.terms || {}).join(", ") || "-"));
    lines.push("App 消息: " + (state.appMsgLog.length ? state.appMsgLog.join(" / ") : "没收到") + (state.pingedApp ? "（已请求重发）" : ""));
    for (var di = 0; di < state.appDbgLog.length; di++) lines.push("App 诊断: " + state.appDbgLog[di]);
    if (state.rqazcInfo) lines.push("rqazc: " + state.rqazcInfo);
    if (state.xsxxSample) lines.push("xsxx: " + state.xsxxSample);
    if (state.xqbzSample) lines.push("xqbzxxszList: " + state.xqbzSample);
    if (state.xhrJsonMeta) lines.push("JSON字段: " + state.xhrJsonMeta);
    if (state.rqazcSample) lines.push("rqazc[0]: " + state.rqazcSample);
    lines.push("----------------");
    for (var i = 0; i < state.courses.length; i++) {
      var c = state.courses[i];
      var wks = Object.keys(c.weeksSet || {}).join(",");
      lines.push((i + 1) + ". " + DAY_NAMES[c.day] + " " + c.start + "-" + c.end + "节 | " + c.name + " | 周:" + (c.weeksRaw || "空") + " -> [" + wks + "] | @" + (c.room || "-"));
    }
    var rawText = lines.join("\n");
    var html = sheetHeader("调试信息", "");
    html += '<div class="ykb-pre ykb-diag-pre">' + escapeHtml(rawText) + "</div>";
    html += '<div class="ykb-diag-btns"><button id="ykb-diag-copy">复制</button><button class="pri" id="ykb-diag-close">关闭</button></div>';
    return {
      html: html,
      bind: function (body) {
        bindIn(body, "#ykb-diag-close", function () { closeModal(false); });
        bindIn(body, "#ykb-diag-copy", function () {
          var btn = this;
          var ok = false;
          try {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(rawText);
              ok = true;
            }
          } catch (e) {}
          if (!ok) {
            try {
              var ta = document.createElement("textarea");
              ta.value = rawText;
              ta.style.cssText = "position:fixed;left:-9999px";
              document.body.appendChild(ta);
              ta.select();
              ok = document.execCommand("copy");
              document.body.removeChild(ta);
            } catch (e2) {}
          }
          haptic("tick");
          btn.textContent = ok ? "已复制" : "复制失败";
          setTimeout(function () { btn.textContent = "复制"; }, 1400);
        });
      }
    };
  }

  function openDiagnostics() {
    openSheet(buildDiagnosticsSpec);
  }

  function menuRow(id, label, sub, chevron) {
    return '<button class="ykb-row" id="' + id + '"><span>' + escapeHtml(label) + '</span><span class="val">' + escapeHtml(sub || "") + (chevron ? ICON.chevR : "") + "</span></button>";
  }

  function openMoreMenu() {
    openSheet(function () {
      var html = sheetHeader(readSemesterInfo(), "");
      html += '<div class="ykb-list">';
      html += menuRow("ykb-m-today", "今日课程流", DAY_NAMES[getTodayWeekday()], true);
      html += menuRow("ykb-m-refresh", "刷新课表", refreshText() ? "上次 " + refreshText().replace(" 更新", "") : "", false);
      html += menuRow("ykb-m-sem", "切换学期", "", true);
      html += menuRow("ykb-m-calib", "校准周次", weekStatusText(), true);
      html += '<button class="ykb-row" id="ykb-m-noncur" role="switch" aria-checked="' + (state.showNonCurrent ? "true" : "false") + '"><span>显示非本周的课</span><span class="ykb-sw' + (state.showNonCurrent ? " on" : "") + '"><i></i></span></button>';
      html += "</div>";
      html += '<div class="ykb-list">';
      html += menuRow("ykb-m-orig", "打开原网页", "可导出 PDF", true);
      html += menuRow("ykb-m-diag", "调试信息", state.courses.length + " 门课", true);
      html += "</div>";
      return {
        html: html,
        bind: function (body) {
          bindIn(body, "#ykb-m-today", function () {
            var cw = currentWeek();
            if (termPhase(cw) === "in" && state.selectedWeek !== cw) {
              state.selectedWeek = cw;
              state.userPickedWeek = false;
              render();
            }
            openDaySchedule(getTodayWeekday());
          });
          bindIn(body, "#ykb-m-refresh", function () {
            closeModal(false);
            haptic("tick");
            doRefresh();
          });
          bindIn(body, "#ykb-m-sem", function () { pushSheet(buildSemesterPickerSpec); });
          bindIn(body, "#ykb-m-calib", function () { pushSheet(buildCalibrateSpec); });
          bindIn(body, "#ykb-m-noncur", function () {
            state.showNonCurrent = !state.showNonCurrent;
            savePrefs();
            haptic("tick");
            var sw = this.querySelector(".ykb-sw");
            if (sw) sw.classList.toggle("on", state.showNonCurrent);
            this.setAttribute("aria-checked", state.showNonCurrent ? "true" : "false");
            render();
          });
          bindIn(body, "#ykb-m-orig", function () {
            state.showOriginal = true;
            closeModal(true);
            render();
          });
          bindIn(body, "#ykb-m-diag", function () { pushSheet(buildDiagnosticsSpec); });
        }
      };
    });
  }

  // ---- 持久 DOM 骨架与三栏滑轨渲染 ----
  function hasWeekendCourses(list) {
    for (var i = 0; i < list.length; i++) {
      if (list[i].day === 6 || list[i].day === 7) return true;
    }
    return false;
  }

  function dayColumnsTemplate() {
    var wkFr = hasWeekendCourses(state.courses) ? "1fr" : "0.5fr";
    return "repeat(5, minmax(0, 1fr)) repeat(2, minmax(0, " + wkFr + "))";
  }

  function nowOffset() {
    var maxP = Math.min(PERIOD_COUNT, state.maxPeriod);
    var m = nowMinutes();
    for (var p = 1; p <= maxP; p++) {
      var st = toMin(PERIOD_TIMES[p][0]);
      var en = toMin(PERIOD_TIMES[p][1]);
      if (m < st) return p === 1 ? null : (p - 1) * ROW_PX;
      if (m <= en) return Math.round((p - 1) * ROW_PX + ((m - st) / (en - st)) * ROW_PX);
    }
    return null;
  }

  function updateNowLine() {
    if (!state.ui) return;
    var lines = state.ui.root.querySelectorAll(".ykb-now-line");
    var y = nowOffset();
    for (var i = 0; i < lines.length; i++) {
      lines[i].style.display = y === null ? "none" : "block";
      if (y !== null) lines[i].style.top = y + "px";
    }
  }

  function scrollToNowIfHelpful(smooth) {
    if (!state.ui || !state.ui.scroll || !state.courses.length) return false;
    var cw = currentWeek();
    if (termPhase(cw) !== "in" || state.selectedWeek !== cw) return false;
    var mins = nowMinutes();
    var sc = state.ui.scroll;
    var target = 0;
    if (mins >= 13 * 60 + 30 && mins <= 21 * 60) {
      var y = nowOffset();
      var anchorY = y !== null ? y : 6 * ROW_PX;
      var maxScroll = Math.max(0, sc.scrollHeight - sc.clientHeight);
      target = Math.max(0, Math.min(maxScroll, Math.round(anchorY - sc.clientHeight * 0.34)));
    }
    if (smooth && sc.scrollTo) sc.scrollTo({ top: target, behavior: "smooth" });
    else sc.scrollTop = target;
    return true;
  }

  function ensureLayout() {
    var sh = ensureShadow();
    if (state.ui && qShadow("#" + ROOT_ID)) return state.ui;

    var root = document.createElement("div");
    root.id = ROOT_ID;
    root.innerHTML =
      '<div class="ykb-top">' +
        '<div class="ykb-bar">' +
          '<button class="ykb-title" id="ykb-wk-pick">' +
            '<span class="ykb-title-line"><span class="ykb-wk" id="ykb-wk-txt"></span>' + ICON.down + '<span class="ykb-cur" id="ykb-cur-tag">本周</span></span>' +
            '<span class="ykb-sub" id="ykb-sub"><span class="ykb-sub-txt" id="ykb-sub-txt"></span><i class="ykb-spin go" id="ykb-top-spin" style="display:none"></i></span>' +
          "</button>" +
          '<div class="ykb-actions">' +
            '<button class="ykb-back" id="ykb-back-cur" style="display:none">回本周</button>' +
            '<button class="ykb-ib" id="ykb-wk-prev" aria-label="上一周">' + ICON.left + "</button>" +
            '<button class="ykb-ib" id="ykb-wk-next" aria-label="下一周">' + ICON.right + "</button>" +
            '<button class="ykb-ib" id="ykb-more" aria-label="更多">' + ICON.more + "</button>" +
          "</div>" +
        "</div>" +
        '<div class="ykb-days-row">' +
          '<div class="ykb-corner" id="ykb-corner"></div>' +
          '<div class="ykb-days-vp"><div class="ykb-days-track" id="ykb-days-track">' +
            '<div class="ykb-days-pane" data-pane="-1" style="visibility:hidden"></div>' +
            '<div class="ykb-days-pane" data-pane="0"></div>' +
            '<div class="ykb-days-pane" data-pane="1" style="visibility:hidden"></div>' +
          "</div></div>" +
        "</div>" +
      "</div>" +
      '<div class="ykb-note-slot" id="ykb-note-slot"></div>' +
      '<div class="ykb-stage">' +
        '<div class="ykb-pull" id="ykb-pull"><i class="ykb-spin" id="ykb-pull-spin"></i></div>' +
        '<div class="ykb-scroll" id="ykb-grid-scroll">' +
          '<div class="ykb-pull-mover" id="ykb-pull-mover">' +
            '<div class="ykb-body">' +
              '<div class="ykb-axis-col" id="ykb-axis-col"></div>' +
              '<div class="ykb-panes-vp" id="ykb-panes-vp"><div class="ykb-panes-track" id="ykb-panes-track">' +
                '<div class="ykb-pane" data-pane="-1" style="visibility:hidden"></div>' +
                '<div class="ykb-pane" data-pane="0"></div>' +
                '<div class="ykb-pane" data-pane="1" style="visibility:hidden"></div>' +
              "</div></div>" +
            "</div>" +
          "</div>" +
        "</div>" +
      "</div>";
    sh.appendChild(root);

    var ui = {
      root: root,
      wkTxt: root.querySelector("#ykb-wk-txt"),
      curTag: root.querySelector("#ykb-cur-tag"),
      subWrap: root.querySelector("#ykb-sub"),
      subTxt: root.querySelector("#ykb-sub-txt"),
      topSpin: root.querySelector("#ykb-top-spin"),
      backCur: root.querySelector("#ykb-back-cur"),
      prevBtn: root.querySelector("#ykb-wk-prev"),
      nextBtn: root.querySelector("#ykb-wk-next"),
      moreBtn: root.querySelector("#ykb-more"),
      corner: root.querySelector("#ykb-corner"),
      daysTrack: root.querySelector("#ykb-days-track"),
      dayPanes: root.querySelectorAll(".ykb-days-pane"),
      noteSlot: root.querySelector("#ykb-note-slot"),
      pull: root.querySelector("#ykb-pull"),
      pullSpin: root.querySelector("#ykb-pull-spin"),
      scroll: root.querySelector("#ykb-grid-scroll"),
      pullMover: root.querySelector("#ykb-pull-mover"),
      axisCol: root.querySelector("#ykb-axis-col"),
      panesVp: root.querySelector("#ykb-panes-vp"),
      panesTrack: root.querySelector("#ykb-panes-track"),
      panes: root.querySelectorAll(".ykb-pane"),
      axisPeriods: 0
    };
    state.ui = ui;

    bindIn(root, "#ykb-wk-pick", openWeekPicker);
    bindIn(root, "#ykb-more", openMoreMenu);
    bindIn(root, "#ykb-wk-prev", function () { goWeek(state.selectedWeek - 1); });
    bindIn(root, "#ykb-wk-next", function () { goWeek(state.selectedWeek + 1); });
    bindIn(root, "#ykb-back-cur", goCurrentWeek);

    ui.scroll.addEventListener("scroll", function () {
      if (!state.programmaticScroll && ui.scroll.scrollTop > 4) state.userScrolled = true;
    }, { passive: true });

    // 点击表头任意一天星期/日期：打开当天单日大字课程流
    ui.daysTrack.addEventListener("click", function (e) {
      var dayBtn = e.target && e.target.closest ? e.target.closest("[data-day]") : null;
      if (dayBtn) {
        var dIdx = parseInt(dayBtn.getAttribute("data-day"), 10);
        if (dIdx >= 1 && dIdx <= 7) openDaySchedule(dIdx);
      }
    });

    ui.panesTrack.addEventListener("click", function (e) {
      var t = e.target && e.target.closest ? e.target.closest("[data-slot], [data-empty-act]") : null;
      if (!t) return;
      var slot = t.getAttribute("data-slot");
      if (slot) {
        var grp = state.slotMap[slot];
        if (grp && grp.length) openCourseDetail(grp);
        return;
      }
      var act = t.getAttribute("data-empty-act");
      if (act === "next") goWeek(parseInt(t.getAttribute("data-wk"), 10) || 1);
      else if (act === "cur") goCurrentWeek();
      else if (act === "sem") openSemesterPicker();
      else if (act === "retry") clickOriginalQuery();
      else if (act === "diag") openDiagnostics();
    });

    bindGestures(root, ui);
    return ui;
  }

  function renderCorner(weekNum) {
    var mon = weekMonday(weekNum);
    if (mon) {
      state.ui.corner.innerHTML = "<b>" + (addDays(mon, 3).getMonth() + 1) + "</b><i>月</i>";
    } else {
      state.ui.corner.innerHTML = "<i>节</i>";
    }
  }

  // 今日实时课况摘要（正在上课 / 下一节预告 / 今日已上完）
  function buildTodayBrief(cw) {
    var wd = getTodayWeekday();
    var todayList = [];
    for (var i = 0; i < state.courses.length; i++) {
      var c = state.courses[i];
      if (c.day === wd && isInWeek(c, cw)) todayList.push(c);
    }
    if (todayList.length === 0) {
      return { text: fmtMD(new Date()) + " " + DAY_NAMES[wd] + (state.courses.length ? " · 今天没课" : ""), live: false };
    }
    todayList.sort(function (a, b) { return a.start - b.start; });
    var nowM = nowMinutes();
    for (var j = 0; j < todayList.length; j++) {
      var cur = todayList[j];
      var st = courseStartMin(cur);
      var en = courseEndMin(cur);
      if (st <= nowM && nowM < en) {
        return {
          text: "上课中 · " + cur.name + "（剩" + (en - nowM) + "分）",
          live: true
        };
      }
      if (st > nowM) {
        var wait = st - nowM;
        var stStr = PERIOD_TIMES[cur.start] ? PERIOD_TIMES[cur.start][0] : "";
        var loc = cur.room ? " · " + cur.room : "";
        if (wait <= 60) {
          return { text: wait + "分后 " + cur.name + loc, live: true };
        }
        return { text: stStr + " " + cur.name + loc, live: false };
      }
    }
    return { text: fmtMD(new Date()) + " " + DAY_NAMES[wd] + " · 今日" + todayList.length + "节已上完", live: false };
  }

  function buildHeaderSub(sel, cw, phase) {
    var today = new Date();
    if (phase === "in" && sel !== cw) {
      var mon = weekMonday(sel);
      var diff = sel - cw;
      var rel = diff === 1 ? "下周" : (diff === -1 ? "上周" : (diff > 0 ? diff + "周后" : (-diff) + "周前"));
      if (mon) {
        var sun = addDays(mon, 6);
        return { text: fmtMD(mon) + "–" + fmtMD(sun) + " · " + rel, live: false };
      }
      return { text: rel + " · 本周第" + cw + "周", live: false };
    }
    if (phase === "in" && sel === cw) {
      return buildTodayBrief(cw);
    }
    var sub = fmtMD(today) + " " + DAY_NAMES[getTodayWeekday()];
    if (phase === "before") {
      var sMon = weekMonday(sel);
      sub += sMon ? " · " + fmtMD(sMon) + "–" + fmtMD(addDays(sMon, 6)) : " · 还没开学";
    } else if (phase === "after") {
      sub += " · 学期已结束";
    }
    return { text: sub, live: false };
  }

  function syncTopBar() {
    var ui = state.ui;
    if (!ui) return;
    var cw = currentWeek();
    var phase = termPhase(cw);
    var sel = state.selectedWeek;
    var isCur = phase === "in" && sel === cw;
    var busy = state.loading || !!state.auto.probe;
    var subObj = buildHeaderSub(sel, cw, phase);

    ui.wkTxt.textContent = "第" + sel + "周";
    ui.curTag.style.display = isCur ? "" : "none";
    ui.subTxt.textContent = subObj.text;
    ui.subWrap.className = "ykb-sub" + (subObj.live ? " live" : "");
    ui.topSpin.style.display = busy && !state.refreshing ? "inline-block" : "none";
    ui.backCur.style.display = phase === "in" && !isCur ? "" : "none";
    ui.prevBtn.disabled = sel <= 1;
    ui.nextBtn.disabled = sel >= state.maxWeek;
    renderCorner(sel);

    if (phase === "unknown" && !busy) {
      ui.noteSlot.innerHTML = '<div class="ykb-note"><span>没认出本周，先显示第' + sel + '周</span><button id="ykb-set-cur">设置</button></div>';
      bindIn(ui.noteSlot, "#ykb-set-cur", openCalibrate);
    } else if (ui.noteSlot.firstChild) {
      ui.noteSlot.innerHTML = "";
    }
  }

  function syncAxisCol() {
    var ui = state.ui;
    var maxP = state.maxPeriod;
    if (ui.axisPeriods === maxP) return;
    ui.axisPeriods = maxP;
    ui.axisCol.style.gridTemplateRows = "repeat(" + maxP + ", " + ROW_PX + "px)";
    var html = "";
    for (var p = 1; p <= maxP; p++) {
      var sec = SECTION_ENDS[p] && p < maxP;
      var t = PERIOD_TIMES[p];
      html += '<div class="ykb-axis' + (sec ? " sec" : "") + '"><span class="pn">' + p + "</span>" +
        (t ? '<span class="pt">' + t[0] + '</span><span class="pt">' + t[1] + "</span>" : "") + "</div>";
    }
    ui.axisCol.innerHTML = html;
  }

  function renderDaysPane(paneEl, weekNum, cols) {
    paneEl.style.gridTemplateColumns = cols;
    if (weekNum < 1 || weekNum > state.maxWeek) {
      paneEl.innerHTML = "";
      return 0;
    }
    var todayYmd = ymd(new Date());
    var monday = weekMonday(weekNum);
    var todayCol = 0;
    var html = "";
    for (var d = 1; d <= 7; d++) {
      var date = monday ? addDays(monday, d - 1) : null;
      var isTd = !!date && ymd(date) === todayYmd;
      if (isTd) todayCol = d;
      var dd = date ? (isTd ? "今" : pad2(date.getDate())) : "";
      html += '<button class="ykb-day' + (d >= 6 ? " wkend" : "") + (isTd ? " today" : "") + '" data-day="' + d + '"><span class="dn">' + DAY_SHORT[d] + "</span>" +
        (dd ? '<span class="dd">' + dd + "</span>" : "") + "</button>";
    }
    paneEl.innerHTML = html;
    return todayCol;
  }

  function groupDayCourses(dayCourses, weekNum) {
    var act = [];
    var inact = [];
    for (var i = 0; i < dayCourses.length; i++) {
      if (isInWeek(dayCourses[i], weekNum)) act.push(dayCourses[i]);
      else inact.push(dayCourses[i]);
    }
    act.sort(function (a, b) { return a.start !== b.start ? a.start - b.start : b.end - a.end; });
    inact.sort(function (a, b) { return a.start !== b.start ? a.start - b.start : b.end - a.end; });

    var groups = [];
    for (var ai = 0; ai < act.length; ai++) {
      var c = act[ai];
      var last = groups.length ? groups[groups.length - 1] : null;
      if (last && c.start <= last.end) {
        last.items.push(c);
        last.activeCount++;
        if (c.end > last.end) last.end = c.end;
      } else {
        groups.push({ start: c.start, end: c.end, items: [c], activeCount: 1 });
      }
    }

    var restInact = [];
    for (var ii = 0; ii < inact.length; ii++) {
      var ic = inact[ii];
      var attached = false;
      for (var gi = 0; gi < groups.length; gi++) {
        if (ic.start <= groups[gi].end && ic.end >= groups[gi].start) {
          groups[gi].items.push(ic);
          attached = true;
          break;
        }
      }
      if (!attached) restInact.push(ic);
    }

    var inactGroups = [];
    for (var ri = 0; ri < restInact.length; ri++) {
      var rc = restInact[ri];
      var rLast = inactGroups.length ? inactGroups[inactGroups.length - 1] : null;
      if (rLast && rc.start <= rLast.end) {
        rLast.items.push(rc);
        if (rc.end > rLast.end) rLast.end = rc.end;
      } else {
        inactGroups.push({ start: rc.start, end: rc.end, items: [rc], activeCount: 0 });
      }
    }

    return groups.concat(inactGroups);
  }

  function renderGridPane(paneEl, weekNum, cols, todayCol, slotPrefix, isMain) {
    var maxP = state.maxPeriod;
    var rowsTpl = "repeat(" + maxP + ", " + ROW_PX + "px)";
    if (weekNum < 1 || weekNum > state.maxWeek) {
      paneEl.innerHTML = '<div class="ykb-grid" style="grid-template-columns:' + cols + ";grid-template-rows:" + rowsTpl + '"></div>';
      return;
    }
    var cw = currentWeek();
    var phase = termPhase(cw);
    var isCur = phase === "in" && weekNum === cw;
    var busy = state.loading || !!state.auto.probe;
    var nowM = nowMinutes();

    var activeCountTotal = 0;
    var displayList = [];
    for (var i = 0; i < state.courses.length; i++) {
      var c = state.courses[i];
      if (isInWeek(c, weekNum)) {
        activeCountTotal++;
        displayList.push(c);
      } else if (state.showNonCurrent) {
        displayList.push(c);
      }
    }
    if (isMain) state.lastDisplayCount = activeCountTotal;

    var html = '<div class="ykb-grid" style="grid-template-columns:' + cols + ";grid-template-rows:" + rowsTpl + '">';
    for (var p = 1; p <= maxP; p++) {
      var sec = SECTION_ENDS[p] && p < maxP;
      for (var colD = 1; colD <= 7; colD++) {
        html += '<div class="ykb-slot' + (colD === 1 ? " col1" : "") + (sec ? " sec" : "") + (colD === todayCol ? " today" : "") +
          '" style="grid-column:' + colD + ";grid-row:" + p + '"></div>';
      }
    }

    if (todayCol) {
      html += '<div class="ykb-now" style="grid-column:' + todayCol + ";grid-row:1/" + (maxP + 1) + '"><i class="ykb-now-line"' +
        (isMain ? ' id="ykb-now-line"' : "") + ' style="display:none"></i></div>';
    }

    for (var dayIdx = 1; dayIdx <= 7; dayIdx++) {
      var dayCourses = [];
      for (var dc = 0; dc < displayList.length; dc++) {
        if (displayList[dc].day === dayIdx) dayCourses.push(displayList[dc]);
      }
      var groups = groupDayCourses(dayCourses, weekNum);
      for (var g = 0; g < groups.length; g++) {
        var grpObj = groups[g];
        var grp = grpObj.items;
        var primary = grp[0];
        var rStart = Math.max(1, Math.min(maxP, grpObj.start));
        var rEnd = Math.max(rStart, Math.min(maxP, grpObj.end)) + 1;
        var slotKey = slotPrefix + "_" + dayIdx + "_" + g;
        state.slotMap[slotKey] = grp;

        var span = rEnd - rStart;
        var inner = span * ROW_PX - 2 - 7 - (grp.length > 1 ? 2 : 0);
        var roomLines = primary.room ? (span <= 1 ? 1 : (span >= 3 ? 3 : 2)) : 0;
        var hasTc = !!primary.teacher;
        var footH = (roomLines ? roomLines * 13.5 : 0) + (hasTc ? 12 : 0) + (roomLines && hasTc ? 1 : 0) + ((roomLines || hasTc) ? 2 : 0);
        var nameLines = Math.max(1, Math.floor((inner - footH) / 13.5));

        // 今日实时状态：正在上课高亮 + 进度蒙层；今天已下课柔和弱化
        var isTodayActive = isCur && dayIdx === todayCol && grpObj.activeCount > 0;
        var stM = courseStartMin(primary);
        var enM = courseEndMin(primary);
        var nowOn = isTodayActive && stM <= nowM && nowM < enM;
        var doneToday = isTodayActive && enM <= nowM;
        var progPct = nowOn && enM > stM ? Math.round(((nowM - stM) / (enM - stM)) * 100) : 0;

        // 叠课露彩边：第二门课在本周上课时露其主题色，非本周时露浅灰边
        var extraStyle = "";
        if (grp.length > 1) {
          var secCourse = grp[1];
          var secColor = isInWeek(secCourse, weekNum) ? PALETTE[colorIndex(secCourse.name)] : "#D8D8E0";
          var stackShadow = "1px 1px 0 0 #FFFFFF, 3px 3px 0 0 " + secColor;
          if (nowOn) stackShadow += ", inset 0 0 0 1.5px rgba(255,255,255,0.88)";
          extraStyle = ";box-shadow:" + stackShadow;
        }

        var cls = "ykb-card ykb-c" + colorIndex(primary.name) +
          (grpObj.activeCount > 0 ? "" : " off") +
          (grp.length > 1 ? " multi stacked" : "") +
          (nowOn ? " now-on" : (doneToday ? " done-today" : ""));
        html += '<div class="' + cls + '" data-slot="' + slotKey + '" style="grid-column:' + dayIdx + ";grid-row:" + rStart + "/" + rEnd + extraStyle + '">';
        if (nowOn && progPct > 0) html += '<i class="prog" style="height:' + progPct + '%"></i>';
        html += '<div class="nm" style="-webkit-line-clamp:' + nameLines + '">' + escapeHtml(primary.name) + "</div>";
        if (roomLines || hasTc) {
          html += '<div class="ft">';
          if (roomLines) html += '<div class="rm" style="-webkit-line-clamp:' + roomLines + '">' + escapeHtml(primary.room) + "</div>";
          if (hasTc) html += '<div class="tc">' + escapeHtml(primary.teacher) + "</div>";
          html += "</div>";
        }
        if (grp.length > 1) {
          html += '<span class="more' + (grpObj.activeCount > 1 ? " clash" : "") + '">+' + (grp.length - 1) + "</span>";
        }
        html += "</div>";
      }
    }
    html += "</div>";

    if (displayList.length === 0) {
      var waitingFirst = !state.sawXhr && !noSchedule() && Date.now() - state.startedAt < 8000;
      html += '<div class="ykb-center">';
      if (state.courses.length === 0 && (busy || waitingFirst)) {
        html += '<i class="ykb-spin big go"></i>';
      } else if (state.courses.length > 0) {
        var minW = 99;
        var maxW = 0;
        for (var wi = 0; wi < state.courses.length; wi++) {
          var wkKeys = Object.keys(state.courses[wi].weeksSet || {});
          for (var wj = 0; wj < wkKeys.length; wj++) {
            var wn = parseInt(wkKeys[wj], 10);
            if (wn < minW) minW = wn;
            if (wn > maxW) maxW = wn;
          }
        }
        var nextW = firstCourseWeek(weekNum + 1);
        html += '<div class="t">这周没有课</div>';
        if (maxW > 0) html += '<div class="s">课程在第 ' + minW + "–" + maxW + " 周</div>";
        var btns = "";
        if (nextW) btns += "<button" + (isMain ? ' id="ykb-empty-next"' : "") + ' data-empty-act="next" data-wk="' + nextW + '">看第' + nextW + "周</button>";
        if (phase === "in" && !isCur) btns += "<button" + (isMain ? ' id="ykb-empty-cur"' : "") + ' data-empty-act="cur">回本周</button>';
        if (btns) html += '<div class="btns">' + btns + "</div>";
      } else if (noSchedule()) {
        html += '<div class="t">这学期没有课表</div>';
        html += '<div class="s">' + escapeHtml(readSemesterInfo()) + "</div>";
        html += '<div class="btns"><button' + (isMain ? ' id="ykb-empty-sem"' : "") + ' data-empty-act="sem">换学期</button><button' + (isMain ? ' id="ykb-empty-retry"' : "") + ' data-empty-act="retry">重新查询</button></div>';
      } else {
        html += '<div class="t">没拿到课表</div>';
        html += '<div class="btns"><button' + (isMain ? ' id="ykb-empty-retry"' : "") + ' data-empty-act="retry">重新查询</button><button' + (isMain ? ' id="ykb-empty-diag"' : "") + ' data-empty-act="diag">调试信息</button></div>';
      }
      html += "</div>";
    }

    paneEl.innerHTML = html;
  }

  function syncThreePanes(prevW, curW, nextW) {
    var ui = state.ui;
    var cols = dayColumnsTemplate();
    state.slotMap = {};
    var tdPrev = renderDaysPane(ui.dayPanes[0], prevW, cols);
    var tdCur = renderDaysPane(ui.dayPanes[1], curW, cols);
    var tdNext = renderDaysPane(ui.dayPanes[2], nextW, cols);
    renderGridPane(ui.panes[0], prevW, cols, tdPrev, "p", false);
    renderGridPane(ui.panes[1], curW, cols, tdCur, "c", true);
    renderGridPane(ui.panes[2], nextW, cols, tdNext, "n", false);
    updateNowLine();
  }

  function setSidePanesVisible(vis) {
    var ui = state.ui;
    if (!ui) return;
    var v = vis ? "visible" : "hidden";
    ui.dayPanes[0].style.visibility = v;
    ui.dayPanes[2].style.visibility = v;
    ui.panes[0].style.visibility = v;
    ui.panes[2].style.visibility = v;
  }

  function setTracksTransform(cssVal, transitionVal) {
    var ui = state.ui;
    if (!ui) return;
    ui.daysTrack.style.transition = transitionVal || "none";
    ui.panesTrack.style.transition = transitionVal || "none";
    ui.daysTrack.style.transform = cssVal;
    ui.panesTrack.style.transform = cssVal;
  }

  function finishSlideNow() {
    if (!state.slideAnim) return;
    clearTimeout(state.slideAnim.timer);
    state.slideAnim = null;
    if (!state.ui) return;
    setTracksTransform("translate3d(-33.333333%,0,0)", "none");
    setSidePanesVisible(false);
    syncTopBar();
    syncThreePanes(state.selectedWeek - 1, state.selectedWeek, state.selectedWeek + 1);
    if (state.renderPending && !gestureHolding()) {
      state.renderPending = false;
      render();
    }
  }

  function animateToWeek(fromW, toW, startDx, duration) {
    var ui = state.ui;
    var dir = toW > fromW ? 1 : -1;
    var cols = dayColumnsTemplate();
    if (Math.abs(toW - fromW) > 1) {
      var idx = dir > 0 ? 2 : 0;
      var td = renderDaysPane(ui.dayPanes[idx], toW, cols);
      renderGridPane(ui.panes[idx], toW, cols, td, dir > 0 ? "n" : "p", false);
      updateNowLine();
    }
    state.selectedWeek = toW;
    syncTopBar();
    setSidePanesVisible(true);
    if (startDx) {
      setTracksTransform("translate3d(calc(-33.333333% + " + startDx.toFixed(1) + "px),0,0)", "none");
    }
    void ui.panesTrack.offsetWidth;
    var targetPct = dir > 0 ? "-66.666667%" : "0%";
    var trans = "transform " + duration + "ms " + EASE_OUT;
    setTracksTransform("translate3d(" + targetPct + ",0,0)", trans);
    state.slideAnim = {
      timer: setTimeout(function () {
        finishSlideNow();
      }, duration + 20)
    };
  }

  // 手指是否正按在课表上（2.5 秒没有任何触摸事件就当已松手，防止松手事件丢失后永远不重画）
  function gestureHolding() {
    return !!state.gestureBusy && mono() - (state.gestureAt || 0) < 2500;
  }

  function render() {
    // 手指按着（拖周、下拉、滑动）时不重画，等松手再画；万一松手事件丢了，2.5 秒后照常画
    if (gestureHolding() && state.ui && !state.showOriginal) {
      state.renderPending = true;
      clearTimeout(state.pendingRenderTimer);
      state.pendingRenderTimer = setTimeout(function () {
        if (state.renderPending) { state.renderPending = false; render(); }
      }, 2600);
      return;
    }
    state.gestureBusy = false;
    state.renderPending = false;
    ensureShadow();
    var floatBtn = qShadow("#" + FLOAT_ID);

    if (state.showOriginal) {
      finishSlideNow();
      syncScrollLock(false);
      if (state.ui) state.ui.root.style.display = "none";
      applyMobileViewport(false);
      if (!floatBtn) {
        floatBtn = document.createElement("button");
        floatBtn.id = FLOAT_ID;
        floatBtn.textContent = "返回课表";
        floatBtn.onclick = function () {
          state.showOriginal = false;
          refreshFromPage();
          render();
        };
        state.shadow.appendChild(floatBtn);
      }
      floatBtn.style.display = "flex";
      return;
    }

    if (floatBtn) floatBtn.style.display = "none";
    applyMobileViewport(true);
    syncScrollLock(true);

    var ui = ensureLayout();
    ui.root.style.display = "flex";
    if (state.slideAnim) finishSlideNow();

    syncTopBar();
    syncAxisCol();
    syncThreePanes(state.selectedWeek - 1, state.selectedWeek, state.selectedWeek + 1);
    setTracksTransform("translate3d(-33.333333%,0,0)", "none");
    setSidePanesVisible(false);

    if (state.refreshing) settlePullVisual(PULL_HOLD, true);

    if (!state.didAutoScroll && !state.userScrolled && state.courses.length > 0) {
      state.programmaticScroll = true;
      if (scrollToNowIfHelpful(false)) state.didAutoScroll = true;
      setTimeout(function () { state.programmaticScroll = false; }, 50);
    }
  }

  // ---- GPU 下拉刷新视觉与阻尼曲线 ----
  function pullDamp(rawDy) {
    if (rawDy <= 0) return 0;
    return PULL_MAX * (1 - Math.exp(-rawDy / 145));
  }

  function renderPullDrag(h, ready) {
    var ui = state.ui;
    if (!ui) return;
    ui.pull.className = "ykb-pull";
    ui.pullMover.className = "ykb-pull-mover";
    var prog = Math.min(1, h / PULL_TRIGGER);
    ui.pullMover.style.transform = "translate3d(0," + h.toFixed(1) + "px,0)";
    ui.pull.style.transform = "translate3d(0," + Math.min(0, h - PULL_HOLD).toFixed(1) + "px,0)";
    ui.pull.style.opacity = Math.min(1, prog * 1.15).toFixed(2);
    ui.pullSpin.className = "ykb-spin";
    ui.pullSpin.style.borderTopColor = ready ? "#2D6AE3" : "#B8B8C0";
    ui.pullSpin.style.transform = "scale(" + (0.72 + 0.28 * prog).toFixed(2) + ") rotate(" + Math.round(h * 6.5) + "deg)";
  }

  function settlePullVisual(holdPx, spinning) {
    var ui = state.ui;
    if (!ui) return;
    ui.pull.className = "ykb-pull anim";
    ui.pullMover.className = "ykb-pull-mover anim";
    ui.pullMover.style.transform = holdPx > 0 ? "translate3d(0," + holdPx + "px,0)" : "translate3d(0,0,0)";
    ui.pull.style.transform = holdPx > 0 ? "translate3d(0,0,0)" : "translate3d(0,-" + PULL_HOLD + "px,0)";
    ui.pull.style.opacity = holdPx > 0 ? "1" : "0";
    ui.pullSpin.style.borderTopColor = "";
    ui.pullSpin.style.transform = "";
    ui.pullSpin.className = spinning ? "ykb-spin go" : "ykb-spin";
  }

  // ---- 手势系统：跟手 1:1 左右换周（边缘阻尼 + 停顿速度归零）+ 非线性阻尼下拉刷新 ----
  function bindGestures(root, ui) {
    var g = {
      active: false,
      mode: "",
      x: 0,
      y: 0,
      dx: 0,
      effDx: 0,
      pull: 0,
      pullReady: false,
      canPull: false,
      inTop: false,
      paneW: 325,
      samples: []
    };

    root.addEventListener("touchstart", function (e) {
      // 第二根手指按下 / 弹层打开：先把进行中的手势归位，避免下拉停在半空
      if (!e.touches || e.touches.length !== 1 || qShadow("#" + MODAL_ID)) {
        if (g.active) finishGesture(true);
        g.active = false;
        return;
      }
      if (g.active) finishGesture(true);
      // 事件直接监听在手指按下的元素上：就算它中途被重画替换掉，后续的移动/松手也不会丢
      watchTarget(e.target);
      if (state.slideAnim) finishSlideNow();
      var t = e.touches[0];
      g.active = true;
      state.gestureBusy = true;
      state.gestureAt = mono();
      g.mode = "";
      g.x = t.clientX;
      g.y = t.clientY;
      g.dx = 0;
      g.effDx = 0;
      g.pull = 0;
      g.pullReady = false;
      g.inTop = !!(e.target && e.target.closest && e.target.closest(".ykb-top"));
      g.canPull = !state.refreshing && !g.inTop && ui.scroll.scrollTop <= 0;
      g.paneW = Math.max(200, ui.panesVp.clientWidth || 325);
      g.samples = [[mono(), t.clientX, t.clientY]];
    }, { passive: true });

    function onMove(e) {
      if (e.__ykbSeen) return;
      e.__ykbSeen = true;
      if (!g.active || !e.touches || e.touches.length !== 1) return;
      state.gestureAt = mono();
      var t = e.touches[0];
      var dx = t.clientX - g.x;
      var dy = t.clientY - g.y;
      g.samples.push([mono(), t.clientX, t.clientY]);
      if (g.samples.length > 8) g.samples.shift();

      if (!g.mode) {
        if (Math.abs(dx) < 7 && Math.abs(dy) < 7) {
          // 顶部往下的前几像素就拦住，别让 WebView 先把这一下当成滚动抢走
          if (g.canPull && dy > 0 && dy >= Math.abs(dx) && e.cancelable) e.preventDefault();
          return;
        }
        if (Math.abs(dx) > Math.abs(dy) * 1.12) {
          g.mode = "h";
          setSidePanesVisible(true);
        } else if (g.canPull && dy > 0 && dy > Math.abs(dx) * 1.15) {
          g.mode = "pull";
        } else {
          g.mode = "v";
        }
      }

      if (g.mode === "h") {
        if (e.cancelable) e.preventDefault();
        g.dx = dx;
        var atLeftEdge = state.selectedWeek <= 1 && dx > 0;
        var atRightEdge = state.selectedWeek >= state.maxWeek && dx < 0;
        var eff = (atLeftEdge || atRightEdge) ? dx * 0.26 : Math.max(-g.paneW, Math.min(g.paneW, dx));
        g.effDx = eff;
        setTracksTransform("translate3d(calc(-33.333333% + " + eff.toFixed(1) + "px),0,0)", "none");
        var previewW = eff < -g.paneW * 0.5 ? state.selectedWeek + 1 : (eff > g.paneW * 0.5 ? state.selectedWeek - 1 : state.selectedWeek);
        renderCorner(Math.max(1, Math.min(state.maxWeek, previewW)));
        return;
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
        if (g.inTop) {
          e.preventDefault();
          return;
        }
        var atTop = ui.scroll.scrollTop <= 0;
        var atBot = ui.scroll.scrollTop + ui.scroll.clientHeight >= ui.scroll.scrollHeight - 1;
        if ((dy > 0 && atTop) || (dy < 0 && atBot)) e.preventDefault();
      }
    }

    function onEnd(e) {
      if (e.__ykbSeen) return;
      e.__ykbSeen = true;
      finishGesture(false);
    }

    function onCancel(e) {
      if (e.__ykbSeen) return;
      e.__ykbSeen = true;
      finishGesture(true);
    }

    var watched = null;
    function watchTarget(el) {
      if (watched === el) return;
      if (watched) {
        watched.removeEventListener("touchmove", onMove, { passive: false });
        watched.removeEventListener("touchend", onEnd, { passive: true });
        watched.removeEventListener("touchcancel", onCancel, { passive: true });
      }
      watched = el && el !== root && el.addEventListener ? el : null;
      if (watched) {
        watched.addEventListener("touchmove", onMove, { passive: false });
        watched.addEventListener("touchend", onEnd, { passive: true });
        watched.addEventListener("touchcancel", onCancel, { passive: true });
      }
    }

    root.addEventListener("touchmove", onMove, { passive: false });

    function finishGesture(cancelled) {
      if (!g.active) return;
      var mode = g.mode;
      g.active = false;
      g.mode = "";
      state.gestureBusy = false;
      finishGestureMode(mode, cancelled);
      if (state.renderPending && !state.slideAnim) {
        state.renderPending = false;
        render();
      }
    }

    function finishGestureMode(mode, cancelled) {
      if (mode === "h") {
        var vx = !cancelled ? releaseVelocity(g.samples, 1) : 0;
        // 停顿后松手（vx===0）需要拖过 42% 屏宽才翻周；连贯轻拂则按速度或 24% 屏宽翻周
        var distRatio = vx === 0 ? 0.42 : 0.24;
        var nextOk = !cancelled && state.selectedWeek < state.maxWeek && (g.dx < -g.paneW * distRatio || (g.dx < -18 && vx < -0.34));
        var prevOk = !cancelled && state.selectedWeek > 1 && (g.dx > g.paneW * distRatio || (g.dx > 18 && vx > 0.34));
        if (nextOk || prevOk) {
          var targetW = state.selectedWeek + (nextOk ? 1 : -1);
          state.userPickedWeek = true;
          haptic("tick");
          var rem = Math.max(0.25, 1 - Math.abs(g.effDx) / g.paneW);
          var dur = Math.round(Math.max(150, Math.min(240, rem * 240)));
          animateToWeek(state.selectedWeek, targetW, g.effDx, dur);
        } else {
          renderCorner(state.selectedWeek);
          setTracksTransform("translate3d(-33.333333%,0,0)", "transform 190ms " + EASE_OUT);
          state.slideAnim = {
            timer: setTimeout(function () {
              finishSlideNow();
            }, 205)
          };
        }
        return;
      }

      if (mode === "pull") {
        if (!cancelled && g.pull >= PULL_TRIGGER) {
          doRefresh();
        } else {
          settlePullVisual(state.refreshing ? PULL_HOLD : 0, state.refreshing);
        }
      }
    }

    root.addEventListener("touchend", onEnd, { passive: true });
    root.addEventListener("touchcancel", onCancel, { passive: true });
  }

  // ---- 页面同步与观察器 ----
  function refreshFromPage() {
    if (!isSchedulePage()) return;
    hydrateFromCache();
    autoStep();
    if (!state.loading && !state.auto.probe && state.xhrCourses !== null) {
      state.viewSemKey = selectSemKey();
    }

    var a = state.auto;
    var list = [];
    if (state.xhrCourses !== null) {
      list = state.xhrCourses;
    } else if (state.cachedCourses && state.cachedCourses.length > 0) {
      list = state.cachedCourses;
    } else if (!a.probe) {
      var tbl = findScheduleTable(document);
      if (tbl) list = parseTableDom(tbl);
      if (list.length > 0 && !state.lastRefresh) markRefreshed();
    }
    if (a.probe && a.mode === "wait" && selectSemKey() === a.probe) {
      var dn = domCourseCount();
      if (dn > 0 || isServerNoSchedule()) {
        autoLog("页面自己查完了（表格里 " + dn + " 门），从接口再取一次");
        a.mode = "send";
        a.since = mono();
        autoPump();
      }
    }
    list = dedupeCourses(list);
    if (state.loading && list.length === 0 && state.courses.length > 0) list = state.courses;
    if (state.loading && !state.sawXhr && list.length > 0 && Date.now() - state.loadingSince > 1500) setTimeout(finishLoading, 0);

    var maxP = PERIOD_COUNT;
    var maxW = 18;
    for (var i = 0; i < list.length; i++) {
      if (list[i].end > maxP) maxP = list[i].end;
      var mw = getMaxWeekFromSet(list[i].weeksSet);
      if (mw > maxW) maxW = mw;
    }
    state.maxPeriod = Math.min(16, maxP);
    state.maxWeek = Math.min(25, maxW);

    if (list !== state.courses) buildColorMap(list);
    state.courses = list;
    state.active = true;

    if (a.done && !a.requeried && !state.userPickedSem && !state.loading && list.length === 0 && state.semCount[selectSemKey()] > 0) {
      a.requeried = true;
      autoLog("有课但没显示出来，再查一次");
      delete state.semCount[selectSemKey()];
      a.done = false;
      a.waited = true;
      a.queue = [selectSemKey()];
      autoStep();
    }

    if (!state.userPickedWeek) state.selectedWeek = autoWeek();
    else state.selectedWeek = Math.max(1, Math.min(state.maxWeek, state.selectedWeek));

    var sig = [list.length, list[0] ? list[0].name + list[0].room : "", readSemesterInfo(), isServerNoSchedule() ? 1 : 0, semKey(), state.selectedWeek, a.probe ? 1 : 0, state.loading ? 1 : 0].join("|");
    if (sig !== state.lastHash || !qShadow("#" + ROOT_ID)) {
      state.lastHash = sig;
      render();
    }
  }

  function scheduleScan() {
    clearTimeout(state.scanTimer);
    state.scanTimer = setTimeout(refreshFromPage, 150);
  }

  function tickMinute() {
    var d = ymd(new Date());
    if (d !== state.lastDay) {
      state.lastDay = d;
      if (!state.userPickedWeek) state.selectedWeek = autoWeek();
    }
    if (!state.ui || state.showOriginal) return;
    if (gestureHolding()) { state.renderPending = true; return; }
    if (!state.slideAnim) {
      syncTopBar();
      // 若正在看本周，每分钟同步一次卡片的上课进度与已下课弱化状态
      var cw = currentWeek();
      if (termPhase(cw) === "in" && state.selectedWeek === cw) {
        syncThreePanes(cw - 1, cw, cw + 1);
      } else {
        updateNowLine();
      }
    }
  }

  function start() {
    state.startedAt = Date.now();
    loadPrefs();
    loadCourseCache();
    installNativeMsgHook();
    installXhrHook();
    state.lastDay = ymd(new Date());
    refreshFromPage();

    setTimeout(refreshFromPage, 400);
    setTimeout(refreshFromPage, 1000);
    setTimeout(refreshFromPage, 2200);
    setTimeout(requestWeekFromApp, 1200);

    if (!state.observer && document.body) {
      state.observer = new MutationObserver(function (mutations) {
        for (var i = 0; i < mutations.length; i++) {
          var target = mutations[i].target;
          if (target && target.id === HOST_ID) continue;
          if (target && target.closest && target.closest("#" + HOST_ID)) continue;
          scheduleScan();
          break;
        }
      });
      state.observer.observe(document.body, { childList: true, subtree: true });
    }

    setInterval(tickMinute, 60000);
    setTimeout(function () {
      if (!state.courses.length && qShadow("#" + ROOT_ID) && !state.showOriginal) render();
    }, 8200);
    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) tickMinute();
    });
  }

  window.__YHKJ_KB_RESCAN__ = refreshFromPage;

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
