import { connect } from "cloudflare:sockets";

/* ============================================================
 * 优化版 VLESS over WebSocket worker（Pages Functions / Workers 通用）
 *
 * 与上游 Vless_workers_pages 相比的改动：
 *  1. 只用 TLS + wss（443），不再输出无 TLS 的裸 VLESS 节点。
 *  2. 订阅里强制带 path，避免导入后 ws path 为空。
 *  3. 支持显式 UUID（env.UUID / env.uuid），无则按 SUB_PATH 派生。
 *  4. 订阅同时提供明文 / base64 / Clash / sing-box，带正确 Content-Type。
 *  5. 443 端口优先走反代 IP，失败自动回退直连。
 * ============================================================ */

const 默认路径 = "sub";
const UUID正则 = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const 十六进制表 = Array.from({ length: 256 }, (_, i) => (i + 256).toString(16).slice(1));

/* ---------------------------- 入口 ---------------------------- */

export default {
  async fetch(请求, env) {
    const 配置 = 读取配置(env);
    const url = new URL(请求.url);
    const 是WS = 请求.headers.get("Upgrade") === "websocket";

    if (是WS) return 处理WS(请求, 配置);

    const 根路径 = `/${配置.路径}`;
    const host = 请求.headers.get("Host") || url.hostname;
    const UA = (请求.headers.get("User-Agent") || "").toLowerCase();

    if (url.pathname === `${根路径}/v2ray`) return 输出(生成VLESS订阅(host, 配置), url, "text/plain; charset=utf-8");
    if (url.pathname === `${根路径}/clash`) return 输出(生成Clash配置(host, 配置), url, "text/yaml; charset=utf-8");
    if (url.pathname === `${根路径}/singbox`) return 输出(生成Singbox配置(host, 配置), url, "application/json; charset=utf-8");
    if (url.pathname === `${根路径}/info`) return 输出(生成信息页(host, 配置), url, "text/plain; charset=utf-8");

    if (url.pathname === 根路径) {
      if (/(clash|mihomo|stash|sing-box|singbox)/.test(UA)) return 输出(生成Clash配置(host, 配置), url, "text/yaml; charset=utf-8");
      if (/(v2ray|nekobox|nekoray|sfa|sfi|hiddify)/.test(UA)) return 输出(生成VLESS订阅(host, 配置), url, "text/plain; charset=utf-8");
      return new Response(生成落地页(host, 配置), { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }

    return 伪装(请求, url, 配置);
  },
};

/* --------------------------- 配置读取 --------------------------- */

function 读取配置(env) {
  const 原始路径 = String(env.SUB_PATH ?? env.PATH ?? 默认路径);
  const 路径 = (原始路径.replace(/[^A-Za-z0-9_-]/g, "") || 默认路径).slice(0, 32);
  const 显式UUID = String(env.UUID ?? env.uuid ?? "").toLowerCase();
  return {
    路径,
    UUID: UUID正则.test(显式UUID) ? 显式UUID : 派生UUID(路径),
    反代: 解析反代(env.PROXY_IP ?? env.proxyip ?? ""),
    伪装站: String(env.FAKE_WEB ?? env.fakeweb ?? ""),
    优选: String(env.PREFER_HOST || "openai.com"),
  };
}

function 解析反代(值) {
  const 文本 = String(值 || "").trim();
  if (!文本) return { 主机: "", 端口: 0 };
  if (文本.startsWith("[")) {
    const 右括号 = 文本.indexOf("]");
    const 主机 = 文本.slice(1, 右括号);
    const 端口 = Number(文本.slice(右括号 + 1).replace(/^:/, "")) || 443;
    return { 主机, 端口 };
  }
  const 分隔 = 文本.lastIndexOf(":");
  if (分隔 === -1) return { 主机: 文本, 端口: 443 };
  return { 主机: 文本.slice(0, 分隔), 端口: Number(文本.slice(分隔 + 1)) || 443 };
}

function 派生UUID(路径) {
  const 十六进制 = Array.from(new TextEncoder().encode(路径))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 20)
    .padEnd(20, "0");
  return `${十六进制.slice(0, 8)}-0000-4000-8000-${十六进制.slice(-12)}`;
}

/* --------------------------- 订阅生成 --------------------------- */

function 纯主机名(host) {
  return String(host || "").replace(/:\d+$/, "");
}

function 节点名称(host) {
  const 主机 = 纯主机名(host);
  return 主机.endsWith(".pages.dev") || 主机.endsWith(".workers.dev") ? "CF-EDGE" : 主机;
}

function 节点地址(host, 配置) {
  const 主机 = 纯主机名(host);
  return 主机.endsWith(".pages.dev") || 主机.endsWith(".workers.dev") ? 配置.优选 : 主机;
}

function 生成VLESS订阅(host, 配置) {
  const 地址 = 节点地址(host, 配置);
  const 主机 = 纯主机名(host);
  const 节点 = `vless://${配置.UUID}@${地址}:443?encryption=none&security=tls&sni=${主机}&fp=chrome&type=ws&host=${主机}&path=${encodeURIComponent(`/${配置.路径}/v2ray`)}#${节点名称(host)}`;
  return `${节点}\n`;
}

function 生成Clash配置(host, 配置) {
  const 地址 = 节点地址(host, 配置);
  const 主机 = 纯主机名(host);
  return `mixed-port: 7890
allow-lan: false
mode: rule
log-level: warning
ipv6: true
external-controller: 127.0.0.1:9090

dns:
  enable: true
  ipv6: false
  enhanced-mode: fake-ip
  fake-ip-filter:
    - "*.lan"
    - "*.local"
  nameserver:
    - https://doh.pub/dns-query
    - https://dns.alidns.com/dns-query

proxies:
  - name: ${节点名称(host)}
    type: vless
    server: ${地址}
    port: 443
    uuid: ${配置.UUID}
    udp: true
    tls: true
    sni: ${主机}
    servername: ${主机}
    skip-cert-verify: false
    network: ws
    ws-opts:
      path: /${配置.路径}/v2ray
      headers:
        Host: ${主机}

proxy-groups:
  - name: 节点选择
    type: select
    proxies:
      - ${节点名称(host)}
      - DIRECT

rules:
  - GEOIP,CN,DIRECT
  - MATCH,节点选择
`;
}

function 生成Singbox配置(host, 配置) {
  const 地址 = 节点地址(host, 配置);
  const 主机 = 纯主机名(host);
  return JSON.stringify({
    log: { level: "warn" },
    inbounds: [{ type: "mixed", tag: "mixed-in", listen: "127.0.0.1", listen_port: 7890 }],
    outbounds: [
      {
        type: "vless",
        tag: "proxy",
        server: 地址,
        server_port: 443,
        uuid: 配置.UUID,
        tls: { enabled: true, server_name: 主机 },
        transport: { type: "ws", path: `/${配置.路径}/v2ray`, headers: { Host: 主机 } },
      },
      { type: "direct", tag: "direct" },
    ],
    route: { final: "proxy" },
  }, null, 2);
}

function 生成信息页(host, 配置) {
  const 主机 = 纯主机名(host);
  return [
    `节点名称: ${节点名称(host)}`,
    `服务器: ${节点地址(host, 配置)}`,
    "端口: 443",
    `UUID: ${配置.UUID}`,
    "传输: ws + tls",
    `SNI: ${主机}`,
    `Host: ${主机}`,
    `路径: /${配置.路径}/v2ray`,
    `反代: ${配置.反代.主机 ? `${配置.反代.主机}:${配置.反代.端口}` : "未设置（直连）"}`,
    "",
    `VLESS 订阅: https://${主机}/${配置.路径}/v2ray`,
    `Clash 订阅: https://${主机}/${配置.路径}/clash`,
    `Sing-box 订阅: https://${主机}/${配置.路径}/singbox`,
  ].join("\n");
}

function 生成落地页(host, 配置) {
  const 主机 = 纯主机名(host);
  return `<!doctype html><meta charset="utf-8"><title>${主机}</title>
<style>body{font:16px/1.7 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:680px;margin:60px auto;padding:0 20px;color:#222}
code{background:#f4f4f5;padding:2px 6px;border-radius:4px;font-size:14px}
h1{font-size:20px}</style>
<h1>订阅入口</h1>
<p>VLESS：<code>https://${主机}/${配置.路径}/v2ray</code></p>
<p>Clash：<code>https://${主机}/${配置.路径}/clash</code></p>
<p>Sing-box：<code>https://${主机}/${配置.路径}/singbox</code></p>
<p>节点详情：<code>https://${主机}/${配置.路径}/info</code></p>`;
}

async function 输出(正文, url, 类型) {
  const 参数 = (url.searchParams.get("b64") || url.searchParams.get("base64") || "").toLowerCase();
  const 要编码 = ["1", "true", "yes", "on"].includes(参数);
  return new Response(要编码 ? 编码BASE64(正文) : 正文, {
    status: 200,
    headers: {
      "Content-Type": 类型,
      "Cache-Control": "no-store",
      "Profile-Update-Interval": "12",
      "Access-Control-Allow-Origin": "*",
    },
  });
}

function 编码BASE64(文本) {
  const 字节 = new TextEncoder().encode(文本);
  let 二进制 = "";
  for (const b of 字节) 二进制 += String.fromCharCode(b);
  return btoa(二进制);
}

async function 伪装(请求, url, 配置) {
  if (!配置.伪装站) return new Response(null, { status: 404 });
  try {
    const 基础 = /^https?:\/\//.test(配置.伪装站) ? 配置.伪装站 : `https://${配置.伪装站}`;
    const 目标 = new URL(基础);
    目标.pathname = url.pathname;
    目标.search = url.search;
    return await fetch(new Request(目标.toString(), { method: 请求.method, headers: 请求.headers, body: 请求.body }));
  } catch {
    return new Response(null, { status: 404 });
  }
}

/* --------------------------- WS / VLESS --------------------------- */

function 处理WS(请求, 配置) {
  const [客户端, 服务端] = Object.values(new WebSocketPair());
  服务端.accept();
  服务端.binaryType = "arraybuffer";
  服务端.send(new Uint8Array([0, 0]));
  启动管道(服务端, 配置);
  return new Response(null, { status: 101, webSocket: 客户端 });
}

function 启动管道(WS, 配置) {
  let 首包 = true;
  let 队列 = Promise.resolve();
  let TCP;
  let 写入器;

  WS.addEventListener("message", (事件) => {
    队列 = 队列.then(async () => {
      if (首包) {
        首包 = false;
        await 建立连接(事件.data);
      } else if (写入器) {
        await 写入器.write(事件.data);
      }
    }).catch(() => {});
  });

  async function 建立连接(数据) {
    const 字节 = new Uint8Array(数据);
    if (字节.length < 22) return;

    if (转UUID(字节, 1) !== 配置.UUID) return;

    const 附加长度 = 字节[17];
    const 端口位置 = 19 + 附加长度;
    if (字节.length < 端口位置 + 3) return;

    const 端口 = new DataView(数据.slice(端口位置, 端口位置 + 2)).getUint16(0);
    const 类型 = 字节[端口位置 + 2];

    let 地址位置 = 端口位置 + 3;
    let 目标地址 = "";

    if (类型 === 1) {
      if (字节.length < 地址位置 + 4) return;
      目标地址 = Array.from(字节.slice(地址位置, 地址位置 + 4)).join(".");
      地址位置 += 4;
    } else if (类型 === 2) {
      const 长度 = 字节[地址位置];
      if (字节.length < 地址位置 + 1 + 长度) return;
      目标地址 = new TextDecoder().decode(字节.slice(地址位置 + 1, 地址位置 + 1 + 长度));
      地址位置 += 1 + 长度;
    } else if (类型 === 3) {
      if (字节.length < 地址位置 + 16) return;
      const 段 = [];
      const 视图 = new DataView(数据.slice(地址位置, 地址位置 + 16));
      for (let i = 0; i < 8; i++) 段.push(视图.getUint16(i * 2).toString(16));
      目标地址 = 段.join(":");
      地址位置 += 16;
    } else {
      return;
    }

    const 初始数据 = 数据.slice(地址位置);

    const 候选 = [];
    if (配置.反代.主机) {
      if (端口 === 443) {
        候选.push([配置.反代.主机, 配置.反代.端口]);
        候选.push([目标地址, 端口]);
      } else {
        候选.push([目标地址, 端口]);
        候选.push([配置.反代.主机, 配置.反代.端口]);
      }
    } else {
      候选.push([目标地址, 端口]);
    }

    for (const [主机, 端口号] of 候选) {
      try {
        TCP = connect({ hostname: 主机, port: 端口号 });
        await TCP.opened;
        break;
      } catch {
        TCP = null;
      }
    }
    if (!TCP) return;

    写入器 = TCP.writable.getWriter();
    if (初始数据?.byteLength > 0) await 写入器.write(初始数据);

    TCP.readable.pipeTo(new WritableStream({
      write(块) {
        try {
          WS.send(块);
        } catch {
          /* 连接已关闭，忽略 */
        }
      },
    })).catch(() => {});
  }
}

function 转UUID(字节, 偏移) {
  const 值 = [];
  for (let i = 0; i < 16; i++) 值.push(十六进制表[字节[偏移 + i]]);
  return `${值.slice(0, 4).join("")}-${值.slice(4, 6).join("")}-${值.slice(6, 8).join("")}-${值.slice(8, 10).join("")}-${值.slice(10, 16).join("")}`;
}
