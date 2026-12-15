# 技术笔记

接手开发前看这个。按 App 7.09.0202（`com.yhkj.gcxy`，uni-app，`__UNI__54656B9`）写的。功能自己的细节：课表 [schedule.md](schedule.md)，交作业 [homework.md](homework.md)，学习空间未交汇总 [studyspace.md](studyspace.md)。

## 整体结构

```
patch/                      只放会进 App 的东西（服务器按它判断要不要重新打包）
  apply.py                  打补丁：核心 + 每个功能（build.sh 调它）
  release_info.py           生成一键更新用的 dist/latest.json
  core/                     核心：跟具体功能无关
    java/                   我们的 Java 类：ZhgcInjector 注入器、ZhgcSwitch 补丁开关、ZhgcDelta 增量更新、
                            ZhgcPicker + ZhgcPickActivity 网页里一次选多张图片、ZhgcBridge 给网页的 zhgcNative（触感、锁住外层滚动、显示 / 收起键盘）
    smali/                  上面的 Java 生成的 smali（dev/make-smali.sh），apply.py 放进 App
    about.js                「我的 → 关于」页：补丁版本、检查更新、增量更新；补丁设置页
    intranet.js             深信服内网保护修复与启动后台预热（修外网误判、合并认证、等隧道就绪）
    settings.css            补丁设置页的样式
  features/<功能>/          功能补丁，一个功能一个目录
    feature.json            名字、网页脚本、标题事件代码
    schedule/               课表（page.js 盖在教务课表页上，app_week.js 向校历要周次）
    homework/               交作业（page.js 盖在智慧学习的「提交作业结果」页上）
    studyspace/             学习空间（page.js 让智慧学习首页的「未提交/打回」可点开跨课程汇总查看与直达提交）
build.sh                    原版 APK → 解包 → apply.py → 打包 → 对齐 → 签名
dev/                        开发工具和测试：core/ 核心的，<功能>/ 每个功能的，test-all.sh 全部跑一遍
docs/                       这个文件（架构、核心），<功能>.md 每个功能的说明
server/                     更新服务器（Docker）：自己拉代码打包、增量补丁
```

## 补丁怎么进到 App 里

1. **网页**：App 里的网页（教务、各种系统）都用 UTS 写的 webview 组件打开。`apply.py` 在 `MyWebViewClient.onPageFinished` 开头的 `invoke-super` 后面插一句 `ZhgcInjector.inject(view, url)`：每个网页加载完，注入器把 `assets/zhgc/pages.js` 用 `evaluateJavascript` 注进去。
   - `pages.js` 是 `apply.py` 把所有功能的网页脚本（`features/<功能>/page.js`）合起来生成的，各包一层 `try`，一个出错不影响别的。
   - 每个网页脚本自己判断是不是自己的页面（网址、标题、页面内容），不是就什么都不做。
   - 补丁开关关着，注入器就不注入。
