# IMPTC 只读取证 MCP + Skill

MCP 与 Skill 统一版本：**0.4.1**。MCP 运行版本读取 `package.json`，Skill 在 `metadata.version` 声明配套版本，`npm run check` 校验一致性。

本仓库是一个**集合套件**：一套本地 stdio MCP（§3）＋一套 Agent Skill（§4），**两者都要安装且版本配套**才构成完整能力。Skill 必须使用仓库内最新版（当前 **0.4.1**）：自该版起 Skill 内含**无浏览器市场供需取数方法**（`skill/imptc-forensics/references/browserless-market-data.md`，契约驱动脚本直调九接口，免浏览器/CDP 连接）；旧版 Skill 没有该分流，供需取数任务会误卡在浏览器连接上。只装 MCP 不装 Skill、或 Skill 版本滞后，都会丢失取数路径与确认纪律。

供获授权的使用者连接专用可见 Chrome，记录 IMPTC 业务页请求、保全本机证据，并按逐页确认的范围导出白名单只读数据。分享仓库：<https://github.com/MarsK1DD/mcp_imptc>。

这是本地 stdio MCP，不是登录机器人、全登录链抓包器、交易执行器或线上服务。MCP 本身不启动/下载 Chrome 或 chrome-dev；Skill 可先询问是否需要打开专用 Chrome，在用户同意后由 Agent 使用本机工具协助启动已安装的浏览器。不点击申报、撤销等交易写入按钮，不关闭浏览器、不修改用户浏览器配置。用户自行完成登录、验证码、扫码和人脸验证，禁止浏览器或 Agent 代解。

## 1. 安装与检查（用户手动执行）

要求 Node.js **>=22**、npm，以及支持 stdio MCP 的调用端。仓库根目录执行：

```sh
git clone https://github.com/MarsK1DD/mcp_imptc.git
cd mcp_imptc
npm ci
npm test
npm run check
```

`npm ci` 安装锁定依赖，不安装浏览器；`npm test` 是本包测试，`npm run check` 是语法/包检查。仅命令退出成功且确有测试执行才算通过；缺少测试或检查脚本不能视为验收通过。合成测试与真实 IMPTC 验收必须分开记录，测试成功不代表真实账号、接口或页面已验收。本说明不触发安装或执行上述命令。

## 2. 经确认协助打开专用可见 Chrome

Agent 先核对已有专用浏览器；尚未打开时，询问“是否需要我帮你打开专用 Chrome？登录和验证仍由你亲自完成。”同意后核实可执行文件、专用 profile 路径和端口占用，再通过本机工具启动；不默认要求用户手动启动。端口冲突时不得杀进程或接入未知浏览器，缺少 Chrome 时不得擅自下载。以下是 Agent 获授权后可参考的启动命令；启动同意不等于取证或历史导出授权。

以下路径均为占位示例，先替换为本机实际绝对路径。使用**非默认、专用 profile**，不要连接日常个人浏览器。命令不含 `--headless`；不能把 CLI 的 headless 默认行为当成可见浏览器。仅监听 `127.0.0.1:9222`，不得绑定 `0.0.0.0`、暴露到公网、开放端口映射或远程转发。

macOS（先核实 Chrome 可执行文件位置；`nohup` 保持外部进程独立）：

```sh
mkdir -p "/path/to/dedicated-chrome-profile"
chmod 700 "/path/to/dedicated-chrome-profile"
nohup "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
  --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir="/path/to/dedicated-chrome-profile" \
  about:blank >"/path/to/dedicated-chrome-profile/chrome.log" 2>&1 &
```

Linux（已自行安装 `google-chrome`）：

```sh
mkdir -p "/path/to/dedicated-chrome-profile"
chmod 700 "/path/to/dedicated-chrome-profile"
google-chrome --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 \
  --user-data-dir="/path/to/dedicated-chrome-profile" about:blank
```

Windows PowerShell（先核实可执行文件路径，并人工为 profile 和证据目录设置受限 ACL）：

```powershell
Start-Process -FilePath 'C:\Program Files\Google\Chrome\Application\chrome.exe' -ArgumentList @(
  '--remote-debugging-address=127.0.0.1',
  '--remote-debugging-port=9222',
  '--user-data-dir="C:\path\to\dedicated-chrome-profile"',
  'about:blank'
)
```

确认调试端口实际只在回环监听后，用户在可见窗口亲自打开 IMPTC 并完成登录。不要通过关闭、重建用户浏览器或更改配置来“修复”连接问题。

合成浏览器集成测试会启动独立的临时 headless Chrome，使用随机回环端口并拦截页面请求为本地样例，不连接当前登录的浏览器。需已安装 Chrome；可用 `CHROME_PATH` 指定可执行文件。找不到 Chrome 时该项会跳过，不能将跳过称为浏览器验收通过。

