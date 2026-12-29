# 浏览器扩展：期刊稿件状态

在 Edge 或 Chrome 的工具栏里看所有投稿的进度，状态一变就提醒。

它自己就能检查：浏览器开着时，在后台登录投稿网站读一遍稿件列表。如果你在 GitHub 上部署了自己的监控仓库，还可以连接它，浏览器关着时由云端接着查。

## 安装

1. 打开扩展管理页：Edge 用 `edge://extensions`，Chrome 用 `chrome://extensions`。
2. 打开“开发人员模式”（Chrome 里叫“开发者模式”）。
3. 点“加载解压缩的扩展”（Chrome 里叫“加载未打包的扩展程序”，英文是 Load unpacked），选中本文件夹 `browser-extension`。
4. 装好后会自动打开“投稿账号”页。想先看看样子，点工具栏图标里的“先看示例”。

装好后不要移动或删除这个文件夹，浏览器每次启动都从这里读取。更新代码后，在扩展管理页点一次“重新加载”。

## 添加投稿账号

1. 在“投稿账号”页选期刊。列表里有 85 本用 ScholarOne 的 IEEE 期刊，可以按缩写或刊名搜索，一次能选多本。
2. 填登录邮箱（或用户名）和密码，点“保存”。
3. 浏览器马上检查一次，结果出现在“稿件”页。

列表里没有的期刊，点“填网址”，粘贴登录页地址。凡是用 ScholarOne（`manuscriptcentral.com`）的期刊都可以，不限 IEEE。同一本期刊在一台电脑上只能存一组账号。

## 浏览器怎么检查

- 默认每 2 小时一次，可在设置里改成 4、8、24 小时，或只在点“刷新”时检查。
- 检查时标签栏会短暂多出一个标签页，读完就关，不会切换你正在看的页面。
- 你自己开着投稿网站时不检查，免得打断你投稿。
- 密码被网站拒绝时，立刻停用这组账号，不再尝试。登录后网站连续三次没有反应，也会停用。改过密码并保存后重新开始。
- 网站要求确认真人时，扩展不会绕过，只会提示你自己打开网站通过一次验证。
- 目前只有 ScholarOne 能用浏览器检查，Editorial Manager 只能由云端检查。

## 连接 GitHub（可选）

需要先部署好[监控仓库](../README.md)。