2. **App 网页页的标题事件**：`apply.py` 在 `packagesWebpage/webPage/webPage.js` 处理 `i.name==="title"` 的地方后面，插上功能的 `webpage_title` 代码（课表用它向校历要周次）。它跑在 App 里，能用那里压缩后的变量，能调 `uni`、`plus`。
3. **内网自动连接修复（`core/intranet.js`）**：始终插进 `app-service.js`（不依赖 `UPDATE_URL`）。学校的内网探测接口 `atrust-i.cqpue.edu.cn/center-auth-server/connectstatus` 在部分外网下也会返回 `code: 200` 与公网 IP，原版 `Hn()` 只认 `code=="200"` 会误判已在内网、跳过深信服直连教务 `8081` 报 `ERR_CONNECTION_REFUSED`。`intranet.js` 结合深信服原生认证状态（`SFUemSDK.getInstance().getAuthStatus() === "AuthStatusAuthOk"`）与私网 IP 校验，既避免未开深信服时的外网误判，也避免 `uni.request` 复用旧连接池导致重复转圈；App 启动初始化深信服后若不在真内网则后台静默预热，点击内网应用时已认证直接 0ms 秒开、预热在途则复用同一次认证。受「补丁功能」总开关控制。
4. **「我的 → 关于」页**（只在设置了 `UPDATE_URL` 时）：`app-service.js` 最前面插 `core/about.js`，再改关于页：版本号、「检查更新」、下面加一行「补丁设置 ›」；再注册我们的「补丁设置」页（见「补丁设置」）。
5. **我们的 Java 类**（`core/java/`）放进 `MyWebViewClient` 所在的 smali 目录（classes3，离 dex 上限还远）。改了 Java 要运行 `dev/make-smali.sh`（javac → d8 → apktool 反编译）重新生成 `core/smali/`，一起提交。
6. **网页选文件**：App 原来的选文件（`MyWebChromeClient.onShowFileChooser`）一次只能选一个、打开通用的文件选择器。`apply.py` 在它开头（注解后面）插 `ZhgcPicker.open(webView, callback, params)`：网页要的是「多选 + 只要图片」（`<input type="file" accept="image/*" multiple>`）时由我们接管，打开 `ZhgcPickActivity`（透明的中转页面，`apply.py` 登记在 `AndroidManifest.xml` 里）：安卓 13 起用系统照片选择器，更早的用 `ACTION_GET_CONTENT` + 多选。别的情况、补丁开关关着，还走 App 原来的。功能的网页脚本只要用标准的 `<input type="file" multiple>`。
7. **给网页的接口 `window.zhgcNative`**（`ZhgcBridge`）：`apply.py` 在 `UtsWebviewComponent` 里 App 注册 `jsAndroid` 那一句后面插 `ZhgcBridge.attach(webview)`。现在有 `haptic(kind)` 系统触感、`lockScroll(on)` 键盘弹出时别让 App 外层的滚动容器抢网页的滑动、`keyboard(show)` 显示 / 收起键盘（见 [homework.md](homework.md)「键盘、滑动、震动」），`version()` 现在是 3。只能震一下、改窗口的键盘模式、显示 / 收起键盘，别的做不了。

## 怎么加一个功能

1. 新建 `patch/features/<名字>/feature.json`：

   ```json
   { "name": "作业", "page": "page.js", "webpage_title": "app_xxx.js" }
   ```

   `page`、`webpage_title` 都可以没有。`apply.py` 会按目录名的顺序把它们打进去，打包时会列出有哪些功能。
2. **`page.js`**：注进 App 打开的每个网页。
   - 一开头先判断是不是自己的页面，不是就什么都不做；全部代码包在一个函数里，不要漏出全局变量。
   - 用 Shadow DOM 画自己的界面，盖在原网页上面，不要弄坏原网页；原网页的按钮、表单还在下面，可以直接用。
   - 数据从学校接口拿（钩 `XMLHttpRequest`），用的是用户自己的登录状态。
   - 不弹窗，加载只转圈，界面不要「AI 味」（见 [schedule.md](schedule.md)「界面约定」）。
3. **`webpage_title`**（需要在 App 里做事时）：插在压缩代码中间，写法限制见课表的 `app_week.js` 开头：只能整行 `//` 注释，每条语句自己写分号，用到的压缩变量名（`i`、`t`、`re`、`Yi`、`go`、`mo`）App 更新后可能会变。一开头要先看补丁开关（照抄 `app_week.js`）。
4. 开发工具、模拟页、测试放 `dev/<名字>/`，测试文件叫 `test-*.mjs` / `test-*.py`，`dev/test-all.sh` 会自动跑；说明写 `docs/<名字>.md`。
5. 改了 App 就把 `VERSION` 加一（加功能加第二位）。

现在还没有的（以后要的话再加）：每个功能自己的开关、网页和 App 之间正式的通信（现在只有课表用的 `receiveMsgFromNative` 和改标题这两个办法，见 [schedule.md](schedule.md)）。

## 补丁设置

「我的 → 关于」里「检查更新」下面一行「补丁设置 ›」，点进我们自己的页面「补丁设置」，现在有两个开关（另外藏着一个「网页调试」）：

