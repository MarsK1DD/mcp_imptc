import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../scripts/imptc-recorder-inject-fn.js', import.meta.url), 'utf8');
const STORE_KEY = '__IMPTC_FORENSICS_V1__';
const origin = 'https://www.imptc.com';
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
// Native Request/Response clone streams need an event-loop turn, not only promise microtasks.
async function settled(check = () => true) {
  for (let i = 0; i < 150; i++) {
    await new Promise(resolve => setImmediate(resolve));
    if (check()) return;
  }
  assert.fail('recorder did not settle');
}
function storage(initial = new Map()) {
  return {
    values: initial,
    failRead: false,
    failWrite: false,
    writes: 0,
    getItem(key) { if (this.failRead) throw new Error('denied'); return initial.get(key) ?? null; },
    setItem(key, value) {
      this.writes++;
      if (this.failWrite) throw new Error('QuotaExceededError');
      initial.set(key, value);
    }
  };
}
function makeXHR() {
  return class FakeXHR extends EventTarget {
    constructor() {
      super();
      this.responseType = '';
      this.responseText = '';
      this.response = null;
      this.status = 0;
      this.headers = {};
      this.sending = false;
      this.sendError = null;
    }
    open(method, url) {
      if (this.sending) this.end('', 0);
      this.method = method;
      this.url = url;
      this.headers = {};
      this.sending = false;
    }
    setRequestHeader(name, value) { this.headers[name] = value; }
    send(body) {
      if (this.sendError) throw this.sendError;
      if (this.sending) throw new Error('already sending');
      this.sending = true;
      this.sentBody = body;
    }
    getResponseHeader(name) { return name.toLowerCase() === 'content-type' ? this.contentType || 'application/json' : null; }
    end(body, status = 200) {
      this.status = status;
      this.response = body;
      this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
      this.sending = false;
      this.dispatchEvent(new Event('loadend'));
    }
  };
}
function makeWS() {
  return class FakeWebSocket extends EventTarget {
    static OPEN = 1;
    constructor(raw) {
      super();
      const url = new URL(raw, origin);
      if (url.protocol === 'https:') url.protocol = 'wss:';
      if (url.protocol === 'http:') url.protocol = 'ws:';
      this.url = url.href;
      this.sent = [];
    }
    send(data) { if (this.sendError) throw this.sendError; this.sent.push(data); return undefined; }
    open() { this.dispatchEvent(new Event('open')); }
    message(data) { this.dispatchEvent(new MessageEvent('message', { data })); }
    close() { this.dispatchEvent(new Event('close')); }
  };
}
function harness({ options = {}, fetchImpl, store = storage(), hostname = 'www.imptc.com', inject = true } = {}) {
  const calls = [];
  const location = new URL(`https://${hostname}/business`);
  const NativeWS = makeWS();
  const window = {
    fetch: fetchImpl || function(...args) {
      calls.push({ args, receiver: this });
      return Promise.resolve(new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } }));
    },
    XMLHttpRequest: makeXHR(), WebSocket: NativeWS, sessionStorage: store
  };
  Object.defineProperty(window, 'localStorage', { get() { throw new Error('localStorage must not be touched'); } });
  const context = vm.createContext({ window, location, URL, URLSearchParams, Headers, Request,
    Response, Blob, FormData, ArrayBuffer, Uint8Array, ReadableStream, Promise, queueMicrotask });
  const install = settings => vm.runInContext(`${source}(${JSON.stringify(settings)})`, context);
  if (inject) install(options);
  const api = () => window.__IMPTC_REC__;
  const stats = () => JSON.parse(JSON.stringify(api().stats()));
  const dump = () => JSON.parse(JSON.stringify(api().dump()));
  const done = () => settled(() => stats().pending === 0);
  return { window, context, install, api, stats, dump, done, calls, store, NativeWS };
}

