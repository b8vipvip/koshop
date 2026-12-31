# Koshop Phase 2 部署与验收

## 已落地范围
- Live Helper Chat 默认站点语言改为简体中文，英文站点入口继续保留。
- `customtheme` 增加买家全页聊天和小组件共用的 Koshop 电商聊天样式。
- 新增真实 LHC 模块路由：`/index.php/site_admin/koshopchat/dashboard`。模块读取 LHC 会话并遵守 `hasAccessToRead` 权限，实时回复仍复用原生会话页。
- 卖家后台浏览器只调用同源 `/api/koshop-seller/*`；BFF 从服务端环境变量读取上游地址与令牌。
- 商品、订单、财务写操作继续使用原 Dujiao Admin 作为安全兜底；不同 Dujiao 版本的 API 路径需在环境变量中确认。

## 构建与部署
```bash
cd /var/www/koshop/apps/koshop-seller-console
npm ci
npm run build
sudo install -d -m 750 /etc/koshop
sudo cp server/.env.example /etc/koshop/seller-bff.env
sudo editor /etc/koshop/seller-bff.env
sudo cp ../../deploy/systemd/koshop-seller-bff.service /etc/systemd/system/
sudo cp ../../deploy/nginx/sell.mall.numbot.cn.conf /etc/nginx/conf.d/
sudo systemctl daemon-reload
sudo systemctl enable --now koshop-seller-bff
sudo nginx -t && sudo systemctl reload nginx
```
把 `third_party/live-helper-chat/lhc_web` 同步到 LHC 部署目录后清理模板缓存。给客服角色授予 `lhkoshopchat/use` 权限；超级管理员可先验证。生产 `settings.ini.php` 若已存在，还需将默认 locale/site access 调整为 `zh_CN`/`chn`，因为仓库改动的是安装默认配置。

## 回滚
```bash
git revert <phase2-commit>
sudo systemctl disable --now koshop-seller-bff
sudo rm -f /etc/nginx/conf.d/sell.mall.numbot.cn.conf /etc/systemd/system/koshop-seller-bff.service
sudo systemctl daemon-reload
sudo nginx -t && sudo systemctl reload nginx
```

## 手工验收清单
1. 打开 `/index.php/chat/start`，确认默认中文并验证全页/小组件、在线/离线留言、买家和客服消息。
2. 客服登录后打开 `/index.php/site_admin/koshopchat/dashboard`，切换多条咨询，并进入原生会话回复、转接、上传文件、结束会话。
3. 打开 `https://sell.mall.numbot.cn`，确认看板、商品、订单、财务接口的真实数据或明确的不可用提示。
4. 检查浏览器构建产物，不应出现数据库密码、支付密钥、Admin/LHC token。
5. 验证原 Dujiao Admin 与原 Live Helper Chat Admin 仍可正常访问。

## Seller Console 千牛风格消息模块

卖家后台消息请求全部经过 `koshop-seller-bff`，浏览器不持有 LHC 密钥。部署时在 `/etc/koshop/seller-bff.env` 设置 `LHC_API_BASE` 与 `LHC_API_TOKEN`，并在 Live Helper Chat PHP-FPM 环境中设置同值的 `KOSHOP_CHAT_API_TOKEN`，随后重启 PHP-FPM 与 `koshop-seller-bff`。

现有 `/root/deploy_koshop_phase2.sh` 无需改变部署结构；它需继续复制卖家前端构建产物、BFF `server.mjs` 和 `lhkoshopchat` 模块。首次启用消息 API 时必须补充上述环境变量。
卖家后台登录还会执行持久化 IP + 账号双维度限流：默认 8 次/15 分钟，触发后阻断 15 分钟；可通过 `SELLER_LOGIN_MAX_ATTEMPTS`、`SELLER_LOGIN_WINDOW_SECONDS`、`SELLER_LOGIN_BLOCK_SECONDS` 调整。状态保存在 `/var/lib/koshop-seller-bff/login-attempts.json`，不依赖 Redis。Cloudflare Tunnel 部署时，Nginx 仅在请求来自本机 tunnel 时使用 `CF-Connecting-IP`，否则使用真实连接来源 IP；请勿绕过 Nginx 直接暴露 BFF 监听端口。


