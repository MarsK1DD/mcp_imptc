# IMPTC 取证工作流

## 1. 前置条件与授权

使用已配置的 imptc-forensics stdio MCP。先核对是否已有获授权的外部专用**可见** Chrome；没有时询问“是否需要我帮你打开专用 Chrome？登录和验证由你亲自完成。”用户同意后，Agent 可通过本机工具启动已安装的 Chrome；MCP 本身不提供启动工具。不擅自安装 MCP/Skill、下载浏览器、启动线上服务或修改调用端配置。

启动前核实操作系统、已安装 Chrome 可执行文件、非默认专用 profile 的绝对路径及调试端口占用。只使用经确认的专用目录，不连接日常个人浏览器；新建 profile 限受限且 Git 忽略的位置，POSIX 目录0700，Windows核验ACL。启动参数包含 `--remote-debugging-address=127.0.0.1`、`--remote-debugging-port=9222`、`--user-data-dir=<专用绝对路径>`，不传 `--headless`，启动后核实窗口可见且端口实际仅在回环监听。不得公网开放、杀掉占用端口的进程、复用身份不明的浏览器或擅自更改已有 profile；端口冲突或缺少工具时说明阻碍并与用户确认，不另起未经确认的实例。启动同意不替代页面取证、历史导出或敏感请求头采集的独立确认。

用户亲自登录、输入验证码、扫码、人脸验证，Agent 不代解、不索取密码、不抓取验证链。登录期间不 reload。默认只有被动记录授权，不等于主动历史查询、敏感头采集或交易执行授权。

证据落盘到专用绝对目录 `EVIDENCE_DIR`；默认是安装包根目录 `.private/`。POSIX 目录 0700、文件 0600，路径不得经过符号链接；已有宽权限目录会被拒绝，应请用户选择新的专用目录或自行修正。Windows 必须人工设置 ACL，mode 不保证隔离。目录须 Git 忽略；原始 JSON、业务 CSV、截图、凭据、profile 不得提交或公开。自动脱敏不能替代私密存储。

如使用 chrome-devtools CLI 在用户确认后辅助启动、观察、导航、截图，先查已安装版本的 help，再使用其确实支持的参数；本 Skill 不固定 CLI 版本，不推测 `start` 参数，不把 headless 默认行为当作可见浏览器。不通过 CLI 绕过本 MCP 的业务查询限制。

## 2. 定位与补挂

1. `connect({})` 检查目录并列出允许的 IMPTC 标签；必要时 `list_pages({})` 刷新列表。
2. 让用户确认页面菜单与目标 URL，使用返回的 `pageId`。它是 CDP target ID，不能填写 CLI 数字序号。列表不返回标题和 URL 查询参数；同路径多标签时进一步人工核对，不猜目标。
3. `hook_page({pageId})` 补挂当前页面并注册该标签后续文档的 document-start。默认 `captureHeaders=false`、`confirmSensitiveCapture=false`、`fullPaths=[]`，不 reload、不发主动业务请求。
4. 检查 `stats({pageId})`，保存操作前完整性基线，然后 `watch_start({pageId,durationSeconds:1800})`。确认 `running` 后才让用户执行需要留证的一次性操作。

允许页面限 HTTPS `www.imptc.com` / `imptc.com` 默认端口。被动钩子限同源 `/out/`，记录可观察的 fetch/XHR/WebSocket，不是全浏览器网络抓包；已发出的请求、iframe、其他标签、worker、浏览器隐式头或未覆盖传输不承诺完整。禁止针对登录/认证/密码/验证码路径取证；实现的过滤与脱敏也不是绝对敏感信息识别器。

一个 MCP 会话只挂一个标签。**旧标签仍存活**时换标签：先停止旧 watch 并归档，重启 MCP 后重新确认、hook、watch。**旧标签已被用户关闭**时：`watch_stop` 返回 `final:null`＋释放说明，或直接 `hook_page` 新标签（自动释放已关闭旧标签，返回 `releasedClosedTabs`，watch `stopReason=target_closed`），无需重启 MCP；关闭标签的 sessionStorage 缓冲不可达，只保留此前归档，缺口须披露。采集配置不能中途更改；需要更改时归档后重启 MCP 并用新标签。页面已有其他取证记录器时不要叠加，使用独立浏览器或由用户完成原取证。

### 敏感请求头与正文限长

