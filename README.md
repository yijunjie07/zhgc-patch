# zhgc-patch

给「智慧重工程」App 打补丁：App 里不好用的页面，在上面盖一层自己做的界面。一个功能一个目录（`patch/features/`），以后接着加。

## 功能

**课表**：教务系统的「学生课表查询」页，见 [docs/schedule.md](docs/schedule.md)

- 打开就是本周，自动从学校校历拿周次；左上角显示月份，每天显示日期，今天标「今」
- 左边是作息表（1–13 节的上下课时间），今天那一列有「现在」时间线
- 左右滑动换周，点「第 N 周」选周；下拉刷新（回到本周）
- 课程块实色、一屏放下一天；点开看时间、教室、老师、周次
- 加载时只转圈，不弹窗，也不会把课表清空

**交作业**：「智慧学习」里的提交作业页，见 [docs/homework.md](docs/homework.md)

- 样子参考 fluxdo 的回复框，功能照学校原来的编辑器：格式、标题、列表、引用、颜色、链接、表格…
- 从相册一次选多张图片；上传前可以调压缩质量、打码、裁剪旋转；每张显示上传进度，没传上的点一下重试
- 只有点正文才弹键盘，点工具不弹；没交的自动存草稿，没交上会提示，草稿留着

**学习空间（未提交 / 打回汇总）**：「智慧学习」首页，见 [docs/studyspace.md](docs/studyspace.md)

- 首页统计卡里的「未提交/打回」（及「应提交」）可直接点开，跨课程汇总本学期所有未提交、仅存草稿和被打回的作业
- 被打回的作业直接显示老师的打回原因；点一下直达作业详情或批改重交页，交完返回自动刷新

**所有功能共用**：补丁设置（一键关掉所有功能）、一键更新，见下面。

做法：拿原版 APK，用 apktool 解包，打上 `patch/` 里的补丁，再打包签名。App 打开网页时注入功能补丁的脚本，在原网页上面盖一层自己的界面；要 App 配合的（一次选多张图片、震动、键盘）放在核心的 Java 类里。**这个仓库不包含原 App 的任何代码和安装包。**

## 需要的工具

