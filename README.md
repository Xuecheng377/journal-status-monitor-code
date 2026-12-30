# 期刊稿件状态监控

这是一个用于自动监控期刊投稿状态的 Python 项目。它会登录投稿系统，读取稿件标题、稿件 ID、当前状态和投稿系统链接，并在状态变化时发送中文邮件通知。

项目现在使用 Cloudflare Worker 外部定时器触发 GitHub Actions：

- Cloudflare Worker 会在每个检查窗口的主时间点触发一次 GitHub `workflow_dispatch`
- 27 分、37 分是兜底唤醒点，只在同一窗口还没有触发成功时才补触发
- 监控本身不用 GitHub Actions 自带的 `schedule`，避免重复检查。只有看门狗（`watchdog.yml`）每天用它跑一次，看定时器还在不在工作

从零开始部署，见 [`DEPLOYMENT_GUIDE.md`](DEPLOYMENT_GUIDE.md)。

## 当前功能

- 支持 IEEE ScholarOne / Manuscript Central 投稿系统
- 支持 Elsevier Editorial Manager 基础登录和表格解析
- 支持同一平台配置多组投稿账号，新增账号不会覆盖旧账号
- 自动识别 ScholarOne `STATUS` 栏中最上方的当前状态
- 能处理同一篇稿件被页面拆成多条状态历史的情况
- 能按规范化论文题目合并重复记录，避免旧状态重复出现在周报中
- 能识别并归档终态稿件，例如 `Accept`、`Accepted`、`Published`、`Rejected`、`Withdrawn`
- 中文 HTML 邮件通知，论文题目、稿件 ID、原始投稿状态保持英文原文
- 支持状态变化通知和每周一状态报告
- 每周一状态报告当天只发送一次，多次兜底触发不会重复发
- 状态数据保存到 `data/manuscripts.json`
- 周报发送记录保存到 `data/manuscripts.meta.json`
- 解析失败时在 `debug/` 留下排查材料：在 GitHub 上只留脱敏的文字快照，在本地运行时留截图和 HTML；`debug/` 已被 `.gitignore` 忽略
- 抓取失败不再"绿色通过"：任一账号登录失败、解析为 0 条，都会让这次抓取判为失败
- 失败的一轮不再直接变红：它会在窗口的兜底分钟（:27 / :37）自己排队重跑，那一轮保持绿色，所以"十分钟后自愈"的 Cloudflare 拦截不会给你发任何邮件
- 只有窗口的**最后一次**唤醒仍然失败，运行才变红并发出告警邮件（手动触发、读不到 cron 时立即发，宁可多一封也不静默）
- 登录页是 JS 渲染的：`title='' password_inputs=0` 只是页面还在绘制，程序会等 `LOGIN_WAIT_SECONDS` 秒再判断，不再把它当"登录失败"
- 密码被网站拒绝时不再反复尝试；连续两次被拒绝后，定时检查暂停这个账号 24 小时，免得账号被锁。改好密码后手动运行一次就会重新尝试
- 稿件从投稿系统的列表里消失超过 24 小时，会发一封邮件提醒你核对；某次没登录成功不算消失
- 定时器停了也会发邮件：看门狗每天看一次，超过应有的间隔没有定时检查，就连续提醒两天，之后每周一次
- 邮件发送失败不会丢数据：状态先不落盘，下一轮继续重试，直到通知真正发出
- 终态判定改为"覆盖词 + 关键词 - 否决词"：状态里带 `Reject` 就归档（含 `Reject and Resubmit`），`Required Reviews Completed`、`Awaiting Final Decision` 不会被误归档
- 状态解析失败时保留上一次状态并标记 stale，不再发出 `Under Review -> Unknown` 这类假告警
- 状态栏里出现没见过的说法时原样显示，不再把稿件号或题目当成状态
- 题目里含 `search`、`help`、`terms` 等词的稿件不再被当成导航菜单跳过
- 修回稿（`.R1`、`.R2`）提交后以最新一版的状态为准，仍算同一篇稿件，不会被旧的 `Major Revision` 盖住
- 稿件以"平台 + 稿件 ID"作为主键，题目小幅修改不会重复建记录
- 退稿后重投会换新的稿件 ID，仍按新稿件发邮件；题目相同时，邮件里用"同题稿件"注明以前的稿件 ID 和状态，扩展里合并成一篇
- 每个状态都归到一个中文阶段（已投稿、编辑处理、审稿中、待决定、需修改、已录用、已拒稿等），邮件里和英文原文一起显示
- 记录每篇稿件的状态时间线和投稿日期
- Edge / Chrome 浏览器扩展：浏览器开着时自己检查，关着时由云端检查；带弹窗、未读角标、桌面通知、稿件面板、搜索和导出；账号、邮件、检查时间等配置也都在扩展里，见 [`browser-extension/README.md`](browser-extension/README.md)
- 登录前强制校验 URL：必须 https 且域名在 `ALLOWED_URL_HOSTS` 白名单内，避免把真实密码输入到任意页面