```bash
cd /root/koshop
bash /root/deploy_koshop_phase2.sh
systemctl restart koshop-seller-bff
systemctl restart php-fpm # 按服务器实际服务名调整
```

回滚时切换到上一稳定 Git 提交，重新运行部署脚本，并重启 BFF 与 PHP-FPM。该模块不修改 Dujiao 数据库、支付、订单或自动发货逻辑。

## 买家前台与客服增量部署

仓库内 `deploy/deploy_koshop.sh` 会按 Git 差异检测 Dujiao-Next 买家前台、Live Helper Chat 和 Seller Console。每次构建前都会执行 `npm ci`，确保依赖与 lockfile 一致。Seller Console 构建后将 `dist/` 与 BFF `server/` 同步到 `/var/www/koshop`（与 Nginx/systemd 运行路径一致）；BFF 状态目录 `/var/lib/koshop-seller-bff` 由 `www-data` 持有，目录 0700、状态文件 0600。运行根目录固定为 `/var/www/koshop`，并与 systemd `WorkingDirectory`、Nginx `root` 保持一致；如需迁移目录，必须同步修改部署脚本、systemd 与 Nginx 配置，脚本会在重启前校验。Seller Console 部署时会安装 systemd unit 并执行 `daemon-reload`。LHC 同步会保留生产独有的 `settings/settings.ini.php`，同时继续清理过期受版本控制文件。
媒体上传回收 cron 除了清理 24 小时以上的未完成上传，还会清理 30 天以上的 `state=1` 已附加清单元数据（可通过 `KOSHOP_MEDIA_ATTACHED_RETENTION_SECONDS` 调整，最短 1 天）。该操作只删除 manifest 元数据，不删除聊天消息引用的图片/视频文件；每次最多处理 500 条，并使用独立数据库锁避免并发清理。

```bash
REPO=/opt/koshop BASE_REF=HEAD~1 TARGET_REF=HEAD bash /opt/koshop/deploy/deploy_koshop.sh
```

### Seller Chat operator identity mapping

The seller BFF must map each authenticated Dujiao Admin username to an existing, enabled Live Helper Chat operator ID. Configure `KOSHOP_SELLER_OPERATOR_MAP` in `/etc/koshop/seller-bff.env` as a JSON object, for example `{"seller-a":12,"seller-b":18}`. Obtain the numeric IDs from the LHC operator administration page. Usernames are matched exactly (case-sensitive, after the same surrounding-whitespace trim used for seller login), because Dujiao Admin authenticates exact database usernames. Case-distinct accounts are separate principals and cannot inherit another mapping. Configure the exact account name shown in Dujiao Admin; review old case-folded mappings before upgrading, and let an unmapped variant fail closed rather than aliasing another operator. IDs must be positive safe integers or canonical decimal strings; reject ambiguous/coerced values and duplicate trimmed keys. There is no default operator and no browser-supplied operator ID is trusted; an unmapped account can still access non-chat seller pages but receives HTTP 503 for chat APIs until mapped, the `koshop-seller-bff` service is restarted, and the seller logs in again.

Each chat session also retains the operator ID at login. After changing an operator mapping, restarting the BFF and signing in again are required; existing sessions with absent or differing IDs cannot dispatch chat requests. Non-chat seller pages remain available. An explicitly returned Dujiao login username must match the requested account exactly. The BFF injects the mapped operator ID in a server-to-server header. LHC re-loads the enabled operator and applies its current department, owner, remote-chat, closed-chat and read-only department permissions to inbox lists, unread totals, conversation detail, messages, context, send-status and all write actions. The LHC API records the mapped operator ID as the author of seller messages; it no longer assumes operator ID `1`. Do not expose `KOSHOP_SELLER_OPERATOR_MAP` or `LHC_API_TOKEN` to browser builds.

