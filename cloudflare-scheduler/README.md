# Cloudflare 外部定时器

这个 Worker 用 Cloudflare Cron Triggers 调用 GitHub `workflow_dispatch`，代替不准点的 GitHub Actions `schedule`。

## 触发时间

Worker 每小时的 17、27、37 分醒来，换算成北京时间，只在要检查的小时触发 GitHub workflow。默认时间：

| 北京时间 | 触发模式 |
| --- | --- |
| 00:17、04:17、08:17、12:17、16:17、20:17 | `normal` 主触发（每 4 小时一次） |
| 每周一 08:17 | `daily_report`，同一个窗口由周报接管 |
| 对应的 27、37 分 | 兜底唤醒，若同一时间窗已触发则跳过 |

窗口容差 20 分钟：17 分主触发，27、37 分兜底都在窗口内；47 分及以后算下一个窗口。

Worker 会查询最近的 GitHub workflow_dispatch 运行记录。同一窗口已经有一次在排队、在运行或已成功，就不再触发；失败、超时或被取消的会补一次。周一 08 点由周报接管，当天仍然是 6 个窗口。

改时间在浏览器扩展的“云端监控”页，不用重新部署。扩展写仓库变量 `CHECK_SCHEDULE`，Worker 每次醒来都读一次；读不到或内容不对时，用 `wrangler.toml` 里 `[vars]` 的时间，并在日志里写明原因。

## 更新旧版 Worker

2026 年 12 月以前部署的 Worker 不认识 `CHECK_SCHEDULE`，在扩展里改时间不会起作用。更新一次即可，之前的 `GITHUB_TOKEN` 继续有效。

1. 在 [GitHub 的 Token 列表](https://github.com/settings/personal-access-tokens)里点进 Worker 用的那个 Token，给监控仓库加上 `Variables: Read-only`，保存。Token 的值不变，不用重新填。
2. 更新 Worker，下面两种做法选一种。

**用命令：**

```bash
cd cloudflare-scheduler
wrangler login
wrangler deploy
```

**用 Cloudflare 网页：**

1. 打开 Workers & Pages，点 `journal-status-monitor-scheduler`。
2. 点 Edit code，用本目录的 `worker.js` 替换全部代码，点 Deploy。
3. 在 Settings 的 Trigger Events 里，把原来的 Cron 改成 `17,27,37 * * * *`。

没有更新以前，云端仍按原来的时间检查，不会中断。

## GitHub Token 权限

建议新建一个专用 fine-grained GitHub token，只给这个仓库授权：

- Repository access: 只选监控仓库
- Permissions: `Actions: Read and write`、`Variables: Read-only`
- 如果 GitHub 页面要求 Metadata 权限，保持默认只读即可

不要使用已经公开到聊天记录里的旧 token。

Token 到期后 Worker 就不能再启动检查，而且它自己不会出声。监控仓库里的 `Timer Watchdog` 每天看一次，停了会给你发邮件。重新生成 Token 后，原来的值立刻失效，要再运行一次 `wrangler secret put GITHUB_TOKEN`，不用重新部署。也可以在 Cloudflare 网页上改：Workers & Pages -> `journal-status-monitor-scheduler` -> Settings -> Variables and Secrets，编辑 `GITHUB_TOKEN`。

## 部署步骤

如果监控仓库不是 `Xuecheng377/journal-status-monitor`，先把 `wrangler.toml` 里的 `GITHUB_OWNER` 和 `GITHUB_REPO` 改成你自己的。

安装 Wrangler：

```bash
npm install -g wrangler
```

登录 Cloudflare：

```bash
wrangler login
```

进入本目录：

```bash
cd cloudflare-scheduler
```

设置 GitHub token 为 Cloudflare secret：

```bash
wrangler secret put GITHUB_TOKEN
```

部署：

```bash
wrangler deploy
```

部署后，Cloudflare 会按照 `wrangler.toml` 中的 cron 自动触发 Worker。

## 验证

这个 Worker 没有访问地址（`workers_dev = false`），看日志就行。运行 `wrangler tail`，或在 Cloudflare Dashboard 打开它的日志，等到下一个 17、27 或 37 分：

- `triggered GitHub workflow_dispatch with mode=normal, window=...`：启动了一次检查
- `skipped GitHub workflow_dispatch with mode=normal, window=...`：这个窗口已经查过
- `Outside configured Beijing trigger windows; skipped.`：这个小时不用检查
- `No schedule from the repository (403)`：Token 没有 Variables 读取权限，正在用 `wrangler.toml` 里的时间
- `No schedule from the repository (401)` 或 `GitHub run lookup failed: 401`：Token 无效、已过期，或在 GitHub 上重新生成过。按上面的办法填入新值

GitHub Actions 页面中，对应运行的 `event` 会显示为 `workflow_dispatch`。