## 工作流程

1. 定时器触发 GitHub Actions。
2. GitHub Actions 运行 `monitor.py`。
3. 程序登录已配置的投稿系统。
4. 程序读取稿件信息并和历史记录比较。
5. 如果状态变化，发送中文状态变化通知。
6. 如果是每周一状态报告时段，发送当前活跃稿件报告。
7. 如果稿件进入终态，自动归档，后续不再作为活跃稿件持续提醒。

## 当前触发时间

Cloudflare Worker 每小时的 17、27、37 分醒来，看这个小时要不要检查：17 分主触发，27 分、37 分兜底。同一个小时已经触发成功，后两次只检查并跳过。默认时间如下：

| 北京时间 | 模式 | 说明 |
| --- | --- | --- |
| 00:17 / 04:17 / 08:17 / 12:17 / 16:17 / 20:17 | `normal` | 每 4 小时一次，状态变化才发邮件 |
| 每周一 08:17 | `daily_report` | 周一这个窗口由周报接管，当天仍是 6 个窗口，不是 7 个 |
| 对应的 27、37 分 | 同上 | 兜底唤醒；同一窗口已触发则跳过 |

在浏览器扩展的“云端监控”页改时间。扩展把它写进本仓库的变量 `CHECK_SCHEDULE`：

```json
{"hours":[0,4,8,12,16,20],"reportDay":1,"reportHour":8}
```

都是北京时间，`reportDay` 的 0 是周日。Worker 每次醒来都读这个变量，所以改时间不用重新部署。没有这个变量，或读不到时，用 `cloudflare-scheduler/wrangler.toml` 里 `[vars]` 的时间。读变量需要 Worker 的 Token 有 Variables 只读权限，见 [`cloudflare-scheduler/README.md`](cloudflare-scheduler/README.md)。

周报的钟点和某次普通检查相同时，那一次由周报接管；不同时，周报另算一次检查。

GitHub Actions 的 `schedule` 可能延迟或丢触发，因此检查时间不依赖它。Cloudflare Worker 会调用 GitHub `workflow_dispatch`，GitHub Actions 页面中的事件来源会显示为 `workflow_dispatch`。

## GitHub Secrets

下面这些都可以在浏览器扩展里填，不用手工添加：投稿账号在“投稿账号”页，邮件在“云端监控”页。想手工添加时，进入仓库：

`Settings` -> `Secrets and variables` -> `Actions` -> `New repository secret`

至少配置一个投稿平台账号。

### IEEE ScholarOne

| Secret | 说明 |
| --- | --- |
| `IEEE_EMAIL` | IEEE ScholarOne 登录邮箱 |
| `IEEE_PASSWORD` | IEEE ScholarOne 登录密码 |
| `IEEE_URL` | 期刊对应的 ScholarOne 投稿系统地址 |

如果需要新增第二、第三组 IEEE 账号，使用：

| Secret | 说明 |
| --- | --- |
| `IEEE_2_EMAIL` / `IEEE_2_PASSWORD` / `IEEE_2_URL` | 第二组 IEEE ScholarOne 账号 |
| `IEEE_3_EMAIL` / `IEEE_3_PASSWORD` / `IEEE_3_URL` | 第三组 IEEE ScholarOne 账号 |
| `IEEE_4_EMAIL` / `IEEE_4_PASSWORD` / `IEEE_4_URL` | 第四组 IEEE ScholarOne 账号 |
| `IEEE_5_EMAIL` / `IEEE_5_PASSWORD` / `IEEE_5_URL` | 第五组 IEEE ScholarOne 账号 |

### Elsevier Editorial Manager

| Secret | 说明 |
| --- | --- |
| `ELSEVIER_EMAIL` | Elsevier / Editorial Manager 登录邮箱 |
| `ELSEVIER_PASSWORD` | Elsevier / Editorial Manager 登录密码 |
| `ELSEVIER_URL` | 期刊对应的 Editorial Manager 地址 |

