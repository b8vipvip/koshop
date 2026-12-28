# 提现请求身份存储 v2 验收与协调升级（#614）

本次变更处理原生 Chromium 多文档测试偶发的旧提现回执清理新请求身份的问题。测试使用一次性本地站点、合成金额及身份；没有实际提现、拨款或生产数据操作。

## 权威及协议
- IDB `koshop_affiliate_withdraw_pending_v2` 的严格读写事务是单一浏览器内当前已验证提现 scope 的唯一请求身份权威。确认、查询、放弃和重试只能操作精确请求 ID；不同金额、渠道或账号的待确认请求不能自动替换。
- 旧 scope 版本 2 保持不变。旧 localStorage 待确认身份只读迁入并保留，不在迁移后作为权威；已完成的旧影子不重复导入。检测到旧影子变化，或初始化标记仍在但 IDB 状态丢失，停止新申请。不要手工删除标记或待确认凭证来绕过异常。
- 看板必须明确返回 `withdraw_request_storage_version: 2`；新前端新申请必须带 `request_storage_version: 2`、明确请求 ID 与当前看板的 `request_scope`。服务端核对该 scope 与已验证账户一致，拒绝跨账号延迟提交。服务端在任何财务写入前拒绝缺失/不匹配的协议。查询旧凭证、已存在的确切回执和非财务放弃路径仍可核实。此兼容门禁不是身份验证的替代：服务端现有账户、金额、幂等及余额权威仍适用。
- 浏览器缓存跨进程不是权威。BroadcastChannel/焦点/旧 storage 事件仅提示重新读取 IDB，不携带收款数据、金额或请求 ID。当前 UI 显示的请求与事务读到的请求变化时，要求重新核对并显式操作，不自动创建替代请求。

## 上线前必须通过
1. 原生 Chromium 独立文档：同 scope 并发唯一 ID、旧回执不能清理新 ID、不同 scope 隔离、重载、排队撤销；保留原失败断言。模拟 IDB/legacy 异常、存储丢失、请求显示与事务竞态、账户切换、表单编辑、未知回执、放弃竞态。
2. HTTP/数据库隔离回归：不支持协议的客户端不能创建任何财务记录或预留金额；协议 v2 的确切请求重试仍是同一记录。验证看板 no-store、旧回执查询、放弃非财务栅栏及错误/金额验证，无真实资金操作。
3. 协调升级：保留旧版本和备份；暂停接收旧版本新申请、确认既有在途请求已结束或完成确切凭证核对，先部署并验证服务端协议门禁，再提供相配套前端。确认缓存中的旧前端不能创建新的提现，保留其只读回执核对途径。客户端仅在看板明确宣告新协议后开放新申请。
4. 若出现 legacy 状态变化、初始化标记存在但 IDB 丢失或未知提交，停止该 scope 的新申请，由授权人员核对服务端既有提现/凭证和账本。不可按猜测重建凭证、清理未知记录或执行真实测试提现。
5. 回滚：不能回滚到会允许旧前端创建新提现的服务端而仍开放提现。保留新门禁，或暂停提现申请后协调恢复；不删除 IDB、legacy 影子及初始化标记。核查版本、真实入口和非财务回执查询之后再恢复。

本文件是验收与回滚计划，不代表已执行线上部署或授权真实资金操作。

## 私有推广财务响应缓存边界

- 推广看板、佣金历史、提现历史、精确提现回执、提现申请/放弃回执以及推广开通响应均必须返回 `Cache-Control: no-store`。
- 响应头应在身份校验和业务处理之前设置，确保未认证、旧协议拒绝和业务失败响应也不会被浏览器或共享缓存保存。
- 自动化 HTTP 回归应分别覆盖成功与拒绝路径；该要求只限制缓存，不改变鉴权、幂等或财务业务语义。

### 私有接口拒绝路径回归覆盖

除已认证成功响应外，HTTP 回归还必须确认以下失败路径在认证/业务处理前就带有 `Cache-Control: no-store`：

- 未认证的推广看板、佣金历史、提现历史、精确提现回执、提现申请、放弃回执及推广开通。
- 缺失/无效提现协议版本、缺失或格式错误的 request ID、缺失或跨账户 scope。
- 无效 JSON 请求体，以及重复的精确回执查询参数。

这些检查仅验证响应不可缓存，不得放宽鉴权或改变拒绝语义；任何失败响应均不得产生提现记录或改变余额。

### Channel / Telegram API 私有财务响应缓存边界

- `POST /api/v1/channel/affiliate/open`、`GET /api/v1/channel/affiliate/dashboard`、`GET /api/v1/channel/affiliate/commissions`、`GET /api/v1/channel/affiliate/withdraws` 和 `POST /api/v1/channel/affiliate/withdraws` 必须在任何身份解析、凭证检查或业务处理前设置 `Cache-Control: no-store`。
- 覆盖成功、幂等重放、无效金额拒绝及失效 Channel Credential 拒绝响应；不得让浏览器、Service Worker 或共享代理缓存账户余额、提现收款信息、佣金明细或提交回执。
- 公开点击归因接口只记录匿名/渠道来源事件，不返回账户财务状态，不属于本条私有财务缓存范围。