1. 打开 [GitHub 的新建 Token 页面](https://github.com/settings/personal-access-tokens/new?name=journal-status-extension&expires_in=365&contents=read&actions=read&secrets=write&actions_variables=write)（Fine-grained token），权限会自动填好。
2. Repository access 选 **Only select repositories**，勾选数据仓库和监控仓库。
3. 核对 Permissions：**Contents** 和 **Actions** 是 **Read-only**，**Secrets** 和 **Variables** 是 **Read and write**。
4. 在设置页打开“填写 GitHub 设置”，填 Token 和两个仓库，点“保存”。

| 权限 | 用途 | 不给会怎样 |
| --- | --- | --- |
| Contents 只读 | 读稿件列表 | 不能连接 |
| Actions 只读 | 显示云端最近一次检查 | 看不到云端是否正常 |
| Secrets 读写 | 填写云端用的投稿账号 | 只能去 GitHub 网页上填 |
| Variables 读写 | 告诉云端“浏览器刚查过” | 云端照常再查一次，不影响结果 |

已有的 Token 不用重建：在 [Token 列表](https://github.com/settings/personal-access-tokens)里点进去改权限。请单独新建一个 Token，不要复用 `STATE_REPO_TOKEN` 或 Cloudflare 的 `GITHUB_TOKEN`，那两个权限更大。

### 浏览器和云端怎么配合

- 两边的结果合在一起显示，以最后检查的一方为准，同一个变化只提醒一次。
- 浏览器查过以后，在监控仓库的变量 `BROWSER_CHECK` 里留下时间和结果的摘要，不含账号、稿件号和题目。
- 云端运行前先看这个变量。所有云端账号都刚被浏览器查过、状态又和已保存的完全一样，才跳过这一次。
- 只要有变化，云端就照常检查，因为邮件由它发。周报和手动运行从不跳过。
- 浏览器关掉后，摘要很快过期，云端恢复每次都查。

## 功能

- 弹窗：进行中的稿件，按期刊分组，显示阶段、投稿天数和最近一次变化
- 角标：没看过的变化有几篇；看过后自动清零；读取失败时显示 `!`
- 桌面通知：点开直接定位到那篇稿件
- 稿件面板：筛选、搜索、时间线、复制稿件号、打开投稿系统、导出 Markdown
- 同一篇论文多次投稿合并成一篇，见下
- 投稿账号：添加、修改、删除，可分别选择由浏览器还是云端检查
- 检查情况：浏览器和云端各自上次什么时候检查、是否成功
- 云端超过 12 小时没有成功检查会标红

第一次读取只当作起点，不会把已有稿件当成新消息提醒。

时间线从第一次检查开始记录。

## 同一篇论文多次投稿

退稿后重投会换新的稿件号，所以扩展同时看稿件号和题目：同一期刊里题目相同的几次投稿算一篇。

- 卡片显示正在进行的那次投稿；都结束了就显示最近一次。其余的列在详情里“以前的投稿”。
- 计数、角标和桌面通知都按篇算。已有论文换了新稿件号，会标“再次投稿”，不标“新稿件”。
- 比较题目时忽略大小写、空格和标点。重投时改过题目，或改投了别的期刊，仍算另一篇。
- 用以前的稿件号也能搜到。

## 云端账号

勾选“GitHub 云端”后，账号加密写入监控仓库的 GitHub Secrets。ScholarOne 和 Editorial Manager 各最多 5 组；Editorial Manager 只有基础支持，可能读不到稿件。

- GitHub 不允许读出 Secrets。在别处填过的账号只显示“云端”，看不到是哪本期刊；修改时留空表示不变。
- 每组账号由三个 Secret 组成。缺任何一个，云端都会拒绝检查所有账号，所以新增中途失败时，扩展会撤回已写入的部分；最后一组完整的账号不能删除。
- 云端登录失败时，按原来的规则发告警邮件。

## 数据

- 所有数据都在这台电脑的浏览器里，扩展没有自己的服务器。
- 投稿密码用 AES-GCM 加密保存，密钥由浏览器保管，不能导出。能登录这台电脑并使用同一个浏览器的人，仍然可以让扩展用它登录。
- Token、邮箱、设置和稿件记录没有加密。
- 扩展只访问 `manuscriptcentral.com` 和 `api.github.com`。密码只发给前者；勾选“GitHub 云端”时，加密后再发给后者。
- 点设置页的“清除本机数据”或卸载扩展会全部删除。GitHub 上的内容不受影响。

加密用的 `src/vendor/tweetnacl-1.0.3.min.js` 是 npm 包 `tweetnacl` 1.0.3 的原文件，公有领域授权。

## 新增期刊名称

期刊列表在 `src/journals.js`，每行是网址代号、全称和缩写。没登记的期刊显示网址里的代号，例如 `SOME-JOURNAL`。

## 打包上架

```bash
python browser-extension/pack.py
```

生成 `journal-status-extension-<版本>.zip`，只含浏览器需要的文件。每次上传前要提高 `manifest.json` 里的版本号。隐私政策见 [`PRIVACY.md`](PRIVACY.md)。

## 测试

```bash
cd browser-extension && npm test
```

`src/portal.js` 和 `src/status.js` 的规则必须和 `monitor.py`、`stages.py`、`config.py` 完全一致，否则同一篇稿件会在两种状态之间来回变。两边的测试共用 `tests/portal_cases.json`，改规则时两边一起改。
