# 初中新手首题修复独立审查

**结论　PASS**

任务 GUIDE-1205，分支 `codex/guide-first-question-20261205`。本次审查比较已交付提交 `de84b1919db37942a33113f138be85129cff16ad` 与冻结 Git 树 `4150968a724c175ca8516be001ea6c3706ae7322`。独立 Reviewer 未参与产品实现。若提交只再加入本报告，须核对报告以外文件未变。通过范围为交付分支和本地手机预览；没有批准合并主分支或启动云服务器。

## 需求与验证

| 检查 | 结果与证据 |
| --- | --- |
| 旧版新档 | 独立解压基线，使用新的 SQLite 与邀请模式。在同源登录、建档后，初中目录有 4 篇可练课程，推荐接口返回成功但产生 0 个推荐任务。原导览将推荐队列空误报为没有入门题。 |
| 新版真实学习 | 查看手机测试分工的正式构建日志。390 × 844 新浏览器从初中建档点「开始第一题」，没有点「跳过引导」。选「跟从求教」，点含「为执经讲解」的原文，留空理由并保存。进入第二题，刷新仍为同一会话的迁移题，无横向溢出。实际浏览器加载的 JS 与 Reviewer 从冻结树独立构建的文件 SHA-256 同为 `789b7560853118a948d0ecd62060d9ae85d6f433a1cdefeaa606b215fe198793`。 |
| 独立接口验收 | 真实 FastAPI、两个合成学生的 Secure cookie / CSRF、全新 SQLite，无依赖覆盖。推荐任务为零时，4 次并发打开只生成一个首题会话。不能指定其他课程或提交别人的档案，缺少 CSRF 的请求被拒绝。以空理由保存原文依据，验证后进入 TRANSFER；重复提交原命令、再次请求首题和刷新均未重复写证据或重置第二题。 |
| 自动化 | 独立解压冻结 Git 树，后端身份、推荐 API 和推荐响应 3 组共 69 项通过。前端默认 813、UX 74、发布 140 项各自全过，三组不相加作独立用例总数。正式 TypeScript 检查、Vite 构建、Git 差异格式检查通过。仓库未提供单独前端 lint 命令。 |
| 数据与权限 | 继续选同学段已发布课程，冻结原内容版本；不伪造审核、能力标定或改评分。普通训练、推荐任务当时的幂等回执与已建会话没有被改写。未新增表，没有迁移、私有配置、登录修改、学习数据或外部访问凭证进入交付差异。 |

## 问题、复审和边界

- **首轮 CHANGES REQUIRED，P1，已修正。** 原候选直接修改 `frontend/src/api.ts`，使既有的三项受保护文件摘要测试失败，涉及 `frontend/tests/inkMotionIntegration.test.mjs:171`、`inkroomFormal.test.mjs:43` 和 `inkroomPages.test.mjs:52`。复审确认旧文件已按原 Git 对象恢复，新增首题操作放在独立模块中，原断言完整保留并通过。
- **最终无阻断项。** 服务端以档案限定首题会话，路由仍需要学生身份和 CSRF。客户端在失去启动回执时按原会话恢复。主动跳过继续可选，服务器确认本学段没有可练课程时可以重新查找。
- **P3 观察。** 正式构建提示主 JS 大小约 578 kB，后续可实测低速手机网络表现再决定是否拆分。这轮没有实测实体微信 / Safari，没有发送真实邮件，没有访问云主机。远端 CI、最终下载包和新 tunnel 应由主任务在上传后按提交复核。

## 最终文件摘要

下列值为冻结树中 Git blob 前 10 位。完整树摘要见上文。

| 文件 | 对象 |
| --- | --- |
| `backend/main.py` | `c160f92b26` |
| `backend/schemas.py` | `840428c60c` |
| `backend/tests/test_beta_access.py` | `89dbcce33c` |
| `docs/delivery-20261205.md` | `a4488b5cbc` |
| `frontend/src/components/FirstReadingGate.tsx` | `77467384f0` |
| `frontend/src/components/FirstReadingGuide.tsx` | `4993bbb20b` |
| `frontend/src/firstReading.ts` | `ebba2ff289` |
| `frontend/src/firstReadingApi.ts` | `0d95ce171c` |
| `frontend/tests/firstReading.test.mjs` | `b95163777e` |