The seller BFF also checks the authoritative Dujiao principal through
`GET /api/v1/admin/session-authority` before LHC dispatch and again before returning
successful chat reads. A revoked token or a changed account invalidates only the
captured seller session; dependency failures and an older API without this
endpoint deny the chat request as temporary failure rather than granting access or
logging out a valid account. A write already dispatched retains its confirmed
outcome to avoid duplicate retries. Deploy the matched Dujiao API revision first,
verify its session-authority route and current-principal response using an
authorized staging administrator, then update the seller BFF; rollback must
restore a compatible pair. Do not bypass checks or cache positive authority.
Measure the added read queries in the real 8/16-session HTTP/BFF acceptance and
retain that gate until verified; an isolated loopback test does not establish
production performance.

The BFF additionally exposes authenticated `GET /api/koshop-seller/messages/pending-scope`.
It returns a non-credential opaque namespace derived from the current exact
Dujiao Admin ID and session-bound LHC operator ID, not the username or browser
input. The matching seller client obtains this live namespace before allocating or querying pending IDs and supplies it as
`x-koshop-seller-pending-scope` on text/card/media writes and send-status
queries. A mismatched namespace returns 409 before dispatch (or before
releasing a delayed read); already dispatched writes retain their true result.
The header is not passed to LHC and is not authentication. Existing clients
without it retain the normal authorization contract during controlled rollout.
Verify the server endpoint first, then deploy its matching client and check
same-name different Admin IDs, same-account re-login and operator remap; a
rollback must not let a new client allocate a fallback username identity.
The client uses a separate v3 storage namespace; old v1/v2 identity records
are not claimed, deleted or queried under an unproved stable owner, and a
matching prior username-only record (including another old name) prevents
automatic replacement. A scope mismatch freezes the page's pending identity,
preserves old IDs, and requires refresh/re-login; no silent username fallback
if the BFF route is missing. Stop stale clients using the old namespace before
switching or rolling back. This introduces no database schema change; historical
ownership/manual resolution, actual seller acceptance and performance remain gates.
The v3 content fingerprint now uses native WebCrypto SHA-256 (a bounded,
abortable preparation step), rather than the former 32-bit identifier. A
matching older weak fingerprint is retained as status-only; do not treat
a collision or an unavailable cryptographic implementation as a reason to
allocate a replacement request ID. Status reconciliation still requires
exact server receipt evidence.
A terminal response is not proof that the local storage entry was removed.
The seller client rechecks the exact stored request identity and verifies
persistent absence after removal. If removal fails, it retains the original
ID, marks the terminal state when the same entry is still writable, and
blocks automatic reuse in the current page. When both writes and deletion
are denied, the guard is page-local and cannot be promised across a reload.
An original exact server status remains the authoritative reconciliation
route; no new request is implicitly created. The UI reports unconfirmed
local cleanup separately from archive status and clears only the exact
recovered warning. Confirm HTTPS/WebCrypto availability and
compatibility of old pending records in the approved environment.
Seller media preparation also binds the pending identity to the original
source file's SHA-256 bytes, not just filename, size and modification time.
The cancellable FileReader/WebCrypto step has a 15-second deadline and 50 MB
source bound; after compression, the actual image/video upload must fit
the existing 10/50 MB server limits. No ID is allocated on preparation
failure or a replaced view. Matching old metadata-only weak or strong
pending keys are retained and status-only: never infer their original bytes
or silently replace them with a new upload ID. The server still verifies
its actual received file digest and existing transaction/manifest safeguards.
Verify retry/receipt recovery with authorized real images/videos and a
consistent browser/server rollout before formal production acceptance.
For a compacted, previously verified v3 seller receipt that still identifies a
currently owned native message, the seller can explicitly review that exact
message through the existing read-only authorized message page. Only after
that preview and the seller's affirmative confirmation does the client
recheck the same archived receipt and native message ID and retire the
exact local pending record. The immutable server identity remains; the action
never sends or clears a draft. An unknown/missing or changed pointer,
unverified old owner, failed local cleanup, revoked scope, cancellation,
or unavailable dependency leaves the old identity in place. The optional
pending-scope header is also verified for the read-only message preview.
A subsequent new intentional message is a separate explicit send action.
Actual authorized seller and mixed-client rollout acceptance remains required.
The matching seller client holds a secure-context native Web Locks exclusive
lease for its persisted tab namespace for the live document, because a
duplicated page can inherit identical sessionStorage. A cloned live document
is refused before the authority lookup or pending ID allocation; independent
tabs retain their independent namespace. Navigation releases the lease and a
restored document must reacquire a new claim; old callbacks may not reserve or
clear durable records after losing that claim. A missing or replaced existing
session namespace is not regenerated automatically within that document.
Browsers lacking usable Web Locks fail closed for seller message sends/status
instead of silently weakening duplicate protection. Verify secure HTTPS,
supported browser/device capability and correct coordinated client rollout
before release. Hosted CI exercises actual isolated Chromium documents; local
browser skip is not actual production acceptance.

