# 优化版 worker（optimized/_worker.js）

本目录是对上游 `Vless_workers_pages` 的重写版，目标是同一件事（把 Cloudflare Pages/Workers 变成 VLESS over WebSocket 出口），但产物能被现行客户端和新版内核接受。

## 上游版实测不可用的原因

| # | 问题 | 现象 |
|---|---|---|
| 1 | 订阅默认输出 13 个 `security=none` 的裸 VLESS 节点 | Xray 26.x 直接拒绝：`vless without TLS or other encryption is prohibited` |
| 2 | TLS 节点 SNI 与实际连接地址不一致 | 握手报 `x509: certificate signed by unknown authority` |
| 3 | 混淆版 `_worker.js`（610KB）无法被 esbuild 编译 | 7 处 `Cannot assign to "G" because it is a constant` |
| 4 | 订阅里 ws path 属于硬编码可选段 | 客户端导入后 path 为空，一律连不上 |

## 本版做了什么

- 只输出 **TLS + wss（443）** 节点，不再生成会被内核拒绝的裸 VLESS
- 订阅里的 `path` 强制写入，且 VLESS URI / Clash / sing-box 三种输出保持一致
- `UUID` 可通过环境变量固定；不配则按 `SUB_PATH` 派生
- 443 端口优先走反代 IP，失败自动回退直连；非 443 端口反过来
- 一个文件同时支持 Pages Functions 与 Workers（无外部依赖，只 import `cloudflare:sockets`）

## 环境变量

| 名称 | 示例 | 说明 |
|---|---|---|
| `SUB_PATH` | `usnode` | 订阅路径前缀，只保留字母数字下划线中划线 |
| `UUID` | `7d1e0f8a-...` | 可选；不填则按 SUB_PATH 派生 |
| `PROXY_IP` | `216.155.157.220:443` | 反代 IP，建议填已实测的 CF 优选 IP |
| `FAKE_WEB` | `www.bing.com` | 非订阅路径的请求反代到这个站 |
| `PREFER_HOST` | `openai.com` | 可选；pages.dev / workers.dev 裸域名时用于订阅里的服务器地址 |

## 订阅入口

以 `SUB_PATH=usnode`、域名为 `xxx.pages.dev` 为例：

- `https://xxx.pages.dev/usnode/v2ray` — VLESS 订阅（可加 `?b64=1`）
- `https://xxx.pages.dev/usnode/clash` — Clash / Mihomo
- `https://xxx.pages.dev/usnode/singbox` — sing-box JSON
- `https://xxx.pages.dev/usnode/info` — 节点参数纯文本

## 部署

**Pages（Git 源）**：Build command 填

```
mkdir -p dist && cp "optimized/_worker.js" dist/_worker.js
```

Build output directory 填 `dist`。不要用仓库里的混淆版作为构建输入，它过不了编译器。

**Workers**：

```
npx wrangler deploy optimized/_worker.js --name <名称> --compatibility-date 2026-12-16
```

## 已知限制

- 本仓库不包含任何可用的美国 IP 列表，`PROXY_IP` 需自行实测（可参考 Cloudflare 优选 IP 项目）
- 若账号的 Pages Functions / Workers 运行时本身不可用（表现为 worker 型项目一律 404、workers.dev 一律 503 `upstream connect error`），本脚本无法绕过，需等平台恢复或换账号
