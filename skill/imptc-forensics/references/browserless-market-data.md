# 无浏览器市场供需取数（契约驱动直调）

适用 Skill/MCP **0.4.1+**。本文是方法记录 §7「契约→脚本」路径的**可执行契约**：取 IMPTC 市场供需历史与每日数据**不需要连接浏览器或 MCP**，不要走 connect/hook_page；按本文拼请求即可。方法原则与踩坑见包根 [imptc取证方法与实践记录 §7](../../../imptc取证方法与实践记录.md)。

## 0. 授权边界（先于一切技术细节）

- 须用户独立方案确认与明确授权；只读；失败即停不重试。
- 频率按 IMPTC 直调爬虫口径：**单个交易账号全接口请求间隔大于 2 秒、每日累计不超过 4500 次**（失败与重试均计数）；平台、接口或工具另有更严格限制时从严（MCP 白名单 `query_history` 同接口 ≥31s 是该工具专有限制）。多账号并行须用户另行授权。
- 写接口（申报/撤销/摘牌等）一律不入本契约、不直调、不重放。
- 凭据原值仅驻内存或 Git 忽略的受限私密位置（0700 目录/0600 文件）；不入脚本正文、Git、日志、公开仓。

## 1. 凭据链模板（使用方自备托管会话）

1. 只读取出使用方服务端**加密托管的平台会话**：密文＋元数据（平台租户、账号、版本号）。**版本号必须与密文同一次查询取出**——托管服务周期续期会递增版本号，错配即解密失败。
2. 密文形状 `base64(iv).base64(ct+tag)`，tag 为 ct 末 16 字节；解码兼容标准与 URL-safe Base64。
3. 用使用方提供的保管库密钥做 AES-256-GCM 解密，AAD 模板 `imptc:LIVE:<平台租户>:<账号>:<版本号>`。报 tag 校验失败先核解码与 AAD 构造，不要误判密钥或数据损坏。
4. 明文为凭据 JSON（accessToken/refreshToken/tenantId 等）。**后续所有平台请求的租户头一律取明文内 tenantId**，不是托管记录行的业务系统租户。
5. 调 check_token（§2）核寿命；剩余够本轮直接用 AT，**不碰 refreshToken**（对托管保活零影响）。

坑：平台界面显示「会话已过期」≠服务端会话失效，以 check_token 判定；保管库主密钥不得离开其所在服务器；具体表结构、密钥位置与读取通道以使用方内部文档为准，本包不含。

## 2. check_token 契约

- `GET /out/auth/token/check_token?token=<accessToken>`。
- 头：`Accept: application/json, text/plain, */*`；`Authorization: <使用方提供的 Basic 客户端凭据>`；`TENANT-ID: <凭据明文 tenantId>`；`skipToken: true`；常规浏览器 UA。
- **租户头坑**：误用托管记录行的业务系统租户 → HTTP 401＋`invalid_bearer_token`，而令牌本身有效（同 AT 直调业务接口仍 200）。遇 401 先核租户头来源，别误判会话失效去重登。
- 成功判据：HTTP 200 且 `code=0`。`data.expiresAt`/`data.serverTime` 为 `YYYY-MM-DD HH:mm:ss`（UTC+8）**字符串，必须先按格式解析再相减**得剩余秒数；按数值直接相减会在发任何业务请求前抛异常报废整轮。
- AT 寿命约 1800s，托管侧通常维持剩余 20–30 分钟。长跑按经过时间递减（记录核对时刻，每次请求前算 `剩余−已过`）；不足时**重读托管密文再解密**续命，优于 refresh；确需 refresh 须先告知用户轮换风险（平台若返回新 refreshToken，托管库旧值失效可能打成需重登）。
- 网关错误响应偶发**双 JSON 拼接** `{...}{...}`，解析防御取首个 JSON 对象。

## 3. 通用请求形态

- **必须带常规浏览器 UA**：脚本库默认 UA 被 WAF 拦 403＋HTML 拦截页，这不是凭据失效。
- 业务头：`Authorization: Bearer <AT>`、`TENANT-ID: <凭据 tenantId>`、`Accept: application/json, text/plain, */*`、`Origin`/`Referer`（对应业务页）；带 body 时加 `Content-Type: application/json;charset=UTF-8`。
- HTTP 恒 200，业务成功判据 `code==0 && ok==true && error!=true`；按接口各自核验，不套统一规则。
- 限流形态：429 或「临时锁定/请求过多/频繁/操作过快」类报文 → 全局暂停并告知用户，不重试。
- 空数组 ≠ 零值 ≠ 无历史，三态分别记录。

## 4. 九接口契约

公共前缀 `P = /out/qctc-pm-xh-out-api-declare//out/sctjfxyyc/crqwxxfb/`（**双斜杠必须保留**）。`{date}` = `YYYY-MM-DD`。

