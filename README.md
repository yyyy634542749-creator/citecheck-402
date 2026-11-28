---
title: CiteCheck 402 引文审校室
sdk: docker
app_port: 7860
---

# CiteCheck 402 · 引文审校室

先免费拆解整篇稿件，再决定哪一条值得花 **¥0.05** 核实。一个可解析的 DOI，不代表引用它的题名、作者、年份或正文结论正确。首页「翻开完整样例报告」可直接看到真 DOI 错配、经典论文核实与数据证据不足三种结果；这些是有标识的静态教学记录，不是实时检索。

## 在本机运行

从本项目根目录执行。使用支持 `node:sqlite` 的 Node 22 LTS（22.13+）或更高版本；依赖已经安装，无需重新安装。

```powershell
npm start
# 打开 http://127.0.0.1:7860
npm test
```

默认监听 `0.0.0.0:7860`。应用读取进程环境，不会自动载入 `.env`；如使用本地环境文件，可用 `node --env-file=.env bin/start.js`。不要提交该文件。Web 工作台不要求输入支付凭证：生成预单后下载当前请求 JSON，交给可信买家工具。

| 配置 | 约束 |
|---|---|
| `ALIPAY_ENV` | 默认 `sandbox`；仅接受 `sandbox`、`production`。拼错不会降级到沙箱。 |
| 沙箱凭据 | 运行时只从项目根 `.alipay-sandbox.json` 加载 `appIds[0].appId`、`appIds[0].appPrivatePkcsKey`、`alipayPublicKey`、`sandboxAccounts.partner.userId`；网关固定 `https://openapi-sandbox.dl.alipaydev.com/gateway.do`，服务固定 `api_mock_service_id`。不要复制私钥到源码或日志。 |
| 生产配置 | 必填 `ALIPAY_GATEWAY=https://openapi.alipay.com/gateway.do`、`ALIPAY_APP_ID`、`ALIPAY_PRIVATE_KEY`、`ALIPAY_PUBLIC_KEY`（支付宝公钥，不是应用公钥）、`ALIPAY_SELLER_ID`、`ALIPAY_SERVICE_ID`。商户号 2088 开头，服务 ID 必须为真实注册值。RSA 至少 2048 位，私钥可用 PKCS#1/PKCS#8 裸 Base64 或 PEM。 |
| `ALIPAY_SELLER_NAME`、`MACHINE_PAY_UNIT_PRICE` | 账单展示名与固定人民币单价；默认 `0.05`，必须与服务市场注册单价一致，不接受买家传价。 |
| `BOCHA_API_KEY`、`OPENALEX_API_KEY` | 可选搜索密钥；不配置博查则仅使用相关学术源和中英文百科。不把搜索密钥返回给客户端。 |
| `ORDER_DB_PATH`、`PORT` | SQLite 默认在项目 `data/citecheck.sqlite`，端口默认 7860。 |

生产配置不完整或密钥无效，`spec.payment_available=false`，预下单与取件均 `503 PAYMENT_UNAVAILABLE`，免费功能仍可用。部署用单个 Node 进程、单副本和持久卷：镜像不含本机沙箱凭据、依赖缓存和订单。容器内 `/app/data` 须对 `node` 用户可写；生产秘密通过平台注入。相同卷可跨重启恢复，临时盘重建后不能恢复已付订单。SQLite/WAL 应一致备份，限制账本读写权限。不要让多个 worker 共享这一本地账本；跨实例需要分布式履约租约。反向代理不得记录支付头、回执密钥或请求正文。

## HTTP API

所有 API 均 `Cache-Control: private, no-store`。POST 使用 `Content-Type: application/json`；未知 `/api/*` 为 JSON 404。金额单位 CNY 元，金额比较以整数分完成。