- **补丁功能**：一键打开 / 关闭**所有功能补丁**。关掉以后注入器不注入网页（课表页是学校原来的样子），功能的 `webpage_title` 代码也不干活（不向校历要周次）。下次打开网页生效。
  - 补丁版本、检查更新、设置页本身不归它管：关掉了照样能更新，也能再打开。
  - 状态存在 SharedPreferences `zhgc_patch` 的 `enabled`（默认 `true`，读不到也当打开），Java 类 `com.zhgc.patch.ZhgcSwitch`（`patch/core/java/ZhgcSwitch.java`）：注入器 `ZhgcInjector` 一开头调 `ZhgcSwitch.enabled(WebView)`；功能的 `webpage_title` 代码（课表的 `app_week.js`）、`about.js` 用 `plus.android.importClass("com.zhgc.patch.ZhgcSwitch")` 调 `enabled(Context)` / `set(Context, boolean)`（Context 用 `plus.android.runtimeMainActivity()`），出错都当开着。
  - **以后加新的功能补丁，开始干活前都要先看这个开关**（注入器已经替网页脚本看过了）。
- **接收测试版**：打开以后检查更新也看测试版（`test/latest.json`），默认关。只有 `about.js` 用，存在 App 自己的存储 `uni.setStorageSync("zhgc_patch_beta", true)`。
- **网页调试**（开发者用，藏着）：设置页最下面一行小字是补丁版本号，连点 7 次（每下间隔不超过 1.5 秒）多出这一行，以后一直显示（`zhgc_patch_dev_shown`）。打开后 App 里的网页可以在电脑上查看（见「调试」），默认关。
  - 存在 SharedPreferences `zhgc_patch` 的 `devtools`，`ZhgcSwitch.devtools(Context)` / `setDevtools(Context, boolean)`；改了马上生效（在主线程调 `WebView.setWebContentsDebuggingEnabled`），注入器每次注入时也按它同步一次（只关我们自己打开的）。不归「补丁功能」管。
  - 开着也只有手机开了 USB 调试、而且允许过那台电脑才能看，用完关掉。
- 切换后不写任何提示；没存上就把开关拨回去。

设置页是怎么加进 App 的（只在设置了 `UPDATE_URL` 时，`apply.py` 的 `patch_about`）：

- 路由：`app-config-service.js` 的 `__uniRoutes` 里，紧跟着关于页（`ROUTE_ANCHOR`）加一条 `packagesMy/my/zhgcSettings/zhgcSettings`，标题栏「补丁设置」。`__uniConfig.pages` 是空的，路由只看 `__uniRoutes`。
- 页面：`app-service.js` 里紧跟着关于页的 `__definePage(…aboutApp…, H6)`（`DEFINE_ANCHOR`）注册 `__definePage(设置页, __YHKJ_UPD__.settingsPage())`。组件在 `about.js` 的 `settingsPage()`：用全局 `Vue` 的 `reactive`、`createElementVNode` 手写渲染函数，开关是 App 内置的 `switch`。
- 样式：打开页面时 App 自己用 `<link>` 加载「页面路径.css」，`apply.py` 把 `patch/core/settings.css` 复制过去。样子照着关于页（白色圆角卡片、一行 3.5rem、细线），文字定宽（按最长的名字），开关排成一列。
- 注意 App 的样式类：`flex` 只是 `display:flex`；`flex-vc` 是**竖排**居中、`flex-sb` 是两头分开（以前用错过 `flex-vc`）。
- 关于页「补丁设置 ›」那一行照抄「检查更新」那一行（`ABOUT_ROW`），点了 `uni.navigateTo` 进设置页。

我们的 Java 类（`patch/core/java/`）不管有没有设置 `UPDATE_URL` 都会放进 App（注入器本身就是其中之一）；改了 Java 要运行 `dev/make-smali.sh` 重新生成 `patch/core/smali/`。

## 一键更新（可选，见 server/README.md）

