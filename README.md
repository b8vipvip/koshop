# koshop

koshop 是独立于 koko 的虚拟商品商城与客服系统源码仓库。

## 当前线上站点

- 买家商城：https://mall.numbot.cn
- 管理后台：https://admin.mall.numbot.cn
- 卖家工作台：https://sell.mall.numbot.cn
- 客服系统：https://kefu.mall.numbot.cn

旧域名 `shop.cn12.vip` 已停止作为部署、访问、CORS 或商品卡片跳转目标；所有生产入口统一使用上述四个 `mall.numbot.cn` 子域名。

## 技术组合

- Dujiao-Next：商城、会员、钱包、支付、自动发货
- Live Helper Chat：在线客服，一个客服接待多个买家
- Koshop Seller Console：统一卖家工作台

## 目录说明

- third_party/dujiao-next/api：Dujiao-Next 商城后端 API
- third_party/dujiao-next/user：Dujiao-Next 买家前台
- third_party/dujiao-next/admin：Dujiao-Next 原管理后台
- third_party/live-helper-chat：Live Helper Chat 客服系统源码
- apps/koshop-seller-console：统一卖家后台
- docs/codex：Codex 二开任务说明
- deploy：部署脚本、docker-compose、Nginx 配置

## 二开原则

- 客服统一使用 Live Helper Chat；历史客服方案已停用。
- Live Helper Chat 必须从 iframe 临时集成升级为主题/模块级深度集成。
- 统一卖家后台通过服务端代理 API 对接 Dujiao-Next 和 Live Helper Chat。
- 不允许把数据库密码、支付密钥、SSH key、证书文件提交到 GitHub。