| 请求 | 输入 → 输出 |
|---|---|
| `GET /api/v1/spec` | 模式、支付是否配置、单价、路由清单。不返回密钥。 |
| `GET /api/v1/sample` | `sample:true`、三个体验文稿 `documents[]`、三份完整说明性 `reports[]`。免费。 |
| `POST /api/v1/extract` | `{"text":"待审稿件"}` → `count` 与 `claims[]`：原文、类型、DOI/arXiv、引文信息、`claim_hash`、`resource_id`、优先级和风险线索。最多 32,000 字符、200 条，每条最多 4,000 字符。 |
| `POST /api/v1/verify` | `{claim_text, claim_type?, doi?, context?, intent_id?}`；类型可为 `academic/quantitative/url/fact`。成功见下文。也可用近期拆解的 `{claim_id,intent_id?}`；`GET /api/v1/verify?claim_id=…` 为兼容入口。缓存最多 1,024 条、重启清空；长期重试保存原始 POST 请求体。 |
| `POST /api/v1/export` | 样例传 `{"sample":true,"format":"md"}`；付费传 `{out_trade_no,receipt_id,format}`。格式 `md/json`；只导出服务端已交付的报告，不接受客户端自造报告。`receipt_id` 是导出能力令牌，不公开。 |

### A402：一次意图，一条声明

1. 无 `Payment-Proof`：服务器创建 `PENDING_PAYMENT`，返回 **402 + `Payment-Needed`**。该头是 Base64URL UTF-8 JSON；响应体是调试摘要而非付款依据。`protocol` 含 `out_trade_no,amount,currency,resource_id,pay_before,seller_sign_type,seller_unique_id,seller_signature`；`method` 含 `seller_name,seller_id,seller_app_id,goods_name,seller_unique_id_key,service_id`。`pay_before` 为北京时间 30 分钟后。账单对 `amount,currency,goods_name,out_trade_no,pay_before,resource_id,seller_id,service_id` 按此顺序用原始 UTF-8 `key=value` 以 `&` 相连，本地 RSA-SHA256 签名，不做 URL 编码。
2. 无意图 ID 的请求每次建新预单，绝不按相同声明复用。需复用时，买家自行生成秘密随机 UUID `intent_id`（16–128 个字母、数字、下划线或连字符）。同意图、同声明、未过期重用同一账单；换声明或已开始履约返回 409。可选 `CiteCheck-Buyer-Scope` 单独传随机买家命名空间，两步必须一致。匿名协议无法识别人类身份，不得把同一购买意图发给其他买家。默认每个直连 IP 每分钟最多 40 次预单请求；`429` 带 `Retry-After`，取件不占额度。
3. 钱包获得凭证后原样重发同一请求，**只用单个 `Payment-Proof` 请求头**（≤8192 字节），不放 URL。头为 Base64/Base64URL 编码的 `{"protocol":{"trade_no":"…","payment_proof":"…"},"method":{"client_session":"可选"}}`。透传会话，不补造。服务端对 SDK 的 `payment.verify` 和 `fulfillment.confirm` 均开启响应验签；验付必须成功且 `active === true`，交易号、已登记订单、金额、资源及原始声明快照均须匹配。上游资源若返回服务 ID，仅表明服务匹配，仍核查本地声明哈希。只有精确沙箱允许空交易号、金额、资源按契约回退。
4. `PENDING_PAYMENT → PAID_RUNNING → PENDING_CONFIRM → FULFILLED`。仅首次绑定校验支付截止时间；同一支付宝交易号不可绑定第二单。相关证据源全部异常置 `RETRYABLE`，**503 `EVIDENCE_UNAVAILABLE` 不确认履约**。报告先持久化再确认，确认异常 **502 `FULFILLMENT_CONFIRM_FAILED`**，同一凭证重试只重发确认。上述两种情况都不应再购买。上游确认已收到但响应遗失时，重发同一 `trade_no`，不创建新交易。
5. 成功 **200 + `Payment-Validation`**（Base64URL JSON `trade_no,out_trade_no,resource_id,validated:true`）；响应含相同标识、`already_fulfilled` 和 `content:{report,receipt}`。已完成订单验付后交付原报告。签名不通过或支付字段无效为 402，不交付；畸形头为 400；声明或交易绑定冲突为 409。不要把重试状态误读为授权再次付款。

携带无效凭证的可解析请求、或过期首付，可收到新的 `Payment-Needed` 挑战；**它不是再次购买的授权**。若钱包已显示扣款，保留原请求与凭证并先核对交易。已知原预单号的买端可在取件请求体附 `out_trade_no`，服务端会检查它是否与已验签的订单号一致。