可选的 **chrome-devtools CLI（`chrome-dev`）**可在用户确认后辅助启动、观察、导航和截图，并非本 MCP 的依赖。使用前先执行已安装 CLI 的 `--help`，按帮助核对版本、子命令和连接参数；不要猜测某年的 CLI 参数，也不要未经确认让 CLI 启动另一个浏览器。本包没有固定其版本，因此不提供未经版本核验的 `start` 命令。MCP 的 `pageId` 是 CDP target ID，**不是** CLI 数字页码；两端必须按 URL 核对同一个标签。

## 3. MCP stdio 配置

在调用端支持的 MCP 配置入口手动添加。仓库根目录附 [`.mcp.json.example`](.mcp.json.example) 模板，复制其内容后替换三处占位即可；模板故意不命名为 `.mcp.json`，避免本仓库被当作工作区打开时占位路径被自动加载。`command` 必须是本机 **node 可执行文件的绝对路径**，`args` 必须指向本包 `mcp-server/src/index.js` 的绝对路径；不要依赖 GUI 进程的 PATH 或当前工作目录。

```json
{
  "mcpServers": {
    "imptc-forensics": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/mcp_imptc/mcp-server/src/index.js"],
      "env": {
        "CDP_ENDPOINT": "http://127.0.0.1:9222",
        "EVIDENCE_DIR": "/absolute/path/to/dedicated-imptc-evidence"
      }
    }
  }
}
```

Windows 同样填写绝对路径，JSON 中反斜杠须转义，例如 `C:\\path\\to\\node.exe`。`CDP_ENDPOINT` 默认值为 `http://127.0.0.1:9222`，实现仅接受本机回环 HTTP 地址。`EVIDENCE_DIR` 须为无符号链接路径的专用目录；省略时为**本包项目根目录 `.private/`**，不取调用端工作目录。

POSIX 目录须为 `0700`，证据文件以 `0600` 创建；已有目录权限过宽会被拒绝，不会自动修改它。可由用户预建专用目录并设置权限。Windows 的 mode 参数不构成 ACL 隔离保证，必须人工配置并核验 ACL。本版自动化验证在 macOS 执行；Windows/Linux 安装与权限行为尚未实机验收。证据目录还必须被 Git 忽略，且不进入云同步、公开日志或发布包。

### 3.1 调用端接入注意（2026-12-06 Qoder 实测）

- 会话的 MCP 工具目录多在**会话启动时固定**：新增配置后当前会话可能仍查不到工具；先核对工具列表，必要时用调用端支持的刷新/重连或新会话，不要反复改写配置文件试探。
- 配置来源的可见性因调用端而异：Qoder 实测项目 local 来源（`.qoder/settings.local.json`）界面不展示且会话不加载；根 `.mcp.json` 需刷新；**用户级连接器注册可热加载**并在设置页可见。其他调用端按其文档选择来源。
- 接入成功的判据是调用端握手返回 `serverInfo.version` 且工具列表齐全（11 个），不是配置文件写成功。

## 4. 手动安装 Skill

将本包 [`skill/imptc-forensics/`](skill/imptc-forensics/SKILL.md) **整个目录**复制到调用者支持的 skills 目录：

- Qoder：项目级 `.qoder/skills/imptc-forensics/`，或其支持的用户级 skills 目录。
- 其他支持 Agent Skills 的工具：使用该工具自己的 skills 目录，不假设它识别 Qoder 路径。

保留 `SKILL.md` 与 `references/` 的相对结构，安装后使用调用端支持的重载方式或重启会话，确认 Skill 可发现。复制 Skill 不会安装 MCP、启动 Chrome 或自动修改调用端配置；本包不自动安装。独立复制后，Skill 内引用只依赖自身 references。

安装后核对 `SKILL.md` 的 `metadata.version` 与 `package.json` 版本一致（当前 0.4.1）；市场供需历史/每日取数走 Skill 的「取数路径分流」免浏览器分支（`references/browserless-market-data.md`），不需要 MCP/CDP 连接，但仍须用户独立授权。

## 5. 实际工具（共 11 个）

工具参数以 [`mcp-server/src/index.js`](mcp-server/src/index.js) 为准，流程实现见 [`forensics.js`](mcp-server/lib/forensics.js)，查询白名单见 [`queries.js`](mcp-server/lib/queries.js)。所有带 `pageId` 的工具都使用 `list_pages` 返回值。