- 服务器上的容器（`server/server.py`）每 3 分钟 `git ls-remote` 看一次仓库：`main` → 正式版（`www/latest.json`），`test` → 测试版（`www/test/latest.json`，版本后面带「测试版」，`apk` 写成 `test/…`）。打包就是在容器里跑仓库的 `build.sh`，环境变量传 `UPDATE_URL`（= `PUBLIC_URL`）、签名文件、`PATCH_LABEL`。`test` 跟 `main` 是同一个提交（已经合并）时撤下测试版。
- 连 GitHub（`git ls-remote`、`git fetch`）走 `git_net`：网络问题（超时、连不上、解析不了域名……见 `NET_WORDS`）每轮最多试 `GIT_TRIES`（3）次，还不行抛 `NetError`，状态里记 `net`（连续几次），管理页显示成橙色「连不上 GitHub」，隔 1、2……分钟（最多 `POLL`）再试；别的错误（地址写错、仓库不存在）直接算出错（红色）。测试：`dev/core/test-server.py`。
- 只在 `PUBLIC_URL` 的路径下面提供文件，路径就是访问口令。网页分两个：
  - 下载页（首页，`server/page.html`）给普通用户：读 `info.json`（只有正式版的版本、大小、安装包地址），写着怎么装。`info.json` 的 `setup` 为真（还没有管理员账号）时，最上面显示「设置管理员账号」，`POST admin/setup` 成功就顺便登录、跳到管理页。
  - 管理页（`admin/`，`server/admin.html`）：管理员账号存在 `data/admin.json`（`user`、`salt`、PBKDF2 的 `hash`），第一次打开网页时设置（`setup_account`：已经有了就 409，用硬链接保证同时设置只有一个成功；坏了就不让设置，写原因叫删掉重设）。登录是 `POST admin/login`，成功给一个签名 cookie（`过期时间.HMAC`，密钥 = `data/admin.key` + 账号和密码哈希，所以重新设置账号以前的登录就失效；`HttpOnly`、`SameSite=Strict`；**不写 `Path`**，浏览器按实际打开的地址存成 `…/admin`，前面换了短链接、反向代理改了路径前缀也能用；`Secure` 看这次是不是 https 打开的——`X-Forwarded-Proto` 或页面的 `Origin`，不看 `PUBLIC_URL`，不然 `PUBLIC_URL` 写 https、实际用 http 打开就存不下）。`admin` 跳 `admin/` 用相对地址。刚登录完管理页还说没登录，页面明说「浏览器没存下登录状态」。没登录时 `admin/status.json` 回 401，带 `setup`（该设置账号）/ `broken`（admin.json 坏了的原因），页面按它显示登录框、设置账号或原因。改用户名、密码是 `POST admin/account`（`user` / `old_password` + `password`，`change_account`）：已经登录了，改用户名直接改；改密码要旧密码对，旧密码输错回 403（不是 401，页面不会跳回登录框）、跟登录共用输错次数；改完给这个浏览器发新 cookie，别的登录都作废。`admin/` 下面别的都要登录：每几秒读一次 `admin/status.json`，显示正在做什么、上次检查的结果、两个版本、打包失败的原因（完整日志在 `admin/logs/…`）；「马上检查」是 `POST admin/check`。管理页的 POST 只收 JSON（别的网站的表单发不了，挡跨站请求）。同一个 IP 15 分钟里输错 5 次先不让试。
  - App 用的 `latest.json`、安装包、`patches/` 还是谁都能拿（知道路径就行）。
- **学校接口地址**（`school_base()`）：默认 `https://i.cqpue.edu.cn`。学校只认某些 IP 的时候，换成另一台服务器上反向代理到学校的地址（`.env` 的 `SCHOOL_API_BASE`，或者管理页里改，存在 `data/settings.json`，以管理页的为准）。版本接口的 `androidUrl` 在学校域名下面的话也跟着换。改了以后马上问一次学校（`try_school`），状态里记 `school_error`。测试：`dev/core/test-server-web.py`（假的学校在本机）。
- **什么时候重新打包**：拉到新提交后算「打包输入指纹」：git 里会进 App 的文件（除了 `docs/`、`dev/`、`server/`、`.github/`、`*.md`、`LICENSE`、`.gitignore`、`local.conf.example`，别的都算，包括以后新加的）+ 原版 APK + 打包设置（`PUBLIC_URL`、签名文件、别名、apktool 版本）。跟上次打包的一样就不打，只在页面上写一句；测试版的指纹跟正式版一样也不单独出。同一个指纹打包失败过不会反复重试，点「马上检查」会再试一次。
- **打完才记**：每个版本的 `head`（看过的提交）只在打完包（成功或失败）、或者确定不用打的时候才记下来；打包时服务器重启了，下次会重新打。重启时（`load_state`）发现「记了看过、却没打完也没说明」的（以前的版本留下的），清掉重新处理。「马上检查」（`force_recheck`）把每个版本都重看一遍，打包用的东西没变就还是不打。