Quick-reply list, export and import-preview reads also recheck live Dujiao
authority before returning data. A quick-reply mutation rechecks after its
storage queue wait and before atomic replacement (after temporary-file fsync),
with the final synchronous local session check immediately before rename.
A temporary upstream failure leaves the previous durable file intact; an
already-dispatched file replacement retains its actual outcome. Shared phrase
library scope is unchanged; this is an account-authority check, not a new role
or shop mapping. Measure real quick-reply/autocomplete and queued mutation
latency alongside the seller HTTP acceptance.

### Public buyer chat idempotency

Buyer text, product/order cards and media uploads now require a stable `requestId`. The public API stores the request key, payload hash, message ID and original response in `lh_koshop_message_idempotency` in the same database transaction as the message and conversation update; media uploads share the transaction with the attached-upload manifest. Retrying the same chat/action/request ID and same payload returns the original message without creating a duplicate. Reusing the key with different content returns HTTP 409. `send-status` is scoped to the existing buyer chat ID/hash and can reconcile a committed send after a lost response. This requires the existing DB_VERSION 356 idempotency table (and DB_VERSION 357 media manifest for uploads); no additional schema version is introduced by this change.


## Kefu operator workbench root

`kefu.mall.numbot.cn` is the staff/operator workbench entry, not a public visitor chat endpoint. The HTTPS virtual host must handle the exact root path before the generic LHC front controller:

```nginx
location = / {
    return 302 /index.php/site_admin/user/login;
}
```

This is only an entry-point redirect. LHC continues to authenticate the login route and every protected `site_admin` route; do not add an authenticated cookie, rewrite protected paths, or weaken LHC ACL checks. The HTTP listener continues to redirect to HTTPS, and ACME challenge handling is unchanged.

The canonical virtual-host template is `deploy/nginx/kefu.mall.numbot.cn.conf`. Apply it to the production Kefu vhost only after backing up the current file, run `nginx -t`, then reload Nginx (do not restart the LHC or application containers). Keep the certificate, web root, PHP-FPM upstream, deny rules, and logs aligned with the host's existing deployment values.

Acceptance from a clean, unauthenticated client:

1. `GET /` returns exactly HTTP 302 with `Location: /index.php/site_admin/user/login`.
2. The login route returns HTTP 200 and renders the LHC operator login form.
3. An unauthenticated request to `/index.php/site_admin/chat/list` returns HTTP 302 to the LHC login route.
4. A CSS/JS asset referenced by the login page returns HTTP 200.
5. `/settings/settings.ini.php` and `/modules/lhkoshopchat/api.php` remain HTTP 403; a missing static asset remains HTTP 404.

Run the repository guard with `bash scripts/test-kefu-nginx-config.sh`. After deploying the vhost, run the live route check with `bash scripts/test-kefu-root-redirect.sh` (override `BASE_URL` for staging). The live check must run without credentials/cookies and must not create a chat session. Roll back by restoring the saved vhost file, running `nginx -t`, and reloading Nginx.