| 工具 | 用途 | 测试过的版本 |
|---|---|---|
| [apktool](https://apktool.org/) | 解包 / 打包 APK | 3.0.3 |
| JDK（`keytool`） | 生成签名文件 | 21+ |
| Android SDK build-tools（`zipalign`、`apksigner`） | 对齐、签名 | 36 / 37 |
| Python 3 | 打补丁 | 3.9+ |
| Node.js 22+、Google Chrome | 只有 `dev/` 里的预览和测试要用 | 26 |

macOS 上：`brew install apktool`，build-tools 用 Android Studio 的 SDK Manager 装。

## 准备原版 APK

放在仓库根目录，文件名 `base.apk`。两种办法：

**从学校官网下载**：打开 [App 下载页](https://i.cqpue.edu.cn/new-office-hall-pc/#/app-download) 下载安卓版。页面上的链接来自这个接口的 `androidUrl`，页面显示不出来的时候直接看接口：

```bash
curl -s https://i.cqpue.edu.cn/business-center-front/cConfigInfo/getLatestVersion
# {"content":{"version":"V7.09.0202","androidUrl":"https://…/7.09.0202-智慧重工程__….apk", …}}
```

**从自己手机导出**：

- 有电脑：手机开 USB 调试，`adb shell pm path com.yhkj.gcxy` 拿到路径，再 `adb pull <路径> base.apk`。
- 没电脑：用手机上能提取安装包的 App（比如 MT 管理器的「安装包提取」）导出「智慧重工程」，再传到电脑上。

补丁是按 **7.09.0202** 做的，这个版本的 SHA-256 是：

```
a61d3f81a428aec09cd9fe2ce7b1d11f4ea57b9c1545baa4db04e71933d141bd
```

可以用 `shasum -a 256 base.apk` 核对。版本不一样的话，可能要更新插入位置（见 [docs/NOTES.md](docs/NOTES.md#app-更新以后)）。

## 打包和安装

```bash
./build.sh                 # 输出 dist/zhgc-patch.apk
adb install -r dist/zhgc-patch.apk
```

- 第一次运行会在根目录生成签名文件 `local-patch.keystore`。**以后一直用它**，换了签名手机上就没法覆盖安装；别删，也别提交。
- 签名跟官方版不一样，第一次装要先卸载官方版（要重新登录）。

### 补丁设置

App 里 **我的 → 关于 → 补丁设置**：
- **补丁功能**：一键打开 / 关闭所有功能补丁，关掉以后课表、交作业这些页面都是学校原来的样子，再打开就恢复。补丁版本、检查更新和设置页本身一直都在。
- **接收测试版**：打开以后检查更新也会装测试版（`test` 分支打的），默认关。
- 开发者用：连点设置页最下面的补丁版本号 7 次，会多出「网页调试」开关，打开后可以在电脑上（`chrome://inspect`）查看 App 里的网页。

### 一键更新（可选）

有自己的服务器的话，可以在上面跑一个 Docker 容器：它自己从 GitHub 拉代码打包（`main` 分支是正式版，`test` 分支是测试版），手机上 **我的 → 关于 → 检查更新** 就能装新版，不用再传安装包。见 [server/README.md](server/README.md)。

## 开发

补丁分成核心（`patch/core/`：注入器、补丁开关、一键更新、给网页用的 App 接口）和功能（`patch/features/<功能>/`，现在有课表、交作业）。加新功能：在 `patch/features/` 下面建一个目录，步骤见 [docs/NOTES.md](docs/NOTES.md)「怎么加一个功能」。

改功能主要改它的 `page.js`，每个功能都有假页面，不用每次都打包装手机。课表有预览页：

```bash
node dev/serve.mjs         # 打开 http://127.0.0.1:18765/dev/schedule/preview.html
```

预览页里有一个跟手机一样大（357×700）的课表，右边能切换场景：上课中、网络慢、没认出本周、寒假……鼠标拖动当手指用。数据是假的。

```bash
node dev/schedule/shot.mjs 'now=2026-12-03T14:20&app=14' /tmp/kb shot:main   # 课表：无头 Chrome 截图
node dev/homework/test-homework.mjs                                         # 交作业：假的提交页 + 假的上传接口
./dev/test-all.sh                                                           # 全部测试（提交前跑一次）
```

更多见 [dev/README.md](dev/README.md)。接手开发前建议先看 [docs/NOTES.md](docs/NOTES.md)（整体结构、补丁怎么进到 App 里、怎么加一个功能、App 自己的几个坑），每个功能的细节在 `docs/<功能>.md`（[课表](docs/schedule.md)、[交作业](docs/homework.md)）。

## 目录

```
patch/                   只放会进 App 的东西
  apply.py               打补丁：核心 + 每个功能
  release_info.py        生成一键更新用的 dist/latest.json
  core/                  核心（跟具体功能无关）
    java/                Java 类：ZhgcInjector 注入器、ZhgcSwitch 补丁开关、ZhgcDelta 增量更新、
                         ZhgcPicker 网页里一次选多张图片、ZhgcBridge 给网页的接口（震动、键盘）
    smali/               上面的 Java 生成的（dev/make-smali.sh）
    about.js             「我的 → 关于」：补丁版本、检查更新；补丁设置页（settings.css 是它的样式）
  features/
    schedule/            课表：feature.json、page.js（课表页面）、app_week.js（向校历要本周）
    homework/            交作业：feature.json、page.js（智慧学习的提交作业页）
build.sh                 原版 APK → 解包 → 打补丁 → 打包 → 对齐 → 签名
VERSION                  补丁的版本号（改了 App 就加一）
local.conf.example       在 Mac 上打包时也要一键更新的话，写更新地址（复制成 local.conf）
dev/                     test-all.sh 全部测试；core/ 核心的测试；<功能>/ 每个功能的模拟页和测试
docs/                    NOTES.md 架构和核心；<功能>.md 每个功能（schedule.md 课表、homework.md 交作业）
server/                  一键更新的服务器（Docker）：自己拉代码打包，给 App 提供新版和增量补丁
```

## 说明

- 这是个人项目，跟学校、App 开发商都没有关系。
- 仓库里只有补丁和工具。原版 APK 请从自己手机导出；打包出来的 APK 自己用，不要上传或分发。
- 补丁只换界面：数据还是学校系统给的，用的是你自己的登录状态。课表只看不改；交作业最后还是调学校页面自己的提交，跟在原来的页面上点提交一样。

## 许可

[MIT](LICENSE)（只适用于本仓库里的代码）