| 工具 | 参数与行为 |
| --- | --- |
| `connect` | `confirmSessionRecovered=false`；检查证据目录、连接现有浏览器并列页。仅用户恢复会话后传 `true` 解除查询暂停。 |
| `list_pages` | 无参数；只列 HTTPS IMPTC 页面，返回 target ID 和去查询参数的 URL，不返回标题。 |
| `hook_page` | `pageId`，`captureHeaders=false`、`confirmSensitiveCapture=false`、`fullPaths=[]`；补挂 fetch/XHR/WebSocket，注册当前标签后续 document-start，不刷新；自动释放已关闭的旧标签会话（`releasedClosedTabs`）。 |
| `reload_with_hook` | 同 hook 参数，加必填 `confirmReload`；用户允许后先归档再重载，仅接受实现限制的业务页且不得有在途请求，禁止登录/扫码/人脸验证中使用。 |
| `stats` | `pageId`；返回记录器、watch 和 `queryBlocked` 状态。 |
| `dump` | `pageId`；当前缓冲 JSON 与 SHA-256 清单落盘，不清桶，不回显正文。 |
| `archive` | `pageId`，`label="capture"`（1–40 位字母/数字/下划线/连字符）；归档并生成清单，不清桶。 |
| `clear` | `pageId`、必填 `confirmClear`；用户确认后备份，只有无在途请求且 revision 未变才清桶，不清登录态。 |
| `watch_start` | `pageId`，`durationSeconds=1800`（整数 10–3600）；先 hook，每 5 秒检查缓冲变化后落盘，无主动业务查询。 |
| `watch_stop` | `pageId`；停止 watch 并保存最终缓冲，不关闭浏览器、不清桶；标签已关闭时返回 `final:null` 并释放会话，此前归档保留。 |
| `query_history` | `pageId`、必填 `confirmReadOnlyExport`、`dataset`；披露类必填 `date`；可选 `energyType="1"`、`area="全网"`、`unitId`、`format="json"`、`reqType="1"`、`currentPage=1`、`pageSize=1000`；仅已观察接口、单次单日（挂牌为单页）只读查询。 |

`fullPaths` 最多 20 个精确 `/out/…` 路径，每项最多 300 字符，匹配时正文上限由 256 Ki 字符提高至 1 Mi 字符，**不是**关闭截断或放开主动查询白名单。缓冲最多 600 条，必须检查掉数。被动文本先完整读取再脱敏、截断，字符限制是落盘正文上限，不是读取过程的内存上限；二进制与无法安全观察的自定义输入可能跳过，不能据此承诺全量捕获。一个 MCP 会话只挂一个标签，配置不能中途变更；**旧标签仍存活**时换页签须先归档、停止 watch、重启 MCP 并重新确认目标；**旧标签已关闭**时 `watch_stop` 返回 `final:null` 并释放会话、`hook_page` 新标签自动释放已关闭旧标签（`releasedClosedTabs`、`stopReason=target_closed`），无需重启 MCP；采集配置变更仍须重启。

`query_history.dataset` 支持 `load`、`east_export`、`non_market`、`hydro`、`reserve`、`storage`、`renewable`、`clearing_price`、`daily_settlement`、`listing_all`。披露类日期为真实 `YYYY-MM-DD`；`listing_all` 不需要日期，复用本标签已记录的挂牌请求体，只覆盖 `reqType`（1=火电、2=绿电，共享同一接口 31 秒冷却）与分页（`pageSize` 上限 1000），总数超单页时返回 `incomplete` 并停止，不自动翻页。新能源 `energyType` 为字符串 `0/1/2`，`area` 仅接受实现的固定枚举；类型 `0` 仅全网。日清算必须提供已授权 `unitId`（1–100 位字母/数字/下划线/连字符）。格式只支持 `json` 或 `json_csv`，无任意 URL、任意请求体或批量日期参数。

需单次手动重载时，可在确认后运行 `node scripts/imptc-reload-with-hook.mjs <CDP-target-ID> --confirm-reload`，同样读取上述两个环境变量。它先归档再重载，结束只断开自己的 CDP 连接，不关闭浏览器；脚本退出后不维持 document-start 注册或自动归档，连续取证应使用 MCP。

## 6. 默认流程与导出边界

0. 市场供需批量历史/每日取数走 Skill 免浏览器分支（独立授权、只读、失败即停），**不走**下列 connect 流程；下列流程适用于页面被动取证与白名单单日导出。
1. 用户确认页面与被动取证范围 → `connect` → `list_pages` → 按 URL 选 target → `hook_page` → `stats` → `watch_start`。
2. 用户正常操作业务页面。一次性交易写操作只能用户自行决定和执行；之前保存 `stats` 的 `dropped`、`writesDropped`、`truncatedCount`、`pending` 等基线，并确认 watch 正在运行。MCP 不点击写按钮，也不为取证重放交易。
3. 操作后检查 `stats`、归档；在途 body 补全会改变 `revision` 并触发下一轮 watch 归档，不能仅凭记录条数不变判定无变化。
4. 主动历史导出必须**逐页面**询问是否导出及日期、地区、类型、交易单元、格式；默认拒绝自动全历史。用户先在当前标签正常查询该接口，确认后才调用 `query_history`。
5. 单次单日、串行，同接口至少间隔 31 秒（包括刚观察到的请求）；返回 `cooldown` 时等待 `retryAfterMs` 后再调用，不忙轮询、不并发规避。认证/业务失败、超时、结构变化即停止，不自动重试。用户亲自恢复会话后才 `connect({"confirmSessionRecovered":true})`。
6. 结束时 `watch_stop` 并核对最终证据；不默认 `clear`、reload 或关闭浏览器。

