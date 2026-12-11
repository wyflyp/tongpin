# M0 backend spike 结论表

> 2026-11-29 14:30–14:45（时间盒 45 min，实际 15 min）| 决策口径见 docs/设计.md §9 R2/R2a
> 环境：Qoder CN Desktop，prod，openapi.qoder.com.cn
> 站点：tongpin（siteId 01a22601-bd40-7ecc-aec2-bede4b0e7a25），已发布、公开模式

## 逐条结论（对应第二轮提示词的四条验证项）

| # | 验证项 | 结论 | 证据 |
|---|---|---|---|
| 1 | Database 建表+insert+query | **失败（被挡）** | `ensure_backend [database,functions,storage]` → `sites_quota_exceeded, resource=backend_sites, used=0, limit=0` |
| 2 | Database 轮询延迟 <1500ms | **无法测** | 前置条件（#1）被同一配额挡死 |
| 3 | Storage 上传音频+公开读取 | **无法测** | 同上；代码已备好（function/routes.mjs 的 audio/upload、complete、download 三路由） |
| 4 | Storage 是否触发"暂停公开访问" | **无法测（但静态路径已排除）** | 数据库/存储能力整个族不可开通，问题不成立；**静态公开访问已实测免登录 200** |
| 补1 | 仅 Functions（不带 DB/Storage）能否绕开配额 | **失败** | `ensure_backend [functions]` → 同一 `backend_sites limit=0` 错误。配额挡的是"开通任何 backend 的站点数"，不是单项能力 |
| 补2 | QCA（qoder capability，Cloud Agents 中转） | **同墙 + 不适配** | `qoder` capability 也走 `ensure_backend`（provision QODER_PAT），预期同一配额；即使可用，Agent 会话是推理型冷启动、秒级以上延迟、按额度计费，不适合 700ms 心跳轮询这种 KV 场景 |
| 补3 | 站点当前 backend 状态 | `status: disabled, capabilities: []` | `get_site(include:[backend])` |
| 补4 | 静态站点发布 + private→public + 匿名访问 | **通过** | publish 成功；private 时 curl 401 `login_required`；update_access_policy(public, confirmed) 后 curl **200**，无登录墙 |

## 一句话结论

**真实双人同步在 Qoder Sites 上被账号配额挡死（不是代码/设计问题）；静态演示链路完整可用。**

## 与用户认知的一致性（第三轮已定论）

第二轮提示词 §一.2 写"专业版应可用 DB/Storage"。**用户核对官方 qoder.cn/pricing 功能速览表后确认此判断成立**：

| 计划 | 站点能力（官方原文） |
|---|---|
| 体验版 | 有限个数的**静态**站点发布 |
| 专业版 / 高级版 / 旗舰版 | **支持动态站点 & 更多发布数量** |

所以 `backend_sites used=0 limit=0` 属**异常**，不是套餐不含。排查方向（用户并行处理，我不等它）：
1. **Qoder Desktop 登录账号 ≠ 查额度的账号**（CN 版 qoder.cn 与国际版 qoder.com 两套体系）—— 最可能
2. **Sites 限免期配额与套餐权益分离**（官方文档："站点功能上线初期限时免费，期间设有使用额度"）—— 限免期额度可能就是 0
3. 权益未同步 bug —— 拿本文档 requestId 找赛事运营/官方群

### 本地取证（2026-11-29 15:10，补充方向 1）

用户截图显示两个账号并存：Desktop 左下角登录 `账号甲`，查额度的网页版是 `账号乙`——**确为两个不同账号**，Qoder 一直在 `账号甲` 上试配额，该账号若无专业版则 `limit=0` 属预期。

本机配置取证（`C:\Users\23265\AppData\Local\.qoder-cn\shared_client\cache.json`）：
- 应用为 **CN 版**（`AppData\Local\Qoder CN` + `Roaming\com.qodercn.app.stable`），但缓存中记录的推理端点全部指向 **`gateway.qoder.com.cn`**（6 处）。
- 本地存储/配置中**未检索到任何 `nick*` 账号标识**，账号态由服务端 session 持有，无法从本地文件直接核对究竟是哪套账号体系。

结论与动作（用户执行，10 分钟）：
1. Desktop 左下角头像 → 退出登录 → 用 `账号乙` 重新登录（**优先手机号验证码**）
2. 重跑一次 `ensure_backend`
3. **开发顺序不变**：能否开 backend 与额度够不够是两个问题；Sites 限免期有上限、高用量站点可能被暂停公开访问；核心体验不压在服务端。Storage 抽象层（store.js）照做。

**对开发的影响已归零**：前端全部写在 `store.ts` 抽象层之上（见设计.md R10），先跑 LocalStorage 实现。账号/配额有结论 = 加分项，不是前置条件；届时只换 `store.ts` 一个文件的实现，页面逻辑不动。

## 通道选项现状（更新版）