- `local.conf` 里有 `UPDATE_URL` 时，`apply.py` 把 `patch/core/about.js` 插到 `app-service.js` 最前面（`/*YHKJ-UPD-START*/…END*/`），定义全局的 `__YHKJ_UPD__`，再改「我的 → 关于」页（`packagesMy/my/aboutApp`，组件里的响应式对象叫 `o`）两处：
  - `showModal:()=>{n.value.open("about")}`（点「检查更新」）→ 调 `__YHKJ_UPD__.click(o)`
  - `o.versionName=e.appWgtVersion,`（打开页面时设版本号）→ 后面加 `__YHKJ_UPD__.mount(o)`
  - 状态都写在 `o.versionName` 里（页面显示「版本：V」+ 它）。只有点「检查更新」发现新版时用 `uni.showModal` 问一下「发现新版本 v1.4.1 正式版（186 KB），现在更新吗？」（正式版、测试版版本号可能一样，所以都写出来），点「更新」才下载。
- **每次打包会变的东西**（更新地址、版本号、打包编号）写在 `www/zhgc-patch.json`，`about.js` 运行时用 `plus.io` 读 `_www/zhgc-patch.json`。别再写进 `app-service.js`：它压缩后将近 1 MB，每次都变的话增量补丁就大了。
- **增量更新**：
  - 服务器（`server/zdelta.py`）发布新版时，给 `www/`、`www/test/` 里留着的最近 6 个旧安装包各做一个补丁 `patches/<旧包 SHA-256 前 16 位>-<编号>.zdelta`，生成完自己还原一遍核对，写进 `latest.json` 的 `patches`（旧包 SHA-256 → 文件、大小）。
  - 格式 ZDLT1（APK 是 zip，按文件比）：一样的文件写成「从旧包复制」，变了的文件、签名块、目录写成新内容（zlib）。详细见 `patch/core/java/ZhgcDelta.java` 开头。
  - 手机上：`plus.android.importClass("com.zhgc.patch.ZhgcDelta")`，`runtimeMainActivity().getPackageCodePath()` 拿到已装的 APK，后台算 SHA-256（`hashAsync` / `selfSha`），有对应补丁就下补丁，`applyAsync` 后台还原到 `_doc/update/zhgc-patch-<编号>.apk`，`status()` 是 `ok` 才安装。哪一步不行都改为下完整安装包。
  - Java 类的源码是 `patch/core/java/ZhgcDelta.java`，改了要运行 `dev/make-smali.sh`（javac → d8 → apktool 反编译）重新生成 `patch/core/smali/`，一起提交。`apply.py` 把它放进 `MyWebViewClient` 所在的 smali 目录（classes3）。
  - 大小（5 Mbps）：只改课表页约 190 KB（0.3 秒）；改了 `about.js` / 课表的 `app_week.js` 约 1 MB；改了 smali 约 2.5 MB（classes3.dex 整个变）；完整包 37 MB（1 分钟）。apktool 每次打包都把当前时间写进文件头，所以 1000 多个文件头总是不一样，占了补丁里大约 50 KB。