hook 前已经完成的请求不会补录；已打开页面挂钩后须用户再触发一次只读查询（刷新/切日期/重选单元），记录器为空不代表接口无数据。document-start 只覆盖当前标签主框架后续文档，不覆盖 iframe、新标签、所有浏览器请求或后台 worker。MCP 掉线/重启后重新确认 target、hook 和 watch。sessionStorage 只存当前标签快照，受容量、关闭标签、崩溃和恢复条件影响，**不保证崩溃无损**。watch 需 MCP 持续运行，异常会停止；通过 `stats.watch` 检查 `running`、`stopReason`（含 `target_closed`）和最近归档，不能把“曾启动”当作持续保全。

## 7. 证据与隐私

- 默认仅被动记录同源 `/out/` 业务流量；排除登录、认证、密码、验证码取证，不是全登录链抓包器。实现有路径过滤、密码检测及敏感字段处理，但不能保证识别所有敏感内容。
- `captureHeaders` 默认 `false`。只在用户明确知情授权后同时传 `captureHeaders:true` 与 `confirmSensitiveCapture:true`；其含义是保留可观察的**业务请求头**原值，不保证获得浏览器隐式 Cookie，响应头不会归档。其他项目或历史全量采集特批不自动授权本包或同事。
- 业务 JSON、账号/单元标识、URL、截图本身仍可能敏感；自动脱敏绝非绝对保证。默认工具只返回摘要、路径、计数和摘要哈希，不回显 body；不要通过其他工具批量读取正文到对话。
- 被动归档 JSON 是经记录器过滤/脱敏/限长的采集快照，不应称为未经处理的完整网络原包。主动导出 JSON 保留 `respBody` 原始响应文本，CSV 是可选派生物；仅对象数组可转 CSV，检查 `csvSkipped`。CSV 空单元格不能区分 null、缺字段与空字符串，以 JSON 为准；公式防护也可能改变字符串显示。
- 成功导出生成 JSON、可选 CSV 和包含文件 SHA-256 的 manifest；校验失败时可能只保留原始 JSON，不承诺 CSV 或成功清单。SHA-256 针对落盘文件字节，不是源服务器签名，也不证明未漏请求。
- 凭据只能存放上述受限私密目录。**任何原始证据、派生业务 CSV、会话、浏览器 profile 都不得提交 Git**，即使认为已脱敏也不例外。公开分享只含代码、模板与合成样例，不含实际业务数值、地区样本、个人账号或私有本机路径。
- 未知接口、批量能力或其他平台需要独立方案与授权扩展，禁止任意 `fetch`、CDP 求值或其他浏览器工具绕过白名单。已加载前端 JS 可在授权范围内只读核验字段映射；真实 IMPTC 授权不扩展到其他平台，不主动探测或下载未加载源码。

## 8. 故障排查速查（2026-12-06 首次真实使用沉淀）

- **页面空白/很慢**：先 curl 基线，再 `node scripts/cdp-load-timing.mjs <cdp-port> [url]` 测文档层 load 事件（原生 CDP、只新开并关闭自己的标签）。文档层快而内容空白＝SPA bootstrap 层或平台临时拥堵；看记录器 pending/失败请求定位，不要搬 profile、换浏览器或改走服务端凭据直调。
- **playwright connectOverCDP 被拒**（`Browser context management is not supported`）：改原生 CDP，上述脚本不受影响。
- **同 profile 第二实例起不来**：单实例委托属正常，对照实验需复制/换 profile。
- **调用端看不到 MCP**：见 §3.1；以握手版本与工具列表齐全为接入判据。
- **CDP 连接被拒但任务是市场供需取数**：走 Skill 免浏览器分支（`references/browserless-market-data.md`），不要据此判断账号失效，也不要卡在修浏览器上；该分支须用户独立授权。
- **旧标签被用户关闭**：`watch_stop`/`hook_page` 自动释放会话（`target_closed`），无需重启 MCP；缓冲不可达的缺口须披露。

操作细则见 [workflow](skill/imptc-forensics/references/workflow.md)，交付采用 [证据模板](skill/imptc-forensics/references/evidence-template.md)。