| # | 数据 | 方法 | 路径 | 请求体 | 点数/粒度 |
|---|---|---|---|---|---|
| 1 | 统调负荷预测及实测 | POST | `P + getQwtdfhycData/{date}` | `{}` | 96×15min |
| 2 | 东送计划预测及实测 | POST | `P + getCrdsjhData/{date}` | `{}` | 96×15min |
| 3 | 非市场出力计划及实测 | POST | `P + fsccl/{date}` | `{}` | 96×15min |
| 4 | 水电出力计划及实测 | POST | `P + sdcl/{date}` | `{}` | 96×15min |
| 5 | 正负备用容量 | POST | `P + getCrqwbyrlData/{date}` | `{}` | 96×15min |
| 6 | 储能机组日前计划 | POST | `P + getSchcnjztsjhData/{date}` | `{}` | 288×5min |
| 7 | 新能源发电预测及实测 | POST | `P + getXnyfdnlycData` | `{"time":"{date}","name":"0|1|2","area":""|地区值}` | 96×15min |
| 8 | 现货分区参考价 | GET | `/out/qctc-pm-xh-out-api-report/cockpit/clearingPrice?queryDate={date}` | 空体 | 24×逐时 |
| 9 | 周前新能源总出力预测 | POST | `/out/qctc-pm-xh-out-api-xxpl/xxpl2024/scyyqywh/getScyyDetials` | `{"xxbh":"6.44","date":"{date}","tabname":"zqxnyzclyc","pageNum":0,"pageSize":0}` | 96×15min |

### 4.1 字段语义

- **1–4**：`data[]` 96 行；`TIME`（00:15–24:00，末点标注）、`YCVALUEPLUS1`（S 日预测）、`YCVALUEPLUS2`（S+1 日预测）、`YCVALUEPLUS3`（S+2 日预测）、`SCVALUE`（S 日实测，未来日为 null）。
- **7 新能源**：`name` `"0"`=全网新能源、`"1"`=风电、`"2"`=光伏；`area` 空串=全网，地区值带引号，枚举 8 项：`'巴彦淖尔'`、`'包头'`、`'阿拉善盟'`、`'鄂尔多斯','薛家湾'`（合并为一项）、`'呼和浩特'`、`'乌海'`、`'乌兰察布'`、`'锡林郭勒'`。
  - 全网（`area===""` 或 `name==="0"`）：PLUS1/2/3 = S/S+1/S+2 日预测，`SCVALUE` = S 实测；`name==="0"` 另有 `FSKZSNYFDNLYCVALUE`（S 省间日前预测）、`SJRNCDQYC`（S 省间日内预测）——接口恒回值，页面是否显示取决于账号属性，「页面不展示」≠「接口无数据」。
  - 地区风/光（`area!=""` 且 `name!="0"`）：PLUS1 = S 日预测、PLUS2 = **S 实时出清**、PLUS3 = **S 实际计量**——同日三列，**不是多日预测**；三列原值均须保留。
- **5**：`time`/`positive`/`negative`，单日日前计划，无多日预测列。
- **6**：`time`/`jhz`（字符串数值、含正负），全网储能聚合（MW），非分站/机组；充/放方向按业务口径确认，不由曲线形态或价格反推。
- **8**：`point` 1–24 逐时、**末点归属**（point1 = 0–1 时段）；`qwPrice` 全网、`eastPrice` 呼包东、`westPrice` 呼包西、`prePrice` 日前预出清；单位元/MWh，可为负，`null` = 缺数。
- **9**：`data.tables[0].tbody` 96 行、单元格全字符串 `[序号, 时间, 风预测MW, 光预测MW]`；时间 `YYYY-MM-DD HH:mm` 末点标注。**`date` = 预测标的日**（提前量约 D+5），不是抓取日；空串 = 缺数、`"0.00"` = 真实零；`total/size/current` 恒 0 不可作分页依据，服务端忽略分页一次全回。同编号下分电源类型 tab 是普通 D-1 预测，语义不同，不采。

## 5. 空值与披露形态

- 三态：`null` / 空串 / 真实 0 分别记录，CSV 派生不得混同。
- 乌海 `name=1` 返回空数组为**常态**（无风电场站），免采；其余组合空数组记缺数。
- 正负备用/储能计划：未来日返回空数组；当日未披露 likewise 空数组（不是 96 行全 null），判未披露按空数组处理。
- 披露窗口（**单日观测样本，不外推为平台固定时点**）：统调负荷预测/实测次晨可见（跨夜窗口）；正备用 D 日约 11:45–12:00；储能日前计划 D 日约 19:00–19:15；`prePrice` D−1 约 15:45–16:00。每日抓取自带时间戳自然沉淀，不必单排监控。
- 历史深度按接口各自核、不探测：能取就取、取不到记缺数，不由一个接口起点推断另一个。

## 6. 脚本工程骨架

- 逐请求原始响应 gzip 落盘＋response/gz 双 SHA-256＋manifest；重跑命中缓存不重发（幂等）。
- 日期降序优先最近；多账号（获授权时）每账号独立节流与内存态，不共享全局变量。
- 令牌寿命递减＋不足重读托管续命（§2）；续命失败全局暂停。
- 失败分层：认证/HTTP/非 JSON/结构异常 → 全局暂停；限流 → 全局暂停并即时告知用户；网络/TLS 异常 → 全局暂停（报告时注明**不是限流**）；`code=0` 空数组 → 记缺数继续。
- JSON 为依据、CSV 为派生；CSV 公式防护；空串/null/0 区分。
- 长任务显式给足超时；异常栈不得把含令牌的 URL 打进日志；干净停机由人决定重跑。

## 7. 与 MCP 的分工

- MCP（connect/hook/watch/query_history）：页面被动取证、字段核验、白名单单日导出。
- 本路径：批量历史补录、每日定时爬取，免浏览器。两者互不替代；**浏览器故障不是改走本路径的理由**（本路径须独立授权），见方法记录 §6。