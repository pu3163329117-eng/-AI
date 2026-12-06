# 学员收藏、笔记与资料编辑独立审查

2026-12-06 · 任务 learner-tools-20261206 · 分支 `codex/learner-tools-20261206`

## 审查范围

开发分工为 mine_api（后端）、mine_ui（前端）、student_copy（学员文案）和主 Agent（页面集成与交付）。mine_review 仅审查、独立执行测试和撰写本报告。原始要求为选文可收藏、我的可读写和删除笔记、可编辑资料，跨设备同账号可见，其他账号隔离；学生文案直接说明操作；保留学习流程、历史数据及登录状态。用户批准增加专用表与写入接口，并决定继续使用已有支持邮箱。

基线 `7f81ddc9c3496106822048a3761bf6236755aac3`，冻结源码树 `6f2899ff884ce0daafe0eb3d845b4cc012520774`。相对基线共 30 份源码、测试和交付说明发生变化，增加 840 行、删除 73 行。本报告在冻结后单独加入。

## 结论

**PASS**。允许该冻结源码进入已授权的 GitHub 交付分支流程。CI 完成状态、发布 ZIP 和本地隧道的实际可用性应分别验收；本结论限本次源码和列出的合成验收范围。

## 问题与复审

| 严重度 | 文件位置 | 处理结果 |
| --- | --- | --- |
| 中，已修复 | `frontend/src/components/LearnerWorkspace.tsx:73`、`:101` | 初审发现部分手机 WebView 和局域网 HTTP 不提供 randomUUID，点“写笔记”或“另存草稿”可能直接失败。复审确认两处均调用 `studyLibraryApi.ts` 的统一生成函数，缺少该能力时使用 getRandomValues 生成规范 UUIDv4；新增自动化用例已运行。 |
| 低，扩容观察 | `backend/study_library_routes.py:70` | 当前每次变更后都会返回该学员完整收藏和笔记。小规模内测已可用；长期积累大量笔记后，建议按实际响应耗时引入分页及小型写入回执。 |
| 低，追踪体验反馈 | `frontend/vite.production.config.mjs:9` | 沿用原有反馈版本标签 delivery-20261205。负责人可通过本次提交 SHA 区别源码；后续可让版本标签自动读取构建标识。 |

无遗留的合并阻断问题。改变实现、依赖、打包配置或测试名单后应重新审查。

## 实际验证

| 范围 | 方法与结果 |
| --- | --- |
| 升级旧库和登录会话 | 独立从基线源码生成合成旧库，写入学员、所有权、有效会话、训练和事件。在新源码连续初始化两次，37 张旧表逐表逐行摘要一致，只新增 profile_study_entries。同一个合成会话在升级前后均可读取原有积分，升级后可访问笔记。 |
| 身份与并发 | 独立执行鉴权、CSRF、账号隔离、重复和并发写入、旧会话及邮箱相关测试，107 项通过。沿用服务端所有者校验；新接口不允许更新学段、积分或权限。测试使用隔离数据，未发送真实邮件。 |
| 前端正式源码 | 从冻结 Git 树重新解压，离线 npm ci，默认测试 816、发布测试 140、交互测试 74 项通过。TypeScript 检查与 Vite 正式构建通过；独立构建 JS 和 CSS 与手机预览产物的 SHA-256 均一致。无单独 lint 脚本；构建仍有既有的大于 500 kB 分包提醒。 |
| 后端全量 | 独立在冻结树导出目录按 CI 环境执行 pytest，1,585 项通过、32 项跳过，耗时 248.61 秒。主工作树全量同结果。另核对开发侧发布回归 209 项通过。远程 CI 状态需在推送后核实。 |
| 手机流程 | 复核最终 390 像素 Chromium 隔离浏览器记录：收藏、关联笔记、昵称、同账号换设备编辑、另一账号隔离、删除、并发冲突后保留草稿并比较版本。新初中档案从引导选择词义和依据，保存推进下一题，刷新保持进度。复核 390、768、1024、1440 四尺寸各五种界面，无横向溢出或裁断控件。收到最终 HTTPS 临时隧道自动化日志；外网访问同一正式产物，六项跨设备、隔离及冲突场景均通过（60 秒）。实体手机留给用户实测。 |
| 发布边界 | 独立检查 Git 文件清单及 30 个差异，源码守卫通过。临时适配器、体验凭证、数据库、浏览器会话和构建目录均未进入待交付源码树。未修改 CI 工作流、线上站点或现有正式账号。 |

独立全量首次使用了额外关闭本地管理功能的环境变量，由此导致旧的教研管理测试失败。随后采用仓库 CI 定义的合成环境及数据目录，从同一冻结树重新执行。各设备交互相关结论来自本地浏览器自动化、服务器状态与冻结产物比对；真实设备、网络和用户首次上手时长未实测。

本机专用 `phone/preview_service.py` 不在发布树中，核对的 SHA-256 为 `b4f33d29b57050b5b4b50b51d80f600490b5aacb4d6d38a6ddf23fd5bcbd951a`。其数据库和凭证为本轮合成体验专用，后台入口关闭。单一体验链接关联同一学员，持有人可读写该体验档案；测试使用不同的凭证和独立的浏览器会话。预览设置 12 小时有效期；重启服务将创建新的体验库，适合短期测试。

