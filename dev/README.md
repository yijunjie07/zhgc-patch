# 开发工具

```
dev/
  test-all.sh        全部测试：语法检查 + 下面每个目录里的 test-*（提交前跑一次）
  serve.mjs          本地预览服务器
  make-smali.sh      patch/core/java/ → patch/core/smali/
  core/              核心的测试
    test-about.mjs   patch/core/about.js：检查更新、版本号比较、增量更新、补丁设置页（补丁功能、接收测试版）、出错、清旧安装包
    test-apply.py    patch/apply.py：拿 build/decoded 打补丁，检查每个插入点、语法、重复执行
    test-delta.py    增量补丁：server/zdelta.py 生成/还原、ZhgcDelta.java 还原、patch/core/smali/ 是不是最新
    test-server.py   更新服务器连 GitHub：重试、连不上显示成橙色、多久再试、地址写错才算出错
  schedule/          课表
    mock.html        假的正方「学生课表查询」页 + kb-*.json 假数据
    preview.html     手机大小的预览 + 场景按钮
    shot.mjs         无头 Chrome 模拟手机：截图、自动操作
    test-app-week.mjs  课表的 app_week.js：向校历要本周
    test-schedule.mjs  课表的 page.js：跟手换周、下拉刷新、详情周次跳周、多级面板、一键切学期、自动找学期
  homework/          交作业
    mock.html        假的智慧学习「提交作业结果」页（只模拟 page.js 用到的组件和登录凭证）
    test-homework.mjs  无头 Chrome + 假的上传接口：编辑（格式、链接、光标、撤销）、工具面板和自定义、选图和上传进度、失败重试、提交、草稿、读回以前的内容
  studyspace/        学习空间（未提交 / 打回汇总）
    mock.html        假的智慧学习「学习空间」首页与活动子页
    test-studyspace.mjs  无头 Chrome + 假接口：入口高亮、跨课程汇总过滤、打回原因展示、跳转与交完返回自动刷新、下拉刷新、缓存秒开
```

需要 Node.js 22 以上（用到内置的 `WebSocket`）和 Google Chrome；`test-delta.py`、`make-smali.sh` 还要 JDK、Android SDK（build-tools、platforms）和 apktool。

## 测试

```bash
./dev/test-all.sh                                 # 全部
python3 dev/core/test-delta.py 旧.apk 新.apk     # 再拿两个真的 APK 测增量补丁，打印补丁大小
```

以后加功能：测试放进 `dev/<功能>/test-*.mjs` 或 `test-*.py`，`test-all.sh` 会自动跑（见 [docs/NOTES.md](../docs/NOTES.md)「怎么加一个功能」）。

改了 `patch/core/java/` 里的 Java（注入器、补丁开关、增量更新、选图片、给网页的接口）以后运行 `./dev/make-smali.sh`，重新生成 `patch/core/smali/`，一起提交。

更新服务器（`server/server.py`）不用 Docker 也能在本机跑，见 [server/README.md](../server/README.md) 最后一节。

## 课表的模拟页

不用每次打包装手机。`dev/schedule/mock.html` 是一个假的正方「学生课表查询」页：加载完以后注入 `patch/features/schedule/page.js`，跟 App 里的流程一样。学年下拉框跟学校的一样，从 2030-2031 排到 2018-2019；查询用 POST，学年学期放在请求体里。课程数据是假的：`kb-2026-3.json`、`kb-2025-12.json` 有课，其他学期返回 `kb-empty.json`（空列表，页面上显示「尚无您的课表」）。`kb-2025-12.json` 里的 `rqazcList` 格式是猜的（`{rq, zc, xqj}`），学校实际返回的是空列表。

### 预览

```bash
node dev/serve.mjs    # 打开 http://127.0.0.1:18765/dev/schedule/preview.html
```

手机大小（357×700）的课表 + 场景按钮。鼠标左右拖 = 换周，在课表顶部往下拖 = 下拉刷新，滚轮上下滚。

### 截图、自动操作

用无头 Chrome 模拟手机（默认 357×700、触屏，`W=390 H=844` 可以改）：

```bash
node dev/schedule/shot.mjs 'now=2026-12-03T14:20&app=14' /tmp/kb shot:main
node dev/schedule/shot.mjs 'now=2026-12-03T14:20&app=14' /tmp/kb click:#ykb-wk-next text:next click:#ykb-wk-pick shot:picker
```

模拟页参数：

| 参数 | 作用 |
|---|---|
| `now=2026-12-03T10:00` | 假装现在是这个时间 |
| `app=14` | 模拟 App 传来「第14周」 |
| `appts=2026-11-26T09:00` | App 存周次的时间（默认 = now）；`appnots=1` 模拟旧版 App 不带时间 |
| `applate=14` | 模拟 App 第一次的消息丢了，只在网页标题变化时才发「第14周」 |
| `appdbg=文字` | 模拟 App 发来一条诊断消息 |
| `delay=3000` / `delay0=3000` | 刷新、查询时 / 第一次加载时，教务晚这么多毫秒才返回（请求马上发出，本地服务器按 `?sleep=` 晚回） |
| `term=2026-3` | 页面默认学期（`term=2029-3` 模拟学校默认选了还没到的学年） |
| `refail=1` | 第一次加载正常，之后的刷新、查询都失败（服务器回 404，模拟断网或教务挂了） |
| `early=1` | 页面自己的第一次查询在脚本注入前就发出去了（脚本钩不到这次请求） |
| `dom=1` / `domweeks=2-3周` | 像正方一样把课画成表格；表格里的周次换成这个（模拟读页面表格读错） |
| `busy=1` | 查询没回来之前「查询」按钮是禁用的，这时点了没反应（配合 `delay0=2000` 模拟刚打开时页面还在查） |
| `prefs=<json>` / `oldprefs=<json>` | 预置新版 / 旧版（v3）设置 |
| `mouse=1` | 鼠标拖动转成触摸事件（预览页会加） |

`dev/schedule/shot.mjs` 的步骤：

| 步骤 | 作用 |
|---|---|
| `shot:名字` | 截图，存成 `<输出前缀>-名字.png` |
| `text:名字` | 打印课表和弹层上的文字 |
| `click:选择器` / `select:选择器=值` | 在课表浮层（Shadow DOM）里点击 / 选下拉框 |
| `swipe:left` / `swipe:right` | 手指左右滑 |
| `pull:像素` + `release` | 手指往下拉（不松手）/ 松手 |
| `mdrag:x0,y0,x1,y1` | 鼠标拖动（测 `mouse=1`） |
| `scroll:像素` / `wait:毫秒` | 滚动课表 / 等待 |
| `prefs` / `eval:js` | 打印设置 / 执行一段 JS |