只有说明风险并取得用户明确授权，才同时设置 `captureHeaders:true` 和 `confirmSensitiveCapture:true`。只保留可观察的业务请求头原值，响应头不入档，不保证获得浏览器自动附加的 Cookie；密码相关内容仍排除。其他项目曾获全量采集授权不向本包或其他同事传播。

默认每段正文最多 262144 字符（256 Ki），最多 600 条记录。`fullPaths` 可预设最多 20 个精确 `/out/…` 路径、每项最多 300 字符，将匹配正文上限提高到 1 Mi 字符，仍可能截断。它不扩大主动查询白名单，不允许任意请求。

## 3. 保全、watch 与一次性写操作

MCP 不提供点击交易写入按钮的工具，Agent 也不得借其他工具执行。用户自行决定和操作交易时，仅被动留证，绝不为补证重复申报或撤销。

操作前保存 `stats` 的 `count`、`seq`、`revision`、`dropped`、`writesDropped`、`truncatedCount`、`framesDropped`、`pending`、`persistenceError`、`restoreError` 及 watch 状态。说明已有缺口，不能把非零统计包装为完整证据；再确认 watch 已启动。

- `watch_start` 立即检查一次，之后每 5 秒比较本地快照哈希，变化时归档，不主动查询平台。`durationSeconds` 为 10–3600 的整数，默认 1800。
- 在途响应正文补全、pending 变化会更新 `revision`；即使 count/seq 不变，快照变化仍可触发归档。等待请求自然完成后再做最终归档，不忙轮询。
- watch 到期尝试最终归档；异常会停止，`stats.watch.stopReason` 可见原因。检查 `running`、`lastArchive` 与计数；不要承诺后台一直正常。
- `archive({pageId,label:"capture"})` 或 `dump({pageId})` 都保存当前缓冲 JSON 和 SHA-256 清单，不清桶，不返回正文。label 仅 1–40 位字母、数字、下划线或连字符。
- `watch_stop({pageId})` 停止定时器并保存最终缓冲，不关闭浏览器、不清桶。MCP 退出不保证自动最终归档，应正常结束前主动执行。

sessionStorage 只保存当前标签快照，受配额、标签关闭、崩溃和恢复版本/配置条件影响；恢复的未完成记录可能标记 `interrupted`。它不是磁盘证据替代品，不保证崩溃无损。MCP/CDP 断线后先确认页面，再重新 hook/watch；原有进程或钩子看似存在不等于归档恢复。

`clear({pageId,confirmClear:true})` 仅在用户明确允许且先归档后使用。工具再保存 before-clear 备份；pending 非零或备份期间 revision 改变则不清。不要自动清桶解决掉数。

`reload_with_hook` 须用户明确允许并传 `confirmReload:true`，工具先归档，仅允许 `/xh/stc/`、`/zcq/stc/`、`/js/stc/` 下符合检查的业务页，且 pending 必须为零；登录、扫码、人脸验证中禁用。返回只表示发出重载请求，不代表首屏完整，随后检查 stats。不要用刷新“修复”认证。

## 4. 逐页确认历史导出

每个新页面单独询问并记录：

> 是否导出本页历史？仅当前样本还是指定日期范围？地区、类型、交易单元是什么？需要 JSON 还是 JSON + CSV？允许的日期清单/请求次数上限是什么？

没有明确答复就停留在被动取证；不默认全历史、不由最早日期试探数据范围。参数默认值不等于用户同意。使用 [证据模板](evidence-template.md) 保存导出选择与确认范围，单元仅私密记录、不在公开文档给真实 ID。

### 支持的模板与参数

`query_history` 必填 `pageId`、`confirmReadOnlyExport:true`、`dataset`。披露类数据集必填 `date`（有效 `YYYY-MM-DD`）；`listing_all` 不需要日期。可选 `energyType="1"`、`area="全网"`、`unitId`、`format="json"`，以及挂牌专用 `reqType="1"`、`currentPage=1`、`pageSize=1000`。格式只允许 `json`、`json_csv`。