如果需要新增第二、第三组 Elsevier 账号，使用：

| Secret | 说明 |
| --- | --- |
| `ELSEVIER_2_EMAIL` / `ELSEVIER_2_PASSWORD` / `ELSEVIER_2_URL` | 第二组 Elsevier Editorial Manager 账号 |
| `ELSEVIER_3_EMAIL` / `ELSEVIER_3_PASSWORD` / `ELSEVIER_3_URL` | 第三组 Elsevier Editorial Manager 账号 |
| `ELSEVIER_4_EMAIL` / `ELSEVIER_4_PASSWORD` / `ELSEVIER_4_URL` | 第四组 Elsevier Editorial Manager 账号 |
| `ELSEVIER_5_EMAIL` / `ELSEVIER_5_PASSWORD` / `ELSEVIER_5_URL` | 第五组 Elsevier Editorial Manager 账号 |

### 邮件通知

| Secret | 说明 |
| --- | --- |
| `EMAIL_SENDER` | 发件邮箱 |
| `EMAIL_PASSWORD` | SMTP 授权码或应用专用密码 |
| `EMAIL_RECEIVER` | 收件邮箱，多个收件人用逗号分隔 |
| `SMTP_SERVER` 或 `SMTP_HOST` | 可选，SMTP 服务器地址 |
| `SMTP_PORT` | 可选，SMTP 端口，常见为 `465` 或 `587` |

常见邮箱会自动推断 SMTP 服务器，例如 QQ 邮箱、163 邮箱、Gmail、Outlook 等。

## Cloudflare 外部定时器

外部定时器代码位于：

`cloudflare-scheduler/`

已包含：

| 文件 | 说明 |
| --- | --- |
| `cloudflare-scheduler/worker.js` | Cloudflare Worker 代码 |
| `cloudflare-scheduler/wrangler.toml` | Worker 名称、变量和 cron 配置 |
| `cloudflare-scheduler/README.md` | Cloudflare 部署说明 |

Cloudflare Worker 需要一个 GitHub token，保存在 Cloudflare Secret：

```text
GITHUB_TOKEN
```

该 token 至少需要对本仓库具备：

- `Actions: Read and write`（触发检查）
- `Variables: Read-only`（读检查时间；没有时用 `wrangler.toml` 里的时间）

Token 到期后定时器就停了，看门狗会在一两天内发邮件提醒。换新 Token 只需重新运行 `wrangler secret put GITHUB_TOKEN`。

部署命令：

```bash
cd cloudflare-scheduler
wrangler secret put GITHUB_TOKEN
wrangler deploy
```

当前 Worker 名称：

```text
journal-status-monitor-scheduler
```

## 浏览器扩展

位置：`browser-extension/`。在 `edge://extensions` 或 `chrome://extensions` 打开开发人员模式，加载这个文件夹即可，不需要编译。

扩展可以单独使用：选期刊、填账号密码，浏览器开着时它在后台登录 ScholarOne 检查。连接 GitHub 后，它还读取私有状态仓，并负责全部配置：

| 页面 | 能做什么 | 存在哪里 |
| --- | --- | --- |
| 投稿账号 | 添加、修改、删除账号 | 本仓库的 Secrets |
| 云端监控 → 检查情况 | 看今天完成几次、最近的运行，立即检查一次 | |
| 云端监控 → 邮件 | 发件邮箱、授权码、收件邮箱、发信服务器，发测试邮件 | Secrets |
| 云端监控 → 检查时间 | 每天几点检查、周报时间 | 变量 `CHECK_SCHEDULE` |
| 云端监控 → 高级选项 | 归档、周报、失败提醒等七项 | 同名变量 |
| 稿件 → 恢复跟踪 | 继续跟踪一篇已结束的稿件 | 状态仓的 `data/manuscripts.json` |

以前的本地配置网页（`local-config-ui`，`127.0.0.1:8976`）已经删除。它把高级选项存成 Secrets，这些值仍然有效；在扩展里保存以后，以同名变量为准。

两边互补：扩展查过以后，把时间和结果摘要写进仓库变量 `BROWSER_CHECK`。定时的 `normal` 运行开始时先看它（`browser_check.py`），所有账号都刚被浏览器查过、状态又和已保存的完全一样，就跳过登录；否则照常检查。周报和手动运行从不跳过。没有这个变量时，云端每次都查。

