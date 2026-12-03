---
name: imptc-forensics
description: 在用户授权的 IMPTC 业务页使用 imptc-forensics MCP 进行被动请求取证、字段映射核验、私密证据归档及逐页确认后的白名单单日历史导出；适用于业务页面解析、请求响应留证、JSON/CSV 导出和完整性检查，不用于登录代解、交易执行或任意接口抓取。
---

# IMPTC 业务取证

先读 [工作流与工具约束](references/workflow.md)，按 [证据模板](references/evidence-template.md) 整理结果。缺少 MCP 或专用浏览器时说明前置条件，等待用户手动配置；不要自动安装、下载或启动浏览器/线上服务，不修改用户配置，不关闭用户浏览器。

## 不可越过的边界

- 仅操作用户授权的 HTTPS IMPTC 业务标签。让用户亲自完成密码、验证码、扫码、人脸等登录验证；禁止任何浏览器代解或全登录链抓包。
- 默认被动取证，不点击申报、撤销等交易写入按钮，不重放写请求。一次性写操作由用户自行执行，取证前保存 stats 完整性基线并启动 watch。
- 主动 `query_history` 必须逐页面询问导出范围、日期、地区、类型、单元和格式；未明确确认则不调用，默认拒绝自动全历史。工具布尔确认不能替代真实用户同意。
- 不借任意 fetch、CDP 求值、CLI 或其他工具绕过白名单。未知接口及批量扩展先独立方案确认；IMPTC 授权不意味着其他平台授权。
- 敏感请求头默认不捕获；只有用户明确知情授权后才同时设 `captureHeaders:true`、`confirmSensitiveCapture:true`。这是请求头授权，不含响应头或完整登录链。其他项目/同事的历史特批不自动继承。
- 保留凭据及业务证据仅限专用受限目录：POSIX 目录 0700、文件 0600；Windows 必须人工核验 ACL。自动脱敏不保证清除所有敏感数据，正文默认不回显，任何原始证据及派生业务文件都不提交 Git、不公开。

## 执行顺序

1. 确认专用可见 Chrome 已由用户启动，CDP 仅本机回环。可选 chrome-devtools CLI 先查 help 核版本，只用于获授权的观察、导航、截图，不猜参数或启动行为。
2. 调用 `connect`、`list_pages`，按 URL 核对目标。`pageId` 是 CDP target ID，不是 chrome-dev CLI 数字序号，禁止猜 ID。
3. 调用 `hook_page`（默认参数），再 `stats`。补挂只记录之后的请求，document-start 仅当前标签；一个 MCP 会话只挂一个标签，切换新标签须先结束旧会话并重新确认。
4. 记录 `dropped`、`writesDropped`、`truncatedCount`、`pending`、`revision`、持久化错误等基线，再 `watch_start`。默认 1800 秒、最多 3600 秒，每 5 秒检查变化，无业务轮询。不要在登录/扫码过程中 reload。
5. 让用户操作已确认页面，核对请求、响应、页面和已加载 JS 的字段映射。不要以 HTTP 200 代替业务成功；不要按字段名猜业务日期、单位或时间含义。
6. 经独立导出确认后，才按白名单执行 `query_history`。每次单日、串行、同接口至少 31 秒；`cooldown` 按 `retryAfterMs` 等够再调用，不忙轮询。遇认证/业务/网络失败或结构变化立即停止，不自动重试；用户恢复后才 `connect(confirmSessionRecovered=true)`。
7. 检查 body 补全与 `revision`、掉数、截断和 watch 状态；`dump`/`archive` 不清桶。JSON 为依据、CSV 为派生，核对 manifest 的 SHA-256 和导出缺项。结束用 `watch_stop` 保存最终缓冲，报告未核边界。

## 中断与完整性

- MCP 掉线/重启后重新 `list_pages`、核对 URL、`hook_page`、`stats`、`watch_start`；不能假设自动恢复。
- sessionStorage 是当前标签快照，不是可靠持久日志；关闭标签、配额、崩溃或未完成响应会造成缺口。不得承诺无损。
- 响应 body 补全会更新 revision 并触发后续 watch 归档；只看条数不变不能判定完整。watch 异常会停止，用 stats 检查原因，不默默重试。
- `clear` 非默认操作，必须用户确认，先归档，再 `clear(confirmClear=true)`；有在途请求或新活动则不清。`reload_with_hook` 也必须用户允许并先归档，登录/扫码/人脸期间禁止，返回后重新检查 stats。

## 输出约定

按模板给出页面导航与 URL、Asia/Shanghai 业务时间和 UTC 抓取时间、成功判据、字段映射证据、点数/单位/末点语义、原始件与 SHA-256 来源、导出选择及待核事项。分开标注合成测试与真实验收；只给必要结论与私密证据索引，不把真实数值、地区样本、账号、凭据或个人路径写进公共示例。
