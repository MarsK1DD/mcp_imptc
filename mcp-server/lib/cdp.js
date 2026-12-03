export function validateEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('CDP_ENDPOINT 必须是本机回环 HTTP 地址，例如 http://127.0.0.1:9222');
  }
  return url.origin;
}

export function isImptcUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && ['www.imptc.com', 'imptc.com'].includes(url.hostname) && !url.username && !url.password && (!url.port || url.port === '443');
  } catch { return false; }
}

export async function listTargets(endpoint) {
  const base = validateEndpoint(endpoint);
  const response = await fetch(`${base}/json/list`, { redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error('无法读取本机 CDP 标签页列表');
  const targets = await response.json();
  if (!Array.isArray(targets)) throw new Error('CDP 标签页列表结构错误');
  return targets.filter(target => target.type === 'page' && isImptcUrl(target.url));
}

export class Cdp {
  constructor(socket, timeout = 10000) {
    this.socket = socket;
    this.timeout = timeout;
    this.nextId = 0;
    this.pending = new Map();
    socket.addEventListener('message', event => {
      let message;
      try { message = JSON.parse(String(event.data)); } catch { return; }
      const pending = this.pending.get(message.id);
      if (!pending) return;
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.error) pending.reject(new Error('CDP 操作失败；请重新观察页面状态，不要盲目重试'));
      else pending.resolve(message.result);
    });
    const fail = () => {
      for (const pending of this.pending.values()) {
        clearTimeout(pending.timer);
        pending.reject(new Error('CDP 连接断开；操作结果可能未知'));
      }
      this.pending.clear();
    };
    socket.addEventListener('close', fail);
    socket.addEventListener('error', fail);
  }

  static async open(endpoint, target) {
    const base = new URL(validateEndpoint(endpoint));
    const socketUrl = new URL(target.webSocketDebuggerUrl);
    if (socketUrl.protocol !== 'ws:' || socketUrl.hostname !== base.hostname || socketUrl.port !== base.port || socketUrl.username || socketUrl.password || !socketUrl.pathname.startsWith('/devtools/page/')) {
      throw new Error('拒绝非本机 CDP WebSocket 地址');
    }
    const socket = new WebSocket(socketUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => { socket.close(); reject(new Error('CDP 连接超时')); }, 5000);
      socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('CDP 连接失败')); }, { once: true });
    });
    return new Cdp(socket);
  }

  get ready() { return this.socket.readyState === WebSocket.OPEN; }

  send(method, params = {}, timeout = this.timeout) {
    if (!this.ready) return Promise.reject(new Error('CDP 未连接'));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('CDP 操作超时；结果未知，请先检查状态'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ id, method, params })); }
      catch {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(new Error('CDP 发送失败'));
      }
    });
  }

  waitForEvent(method, timeout = 15000) {
    let timer, listener;
    const promise = new Promise(resolve => {
      listener = event => {
        let message;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.method === method) { cleanup(); resolve(true); }
      };
      const cleanup = () => { clearTimeout(timer); this.socket.removeEventListener('message', listener); };
      timer = setTimeout(() => { cleanup(); resolve(false); }, timeout);
      this.socket.addEventListener('message', listener);
    });
    return promise;
  }

  async evaluate(expression, timeout) {
    const response = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, timeout);
    if (response.exceptionDetails) throw new Error('页面执行失败；为避免泄漏凭据，不回显异常原文');
    return response.result?.value;
  }

  close() { this.socket.close(); }
}