安装、连接和隐私说明见 [`browser-extension/README.md`](browser-extension/README.md)。

## 运行模式

| 模式 | 作用 |
| --- | --- |
| `test` | 只发送测试邮件，用于确认邮箱配置 |
| `normal` | 正常监控，只有状态变化时发邮件 |
| `daily_report` | 发送当前活跃稿件每周一状态报告 |

手动运行：

1. 打开仓库的 `Actions` 页面。
2. 选择 `Journal Status Monitor`。
3. 点击 `Run workflow`。
4. 选择 `test`、`normal` 或 `daily_report`。

第一次配置完成后，建议先运行 `test`。`normal` 和 `test` 也可以在扩展的“云端监控”页点按钮运行。

## 本地运行

安装依赖：

```bash
pip install -r requirements.txt
```

运行测试邮件：

```bash
python monitor.py --mode test
```

正常监控：

```bash
python monitor.py --mode normal
```

每周一状态报告：

```bash
python monitor.py --mode daily_report
```

## 终态归档和周报防重复

默认情况下，稿件达到终态后会自动归档。归档稿件仍保存在 `data/manuscripts.json`，但不会继续出现在活跃稿件周报中。

终态判定的顺序是"覆盖词 → 否决词 → 关键词"：

- 覆盖词默认是 `reject`，**优先级最高**：状态里只要带 `reject` 就算被拒并归档，包括 `Reject and Resubmit`、`Reject with Possibility for Resubmission`
- 关键词默认包含 `accept`、`accepted`、`published`、`online`、`reject`、`rejected`、`withdrawn`、`transferred`、`declined to publish`
- 否决词默认包含 `required reviews completed`、`reviews completed`、`awaiting`、`in process`、`in progress`、`resubmit`、`resubmission`、`decline to review`、`under review`、`with editor`、`pending`、`decision`，以及有条件接收（`revision`、`minor change`、`conditional`、`provisional`、`subject to` 等）和审稿人动作（`reviewer`、`invitation`、`for review` 等）

命中否决词的不会归档（例如 `Required Reviews Completed`、`Decision in Process`、`Accept with Minor Revisions`、`Conditionally Accepted`），但只要命中覆盖词就归档。`Accept (02-Jan-2026)` 这种带日期的状态会先去掉括号内的日期再判断，因此仍能正确归档。

**归档不等于静默**：新稿件首次被记录时一律发邮件（含首见即终态的），之后再按终态规则归档；只有 `draft`、`incomplete`、`unsubmitted` 这类还没投出去的草稿不单独提醒。

如果某篇稿件被误归档，在扩展里打开它，点“恢复跟踪”。也可以用命令：

```bash
python monitor.py --unarchive 26-TIE-0001
python monitor.py --unarchive "part of the title"
```

撤销后该稿件会重新参与监测，并记录 `unarchived_at` 时间。撤销过的记录会带上 `archive_suppressed: true`：只要状态不变，就不会又被自动归档。状态变了以后，恢复按正常规则判断。

每周一状态报告发送成功后，会在 `data/manuscripts.meta.json` 记录当天已发送。当天后续兜底触发会跳过周报，避免重复发送。若当前没有活跃稿件，当天不发周报，也记为已处理。

