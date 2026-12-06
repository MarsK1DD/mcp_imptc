// 文档层加载计时：区分"文档加载慢"与"SPA 业务 bootstrap 慢/失败"。
// 用法：node scripts/cdp-load-timing.mjs <cdp-port> [url]
// 只连接现有浏览器、只新开一个标签并在退出前关闭它；不关闭浏览器、不做业务查询。
// 依赖 Node >= 22 的全局 WebSocket，无第三方依赖。playwright connectOverCDP 对某些
// 实例会报 "Browser context management is not supported"，本脚本走原生 CDP 不受影响。
const port = process.argv[2];
const url = process.argv[3] || 'https://www.imptc.com/zcq/stc/home';
if (!port) {
  console.error('usage: node scripts/cdp-load-timing.mjs <cdp-port> [url]');
  process.exit(2);
}
const version = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
const ws = new WebSocket(version.webSocketDebuggerUrl);
let id = 0;
let sessionId = null;
let targetId = null;
let done = false;
const pending = new Map();
const send = (method, params = {}, session) => new Promise((resolve, reject) => {
  const mid = ++id;
  pending.set(mid, { resolve, reject });
  ws.send(JSON.stringify({ id: mid, method, params, sessionId: session }));
});
const t0 = Date.now();
const finish = async (message) => {
  if (done) return;
  done = true;
  console.log(`port ${port}: ${message} (${Date.now() - t0}ms)`);
  if (targetId) { try { await send('Target.closeTarget', { targetId }); } catch {} }
  process.exit(0);
};
ws.onmessage = (event) => {
  const message = JSON.parse(event.data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    message.error ? reject(new Error(message.error.message)) : resolve(message.result);
  }
  if (message.method === 'Page.loadEventFired' && message.sessionId === sessionId) finish('load fired');
};
ws.onopen = async () => {
  try {
    const created = await send('Target.createTarget', { url: 'about:blank' });
    targetId = created.targetId;
    const attached = await send('Target.attachToTarget', { targetId, flatten: true });
    sessionId = attached.sessionId;
    await send('Page.enable', {}, sessionId);
    await send('Page.navigate', { url }, sessionId);
    setTimeout(() => finish('timeout 60s'), 60000);
  } catch (error) {
    finish(`error: ${error.message}`);
  }
};
ws.onerror = () => finish('ws error');