### Channel / Telegram withdrawal request identity enforcement

- Channel withdrawal submissions must include a canonical v2 UUID `request_id`; missing and malformed IDs are rejected by a shared syntax validator before Telegram OAuth identity provisioning or any financial reservation.
- The Channel handler must never use the service's legacy unkeyed withdrawal path. The service repeats identity validation at its own boundary as defense in depth.
- Regression coverage verifies missing, malformed, and nil UUID requests return HTTP 400 with `Cache-Control: no-store` before Telegram identity provisioning; no withdrawal row is created and the available commission ledger remains unchanged. A service unit table also locks down canonical UUID, normalization, empty, nil, and malformed cases. The Channel HTTP regression supplies a valid channel identity together with missing, malformed, and nil request IDs, then asserts that no user, OAuth identity, or withdrawal row was provisioned. The public storefront HTTP regression also rejects the nil UUID at the authenticated request boundary and verifies that invalid identities create no financial row.


### Malformed abandon-fence receipt fail-closed behavior

- An exact request-key row is either a positive, non-deleted withdrawal with a well-formed 64-character hexadecimal payload digest or a fully valid zero-value, soft-deleted abandon fence; malformed rows or malformed digests must return a conflict, never an empty/unknown receipt.
- An abandon fence must keep its rejection reason empty in addition to the existing zero-value, empty payout fields, unprocessed state, exact marker, and no-bound-commission checks.
- Regression coverage corrupts the rejection reason and the positive withdrawal payload digest format, confirming exact receipt lookup and repeated abandon fail closed without returning a safe/empty result.

### Channel / Telegram private affiliate early-rejection regression

- Exercise dashboard, commission history, and withdrawal history with a missing channel identity; exercise affiliate enrollment and withdrawal submission with malformed JSON; and exercise a syntactically valid withdrawal intent with no channel identity.
- Every private response must retain `Cache-Control: no-store` even when rejected before identity resolution.
- The missing-identity and malformed-body cases must not provision a user or Telegram OAuth identity and must not create a withdrawal row.
- These are isolated HTTP/SQLite tests only; they do not verify production gateway caching or replace live deployment checks.

### Channel mutation credential rotation boundary

- The withdrawal reservation transaction must reject an authenticated channel proof if the channel key, channel secret, channel type, or enabled status changes after request authentication but before the reservation transaction begins.
- The rejection must leave the target and unrelated affiliate commission rows unchanged and create no withdrawal request. User token-generation changes and Telegram identity transfers remain covered by the same stale-authority suite.
- Tests use synthetic credentials and isolated SQLite fixtures; they do not mutate a production channel client.


## Release gate linkage

The production rollout and release checklists must remain blocked until the following are evidenced on an authorized staging/production-like environment:

- Public withdrawal writes enforce protocol v2, exact account scope, and canonical UUID; Channel/Telegram writes validate the canonical UUID before OAuth identity creation.
- Current and cached browser clients are verified: current clients use the strict IndexedDB transaction; obsolete clients cannot create new requests but can perform exact read-only receipt lookup.
- Backup/restore preserves legacy NULL request keys, the unique request-key index, and permanent soft-deleted abandon fences. Rollback cannot restore an unkeyed writer while withdrawal creation remains enabled.
- All checks are read-only or use synthetic records. No real payout is permitted as a release test.

CI success alone does not satisfy these production gates.


## MariaDB schema-check integration regression

The CI fixture executes the exact read-only `AFFILIATE_WITHDRAW_SCHEMA_CHECK.sql` against a disposable MariaDB database. It verifies the clean legacy/keyed/fence baseline, then injects duplicate keys, malformed keyed digests, a NULL request key paired with a non-empty digest, NULL-valued abandon fields, commission-bound fences, a missing unique index, and a non-InnoDB commission table. Each corruption must be reported; the checker itself must not mutate fixture rows. A legacy row may retain a NULL key with a NULL or empty digest, but a non-empty digest without its key is malformed. This is a synthetic database test and is not production acceptance.


MariaDB uses case-insensitive collations by default for common text columns. The schema preflight therefore applies binary/case-sensitive checks to SHA-256 keys, digests, the abandon marker and the fence status. CI includes uppercase-key/digest/marker/status fixtures so a case-insensitive collation cannot silently accept noncanonical identity data.


The MariaDB CI fixture also deliberately alters the disposable table metadata to a short request-key column, a non-nullable request-key column, and a short digest column. Each schema drift must produce `FAIL`. The fixture compares complete row snapshots before and after every checker invocation, not only row counts, so an in-place value mutation cannot pass as read-only.


### Nullable request digest compatibility gate

The `affiliate_withdraw_requests.request_digest` column must remain exactly `VARCHAR(64) NULL`, matching the ORM and preserving legacy rows whose request key and digest are both NULL. The read-only MariaDB schema preflight checks the width and `IS_NULLABLE = 'YES'`; the disposable CI fixture deliberately changes the column to `VARCHAR(64) NOT NULL` and requires the preflight to return `FAIL`. This check is schema-only and must never backfill legacy identities or modify existing financial rows. The release-contract regression also locks both nullable identity columns and the NOT NULL drift fixture. CI evidence does not replace authorized backup/restore and production-equivalent verification.