相关设置如下。前七个可以在扩展的“高级选项”里改。标有 ● 的在仓库的 `Settings` -> `Secrets and variables` -> `Actions` -> `Variables` 里加同名变量。没有标记的只在本地运行时有用；要在 GitHub 上改，得在 `monitor.yml` 的 `Run monitor` 步骤里加一行：

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `ARCHIVE_TERMINAL` | `true` | 是否自动归档终态稿件 |
| `INCLUDE_ARCHIVED_IN_REPORT` | `false` | 周报是否包含已归档稿件 |
| `TERMINAL_STATUS_KEYWORDS` | 内置列表 | 自定义终态关键词，逗号分隔 |
| `FAIL_ON_EMPTY` | `true` | 一条稿件都没抓到是否判定为失败 |
| `NOTIFY_ON_FIRST_SEEN` | `true` | 首次记录到稿件时是否发通知 |
| `ALERT_COOLDOWN_HOURS` | `6` | 同一失败两次告警的最小间隔；换了别的账号出错会立即告警 |
| `ALLOW_EMPTY_ACCOUNTS` | 空 | 允许"登录成功但解析到 0 篇"的账号名，如 `IEEE#2`。默认视为解析故障并让运行失败 |
| `TERMINAL_STATUS_OVERRIDES` ● | `reject` | 覆盖词，命中即归档，优先于否决词 |
| `TERMINAL_STATUS_VETOES` ● | 内置列表 | 自定义否决词，命中即不归档 |
| `FIRST_SEEN_SILENT_STATUS_KEYWORDS` ● | `draft,incomplete,unsubmitted` | 首次发现时不单独提醒的状态（草稿类） |
| `ALLOWED_URL_HOSTS` ● | 常见出版社域名 | 允许输入密码的域名后缀，逗号分隔 |
| `ALERT_ON_LAST_ATTEMPT_ONLY` ● | `true` | 只在窗口最后一次唤醒（17/27/37 中的 37）仍失败时才发告警邮件；设为 `false` 回到"第一次失败就发" |
| `REQUIRE_HTTPS` | `true` | 是否强制登录地址使用 https |
| `LOG_FULL_TITLES` | `false` | 动作日志是否打印完整论文题目 |
| `STEALTH_MODE` | `true` | 是否传 `--disable-blink-features=AutomationControlled` 并去掉 `navigator.webdriver` 与 HeadlessChrome 标识 |
| `WINDOW_CRON_FILE` | `cloudflare-scheduler/wrangler.toml` | 从 Worker 的 cron 里读出唤醒分钟表，避免代码和调度各写一份 |
| `CHALLENGE_WAIT_SECONDS` | `40` | 遇到人机校验页时最多等多久（等自动通过） |
| `LOGIN_WAIT_SECONDS` | `30` | 登录框最多等多久 |
| `ACCOUNT_RETRIES` | `2` | 单个账号失败后重试次数，重试用全新会话；密码被拒绝时不重试 |
| `RETRY_BUDGET_MINUTES` | `12` | 一次运行超过这个时间后，不再重试账号 |
| `REFUSED_PAUSE_HOURS` | `24` | 账号连续两次被拒绝后，定时检查暂停它多久 |
| `RETENTION_DAYS` | `30` | 稿件从列表里消失多少天后删除记录；没登录成功的日子也不会误删 |

## 阶段和时间线

`data/manuscripts.json` 的每条记录带这些字段，浏览器扩展和邮件都读它们：

| 字段 | 说明 |
| --- | --- |
| `stage` | 当前阶段：`draft`、`submitted`、`editor`、`review`、`decision`、`revision`、`accepted`、`rejected`、`withdrawn`、`transferred`、`other` |
| `missing_since` | 从哪次检查起不在投稿系统的列表里（UTC）；重新出现后去掉 |
| `history` | 状态变化记录，每项含 `at`（UTC 时间）、`status`、`stage`；最多保留 60 条，第一条带 `start: true` |
| `submitted_at` | 投稿日期（`YYYY-MM-DD`）；投稿系统没有显示时没有这个字段 |

旧记录在升级后的第一次检查里自动补上，不会因此发邮件。时间线从那时开始记录，之前的变化没有保存过，补不回来。

阶段只用于显示。是否归档仍由上一节的终态规则决定。

## 时间

`data/manuscripts.json` 里的时间一律是 UTC。邮件和浏览器扩展显示时才换算：邮件固定用北京时间，扩展用电脑的本地时间。

不要在工作流里设置 `TZ`，也不要手工改数据里的时间，否则新旧记录会混用两种时间。

## 数据和隐私

**代码仓可以公开，状态不能公开。** `data/manuscripts.json` 里有论文题目、稿件 ID、审稿状态和投稿链接，所以它不在代码仓里，而是放在一个**私有状态仓**（默认是同一个 GitHub 账号下的 `data_storage`）的 `data/manuscripts.json`。

每次运行：

1. `Restore state baseline` 步用 `STATE_REPO_TOKEN` 把私有状态仓 clone 到工作区的 `state/`（`state/` 已进 `.gitignore`，不会被提交回代码仓）。这个 Token 只有本步和第 3 步拿得到，不写进磁盘；
2. `DATA_FILE=state/data/manuscripts.json`，监控照常读写；
3. 有真实变化时，`Commit state changes` 步把改动提交并推回**状态仓**的默认分支，代码仓里不再出现稿件数据。

需要的两个配置（代码仓 Settings → Secrets and variables → Actions）：

