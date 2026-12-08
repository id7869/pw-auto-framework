/**
 * 离线集成测试夹具：本地 HTTP 服务（127.0.0.1:0 随机端口），零外网。
 *
 * 路由：
 * - `/`                主页面（标题/h1/hello/输入框/提交按钮）
 * - `/echo?name=...`   渲染「你好，<name>」（数据驱动断言目标）
 * - `/slow?ms=...`     延迟响应（超时/取消用例）
 * - `/flaky?token=...` 同 token 首次 500、之后 200（官方 retries/flaky 语义）
 * - `/status?code=...` 指定状态码
 *
 * v2 conformance 增量（每个新动作一条真实浏览器链路）：
 * - `/states`    role 状态位 / .card 列表（filter({has})）/ CSS 主题色
 * - `/menu`      右击菜单
 * - `/upload`    文件输入
 * - `/drag`      拖拽
 * - `/download`  下载链接（`/file.bin` 带 Content-Disposition）
 * - `/dialog`    alert / prompt 对话框
 * - `/iframe`    iframe（`/frame-inner` 内层页面）
 * - `/newtab`    新标签页打开
 * - `/api`       页面内 fetch（`/api/mock` 供 route 拦截；`/api/slow` 延迟 300ms）
 * - `/cookie`    服务端 Set-Cookie，页面显示 document.cookie（存储用例）
 */

import http from 'node:http';

export interface FixtureServer {
  url: string;
  port: number;
  close: () => Promise<void>;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function page(title: string, helloText: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>
<body>
<h1>${escapeHtml(title)}</h1>
<div data-testid="hello">${escapeHtml(helloText)}</div>
<input placeholder="姓名" aria-label="姓名">
<button type="button" onclick="document.querySelector('[data-testid=hello]').textContent='已提交'">提交</button>
</body></html>`;
}

function htmlDocument(title: string, body: string): string {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>@media (prefers-color-scheme: dark) { body { color: rgb(255, 255, 255); background: rgb(0, 0, 0); } }</style>
</head>
<body>${body}</body></html>`;
}

const STATES_PAGE = htmlDocument(
  '状态页',
  `<h1>状态页</h1>
<input type="checkbox" aria-label="同意">
<button type="button" disabled>禁用按钮</button>
<div class="card" onclick="document.querySelector('#out').textContent = this.textContent"><span>甲</span></div>
<div class="card" onclick="document.querySelector('#out').textContent = this.textContent"><span>乙</span></div>
<div class="card" onclick="document.querySelector('#out').textContent = this.textContent"><span>丙</span></div>
<div data-testid="out" id="out"></div>`,
);

const MENU_PAGE = htmlDocument(
  '右键菜单',
  `<h1>右键菜单</h1>
<div data-testid="target" style="padding:20px;border:1px solid #ccc">在此右击</div>
<div data-testid="menu" id="menu"></div>
<script>
document.querySelector('[data-testid=target]').addEventListener('contextmenu', (event) => {
  event.preventDefault();
  document.querySelector('#menu').textContent = '菜单已打开';
});
</script>`,
);

const UPLOAD_PAGE = htmlDocument(
  '上传页',
  `<h1>上传页</h1>
<input type="file" aria-label="文件" onchange="document.querySelector('#result').textContent = this.files[0] ? this.files[0].name : '空'">
<div data-testid="result" id="result"></div>`,
);

const DRAG_PAGE = htmlDocument(
  '拖拽页',
  `<h1>拖拽页</h1>
<div id="src" data-testid="src" draggable="true" style="width:80px;height:40px;background:#4af">拖我</div>
<div id="dst" data-testid="dst" style="width:120px;height:60px;background:#eee">放到这里</div>
<div data-testid="result" id="result"></div>
<script>
const dst = document.querySelector('#dst');
dst.addEventListener('dragover', (event) => event.preventDefault());
dst.addEventListener('drop', (event) => {
  event.preventDefault();
  document.querySelector('#result').textContent = 'dropped';
});
</script>`,
);

const DOWNLOAD_PAGE = htmlDocument(
  '下载页',
  `<h1>下载页</h1>
<a id="dl" data-testid="dl" href="/file.bin" download="a.bin">下载文件</a>`,
);

const DIALOG_PAGE = htmlDocument(
  '对话框页',
  `<h1>对话框页</h1>
<button type="button" data-testid="alert" onclick="alert('hi')">弹出 alert</button>
<button type="button" data-testid="prompt" onclick="document.querySelector('#result').textContent = prompt('输入内容') || '空'">弹出 prompt</button>
<div data-testid="result" id="result"></div>
<script>window.addEventListener('focus', () => {});</script>`,
);

const IFRAME_PAGE = htmlDocument(
  'iframe 页',
  `<h1>iframe 页</h1>
<iframe name="inner" title="内层" src="/frame-inner" width="400" height="200"></iframe>`,
);

const FRAME_INNER_PAGE = htmlDocument(
  '内层页',
  `<h1>内层页</h1>
<button type="button" data-testid="inner-btn" onclick="document.querySelector('#inner-result').textContent = 'clicked'">内层按钮</button>
<div class="item">甲</div>
<div class="item">乙</div>
<div data-testid="inner-result" id="inner-result"></div>`,
);

const NEWTAB_PAGE = htmlDocument(
  '新标签页',
  `<h1>新标签页</h1>
<a id="open" data-testid="open" href="/states" target="_blank">在新标签页打开</a>`,
);

const API_PAGE = htmlDocument(
  '接口页',
  `<h1>接口页</h1>
<button type="button" data-testid="fetch" onclick="fetch('/api/mock').then((res) => res.text()).then((text) => { document.querySelector('#out').textContent = text; })">请求</button>
<button type="button" data-testid="fetch-slow" onclick="fetch('/api/slow').then((res) => res.text()).then((text) => { document.querySelector('#out').textContent = text; })">慢请求</button>
<div data-testid="out" id="out"></div>`,
);

const COOKIE_PAGE = htmlDocument(
  'Cookie 页',
  `<h1>Cookie 页</h1>
<div data-testid="cookie" id="cookie"></div>
<script>document.querySelector('#cookie').textContent = document.cookie || '空';</script>`,
);

/**
 * P1 §4.10（R4）时钟页：点按钮把「当前日期」写进 #clock-out。
 * 用官方 page.clock 安装假时钟后，这里读到的是被操纵的日期 —— 真跑回归用它断言「时间被推到未来」。
 */
const CLOCK_PAGE = htmlDocument(
  '时钟页',
  `<h1>时钟页</h1>
<button type="button" data-testid="read-clock" onclick="document.querySelector('#clock-out').textContent = new Date().toISOString().slice(0, 10)">读取日期</button>
<div data-testid="clock-out" id="clock-out"></div>`,
);

/**
 * Chromium 的「不安全端口」黑名单（net::ERR_UNSAFE_PORT）。
 * 随机端口一旦落在这里 page.goto 会直接失败 → 夹具必须避开，否则一致性用例会假失败。
 */
const CHROMIUM_UNSAFE_PORTS: ReadonlySet<number> = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79, 87, 95, 101, 102, 103, 104, 109, 110, 111,
  113, 115, 117, 119, 123, 135, 137, 139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532, 540, 548,
  554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723, 2049, 3659, 4045, 5060, 5061, 6000, 6566, 6665, 6666,
  6667, 6668, 6669, 6697, 10080,
]);