| dataset | 实际请求模板 | 特有参数 |
| --- | --- | --- |
| `load` | `getQwtdfhycData/{date}`，POST 空对象 | 单日 |
| `east_export` | `getCrdsjhData/{date}`，POST 空对象 | 单日 |
| `non_market` | `fsccl/{date}`，POST 空对象 | 单日 |
| `hydro` | `sdcl/{date}`，POST 空对象 | 单日 |
| `reserve` | `getCrqwbyrlData/{date}`，POST 空对象 | 单日 |
| `storage` | `getSchcnjztsjhData/{date}`，POST 空对象 | 单日 |
| `renewable` | `getXnyfdnlycData`，POST `{time:date,name:energyType,area:映射值}` | `energyType` 字符串 0/1/2，area 固定枚举；0 仅全网 |
| `clearing_price` | `/out/qctc-pm-xh-out-api-report/cockpit/clearingPrice?queryDate={date}`，GET | 单日 |
| `daily_settlement` | `/out/qctc-js-fwzx-server/xhjyjs/rqsjs/search/queryTable`，POST `{ksdate:date,jsdate:date,jydyid:unitId}` | 已授权 unitId，1–100 位字母/数字/下划线/连字符 |
| `listing_all` | `/out/qctc-pm-zcq-out-scgp/tradeScgp/findAllData`，POST 复用本标签已记录的挂牌请求体 | `reqType` 1=火电、2=绿电；`currentPage` 正整数；`pageSize` 1–1000 |

前七项路径前缀为 `/out/qctc-pm-xh-out-api-declare//out/sctjfxyyc/crqwxxfb/`，保留实现中的双斜杠。地区只选 MCP schema 中的固定枚举，不凭空构造名字或原始编码。没有任意 URL、请求体、多日期参数；未知接口或批量能力先独立方案扩展，禁止用任意 fetch 绕过限制。白名单之外的只读接口经用户独立授权后走**契约驱动的临时只读脚本**直调（不依赖浏览器、不改 MCP 白名单），方法与边界见分享包根目录 [imptc取证方法与实践记录 §7](../../../imptc取证方法与实践记录.md)；写接口一律不入契约、不直调、不重放。

### 挂牌列表：模板复用与分页

`listing_all` 走页内 fetch 通道，与披露类共用同一套锁、冷却、上限与失败即停纪律，差别只在请求体来源：

- **请求体必须来自本标签已记录的真实挂牌请求**。工具取最近一条可解析的同接口 `reqBody` 作模板，保留其中的场次、交易单元、起止日期、排序与筛选字段，只覆盖 `reqType` 与 `page`。不接受手工拼场次 ID 或交易单元，也不接受任意请求体。
- 缺少可解析模板时返回 `template_not_observed`：先由用户在已挂钩标签打开挂牌列表并查询一次，再重新调用；不要自行探测补齐。
- `reqType=1`（火电）与 `2`（绿电）是同一接口的品种参数，**共享同一条 31 秒冷却**，切换品种也要等满间隔。
- 单页上限 1000。返回摘要含 `reqType`、`seqId`、`currentPage`、`pageSize`、`totalSize`、`totalPage`、`rows`、`incomplete`。`totalPage>1` 或本页行数少于总数即 `incomplete:true`，工具就此停止，**不自动翻页**；须用户确认后按 `currentPage` 逐页再查，仍守同接口 31 秒间隔。
- 挂牌列表虽是 POST，但属只读查询；申报、撤销、摘牌等写接口一律不入白名单、不直调、不重放。
- 响应被防护节点拦截时返回 `waf_or_gateway_blocked`（HTTP 403），原始响应仍留证；不重试，先核对页面与登录状态，或改由用户在页面操作后被动取证。

### 观察、节流与停止

1. 用户先在当前已挂钩标签正常查询该页面，使匹配接口进入记录器。`endpoint_not_observed` 表示缺少证据，不能自行探测接口补齐。
2. 每次只请求一个已确认日期（`listing_all` 为一次一个已确认页），串行执行，不跨标签/进程并发规避。实现以浏览器锁和同接口时间状态约束至少 31 秒间隔，刚观察到的页面请求也计入。
3. `cooldown` 返回 `retryAfterMs`：等满后再调用一次，不忙轮询；`another_query_running` 先等当前查询结束，不起并行副本。
4. 缺会话、网络/超时、认证/业务失败、截断、结构变化或未知结果时停止，不自动重试。用户亲自恢复登录/业务状态后才 `connect({confirmSessionRecovered:true})` 解除本 MCP 的暂停，再核对页面、hook 和授权范围。不要通过重启 MCP 绕过暂停。

### 成功判据与输出

绝不因 HTTP 恒为 200 就判定成功。当前 `query_history` 要求完整 JSON、HTTP 200、未截断，并按数据集验证：