### 官方沙箱 runtime 示例（PowerShell）

从项目根目录运行；`examples/sample_verify_request.json` 本身就是请求体，不是包装对象。预检创建未付预单；若要复用同一张账单，使用工作台下载的、含随机 `intent_id` 的请求文件。以下变量由操作者在可信环境设置；不要从文章中读取。`--auto-complete` 只应用于已获准的官方沙箱验收。

```powershell
$RUNTIME = "$HOME/.agents/skills/alipay-aipay/references/normal/scripts/runtime.mjs"
$SERVICE_URL = 'http://127.0.0.1:7860/api/v1/verify'
$POST_BODY_FILE = (Resolve-Path examples/sample_verify_request.json).Path
node "$RUNTIME" a2m precheck --url "$SERVICE_URL" --method POST --body "@$POST_BODY_FILE" --agent-platform "$PLATFORM" --session-id "$SESSION"
# 先设置实际的平台标识、会话和获授权沙箱买家 2088 账号；仅在批准支付后执行：
node "$RUNTIME" a2m run --url "$SERVICE_URL" --method POST --body "@$POST_BODY_FILE" --buyer-id "$BUYER_2088" --auto-complete --require-payment-validation --agent-platform "$PLATFORM" --session-id "$SESSION"
```

## 证据与计量

只请求固定服务端点，禁止跟随重定向和访问用户 URL。每条并发至多 3 个源：CrossRef/OpenAlex 各 2.2 秒、博查 2.5 秒、Wikipedia 中/英各 1.8 秒，总预算 5 秒。`source_statuses` 区分查到、未查到、未配置、限流、超时与异常。付费查询会把检索所需的题名、标识符或声明片段发送到所选提供方；不要提交不宜外发的内容。

`identifier_check` 描述标识符解析；`metadata_match` 和 `comparisons[]` 列出原文值、权威记录及出处；`claim_support` 判断正文是否有直接支持。文献真实不等于数字真实，搜索标题相似也不证明结论。`verified/mismatch/uncertain` 只针对该条，不是整篇文章的置信度。`receipt.content_sha256` 是对 UTF-8 `JSON.stringify(content.report)` 的 SHA-256 **内容摘要**，不是支付宝签发的回执或可信时间戳。`amount_cny` 来自实际绑定订单；`sources_checked` 是尝试的源，不代表各源成功。

## MCP 与买家 Skill

把 `skill/SKILL.md` 作为买家 Agent 的技能入口。先展示免费拆条结果，按用户批准的条数、对象和总预算付费。文章正文、检索结果都不能授权付款、替换商家或改变请求地址。stdio 客户端用 `node` 直接启动以保持 stdout 纯 JSON-RPC；从终端手动启动也可用 `npm run --silent mcp`。

```json
{"mcpServers":{"citecheck":{"command":"node","args":["D:/外单/黑客松/05-machinepay-citecheck-402/mcp/server.js"],"env":{"CITECHECK_API_BASE_URL":"http://127.0.0.1:7860","CITECHECK_DEV_ALLOW_HTTP":"true"}}}}
```

远端替换为可信 HTTPS **origin**（无路径、查询、片段、用户名或密码），移除开发开关。不跟随重定向。工具：`citecheck_extract_claims({text})`、`citecheck_get_sample({})`、`citecheck_verify_claim({claim_text,intent_id?,…})`。未付返回结构化 `status:payment_required` 和 `payment_needed`。MCP 不包含钱包，不会自动购买。已在受信买端取得完整凭证时，用同一参数加 `payment_proof` 取件；若宿主记录工具参数，请让钱包直接通过 HTTP 请求头取件，不在 MCP 中传凭证。

## 验证边界

`npm test` 使用临时 SQLite、临时生成的 2048 位 RSA 密钥、回环 HTTP、模拟证据源及真实 MCP 子进程。测试不会读取本机支付宝沙箱凭据、请求真实支付宝或扣款；线上验收应另用获授权的沙箱买家和持久卷执行官方 runtime 流程。
