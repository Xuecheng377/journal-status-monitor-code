# Cloudflare 外部定时器

这个 Worker 用 Cloudflare Cron Triggers 调用 GitHub `workflow_dispatch`，用于替代或兜底 GitHub Actions 自带的 `schedule`。

## 触发时间

Worker 每小时的 17、27、37 分醒来，换算成北京时间，只在要检查的小时触发 GitHub workflow。默认时间：

| 北京时间 | 触发模式 |
| --- | --- |
| 00:17、04:17、08:17、12:17、16:17、20:17 | `normal` 主触发（每 4 小时一次） |
| 每周一 08:17 | `daily_report`，同一个窗口由周报接管 |
| 对应的 27、37 分 | 兜底唤醒，若同一时间窗已触发则跳过 |

窗口容差 20 分钟：17 分主触发，27、37 分兜底都在窗口内；47 分及以后算下一个窗口。

Worker 会查询最近的 GitHub workflow_dispatch 运行记录，同一北京时间小时窗口最多触发一次。周一 08 点由周报接管，当天仍然是 6 个窗口。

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

- Repository access: `Xuecheng377/journal-status-monitor`
- Permissions: `Actions: Read and write`、`Variables: Read-only`
- 如果 GitHub 页面要求 Metadata 权限，保持默认只读即可

不要使用已经公开到聊天记录里的旧 token。

## 部署步骤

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

部署完成后，可以打开 Worker 的访问地址。它会返回当前北京时间、如果此刻是定时窗口会触发的模式，以及目标仓库信息。

也可以在 Cloudflare Dashboard 的 Worker 日志里查看：

- `triggered GitHub workflow_dispatch with mode=daily_report, window=...`
- `skipped GitHub workflow_dispatch with mode=normal, window=...`

GitHub Actions 页面中，对应运行的 `event` 会显示为 `workflow_dispatch`。
