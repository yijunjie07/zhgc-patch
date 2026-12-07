# 学习空间（未提交 / 打回作业汇总）

「智慧学习」（`https://ijx.cqpue.edu.cn/integration_platform/studentApp.html`）首页「学习空间」（`#/index`）顶部统计卡里有「应提交」和「未提交/打回」两个数字（来自 `GET /educationFront/studySpace/getTeachingEventStatistics`），但学校移动端没有做汇总页——想知道哪一门课有作业没交或被老师打回，只能把十几门课一门门点进去翻「课程作业」。

补丁（`patch/features/studyspace/page.js`）把首页的「未提交/打回」（以及「应提交」）变成可点击入口：

- 首页「未提交/打回」数量大于 0 时数字标红，文字旁带 `›`；点一下滑入「未提交 / 打回」汇总页（点「应提交」则直接打开「全部」Tab）。
- 自动跨课程拉取当前学期的所有应交作业，分三个 Tab：**未提交/打回**、**已打回**、**全部**。
- 待处理列表按紧急程度排序：**已打回**（`RETURN`）→ **已保存未交**（`SAVE`，存了草稿还没点正式提交）→ **进行中的未提交**（按截止时间从近到远，24 小时内标红提醒）→ **已截止未交**。
- 被打回的作业会自动拉取并直接显示**老师的打回原因**，右侧带「批改/重交 ›」直达批改与重做页；点任意作业整行则跳进该作业的活动详情页（查看作业要求与附件，再点提交进入我们的交作业页）。
- 在详情页或交作业页操作完点返回，自动回到汇总列表并静默刷新列表与首页统计数字；再按一次返回（App 顶栏 `<`、安卓侧滑返回或页面左上角 `‹`）回到学习空间首页。
- 本地按学期缓存（`localStorage` 的 `zhgc_ss_hw_v1`，留最近 4 个学期），二次点开 `0ms` 秒出列表，后台静默同步；支持顶部阻尼下拉刷新，全流程不弹窗。

## 怎么做的

- **找首页组件**：在 `#/index` 从 `.lear-sapce-index-box`（或 `#appMobile`）的 `__vue__.$root` 找到 `learSapceIndex` 组件（有 `planData` 和 `studySpaceStudySpaceMain`），读取 `commonality.termCode`、`set_commonality`、`$router` 和 `$store.state.app.config`。
- **静默调学校接口**：学校的 `$api` 挂了全局失败拦截器（出错会弹黑框提示甚至跳登录页），所以补丁自己按同样的规则拼请求（`Authorization` 先读 `sessionStorage[_yh_integration_stu_AccessToken]`，再读 cookie `_yh_integration_cas_AccessToken`，带上 `universityId`、`userCode`、`clientCategory`），用原生 `XMLHttpRequest` 并发拉取（并发度 6）：
  1. `GET /educationFront/studySpace/studySpaceMain?termCode=…&all=YES` 拿本学期全部教学班（`teachingClassCode`、`courseName`、`teacherUserName`）；
  2. `GET /educationFront/enums/ActivityBusinessTypeEnum` 拿课程作业的业务类型（默认含 `HOMEWORK`）；
  3. 按课程与业务类型调 `GET /educationFront/studySpace/listStudentActivity`（`pageNum=0&pageSize=0`），按 `tchTeachingActivityCode` 去重，过滤掉不计提交的活动（`DISCUSS`、`TOPIC`、`CLASSROOM_QUESTIONS`、`ATTENDANCE`、`PREVIEW`、`TRAINING_ASSESSMENT`、未开始的 `NOT_STARTED`，以及小组「仅组长提交 / 按小组打分」且自己已在组内但非组长的任务）；
  4. 对 `submitState === "RETURN"` 的打回项，再调 `GET /educationFront/studySpace/getStudentActivityCorrect`（小组任务调 `/educationFront/stuTaskEval/evalDetail`）拿到 `stuTeachingEventCode`，接着调 `GET /educationFront/attendClass/listStuTeachingLog` 取出最新一条打回理由。
- **跳转与返回栈**：
  - 打开汇总页时 `history.pushState({ __zhgcSsOpen: 1 }, "", location.href)` 并把 `document.title` 设为「未提交 / 打回」，这样 App 原生顶栏标题和左上角 `<` / 安卓系统返回手势都会先收起汇总页而不会直接退出网页；
  - 点击某条作业时，照学校 `#/STU_HOMEWORK` 的 `itemClick` 把 `teachingClassCode`、`stuTeachingClassVo`、`stuPreviewActivity`、`tchTeachingActivityCode`、`tchTeachingActivityType` 写进 `commonality`，再 `$router.push` 到 `/activityDetail`（课前/课堂/课后测去 `/classProgress`，「批改/重交 ›」去 `/avtivityCorrection` 或 `/practicalTraining`）。

## 调试

- 电脑上：`node dev/studyspace/test-studyspace.mjs`（模拟页 `dev/studyspace/mock.html` + 本地假接口，`SHOT=/tmp/ss` 额外导出截图）。