| 选项 | 状态 |
|---|---|
| A. 核对账号/计划后重试 ensure_backend | **零成本，最优先**，10 分钟见分晓 |
| B. QCA 中转（第二轮提示词的 Plan B） | **堵死**（见补1/补2） |
| C. 升级含 backend 的计划 | 可行，取决于 A 的答案和价格 |
| D. 外部免费实时通道（LeanCloud 国内版等） | 技术可行；代价：多一个账号+今晚联调时间+私密语音经第三方的诚实披露 |
| E. 纯演示版 | 保底，损失"核心流程走得通"的野心部分 |

## 追加结论（2026-11-29 17:40）：`sites_not_found` 的真实根因是本地 descriptor 过期

**这条与账号/配额无关，且对任何 Qoder Sites 项目都适用，所以单独记在这里。**

现象：切换 Desktop 登录账号后，`prepare_site` 无论怎么传参都返回 `sites_not_found`；显式传当前账号里真实存在的 `projectId` 也一样被挡。

排查到的因果链：

1. `prepare_site` **先校验本目录 `<name>.qoder.site` descriptor 里写死的 `publication.projectId`**，再决定用哪个项目。
2. 该 descriptor 是上一次发布时工具生成的，绑定的是**旧账号**的项目（本项目里是 `01a22601-…`）。
3. 当前账号的同名项目是另一个 ID（`01a22669-…`）。旧 ID 在当前账号不存在 → 校验直接失败 → `sites_not_found`。
4. 因为失败发生在 descriptor 校验阶段，**参数里传新的 `projectId` 根本没有机会生效**——这就是"明明项目存在却报不存在"的原因。

解法（可复用）：

- **不要手写、不要改 descriptor 里的字段**（它是工具生成的）。
- 把失效的 descriptor **改名留档**（本项目留成 `.tongpin.qoder.site.bak-oldaccount`），使本目录回到"未绑定"状态。
- 用**同一个 actionId + 完全相同的输入**重试 `prepare_site`：第一次返回 `descriptorStatus: pending`（异步校验产物），按提示原样重试第二次拿到 `descriptorStatus: written`，descriptor 由工具重新生成并绑到当前账号的项目。
- 然后 `publish_site` → `get_publish_status` 确认 `published: true`。

**两个原因都成立，别互相覆盖**：账号错位（`账号甲` vs `账号乙`）可能确实存在并影响 backend 配额；但**这一次静态发布被挡的直接原因是 descriptor 过期**，与配额无关。上文 §"与用户认知的一致性"里关于 `backend_sites limit=0` 的结论仍然待账号侧确认，不因本条而作废。

## 追加结论（2026-11-29 18:20）：backend 配额已解除，M0 的四条验证项重新可测

**切换 Desktop 登录账号之后，`ensure_backend` 不再是 `sites_quota_exceeded`。**

```
ensure_backend(siteId 01a22669-41d1-726f-…, [database, functions, storage])
→ operation 01a226d1-47ae-… state: succeeded
   steps: provision_backend task_succeeded / initialize_database task_succeeded
get_site(include:[backend,functions,storage])
→ backend.status: "ready", capabilities: ["database","functions","storage"]
   database_access_model: "legacy"，storage.status: "ready"（file_size_limit 10485760）
   functions: []（尚未部署任何 Function）
get_database_schema → status: ready，tables: []（空库，等待建表）
```

所以本文档 §"逐条结论" 里 #1/#2/#3/#4 的"**失败（被挡）**/**无法测**"**是**旧账号 `账号甲` 下的结论**，
在当前账号 `账号乙` 下**前置条件已经消失**。原结论保留不删——它记录了当时真实发生的阻塞，
也是"账号错位"这条排查方向被证实的过程证据。

### 建表第一次尝试被拒（记录原因，避免再犯）

`create_database_migration` 用 `CREATE TABLE pair_state (...)` → `sites_migration_rejected / unsupported_ddl`。
读 `sites-building/references/database-migration.md` 后确认根因：**表名必须带 `app.` schema 前缀**
（`CREATE TABLE app.pair_state`），列类型只允许 `boolean/integer/bigint/text/uuid/timestamptz/jsonb`。
按工具提示"不要反复试探"，我没有再发第二个 plan，而是停下来把决策交给你。

### 现在有一条必须你拍板的岔路（涉及隐私，我不自己选）

真双人同步要两台设备读写同一份"按住状态"。两条实现路线：

| 路线 | 做法 | 代价 |
|---|---|---|
| **A. 匿名可读写表**（最快） | `app.pair_state` 授 `anonymous` 的 select+insert+update | 任何拿到配对码的人都能读写；**封存内容（语音、文字）绝对不能放这种表**。官方迁移文档明确警告：不要把私密数据设计成 anonymous+public CRUD 当生产方案，功能测试也要先获得你对"这个站点、这些权限、隔离性未验证"的明确同意 |
| **B. Function 中转**（正路） | 写一个 `index.ts` Function，浏览器只调 Function，权限在 Function 里校验配对码；`databaseAccess: read_write` | 多一轮部署链路，今晚要多花 1 小时；backend 的 functions 能力已 ready，路是通的 |

**我的建议**：状态同步走 B。配对码只有 20 字符但它是唯一凭证，A 路线等于把"胶囊能不能被陌生人抢先打开"押在随机数上。
今晚时间盒（20:00–23:00）够 B，前提是 19:00 前你录完语音、我不被打断。