| 名称 | 类型 | 值 |
| --- | --- | --- |
| `STATE_REPO_TOKEN` | Secret | 能读写私有状态仓的 PAT（Contents: Read and write） |
| `STATE_REPO` | Variable | 状态仓全名，如 `someone/data_storage`（不填则用默认值） |

`STATE_REPO_TOKEN` 缺失，或状态仓里没有 `data/manuscripts.json` 时，工作流会**直接失败**并写明原因。第一次使用要自己新建这个文件，内容写 `{}`。

`REQUIRE_BASELINE=true`（工作流已开）：抓到了稿件但基线文件不存在或损坏时，运行失败并保持状态不变。否则"文件没了"会被当成"所有稿件都是新稿"，发出一封把全部在投稿件报成新稿的邮件。

`REDACT_DEBUG_ARTIFACTS=true`（工作流已开）：公开仓的 Actions artifact 对所有人可见，所以上传的快照只包含哈希后的 ID/题目摘要和状态，不再上传带标题的截图与原始 HTML。排查"新稿有没有出现"仍可用——按哈希对比两次快照即可；需要完整页面时在本地用 `REDACT_DEBUG_ARTIFACTS=false` 跑一次。

浏览器扩展也从状态仓读取稿件列表，“恢复跟踪”会提交到状态仓。

如果状态数据曾经提交进公开仓库，**改走状态仓不会清掉历史里的旧版本、旧日志和 fork 里的副本**，需要单独清理。

动作日志默认只打印稿件 ID 和题目摘要（`title#12345, 26 chars`），不打印完整题目。需要排查时可临时设置 `LOG_FULL_TITLES=true`。

不要把以下内容写进代码或 README：

- 投稿系统密码
- 邮箱授权码
- GitHub Personal Access Token
- Cloudflare API Token
- 任何个人隐私或稿件隐私信息

这些内容应放在 GitHub Secrets 或 Cloudflare Secrets 中。

## 常见问题

### 为什么 GitHub schedule 没按时运行？

GitHub Actions 的 `schedule` 不保证准点，可能延迟，也可能在高负载时丢触发。检查由 Cloudflare Worker 外部定时器触发 `workflow_dispatch`。`Timer Watchdog` 每天用一次 `schedule`，晚一点没有关系。

### 收到“定时检查已经停了”的邮件怎么办？

说明 Cloudflare 定时器很久没有启动检查，最常见的原因是它的 GitHub Token 过期了。在 GitHub 重新生成 Token，再到 `cloudflare-scheduler/` 运行 `wrangler secret put GITHUB_TOKEN`。如果是你自己想停，在 Actions 页面把 `Journal Status Monitor` 停用，就不会再收到提醒。

### 提示“登录被拒绝”怎么办？

先自己打开投稿网站登录一次。能登录，就在扩展的“投稿账号”页重新填密码；不能登录，先在网站上重设密码。然后点“立即检查一次”。定时检查在连续两次被拒绝后会暂停这个账号 24 小时，手动检查不受影响。

### 为什么 27 分、37 分没有出现新的 Actions 运行？

这是正常行为。它们是兜底唤醒点：如果同一检查窗口已经由 17 分触发过，Worker 会跳过，不再创建新的 GitHub Actions 运行。

### 为什么稿件接收后不再出现在周报？

`Accept` 属于终态。程序会自动归档终态稿件，默认不再把它列入活跃稿件周报。

### 稿件状态识别不正确怎么办？

投稿系统页面结构可能变化。GitHub 上的运行只留脱敏的文字快照（在运行页面的 Artifacts 里，保留 7 天）。要看完整页面，在自己电脑上运行 `python tools/check_login.py`，它用同样的代码登录一次，失败时把截图和 HTML 存在 `debug/`（密码输入框的值已替换为 `***`）。

### 运行显示红色是不是说明监控坏了？

现在红色代表"确实有问题"：账号登录失败、页面解析为 0 条、邮件发不出去，都会让这次抓取判为失败。

一轮抓取失败不会马上变红：它会保持运行、睡到本窗口的下一个兜底分钟，自己排队重跑一次；重跑成功，这一窗口就算正常，你什么邮件都收不到。只有窗口的**最后一次**唤醒（:37）仍然失败，运行才变红并发告警邮件。

所以规律是：**偶尔拦截 → Actions 里能看到失败日志但运行是绿的；真的连续三次都失败 → 一个红叉 + 一封邮件**，两种都不会静默。