## 冻结差异文件摘要

以下 SHA-256 取自 Git 树导出的原始文件字节。


    05bf0e408e1cbf6609e1632885d761c80561e798d11a79313fb48f56e62313c1  backend/access.py
    ffe4e9e93c1ebe0de685e0117f284ef69346862d6e2650fb74e539191a86f580  backend/db/models.py
    29144b1493d0fff09698c39689abcb19fc6f08ef92f7b1e1a00b68282bc6d175  backend/main.py
    4b77470e36f235aa5a728d80da56abae75da3181b51e26b27460eccb16b2e96d  backend/study_library_routes.py
    e64b7f7dce7ffc2f54d7d2677a33178e3560be95959c914a271bc0516869e82f  backend/tests/test_study_library.py
    aa06a743850df272dbf73256319084a175e1a9f5e0c69258db88d21aa9500f88  docs/delivery-20261205.md
    aaffaab6a3b6858c1120a610c056c828f4d7e3316003d3223deaefef7ec13365  frontend/src/App.tsx
    9916fc992a8cf0ae35f502101ae5bfad4de27865211c7946be2125ed93ed8060  frontend/src/components/AbilityProfilePanel.tsx
    ace6fbdc16f3fa292a96ad5a8e0bdcde1d1c22a297d9a0549436a65c74b8e9d6  frontend/src/components/LearnerDashboard.tsx
    5d89fd62be8c70ffd7f878c822b5399388c52cb5fea6e37f4b8c21ca991a2812  frontend/src/components/LearnerWorkspace.tsx
    9720acd28e3a989901c6cdd8a09adb0eb62a1a84f662befbdc6e03f017abd42a  frontend/src/components/ReadingHomePage.tsx
    f2dadd66687211eb07438a06304eecfdbd5ca59d7178dd41b07e0a9db98110cd  frontend/src/components/ReadingLibrary.tsx
    2e6bb23ea17ab05827e164c6572e174f2657f76df3d1d1b2066624945d98176d  frontend/src/components/ReviewRecallBoard.tsx
    371663846fdf96045be46c43dfb0a020f29f7156dd6848a0cd60fe916ee9cf19  frontend/src/components/TrainingRoundEntry.tsx
    83c7e1103ab93b8ecba06e75275ca075de87331b9ff8cfe6a876515a5624fb94  frontend/src/components/WordKnowledge.tsx
    f5d9b7b0842f535283090512ca5b1dbb6b8b5f55e3947922e6621259e5c2efb8  frontend/src/components/learnerWorkspace.css
    9f4862fc8d52802c839a1d5f1426bf2f2724e4db6dbb77d728fef5a15989245c  frontend/src/studyLibraryApi.ts
    deb5e80a040f382280cb1774fa32b84c2dab4093d3da97d482278509af1045ba  frontend/src/useStudyLibrary.ts
    2c104e4471a62157f2ae5bcc040b8f3112db5f22d9cc7d353ab5751acc70b85d  frontend/tests/betaReadinessKnowledge.test.mjs
    d2f12e18a164b9420ff55f20c17ef0794cdef61d9795db9511c0e493c25fafd3  frontend/tests/fixtures/learnerToolsAppEdits.json
    83561d6893b7c8636c9f368f703b3c942d8321fa3e6b27204f60ba737c24b798  frontend/tests/fixtures/studentCopy20261206.json
    adc9587e27022e322f2ee70b8712ddd12c454e26cc3efa781d5fcda532a107ed  frontend/tests/helpers/deliveryProjection.mjs
    aa441ff7cc4dbcd2915351fee13cca57a27044d2db293a6ca1d011bc6e9aa0bd  frontend/tests/helpers/studentCopyBaseline.mjs
    6a2be8f2c6b4a57e2f6dd52899aef4365108954dcb60c57910770a5f8917518a  frontend/tests/helpers/uxLearningBaseline.mjs
    fe72279e706d9b9ff4bc2a24246824b7b741ec90cb4e63294ef934e5086d948e  frontend/tests/inkroomAbilityRecall.test.mjs
    3d90f5ef67bdea8c89544ec3b7e7a00668e4112ac1b37ce1ce2c132e5c05cdff  frontend/tests/learnerDashboard.test.mjs
    2197971902aa422eaee47d8fde1413f60681a8d79568918b140c3d89f7744422  frontend/tests/readingHomePage.test.mjs
    fa532c796d28dadfa4c1565cf798335329898f3e06c0ee98e66c96c419db5c6d  frontend/tests/studyLibrary.test.mjs
    ed604405651108aa12f55abcb5ed013ae3beed7112a5997f0d21406cd2fe9488  frontend/tests/trainingRoundInteraction.test.mjs
    056873b85a6a9f456152e45d9f521fd7d49d2757ae15a733d462a954a153597e  frontend/tests/trainingTierInteraction.test.mjs