- 下载、安装用 App 自带的 `plus.downloader.createDownload(…, {filename:"_doc/update/"})` 和 `plus.runtime.install`，跟 App 自己的升级（`components/changeVersion.vue`）一样。App 有 `REQUEST_INSTALL_PACKAGES` 权限，`usesCleartextTraffic="true"`，所以服务器用 http 就行。
- **版本号**：仓库根目录的 `VERSION`（`1.0.0` 这样）。改了 App 就加一：修 bug 加第三位，加功能加第二位。测试版显示「v1.1.0 测试版」。关于页写「补丁 v1.0.0」，网页上另外显示打包时间。
- **新旧怎么比**：手机问 `latest.json`（补丁设置里打开了「接收测试版」的话还有 `test/latest.json`），比 `[主, 次, 修订, 正式版 1 / 测试版 0, 打包编号]`，装比自己新的里面最新的。打包编号 = 打包时间 `yyyymmddHHMMSS`。所以：版本号大的优先；同一个版本号，正式版比测试版新；再一样比打包时间（测试版改了几次、忘了改版本号都能更新）。测试的时候 `test` 分支要先把版本号加一，不然装着正式版的手机不会更新到测试版（服务器管理页会提醒）。`_doc/update/` 里已经装上的旧安装包（编号 ≤ 自己）打开关于页时删掉。
- 安全靠安卓的签名校验：只有同一个 `local-patch.keystore` 签的 APK 能覆盖安装。

## App 更新以后

服务器每小时问一次学校官网，出了新版本会自己下载、先用它打测试版（正式版不动），打好了在服务器管理页点「用新版发正式版」才换，见 [server/README.md](../server/README.md)。测试版打包失败，就是补丁要跟着改：

1. 从手机导出新的 `base.apk`（或者从学校官网下），运行 `./build.sh`。
2. `apply.py` 报「出现 0 次」时，用 `build/decoded/` 里新解包出来的文件找新的插入位置，改 `apply.py` 里对应的常量：
   - **smali**（`SMALI_ANCHOR`）：`smali*/uts/sdk/modules/appWebview/MyWebViewClient.smali` 里 `onPageFinished` 开头的 `invoke-super`。
   - **webPage.js**（`WEB_ANCHOR`）：搜 `getEvaluateData(`，里面处理 `i.name==="title"` 的那段（会调 `uni.setNavigationBarTitle`）。
   - **app-service.js**（`INTRANET_*`、`ABOUT_CLICK`、`ABOUT_MOUNT`、`ABOUT_ROW`、`DEFINE_ANCHOR`）：搜 `SFUemSDKFun.js` 找深信服内网探测、注销、认证、初始化和 `VIRTUAL_LINK_AUTO_ON_OFF_LINE` 打开前检查；搜 `aboutApp-version` 找关于页组件里的 `showModal`、`o.versionName=e.appWgtVersion` 和「检查更新」那一行；再搜 `__definePage("packagesMy/my/aboutApp/aboutApp"`（后面的组件变量名 `H6` 会变）。
   - **app-config-service.js**（`ROUTE_ANCHOR`）：`__uniRoutes` 里关于页那一条。
3. 压缩后的变量名可能变，要同步改功能的 `webpage_title` 代码（课表的 `app_week.js`，见 [schedule.md](schedule.md)「App 校历这条链路」）。
4. `./dev/test-all.sh` 跑通（`dev/core/test-apply.py` 会拿新解包的 App 检查每个插入点），再装手机看课表「调试信息」里的 App 诊断。
5. 改好推到 `test` 分支，服务器用新版的学校 App 再打一次测试版。手机上一键更新照样能装（签名没变，学校的版本号更大），只是要下载整个安装包。

## 调试

- 每个功能自己的调试办法见 `docs/<功能>.md`（课表：右上角「···」→「调试信息」）。
- 电脑上：`dev/` 里有各个功能的模拟页（见 [dev/README.md](../dev/README.md)），`./dev/test-all.sh` 跑全部测试。
- **在手机上看 App 里的真实网页**（做新功能时看学校网页的结构、发了什么请求）：补丁设置页连点最下面的版本号 7 次，打开「网页调试」。
  手机开 USB 调试插电脑，Chrome 打开 `chrome://inspect`；或者 `adb forward tcp:19222 localabstract:webview_devtools_remote_<App 的进程号>`，再用 DevTools 协议（`http://127.0.0.1:19222/json` 列出网页）。
  学校的网站（比如 `ijx.cqpue.edu.cn`）电脑上可能连不上，网页的脚本用 DevTools 的 `Debugger.getScriptSource` 从手机上读。用完把「网页调试」关掉。