### 邮件发不出去，状态变化会丢吗？

不会。程序先发通知、成功后才落盘新的状态。发信失败时数据保持旧值，下一轮窗口会再次检出同一次变化并重试。

### 为什么某篇稿件始终不再提醒？

先确认它是否被归档：`data/manuscripts.json` 里该记录的 `archived` 为 `true`。在扩展里点“恢复跟踪”，或用 `python monitor.py --unarchive <稿件ID>`，可以恢复监测。

### 日志里出现 `Just a moment...` 或 `title='Just a moment...'`

这是出版社前置的 Cloudflare 人机校验页，说明这次没有真正打开登录页。程序会等 `CHALLENGE_WAIT_SECONDS`（默认 40 秒）看它是否自己消失，然后换全新会话重试，每个账号最多试 `ACCOUNT_RETRIES + 1` 次。

- 这一轮抓取失败时会**睡到本窗口的下一个兜底分钟**（:27 或 :37）自己排队重跑，那一轮保持绿色，不给你发邮件
- 只有窗口最后一次唤醒仍然失败，运行才变红并发告警邮件，按 `ALERT_COOLDOWN_HOURS` 冷却
- 登录页是 JS 渲染的，`title='' password_inputs=0` 只是还没画完：程序会等 `LOGIN_WAIT_SECONDS`（默认 30 秒），不再把这当成"登录失败"
- workflow 现在用 `xvfb-run` 以"有窗口"的 Chrome 运行，比 headless 更容易通过校验
- 连续多次登录会提高被挑战的概率；把检查频率降到每天 2-3 次会明显更稳
- GitHub 托管 runner 的 IP 属于数据中心网段，被挑战是常态，这一点无法只靠代码解决

### 为什么 workflow 不用 `actions/checkout`？

为了避免 GitHub 在下载 action 压缩包时偶发失败，取代码、运行和提交数据都直接用 runner 自带的 `git` 和 `python3`。只有上传快照用了官方的 `actions/upload-artifact`，它失败不影响检查。

## 项目文件说明

| 文件 | 说明 |
| --- | --- |
| `monitor.py` | 登录投稿系统、抓取和解析稿件状态 |
| `window_schedule.py` | 从 Worker 的 cron 读出唤醒分钟，决定"还有没有下一次机会" |
| `retry_window.py` | 失败的一轮睡到下一个兜底分钟、自己排队重跑，让这一轮保持绿色 |
| `watchdog.py` | 每天看一次定时器是否还在启动检查，停了就发邮件 |
| `notification.py` | 生成并发送中文邮件、失败告警邮件 |
| `storage.py` | 保存状态、比较变化、归档、撤销归档和周报防重复 |
| `stages.py` | 把英文状态归到中文阶段 |
| `browser_check.py` | 判断浏览器扩展是不是刚查过、结果是否相同 |
| `clock.py` | 时间换算：存 UTC，显示北京时间 |
| `config.py` | 读取配置、终态判定、URL 白名单 |
| `.github/workflows/monitor.yml` | GitHub Actions 工作流（含单元测试步骤） |
| `.github/workflows/watchdog.yml` | 每天运行一次 `watchdog.py` |
| `cloudflare-scheduler/` | Cloudflare 外部定时器（`node --test` 覆盖窗口逻辑） |
| `browser-extension/` | Edge / Chrome 浏览器扩展，也是配置界面（`npm test` 覆盖登录流程、稿件解析、数据处理、同步和配置） |
| `tests/` | Python 单元测试，`python -m unittest discover -s tests -t .` |
| `tools/check_login.py` | 手动排查登录问题：用监控自己的代码登录一次，不保存、不发邮件 |
| `.env.example` | 本地环境变量示例 |
| `DEPLOYMENT_GUIDE.md` | 从零开始的部署步骤 |

## 本地测试

```bash
python -m unittest discover -s tests -t .          # Python
cd cloudflare-scheduler && node --test             # Worker 触发窗口
cd browser-extension && npm test                   # 浏览器扩展
```

CI 在每次 `normal` / `daily_report` 运行前都会先跑 Python 单元测试，测试失败则不会去登录投稿系统。

## 许可证

[MIT](LICENSE)。`browser-extension/src/vendor/` 里的 tweetnacl 是第三方代码，许可见同目录的 `tweetnacl-LICENSE.txt`。