export async function startFixtureServer(): Promise<FixtureServer> {
  const flakyCounters = new Map<string, number>();
  const handler = (req: http.IncomingMessage, res: http.ServerResponse): void => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const sendHtml = (status: number, html: string): void => {
      res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end(html);
    };
    switch (url.pathname) {
      case '/':
        sendHtml(200, page('演示站', '你好，自动化'));
        return;
      case '/echo': {
        const name = url.searchParams.get('name') ?? '';
        sendHtml(200, page('演示站', `你好，${name}`));
        return;
      }
      case '/slow': {
        const delay = Number.parseInt(url.searchParams.get('ms') ?? '5000', 10);
        setTimeout(() => sendHtml(200, page('演示站', '慢响应')), Number.isFinite(delay) ? delay : 5000);
        return;
      }
      case '/flaky': {
        const token = url.searchParams.get('token') ?? 'default';
        const count = (flakyCounters.get(token) ?? 0) + 1;
        flakyCounters.set(token, count);
        if (count === 1) sendHtml(500, page('演示站', '第一次失败'));
        else sendHtml(200, page('演示站', 'ok'));
        return;
      }
      case '/status': {
        const code = Number.parseInt(url.searchParams.get('code') ?? '200', 10);
        sendHtml(Number.isFinite(code) ? code : 200, page('演示站', `status=${code}`));
        return;
      }
      // ------------------------------------------------------------ v2 conformance
      case '/states':
        sendHtml(200, STATES_PAGE);
        return;
      case '/menu':
        sendHtml(200, MENU_PAGE);
        return;
      case '/upload':
        sendHtml(200, UPLOAD_PAGE);
        return;
      case '/drag':
        sendHtml(200, DRAG_PAGE);
        return;
      case '/download':
        sendHtml(200, DOWNLOAD_PAGE);
        return;
      case '/file.bin':
        res.writeHead(200, {
          'content-type': 'application/octet-stream',
          'content-disposition': 'attachment; filename="a.bin"',
          'cache-control': 'no-store',
        });
        res.end('pw-auto-download');
        return;
      case '/dialog':
        sendHtml(200, DIALOG_PAGE);
        return;
      case '/iframe':
        sendHtml(200, IFRAME_PAGE);
        return;
      case '/frame-inner':
        sendHtml(200, FRAME_INNER_PAGE);
        return;
      case '/newtab':
        sendHtml(200, NEWTAB_PAGE);
        return;
      case '/api':
        sendHtml(200, API_PAGE);
        return;
      case '/api/mock':
        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
        res.end('{"mock":true}');
        return;
      case '/api/slow':
        setTimeout(() => {
          res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
          res.end('{"slow":true}');
        }, 300);
        return;
      case '/clock':
        sendHtml(200, CLOCK_PAGE);
        return;
      case '/cookie-view':
        sendHtml(200, COOKIE_PAGE);
        return;
      case '/cookie':
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
          'set-cookie': 'auto=1; Path=/',
        });
        res.end(COOKIE_PAGE);
        return;
      default:
        sendHtml(404, page('未找到', '404'));
    }
  };

  let server = http.createServer(handler);
  let port = 0;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const current = server;
    await new Promise<void>((resolve, reject) => {
      current.once('error', reject);
      current.listen(0, '127.0.0.1', () => resolve());
    });
    const address = current.address();
    if (address === null || typeof address === 'string') {
      throw new Error('夹具服务未获得 TCP 地址');
    }
    port = address.port;
    if (!CHROMIUM_UNSAFE_PORTS.has(port)) break;
    await new Promise<void>((resolve) => {
      current.close(() => resolve());
    });
    server = http.createServer(handler);
  }
  if (CHROMIUM_UNSAFE_PORTS.has(port)) {
    throw new Error('随机端口连续命中 Chromium 不安全端口，放弃绑定：' + String(port));
  }
  return {
    url: 'http://127.0.0.1:' + String(port) + '/',
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}