// Every input here is synthetic. These tests never invoke native fetch or open a real socket.
test('parenthesized expression, defaults, host restriction and immutable API snapshots', async () => {
  assert.match(source.trim(), /^\(\(options = \{\}\) => \{/);
  const h = harness();
  assert.deepEqual(h.stats().options, { captureHeaders: false, maxRecords: 600, bodyLimit: 262144, fullPaths: [] });
  assert.equal(h.api().version, 1);
  assert.equal(Object.isFrozen(h.api()), true);
  assert.equal(harness({ hostname: 'imptc.com' }).stats().count, 0);
  for (const hostname of ['evil.imptc.com', 'imptc.com.example.test', 'localhost', 'www.imptc.com:8443']) {
    assert.throws(() => harness({ hostname }), /unsupported origin/);
  }
  const insecure = harness({ inject: false });
  insecure.context.location = new URL('http://www.imptc.com/business');
  assert.throws(() => insecure.install({}), /unsupported origin/);
  await h.window.fetch('/out/market/list');
  await h.done();
  const copy = h.api().dump();
  copy.records[0].url = 'modified';
  copy.options.fullPaths.push('/out/malicious');
  assert.match(h.dump().records[0].url, /imptc.com/);
  assert.deepEqual(h.stats().options.fullPaths, []);
});

test('options validate strict bounded limits and exact normalized full paths', () => {
  for (const options of [{ maxRecords: 601 }, { maxRecords: 0 }, { maxRecords: 1.5 },
    { bodyLimit: 262145 }, { bodyLimit: 0 }, { bodyLimit: Infinity }, { captureHeaders: 'yes' },
    { fullPaths: ['/out/x?token=s'] }, { fullPaths: ['/out/../login'] },
    { fullPaths: ['https://www.imptc.com/out/x'] }, { fullPaths: ['//outside/out/x'] },
    { fullPaths: null, unknown: true }, []]) {
    assert.throws(() => harness({ options }), /invalid|unknown|object/);
  }
});

test('fetch captures only same-origin /out/ business paths and drops authentication/captcha routes', async () => {
  const h = harness();
  const skipped = ['/inside/out/market', '/out', '/out/oauth2/token', '/out/authenticate',
    '/out/check_token', '/out/admin/market', '/out/i18n/messages', '/out/password/change',
    '/out/getCaptcha', '/out/getImageCode', '/out/validate-code', '/out/getYzm',
    '/out/getVerificationCode', '/out/getVerifyCode', '/out/验证码', '/out/%63aptcha',
    '/out/%2563aptcha', 'https://imptc.com/out/market', 'https://other.test/out/market',
    'http://www.imptc.com/out/market', 'https://www.imptc.com:8443/out/market',
    'https://u:p@www.imptc.com/out/market'];
  for (const url of skipped) await h.window.fetch(url);
  await h.window.fetch('/out/market/query');
  await h.done();
  assert.equal(h.calls.length, skipped.length + 1);
  assert.equal(h.stats().count, 1);
  assert.equal(h.dump().records[0].url, origin + '/out/market/query');
});

test('fetch default recursively redacts body and URL secrets and excludes both header sets', async () => {
  const response = new Response(JSON.stringify({ price: 345.6, nested: [{ token: 'resp-secret', password: 'resp-pwd' }],
    embedded: JSON.stringify({ sessionId: 'embedded-secret', volume: 23 }) }),
  { status: 201, headers: { 'content-type': 'application/json', 'set-cookie': 'private=resp-cookie' } });
  const h = harness({ fetchImpl: () => Promise.resolve(response) });
  const result = await h.window.fetch('/out/market/list?access_token=url-secret&date=2026-12-01#token=fragment', {
    method: 'POST', headers: { Authorization: 'Bearer req-secret', 'X-CSRF': 'csrf-secret' },
    body: JSON.stringify({ quantity: 12, nested: [{ accessToken: 'nested-secret', price: 42 }],
      cookie: 'body-cookie', extra: JSON.stringify({ csrf: 'encoded-secret' }) })
  });
  assert.equal(result, response);
  assert.ok(await response.text()); // Recorder uses its own clone.
  await h.done();
  const dump = h.dump();
  const record = dump.records[0];
  for (const field of ['seq', 'kind', 'url', 'method', 'reqBody', 'respBody', 'status', 't0', 't1', 'bodyDoneAt', 'bucket', 'truncated']) {
    assert.ok(Object.hasOwn(record, field), field);
  }
  assert.equal(record.status, 201);
  assert.equal(record.bucket, 'write');
  assert.equal(record.kind, 'fetch');
  assert.equal(record.reqHeaders, undefined);
  assert.equal(record.respHeaders, undefined);
  assert.equal(new URL(record.url).searchParams.get('access_token'), '[REDACTED]');
  assert.equal(new URL(record.url).searchParams.get('date'), '2026-12-01');
  assert.equal(JSON.parse(record.reqBody).quantity, 12);
  assert.equal(JSON.parse(record.respBody).price, 345.6);
  const serialized = JSON.stringify(dump);
  for (const secret of ['url-secret', 'req-secret', 'csrf-secret', 'nested-secret', 'body-cookie',
    'encoded-secret', 'resp-secret', 'resp-pwd', 'embedded-secret', 'resp-cookie', 'fragment']) assert.ok(!serialized.includes(secret), secret);
  assert.ok(record.t0 <= record.t1 && record.t1 <= record.bodyDoneAt);
});

test('explicit header opt-in preserves request values, not response headers; bodies remain redacted', async () => {
  const h = harness({ options: { captureHeaders: true }, fetchImpl: () => Promise.resolve(new Response('{"token":"response-token"}', {
    headers: { 'set-cookie': 'response-cookie', 'content-type': 'application/json' }
  })) });
  await h.window.fetch('/out/market', { method: 'POST', headers: { Authorization: 'Bearer allowed-test-value', Cookie: 'session=allowed' },
    body: '{"token":"body-test-value","volume":10}' });
  await h.done();
  const record = h.dump().records[0];
  assert.equal(record.reqHeaders.authorization, 'Bearer allowed-test-value');
  assert.equal(record.reqHeaders.cookie, 'session=allowed');
  assert.equal(record.respHeaders, undefined);
  assert.ok(!JSON.stringify(h.dump()).includes('body-test-value'));
  assert.ok(!JSON.stringify(h.dump()).includes('response-token'));
  assert.ok(!JSON.stringify(h.dump()).includes('response-cookie'));
});

test('password request keys drop the entire record in both modes, including URL/form/Request/headers', async () => {
  for (const captureHeaders of [false, true]) {
    const h = harness({ options: { captureHeaders } });
    const form = new FormData();
    form.append('user[pwd]', 'synthetic-password');
    const requests = [
      ['/out/market', { method: 'POST', body: '{"nested":[{"PASSWORD":"synthetic-password"}]}' }],
      ['/out/market', { method: 'POST', body: 'a=1&passwd=synthetic-password' }],
      ['/out/market', { method: 'POST', body: new URLSearchParams({ pwd: 'synthetic-password' }) }],
      ['/out/market', { method: 'POST', body: form }],
      ['/out/market?password=synthetic-password'],
      ['/out/market?payload=%7B%22pwd%22%3A%22synthetic-password%22%7D'],
      ['/out/market', { headers: { pwd: 'synthetic-password' } }],
      [new Request(origin + '/out/market', { method: 'POST', body: '{"pwd":"synthetic-password"}' })],
      [new Request(origin + '/out/market', { method: 'POST', body: form })]
    ];
    for (const args of requests) await h.window.fetch(...args);
    await h.done();
    assert.equal(h.stats().count, 0);
    assert.equal(h.stats().pending, 0);
    assert.equal(h.calls.length, requests.length);
    h.api().flush();
    assert.ok(!h.store.values.get(STORE_KEY).includes('synthetic-password'));
  }
});

test('Request uses init method/headers/body overrides and leaves original body readable', async () => {
  const h = harness({ options: { captureHeaders: true } });
  const original = new Request(origin + '/out/market', { method: 'POST',
    headers: { 'x-original': 'old', 'content-type': 'application/json' }, body: '{"password":"not-to-capture"}' });
  const init = { method: 'PUT', headers: { 'x-new': 'new' }, body: '{"volume":75}' };
  await h.window.fetch(original, init);
  await h.done();
  let record = h.dump().records[0];
  assert.equal(record.method, 'PUT');
  assert.equal(record.reqHeaders['x-new'], 'new');
  assert.equal(record.reqHeaders['x-original'], undefined);
  assert.equal(record.reqBody, '{"volume":75}');
  assert.equal(await original.text(), '{"password":"not-to-capture"}');
  assert.equal(h.calls[0].args[0], original);
  assert.equal(h.calls[0].args[1], init);
  const inherited = new Request(origin + '/out/market', { method: 'PATCH', headers: { 'x-original': 'kept' }, body: 'volume=43&token=secret' });
  await h.window.fetch(inherited, { body: null });
  await h.done();
  record = h.dump().records[1];
  assert.equal(record.method, 'PATCH');
  assert.equal(record.reqHeaders['x-original'], 'kept');
  assert.equal(JSON.parse(record.reqBody).volume, '43');
  assert.ok(!record.reqBody.includes('secret'));
  assert.equal(inherited.bodyUsed, false);
});

test('fetch returns original promise/receiver and preserves native synchronous and rejected errors', async () => {
  const failure = new Error('native failure with token=secret');
  const promise = Promise.reject(failure);
  let receiver;
  const h = harness({ fetchImpl: function() { receiver = this; return promise; } });
  const customThis = {};
  const result = h.window.fetch.call(customThis, '/out/market');
  assert.equal(receiver, customThis);
  assert.equal(result, promise);
  await assert.rejects(result, error => error === failure);
  await h.done();
  assert.equal(h.dump().records[0].error, 'fetch rejected');
  assert.ok(!JSON.stringify(h.dump()).includes('secret'));
  const sync = harness({ fetchImpl() { throw failure; } });
  assert.throws(() => sync.window.fetch('/out/market'), error => error === failure);
  assert.equal(sync.stats().pending, 0);
  assert.equal(sync.dump().records[0].error, 'fetch threw synchronously');
  assert.throws(() => sync.window.fetch('/outside'), error => error === failure);
  assert.equal(sync.stats().count, 1);
});

test('pending tracks body completion and revision changes without a new seq', async () => {
  const responseReady = deferred();
  const bodyReady = deferred();
  const response = { status: 202, headers: new Headers({ 'content-type': 'application/json' }),
    clone: () => ({ text: () => bodyReady.promise }) };
  const h = harness({ fetchImpl: () => responseReady.promise });
  h.window.fetch('/out/market');
  const first = h.stats();
  assert.equal(first.pending, 1);
  assert.equal(h.dump().records[0].t1, null);
  responseReady.resolve(response);
  await settled(() => h.dump().records[0].status === 202);
  assert.equal(h.stats().pending, 1);
  assert.equal(h.dump().records[0].bodyDoneAt, null);
  const middleRevision = h.stats().revision;
  bodyReady.resolve('{"price":123}');
  await h.done();
  assert.equal(h.stats().seq, first.seq);
  assert.ok(h.stats().revision > middleRevision && middleRevision > first.revision);
  assert.notEqual(h.dump().records[0].bodyDoneAt, null);
  assert.equal(h.dump().records[0].respBody, '{"price":123}');
});

test('XHR reuse registers one loadend handler per request, honors headers, errors and native return values', () => {
  const h = harness({ options: { captureHeaders: true } });
  const xhr = new h.window.XMLHttpRequest();
  xhr.open('POST', '/out/findTradeCalendar');
  xhr.setRequestHeader('X-Business', 'one');
  xhr.setRequestHeader('X-Business', 'two');
  xhr.setRequestHeader('Authorization', 'Bearer synthetic');
  assert.equal(xhr.send('{"volume":1}'), undefined);
  assert.equal(h.stats().pending, 1);
  xhr.end('{"price":50,"token":"secret"}', 201);
  const first = h.dump().records[0];
  assert.equal(first.reqHeaders['x-business'], 'one, two');
  assert.equal(first.reqHeaders.authorization, 'Bearer synthetic');
  assert.equal(first.status, 201);
  assert.equal(first.bucket, 'query');
  assert.ok(!first.respBody.includes('secret'));
  xhr.open('POST', '/out/saveOrder');
  xhr.responseType = 'json';
  xhr.send('{"volume":2}');
  xhr.end({ price: 60, nested: { session: 'private' } });
  assert.deepEqual(h.dump().records[0], first);
  assert.equal(h.dump().records[1].reqHeaders['x-business'], undefined);
  assert.equal(h.dump().records[1].respBody.nested.session, '[REDACTED]');
  assert.equal(h.stats().pending, 0);
  const revision = h.stats().revision;
  xhr.dispatchEvent(new Event('loadend'));
  assert.equal(h.stats().revision, revision);
  xhr.open('POST', '/out/failed');
  xhr.sendError = new Error('native send failure');
  assert.throws(() => xhr.send('x'), error => error === xhr.sendError);
  assert.equal(h.stats().pending, 0);
  assert.equal(h.dump().records[2].error, 'XHR send threw synchronously');
});

test('XHR reopening in flight, duplicate send, excluded requests and password/header red lines', () => {
  const h = harness();
  const xhr = new h.window.XMLHttpRequest();
  xhr.open('POST', '/out/first');
  xhr.send('first');
  assert.throws(() => xhr.send('duplicate'), /already sending/);
  assert.equal(h.stats().count, 1);
  xhr.open('POST', '/out/second');
  assert.equal(h.stats().pending, 0);
  const first = h.dump().records[0];
  assert.equal(first.status, 0);
  xhr.send('second');
  xhr.end('result');
  assert.deepEqual(h.dump().records[0], first);
  assert.equal(h.stats().count, 2);
  assert.equal(h.dump().records[1].reqHeaders, undefined);
  for (const [url, body, headers] of [['/out/check_token', 'safe'], ['/out/x', 'pwd=secret'],
    ['/out/x', 'safe', { password: 'secret' }], ['https://other.test/out/x', 'safe']]) {
    xhr.open('POST', url);
    for (const [key, value] of Object.entries(headers || {})) xhr.setRequestHeader(key, value);
    xhr.send(body);
    xhr.end('excluded');
  }
  assert.equal(h.stats().count, 2);
});

test('known non-GET query names are exact; unknown find/get endpoints remain write labels', async () => {
  const h = harness();
  const cases = [
    ['GET', '/out/market', 'query'], ['GET', '/out/deleteOrder', 'write'],
    ['POST', '/out/trade/findTradeCalendar', 'query'], ['POST', '/out/applyInfoBuy', 'query'],
    ['POST', '/out/findUnknown', 'write'], ['POST', '/out/getUnknown', 'write'],
    ['POST', '/out/findTradeCalendarAndSubmit', 'write'], ['HEAD', '/out/market', 'write']
  ];
  for (const [method, url] of cases) await h.window.fetch(url, { method });
  await h.done();
  assert.deepEqual(h.dump().records.map(r => r.bucket), cases.map(row => row[2]));
});

test('all repeats get the 256KiB cap; exact fullPaths raise only that path to 1MiB', async () => {
  const payload = 'x'.repeat(300000);
  const h = harness({ fetchImpl: () => Promise.resolve(new Response(payload)) });
  for (let i = 0; i < 3; i++) await h.window.fetch('/out/same', { method: 'POST', body: payload });
  await h.done();
  for (const record of h.dump().records) {
    assert.equal(record.reqBody.length, 262144);
    assert.equal(record.respBody.length, 262144);
    assert.equal(record.truncated, true);
  }
  assert.equal(h.stats().truncatedCount, 3); // Records, not number of clipped fields.
  const full = harness({ options: { bodyLimit: 100, fullPaths: ['/out/full'] },
    fetchImpl: () => Promise.resolve(new Response('r'.repeat(1100000))) });
  await full.window.fetch('/out/full?q=1', { method: 'POST', body: payload });
  await full.window.fetch('/out/full/child', { method: 'POST', body: payload });
  await full.done();
  assert.equal(full.dump().records[0].reqBody.length, 300000);
  assert.equal(full.dump().records[0].respBody.length, 1048576);
  assert.equal(full.dump().records[1].reqBody.length, 100);
  assert.equal(full.stats().truncatedCount, 2);
});

test('redaction precedes truncation, including sensitive values beyond the cutoff', async () => {
  const h = harness({ options: { bodyLimit: 32 } });
  await h.window.fetch('/out/x', { method: 'POST', body: JSON.stringify({ token: 'should-not-leak'.repeat(50), data: 'x'.repeat(100) }) });
  await h.window.fetch('/out/x', { method: 'POST', body: JSON.stringify({ data: 'x'.repeat(100), password: 'drop-whole-record' }) });
  await h.done();
  assert.equal(h.stats().count, 1);
  assert.equal(h.stats().truncatedCount, 1);
  assert.ok(!JSON.stringify(h.dump()).includes('should-not-leak'));
});

test('binary fetch/XHR request and response bodies are explicitly uncaptured', async () => {
  const h = harness({ fetchImpl: () => Promise.resolve(new Response(new Uint8Array([1, 2]), {
    headers: { 'content-type': 'application/octet-stream' }
  })) });
  await h.window.fetch('/out/binary', { method: 'POST', body: new Uint8Array([1, 2, 3]) });
  await h.done();
  assert.deepEqual(h.dump().records[0].reqBody, { uncaptured: 'binary' });
  assert.deepEqual(h.dump().records[0].respBody, { uncaptured: 'binary' });
  const xhr = new h.window.XMLHttpRequest();
  xhr.open('POST', '/out/binary');
  xhr.responseType = 'arraybuffer';
  xhr.send(new Uint8Array([3]));
  xhr.end(new ArrayBuffer(2));
  assert.deepEqual(h.dump().records[1].reqBody, { uncaptured: 'binary' });
  assert.deepEqual(h.dump().records[1].respBody, { uncaptured: 'binary' });
});

test('total record limit evicts FIFO with exact dropped/writesDropped counts, including pending records', async () => {
  const wait = deferred();
  let calls = 0;
  const h = harness({ options: { maxRecords: 2 }, fetchImpl: () => {
    calls++;
    return calls === 1 ? wait.promise : Promise.resolve(new Response('ok'));
  } });
  h.window.fetch('/out/old-write', { method: 'POST' });
  await h.window.fetch('/out/old-query');
  await h.window.fetch('/out/new-query');
  await h.window.fetch('/out/new-write', { method: 'POST' });
  assert.equal(h.stats().count, 2);
  assert.equal(h.stats().dropped, 2);
  assert.equal(h.stats().writesDropped, 1);
  wait.resolve(new Response('late evicted response'));
  await h.done();
  assert.equal(h.stats().count, 2);
  assert.equal(h.stats().pending, 0);
  assert.deepEqual(h.dump().records.map(r => r.seq), [3, 4]);
  assert.ok(!JSON.stringify(h.dump()).includes('late evicted response'));
});

test('repeated injection is idempotent; changed options fail without stacking hooks', async () => {
  const h = harness({ options: { fullPaths: ['/out/z', '/out/a'] } });
  const fetch = h.window.fetch;
  const open = h.window.XMLHttpRequest.prototype.open;
  const ws = h.window.WebSocket;
  const api = h.api();
  h.install({ fullPaths: ['/out/a', '/out/z', '/out/a'] });
  assert.equal(h.window.fetch, fetch);
  assert.equal(h.window.XMLHttpRequest.prototype.open, open);
  assert.equal(h.window.WebSocket, ws);
  assert.equal(h.api(), api);
  assert.throws(() => h.install({ captureHeaders: true }), /different options/);
  assert.equal(h.window.fetch, fetch);
  await h.window.fetch('/out/x');
  await h.done();
  assert.equal(h.stats().count, 1);
});

test('sessionStorage restores one snapshot, isolates independent tabs, handles interrupted and mismatched options', async () => {
  const store = storage();
  const h = harness({ store });
  await h.window.fetch('/out/one');
  await h.done();
  const unresolved = deferred();
  const pending = harness({ store, fetchImpl: () => unresolved.promise });
  pending.window.fetch('/out/pending');
  pending.api().flush();
  assert.deepEqual([...store.values.keys()], [STORE_KEY]);
  const restored = harness({ store });
  assert.equal(restored.stats().count, 2);
  assert.equal(restored.stats().pending, 0);
  assert.equal(restored.dump().records[1].interrupted, true);
  assert.equal(restored.dump().records[1].bodyDoneAt, null);
  assert.equal(harness().stats().count, 0);
  await restored.window.fetch('/out/three');
  await restored.done();
  assert.equal(restored.dump().records[2].seq, 3);
  const mismatch = harness({ store, options: { captureHeaders: true } });
  assert.equal(mismatch.stats().count, 0);
  assert.match(mismatch.stats().restoreError, /do not match/);
});

test('sessionStorage quota failures never prune memory, are reported, and recover on flush', async () => {
  const store = storage();
  store.failWrite = true;
  const h = harness({ store });
  for (let i = 0; i < 5; i++) await h.window.fetch('/out/x');
  await h.done();
  assert.match(h.api().flush().persistenceError, /memory retained/);
  assert.equal(h.stats().count, 5);
  assert.equal(h.stats().dropped, 0);
  store.failWrite = false;
  assert.equal(h.api().flush().persistenceError, null);
  assert.equal(JSON.parse(store.values.get(STORE_KEY)).records.length, 5);
  const corrupted = storage(new Map([[STORE_KEY, '{broken']]));
  assert.match(harness({ store: corrupted }).stats().restoreError, /parse failed/);
  const unavailable = storage();
  unavailable.failRead = true;
  unavailable.failWrite = true;
  const denied = harness({ store: unavailable });
  assert.match(denied.stats().restoreError, /read\/parse failed/);
  assert.match(denied.api().flush().persistenceError, /access denied/);
});

test('clear resets counters, preserves monotonic seq and isolates late fetch/XHR/request-body completions', async () => {
  const old = deferred();
  let calls = 0;
  const h = harness({ fetchImpl: () => ++calls === 1 ? old.promise : Promise.resolve(new Response('new response')) });
  const oldPromise = h.window.fetch('/out/old');
  const xhr = new h.window.XMLHttpRequest();
  xhr.open('POST', '/out/old-xhr');
  xhr.send('old');
  const previousSeq = h.stats().seq;
  assert.equal(h.stats().pending, 2);
  h.api().clear();
  assert.equal(h.stats().pending, 0);
  assert.equal(h.stats().count, 0);
  assert.equal(h.stats().seq, previousSeq);
  await h.window.fetch('/out/new');
  await h.done();
  const snapshot = h.dump();
  xhr.end('old xhr response');
  old.resolve(new Response('old fetch response'));
  await oldPromise;
  await settled();
  assert.deepEqual(h.dump(), snapshot);
  assert.equal(h.dump().records[0].seq, previousSeq + 1);
  assert.equal(JSON.parse(h.store.values.get(STORE_KEY)).records.length, 1);

  const req = new Request(origin + '/out/old-stream', { method: 'POST', body: '{"volume":1}' });
  h.window.fetch(req);
  assert.equal(h.stats().pending, 1);
  h.api().clear();
  await settled();
  assert.equal(h.stats().count, 0);
  assert.equal(h.stats().pending, 0);
  assert.equal(h.stats().dropped, 0);
  assert.equal(h.stats().truncatedCount, 0);
});

test('clear during response-body reading does not reintroduce old data or change the new revision', async () => {
  const body = deferred();
  const h = harness({ fetchImpl: () => Promise.resolve({ status: 200,
    headers: new Headers(), clone: () => ({ text: () => body.promise }) }) });
  await h.window.fetch('/out/x');
  await settled(() => h.dump().records[0].t1 !== null);
  h.api().clear();
  const revision = h.stats().revision;
  body.resolve('discard old response');
  await settled();
  assert.equal(h.stats().revision, revision);
  assert.equal(h.stats().count, 0);
  assert.equal(h.stats().pending, 0);
});

test('WebSocket only observes new same-origin /out/ sockets; preserves constructor/send semantics', () => {
  const h = harness({ inject: false });
  const existing = new h.window.WebSocket('wss://www.imptc.com/out/existing');
  h.install({});
  existing.message('not captured');
  assert.equal(h.stats().count, 0);
  for (const url of ['wss://other.test/out/x', 'ws://www.imptc.com/out/x',
    'wss://www.imptc.com/not-out', 'wss://www.imptc.com/out/check_token']) {
    new h.window.WebSocket(url).message('excluded');
  }
  const socket = new h.window.WebSocket('/out/stream?token=private');
  assert.ok(socket instanceof h.NativeWS);
  assert.ok(socket instanceof h.window.WebSocket);
  assert.equal(h.window.WebSocket.OPEN, 1);
  assert.throws(() => h.window.WebSocket('/out/x'), /without 'new'/);
  socket.open();
  socket.send('{"volume":10,"token":"private"}');
  socket.message('{"price":56,"session":"private"}');
  socket.message(new Uint8Array([1, 2]).buffer);
  const record = h.dump().records[0];
  assert.equal(record.kind, 'ws');
  assert.equal(record.status, 101);
  assert.equal(record.bucket, 'write');
  assert.equal(record.frames.length, 3);
  assert.equal(record.frames[0].direction, 'sent');
  assert.equal(record.frames[1].direction, 'received');
  assert.deepEqual(record.frames[2].body, { uncaptured: 'binary' });
  assert.ok(!JSON.stringify(h.dump()).includes('private'));
  assert.equal(h.stats().pending, 1);
  const failure = new Error('native WS failure');
  socket.sendError = failure;
  assert.throws(() => socket.send('no frame'), error => error === failure);
  assert.equal(h.dump().records[0].frames.length, 3);
  socket.close();
  assert.equal(h.stats().pending, 0);
  assert.notEqual(h.dump().records[0].bodyDoneAt, null);
});

test('WebSocket frames cap at 200, count drops, redact passwords, and honor clear generation', () => {
  const h = harness({ options: { bodyLimit: 64 } });
  const socket = new h.window.WebSocket('/out/stream');
  for (let i = 0; i < 205; i++) socket.message('x'.repeat(100));
  assert.equal(h.dump().records[0].frames.length, 200);
  assert.equal(h.dump().records[0].frames[0].body.length, 64);
  assert.equal(h.dump().records[0].framesDropped, 5);
  assert.equal(h.stats().framesDropped, 5);
  assert.equal(h.stats().truncatedCount, 1);
  socket.send('{"pwd":"synthetic-password"}');
  assert.equal(h.stats().count, 0);
  assert.equal(h.stats().pending, 0);
  socket.message('must stay excluded');
  assert.equal(h.stats().count, 0);
  const second = new h.window.WebSocket('/out/second');
  h.api().clear();
  const revision = h.stats().revision;
  second.open();
  second.message('late');
  second.close();
  assert.equal(h.stats().revision, revision);
  assert.equal(h.stats().pending, 0);
  assert.equal(h.stats().count, 0);
  assert.equal(h.stats().framesDropped, 0);
});

test('Request capture survives a native implementation consuming the original and honors effective init', async () => {
  const bodies = [];
  const h = harness({ fetchImpl(input, init) {
    const effective = new Request(input, init);
    return effective.text().then(body => {
      bodies.push(body);
      return new Response('{"accepted":true}');
    });
  } });
  const original = new Request(origin + '/out/order', { method: 'POST', body: '{"volume":10}' });
  await h.window.fetch(original);
  await h.done();
  assert.deepEqual(bodies, ['{"volume":10}']);
  assert.equal(h.dump().records[0].reqBody, '{"volume":10}');
  assert.equal(original.bodyUsed, true);
  const overridden = new Request(origin + '/out/order', { method: 'POST', body: '{"pwd":"never-archive"}' });
  await h.window.fetch(overridden, { body: '{"volume":20}', method: 'PATCH' });
  await h.done();
  assert.equal(h.dump().records[1].reqBody, '{"volume":20}');
  assert.equal(h.dump().records[1].method, 'PATCH');
  assert.equal(overridden.bodyUsed, false);
});

test('accessor init is left exclusively to native fetch, without duplicated getter side effects', async () => {
  let reads = 0;
  let nativeMethod;
  const h = harness({ fetchImpl(input, init) {
    nativeMethod = init.method;
    return Promise.resolve(new Response('ok'));
  } });
  const init = { get method() { reads++; return 'POST'; } };
  await h.window.fetch('/out/market', init);
  await h.done();
  assert.equal(reads, 1);
  assert.equal(nativeMethod, 'POST');
  assert.equal(h.stats().count, 0); // Unsafe-to-observe inputs are intentionally not captured.
  let headerReads = 0;
  const headerHarness = harness({ fetchImpl(input, init) {
    assert.equal(new Headers(init.headers).get('x-business'), 'synthetic');
    return Promise.resolve(new Response('ok'));
  } });
  await headerHarness.window.fetch('/out/x', { headers: {
    get 'x-business'() { headerReads++; return 'synthetic'; }
  } });
  assert.equal(headerReads, 1);
  assert.equal(headerHarness.stats().count, 0);
});

test('redirect response bodies outside scope are not captured by fetch or XHR', async () => {
  for (const url of ['https://other.test/out/market', origin + '/out/oauth/token', origin + '/login']) {
    const response = new Response('private redirected response');
    Object.defineProperty(response, 'url', { value: url });
    const h = harness({ fetchImpl: () => Promise.resolve(response) });
    await h.window.fetch('/out/market');
    await h.done();
    assert.deepEqual(h.dump().records[0].respBody, { uncaptured: 'response outside capture scope' });
    const xhr = new h.window.XMLHttpRequest();
    xhr.open('GET', '/out/market');
    xhr.send();
    xhr.responseURL = url;
    xhr.end('private redirected response');
    assert.deepEqual(h.dump().records[1].respBody, { uncaptured: 'response outside capture scope' });
    assert.ok(!JSON.stringify(h.dump()).includes('private redirected response'));
  }
});

test('unreadable responses finish pending, while malformed request bodies cannot leak', async () => {
  const h = harness({ fetchImpl: () => Promise.resolve({ status: 200, headers: new Headers(),
    clone: () => ({ text: () => Promise.reject(new Error('secret read error')) }) }) });
  await h.window.fetch('/out/x', { method: 'POST', body: '{"pwd": "never-archive"' });
  await h.window.fetch('/out/x', { method: 'POST', body: 'safe' });
  await h.done();
  assert.equal(h.stats().count, 1);
  assert.deepEqual(h.dump().records[0].respBody, { uncaptured: 'response read failed' });
  assert.notEqual(h.dump().records[0].bodyDoneAt, null);
  assert.ok(!JSON.stringify(h.dump()).includes('secret read error'));
});

test('a minimal body cap still preserves null bodies and binary diagnostic metadata', async () => {
  const h = harness({ options: { bodyLimit: 1 }, fetchImpl: () => Promise.resolve(new Response(new Uint8Array([1]), {
    headers: { 'content-type': 'application/octet-stream' }
  })) });
  await h.window.fetch('/out/x');
  await h.done();
  assert.equal(h.dump().records[0].reqBody, null);
  assert.deepEqual(h.dump().records[0].respBody, { uncaptured: 'binary' });
  assert.equal(h.stats().truncatedCount, 0);
});