- `daily_settlement`：`Number(body.status) === 1` 且 `body.data.table` 是数组。
- `listing_all`：`body.code === 0`、`body.ok !== false`、`body.error !== true`，`body.data.datalist` 是数组，且 `body.data.page` 是分页对象；缺分页元数据按结构变化处理。
- 其他披露类数据集：`body.code === 0`、`body.ok !== false`、`body.error !== true` 且 `body.data` 是数组。

成功但空数组是“本次返回空”，不是自动证明无历史、未披露或永远无数据。其他被动接口须分别核验自己的业务成功判据，不把上述规则套到所有接口。

主动响应读取上限为 4 MiB；超过上限视为失败，不把部分正文称作完整。正常收到响应后先保留原始 JSON（含 `request`、`startedAt`、`finishedAt`、`http`、`respBody`、`truncated`），再验证；验证失败会暂停并返回证据索引，未必生成 CSV/manifest。网络错误可能没有完整响应证据。

成功时生成 JSON、可选派生 CSV 及 `query-manifest`。仅对象数组能转 CSV，检查 `csvSkipped`；空数组、空字符串、null、缺字段、0、负数的解释以原始 JSON 为准。CSV 带 BOM、使用字段并集并做公式防护，空单元格不能区分 null/缺字段/空字符串，不能反推原始响应。

## 5. 字段映射与交付

只读核验已加载的前端 JS 与当前页面映射，不探测未加载源码或其他平台；本 MCP 没有源码下载工具。若使用外部观察工具，仍受同一授权边界约束。

新能源对照使用 `name=0/1/2` 对应全网合计/风/光；`name` 与 `area` 是不同维度，类型 0 只支持全网。已有实测映射线索：`area` 为空时核验 `SCVALUE`；地区口径核验 `YCVALUEPLUS2` 为实时出清、`YCVALUEPLUS3` 为实际计量。复核时必须记录对应页面、请求、原始字段路径与已加载 JS 证据，不写真实地区、数值或账号样本到公共文档。**字段名不能推断“3天”**，不得把 `PLUS3` 或字段后缀直接当成天数；日期、披露、快照与发布时间另行核验。

按模板交付必要摘要与私密文件索引，核验原始件字节的 SHA-256。被动快照已经过滤/脱敏/限长，不是完整原始网络流；SHA 证明落盘文件一致性，不证明业务真伪、源服务器签名或无漏数。合成测试与真实验收分别列证据和未验项；不回显大段 body，不把真实业务材料加入公共包。

## 6. 故障排查速查（2026-12-06 首次真实使用沉淀）

- **页面空白/很慢 ≠ 浏览器坏**：先 `curl -s -o /dev/null -w '%{time_total}' https://www.imptc.com/` 看网络基线，再 `node scripts/cdp-load-timing.mjs <port>` 测文档层 load 事件。文档层快而内容空白＝SPA 业务 bootstrap 层（会话/bootstrap 请求）问题或平台临时拥堵；让用户重触发只读查询并看记录器 pending/失败请求定位，不要搬 profile、换浏览器或以修浏览器为由改走服务端托管凭据直调接口。经用户独立授权的契约驱动只读直调（§4 指针）是补录/爬取的正当通道，与本条故障处置约束不冲突。
- **playwright `connectOverCDP` 报 `Browser context management is not supported`**：某些 Chrome 实例拒绝 `Browser.setDownloadBehavior`；计时/观察改原生 CDP（上述脚本），不要纠缠 playwright。
- **同 profile 对照实例起不来**：同一 `--user-data-dir` 单实例，新进程委托既有实例后退出、新调试端口不监听；扩展对照需复制 profile 或换 profile，不是端口故障。
- **iCloud/同步竞争假设先证伪**：检查 ~/Desktop 是否真实目录、profile 内有无 `.icloud` 占位文件，再下结论。
- **调用端看不到 MCP**：配置来源与加载时机因调用端而异。Qoder 实测：项目 local 来源（`.qoder/settings.local.json`）界面不展示、会话不加载；根 `.mcp.json` 需会话刷新；**用户级连接器注册可热加载**。会话 MCP 目录多在启动时固定，新增后先核对工具列表再取证，必要时刷新或新会话；不要反复改写配置文件试探。
- **挂钩前首屏不补录**：已打开页面挂钩后须用户再触发一次只读查询（刷新/切日期/重选单元），否则记录器为空不代表接口无数据。
