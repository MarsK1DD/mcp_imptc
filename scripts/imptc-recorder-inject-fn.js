((options = {}) => {
  const VERSION = 1;
  const STORE_KEY = '__IMPTC_FORENSICS_V1__';
  const DEFAULT_LIMIT = 262144;
  const FULL_LIMIT = 1048576;
  if (!['www.imptc.com', 'imptc.com'].includes(location.hostname) ||
      location.protocol !== 'https:' || (location.port && location.port !== '443')) {
    throw new Error('IMPTC recorder: unsupported origin');
  }
  if (!options || typeof options !== 'object' || Array.isArray(options)) {
    throw new TypeError('IMPTC recorder: options must be an object');
  }
  const keys = ['captureHeaders', 'maxRecords', 'bodyLimit', 'fullPaths'];
  if (Object.keys(options).some(key => !keys.includes(key))) {
    throw new TypeError('IMPTC recorder: unknown option');
  }
  const config = {
    captureHeaders: options.captureHeaders === undefined ? false : options.captureHeaders,
    maxRecords: options.maxRecords === undefined ? 600 : options.maxRecords,
    bodyLimit: options.bodyLimit === undefined ? DEFAULT_LIMIT : options.bodyLimit,
    fullPaths: options.fullPaths === undefined ? [] : options.fullPaths
  };
  if (typeof config.captureHeaders !== 'boolean' ||
      !Number.isInteger(config.maxRecords) || config.maxRecords < 1 || config.maxRecords > 600 ||
      !Number.isInteger(config.bodyLimit) || config.bodyLimit < 1 || config.bodyLimit > DEFAULT_LIMIT ||
      !Array.isArray(config.fullPaths) || config.fullPaths.some(path =>
        typeof path !== 'string' || !path.startsWith('/out/') || /[?#]/.test(path) ||
        new URL(path, location.href).pathname !== path)) {
    throw new TypeError('IMPTC recorder: invalid options or limits');
  }
  config.fullPaths = [...new Set(config.fullPaths)].sort();
  const signature = JSON.stringify(config);
  if (window.__IMPTC_REC__) {
    if (window.__IMPTC_REC__.version !== VERSION ||
        JSON.stringify(window.__IMPTC_REC__.stats().options) !== signature) {
      throw new Error('IMPTC recorder: already installed with different options; reload first');
    }
    return window.__IMPTC_REC__.stats();
  }

  const copy = value => JSON.parse(JSON.stringify(value));
  const now = () => Date.now();
  const passwordKey = key => /password|passwd|(^|[^a-z0-9])pwd($|[^a-z0-9])/i.test(key);
  const secretKey = key => passwordKey(key) ||
    /^(auth|key|sid)$|authorization|cookie|token|secret|csrf|xsrf|session|credential|api[-_]?key|access[-_]?key|captcha|verify[-_]?code|verification[-_]?code/i.test(key);
  // Deliberately broader than segment matching: getCaptcha/checkToken and variants must not leak.
  const forbiddenPath = /auth|oauth|token|check[_-]?token|admin|i18n|password|passwd|captcha|kaptcha|verify|verification|validate|valid[_-]?code|check[_-]?code|sms[_-]?code|image[_-]?code|img[_-]?code|code[_-]?(?:image|img)|vcode|yzm|验证码|login|logon|sign[_-]?in/i;
  // Exact known read operation names, not a blanket find*/get* or POST allowance.
  const queryNames = new Set(['findTradeCalendar', 'sddlUnitList', 'MyCurve', 'findSeqTime',
    'applyInfoBuy', 'applyInfoSell']);
  const writeName = /submit|revoke|cancel|delete|remove|insert|update|modify|declare|save|delCard|batchHuangCard/i;
  function target(raw, ws = false) {
    try {
      const url = new URL(raw, location.href);
      if (ws) {
        if (!['ws:', 'wss:'].includes(url.protocol)) return null;
        url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
      }
      if (url.origin !== location.origin || !url.pathname.startsWith('/out/') ||
          url.username || url.password) return null;
      let decoded = url.pathname;
      // Decode nested escaping conservatively, without changing the recorded/business URL.
      for (let i = 0; i < 3; i++) {
        const next = decodeURIComponent(decoded);
        if (next === decoded) break;
        decoded = next;
      }
      if (forbiddenPath.test(decoded)) return null;
      for (const [key, value] of url.searchParams) {
        if (passwordKey(key) || hasPassword(value)) return null;
      }
      return url;
    } catch (_) { return null; }
  }
  function bucketFor(url, method) {
    if (writeName.test(url.pathname)) return 'write';
    if (method === 'GET') return 'query';
    return queryNames.has(url.pathname.split('/').pop()) ? 'query' : 'write';
  }
  function structured(text) {
    try { return JSON.parse(text); } catch (_) { /* possibly a form */ }
    if (/^[^\s=&]+=[\s\S]*/.test(text)) {
      const object = Object.create(null);
      for (const [key, value] of new URLSearchParams(text)) {
        if (Object.hasOwn(object, key)) {
          object[key] = Array.isArray(object[key]) ? [...object[key], value] : [object[key], value];
        } else object[key] = value;
      }
      return object;
    }
    return null;
  }
  function hasPassword(value, depth = 0) {
    if (depth > 40) return true; // Uninspectable nesting is not safe to capture.
    if (typeof value === 'string') {
      const parsed = structured(value);
      if (parsed !== null && typeof parsed === 'object') return hasPassword(parsed, depth + 1);
      return /["']?(?:password|passwd|pwd)["']?\s*[:=]/i.test(value) ||
        /name\s*=\s*["'](?:password|passwd|pwd)["']/i.test(value);
    }
    if (value && typeof value === 'object') {
      return Object.entries(value).some(([key, item]) => passwordKey(key) || hasPassword(item, depth + 1));
    }
    return false;
  }
  function redact(value, depth = 0) {
    if (depth > 40) return '[REDACTED: nesting limit]';
    if (Array.isArray(value)) return value.map(item => redact(item, depth + 1));
    if (value && typeof value === 'object') {
      const result = Object.create(null);
      for (const [key, item] of Object.entries(value)) {
        result[key] = secretKey(key) ? '[REDACTED]' : redact(item, depth + 1);
      }
      return result;
    }
    if (typeof value === 'string') {
      const parsed = structured(value);
      if (parsed !== null && typeof parsed === 'object') return JSON.stringify(redact(parsed, depth + 1));
      // Also protect query strings embedded in free-form body text and common key/value text.
      return value.replace(/([?&][^?&=\s]+)=([^&#\s]*)/g, (match, key) => {
        try { return secretKey(decodeURIComponent(key.slice(1))) ? key + '=[REDACTED]' : match; }
        catch (_) { return key + '=[REDACTED]'; }
      }).replace(/(^|[^\w-])(["']?)([\w-]{1,128})\2(\s*[:=]\s*)("[^"\n]*"|'[^'\n]*'|[^\s,;&}]+)/g,
        (match, prefix, quote, key, separator) => secretKey(key)
          ? prefix + quote + key + quote + separator + '[REDACTED]' : match);
    }
    return value;
  }
  function safeURL(url, ws = false) {
    const result = new URL(url.href);
    for (const key of [...new Set(result.searchParams.keys())]) {
      const values = result.searchParams.getAll(key);
      result.searchParams.delete(key);
      for (const value of values) result.searchParams.append(key,
        secretKey(key) || /^(code|state|ticket|nonce|sid|signature)$/i.test(key) ? '[REDACTED]' : redact(value));
    }
    result.hash = '';
    if (ws) result.protocol = result.protocol === 'https:' ? 'wss:' : 'ws:';
    return result.href;
  }
  function headerObject(headers) {
    if (headers instanceof Headers) return Object.fromEntries(Headers.prototype.entries.call(headers));
    const primitive = value => {
      if (value !== null && ['object', 'function', 'symbol'].includes(typeof value)) {
        throw new Error('Header coercion cannot be safely observed');
      }
      return value;
    };
    let safe = Object.create(null);
    if (Array.isArray(headers)) {
      safe = [];
      for (let i = 0; i < headers.length; i++) {
        const pair = dataProperty(headers, String(i));
        if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Invalid header pair');
        safe.push([primitive(dataProperty(pair, '0')), primitive(dataProperty(pair, '1'))]);
      }
    } else if (headers != null) {
      if (typeof headers !== 'object' || dataProperty(headers, Symbol.iterator) !== undefined) {
        throw new Error('Custom header iterable cannot be safely observed');
      }
      for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(headers))) {
        if (!descriptor.enumerable) continue;
        if (!Object.hasOwn(descriptor, 'value')) throw new Error('Header accessor cannot be safely observed');
        safe[key] = primitive(descriptor.value);
      }
    }
    return Object.fromEntries(new Headers(safe).entries());
  }
  const binary = () => ({ uncaptured: 'binary' });
  function textType(type) {
    return !type || /^(text\/|application\/(json|[^;]+\+json|[^;]*xml|javascript|x-www-form-urlencoded))/i.test(type);
  }
  function bodyValue(body) {
    if (body == null) return null;
    if (typeof body === 'string') return body;
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) return body.toString();
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const result = Object.create(null);
      for (const [key, value] of body.entries()) {
        const item = typeof value === 'string' ? value : binary();
        if (Object.hasOwn(result, key)) result[key] = [].concat(result[key], [item]);
        else result[key] = item;
      }
      return result;
    }
    if ((typeof Blob !== 'undefined' && body instanceof Blob) ||
        body instanceof ArrayBuffer || ArrayBuffer.isView(body) ||
        (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream)) return binary();
    // Do not invoke user-defined toString/getters a second time just for observation.
    if (['number', 'boolean', 'bigint'].includes(typeof body)) return String(body);
    return { uncaptured: 'unsupported body' };
  }
  function dataProperty(object, key) {
    for (let owner = object; owner != null; owner = Object.getPrototypeOf(owner)) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, key);
      if (descriptor) {
        if (!Object.hasOwn(descriptor, 'value')) throw new Error('Accessor input cannot be safely observed');
        return descriptor.value;
      }
    }
    return undefined;
  }

  let records = [];
  let seq = 0;
  let revision = 0;
  let generation = 0;
  let pending = 0;
  let dropped = 0;
  let writesDropped = 0;
  let truncatedCount = 0;
  let framesDropped = 0;
  let persistenceError = null;
  let restoreError = null;
  let persistScheduled = false;
  const active = new Set();
  const count = value => Number.isSafeInteger(value) && value >= 0 ? value : 0;
  const snapshot = () => ({ version: VERSION, options: copy(config), seq, revision, pending,
    dropped, writesDropped, truncatedCount, framesDropped, records: copy(records) });
  function persist() {
    persistScheduled = false;
    try {
      window.sessionStorage.setItem(STORE_KEY, JSON.stringify(snapshot()));
      persistenceError = null;
    } catch (_) {
      persistenceError = 'sessionStorage write failed (quota or access denied); memory retained';
    }
  }
  function changed() {
    revision++;
    if (!persistScheduled) {
      persistScheduled = true;
      queueMicrotask(persist);
    }
  }
  function trim() {
    while (records.length > config.maxRecords) {
      const old = records.shift();
      dropped++;
      if (old.bucket === 'write') writesDropped++;
    }
  }
  try {
    const saved = window.sessionStorage.getItem(STORE_KEY);
    if (saved) {
      const data = JSON.parse(saved);
      if (data.version !== VERSION || JSON.stringify(data.options) !== signature || !Array.isArray(data.records)) {
        restoreError = 'Stored recorder version/options do not match; snapshot not restored';
      } else {
        seq = count(data.seq);
        revision = count(data.revision);
        dropped = count(data.dropped);
        writesDropped = count(data.writesDropped);
        truncatedCount = count(data.truncatedCount);
        framesDropped = count(data.framesDropped);
        for (const record of data.records) {
          const url = record && target(record.url, record.kind === 'ws');
          if (!url || !['fetch', 'xhr', 'ws'].includes(record.kind) || !count(record.seq) ||
              hasPassword(record.reqBody) || hasPassword(record.reqHeaders)) continue;
          record.url = safeURL(url, record.kind === 'ws');
          record.reqBody = redact(record.reqBody);
          record.respBody = redact(record.respBody);
          delete record.respHeaders;
          if (!config.captureHeaders) delete record.reqHeaders;
          record.bucket = bucketFor(url, record.method);
          // Reload cannot resume an old response/WS. Do not pretend those bodies completed.
          if (record.bodyDoneAt == null) record.interrupted = true;
          records.push(record);
          seq = Math.max(seq, record.seq);
        }
        trim();
        revision++;
      }
    }
  } catch (_) {
    restoreError = 'sessionStorage read/parse failed; starting with empty memory';
  }
  function current(ctx) { return ctx.generation === generation && !ctx.cancelled; }
  function retained(ctx) { return current(ctx) && ctx.record && records.includes(ctx.record); }
  function start() {
    const ctx = { generation, record: null, finished: false, cancelled: false };
    active.add(ctx);
    pending++;
    changed();
    return ctx;
  }
  function finish(ctx) {
    if (!current(ctx) || ctx.finished) return;
    ctx.finished = true;
    active.delete(ctx);
    pending--;
    changed();
  }
  function cancel(ctx) {
    if (!current(ctx)) return;
    finish(ctx);
    if (ctx.record) records = records.filter(record => record !== ctx.record);
    ctx.cancelled = true;
    changed();
  }
  function cap(ctx, value) {
    if (value == null) return null;
    // Diagnostic markers are metadata, not captured payload characters.
    if (typeof value === 'object' && Object.keys(value).length === 1 &&
        ['binary', 'unsupported body', 'unreadable response', 'response read failed',
          'response outside capture scope'].includes(value.uncaptured)) return copy(value);
    const safe = redact(value);
    const serialized = typeof safe === 'string' ? safe : JSON.stringify(safe);
    if (serialized && serialized.length > ctx.limit) {
      if (!ctx.record.truncated) {
        ctx.record.truncated = true;
        truncatedCount++;
      }
      return serialized.slice(0, ctx.limit);
    }
    return safe;
  }
  function add(ctx, kind, url, method, body, headers, t0) {
    if (!current(ctx)) return false;
    if (hasPassword(body) || hasPassword(headers)) { cancel(ctx); return false; }
    ctx.limit = config.fullPaths.includes(url.pathname) ? FULL_LIMIT : config.bodyLimit;
    ctx.record = { seq: ++seq, kind, url: safeURL(url, kind === 'ws'), method,
      reqBody: null, respBody: null, status: null, t0, t1: null, bodyDoneAt: null,
      bucket: bucketFor(url, method), truncated: false };
    ctx.record.reqBody = cap(ctx, body);
    // Header opt-in affects request headers only. Response headers never enter the archive.
    if (config.captureHeaders) ctx.record.reqHeaders = copy(headers);
    records.push(ctx.record);
    trim();
    changed();
    return true;
  }
  function complete(ctx, value, error = null) {
    if (!current(ctx)) return;
    if (retained(ctx)) {
      ctx.record.respBody = cap(ctx, value);
      ctx.record.bodyDoneAt = now();
      if (error) ctx.record.error = error; // Fixed strings only: native errors may contain credentials.
      changed();
    }
    finish(ctx);
  }
  function headersArrived(ctx, status, t1) {
    if (retained(ctx)) {
      ctx.record.status = status;
      ctx.record.t1 = t1;
      changed();
    }
  }
  const observe = callback => { try { return callback(); } catch (_) { return undefined; } };

  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch;
    window.fetch = function(input, init) {
      'use strict';
      const t0 = now();
      let metadata;
      // Inspect a clone before native fetch consumes a Request, but never consume the original.
      observe(() => {
        const isRequest = typeof Request !== 'undefined' && input instanceof Request;
        if (!isRequest && typeof input !== 'string' && !(input instanceof URL)) return;
        const url = target(isRequest ? input.url : String(input));
        if (!url) return;
        const overrideMethod = dataProperty(init, 'method');
        const overrideHeaders = dataProperty(init, 'headers');
        const overrideBody = dataProperty(init, 'body');
        if (overrideMethod !== undefined && typeof overrideMethod !== 'string') return;
        const method = (overrideMethod ?? (isRequest ? input.method : 'GET')).toUpperCase();
        const headers = headerObject(overrideHeaders !== undefined ? overrideHeaders : isRequest ? input.headers : {});
        if (hasPassword(headers)) return;
        let body;
        let clone;
        if (overrideBody != null) body = bodyValue(overrideBody);
        else if (isRequest && input.body) clone = input.clone();
        else body = null;
        if (hasPassword(body)) return;
        metadata = { url, method, headers, body, clone };
      });
      let result;
      try { result = Reflect.apply(nativeFetch, this, arguments); }
      catch (error) {
        if (metadata) observe(() => {
          const ctx = start();
          // Unread Request bodies are never archived, including on synchronous native failure.
          if (metadata.clone) { cancel(ctx); return; }
          if (add(ctx, 'fetch', metadata.url, metadata.method, metadata.body, metadata.headers, t0)) {
            headersArrived(ctx, null, now());
            complete(ctx, null, 'fetch threw synchronously');
          }
        });
        throw error;
      }
      if (!metadata) return result;
      observe(() => {
        const ctx = start();
        const { url, method, headers, body, clone } = metadata;
        let ready;
        if (clone) {
          const type = headers['content-type'] || '';
          ready = Promise.resolve().then(() => {
            if (/^multipart\/form-data/i.test(type)) return clone.formData().then(bodyValue);
            if (!textType(type)) return binary();
            return clone.text();
          }).then(value => add(ctx, 'fetch', url, method, value, headers, t0), () => {
            cancel(ctx); // Cannot prove an unread request has no password.
            return false;
          });
        } else ready = Promise.resolve(add(ctx, 'fetch', url, method, body, headers, t0));
        // Return the exact native promise, observing both branches without changing its rejection.
        Promise.resolve(result).then(response => {
          const t1 = now();
          let responseClone;
          try { responseClone = response.clone(); } catch (_) { /* opaque/consumed */ }
          return ready.then(async kept => {
            if (!kept || !current(ctx)) return;
            headersArrived(ctx, response.status, t1);
            if (response.url && !target(response.url)) {
              complete(ctx, { uncaptured: 'response outside capture scope' });
              return;
            }
            if (!responseClone) { complete(ctx, { uncaptured: 'unreadable response' }); return; }
            if (!textType(response.headers.get('content-type'))) { complete(ctx, binary()); return; }
            try { complete(ctx, await responseClone.text()); }
            catch (_) { complete(ctx, { uncaptured: 'response read failed' }); }
          });
        }, () => ready.then(kept => {
          if (kept) {
            headersArrived(ctx, null, now());
            complete(ctx, null, 'fetch rejected');
          }
        })).catch(() => { observe(() => cancel(ctx)); });
      });
      return result;
    };
  }

  if (window.XMLHttpRequest) {
    const proto = window.XMLHttpRequest.prototype;
    const nativeOpen = proto.open;
    const nativeSend = proto.send;
    const nativeHeader = proto.setRequestHeader;
    const requests = new WeakMap();
    proto.open = function(method, rawURL) {
      'use strict';
      const previous = requests.get(this);
      const result = Reflect.apply(nativeOpen, this, arguments);
      // Real browsers usually dispatch abort/loadend inside open; fake/other implementations may not.
      if (previous?.ctx && !previous.ctx.finished) {
        this.removeEventListener('loadend', previous.listener);
        observe(() => {
          headersArrived(previous.ctx, 0, now());
          complete(previous.ctx, null, 'XHR reopened');
        });
      }
      observe(() => requests.set(this, {
        url: typeof method === 'string' && typeof rawURL === 'string' ? target(rawURL) : null,
        method: typeof method === 'string' ? method.toUpperCase() : '',
        headers: Object.create(null), sent: false
      }));
      return result;
    };
    proto.setRequestHeader = function(name, value) {
      'use strict';
      const result = Reflect.apply(nativeHeader, this, arguments);
      observe(() => {
        const meta = requests.get(this);
        if (!meta) return;
        if (typeof name !== 'string' || (value !== null && ['object', 'function'].includes(typeof value))) {
          meta.url = null; // Native already coerced it; do not repeat application-defined coercion.
          return;
        }
        const key = name.toLowerCase();
        meta.headers[key] = Object.hasOwn(meta.headers, key) ? meta.headers[key] + ', ' + String(value) : String(value);
      });
      return result;
    };
    proto.send = function(body) {
      'use strict';
      const meta = requests.get(this);
      let ctx;
      observe(() => {
        if (!meta?.url || meta.sent) return;
        meta.sent = true;
        const value = ['GET', 'HEAD'].includes(meta.method) ? null : bodyValue(body);
        if (hasPassword(value) || hasPassword(meta.headers)) return;
        ctx = start();
        meta.ctx = ctx;
        add(ctx, 'xhr', meta.url, meta.method, value, meta.headers, now());
        meta.listener = () => {
          observe(() => {
            headersArrived(ctx, this.status, now());
            let response;
            try {
              if (this.responseURL && !target(this.responseURL)) response = { uncaptured: 'response outside capture scope' };
              else if (this.responseType === 'json') response = this.response;
              else if ((this.responseType === '' || this.responseType === 'text') &&
                       textType(this.getResponseHeader('content-type'))) response = this.responseText;
              else response = binary();
            } catch (_) { response = { uncaptured: 'unreadable response' }; }
            complete(ctx, response, this.status === 0 ? 'XHR failed or aborted' : null);
          });
        };
        this.addEventListener('loadend', meta.listener, { once: true });
      });
      try { return Reflect.apply(nativeSend, this, arguments); }
      catch (error) {
        if (ctx) observe(() => {
          this.removeEventListener('loadend', meta.listener);
          headersArrived(ctx, null, now());
          complete(ctx, null, 'XHR send threw synchronously');
        });
        throw error;
      }
    };
  }

  if (typeof window.WebSocket === 'function') {
    const NativeWS = window.WebSocket;
    window.WebSocket = new Proxy(NativeWS, {
      construct(Constructor, args, newTarget) {
        const socket = Reflect.construct(Constructor, args, newTarget);
        observe(() => {
          const url = target(socket.url, true);
          if (!url) return;
          const ctx = start();
          add(ctx, 'ws', url, 'WS', null, {}, now());
          ctx.record.frames = [];
          ctx.record.framesDropped = 0;
          const frame = (direction, data) => observe(() => {
            if (!retained(ctx) || ctx.finished) return;
            const value = bodyValue(data);
            if (direction === 'sent' && hasPassword(value)) { cancel(ctx); return; }
            if (ctx.record.frames.length >= 200) {
              ctx.record.framesDropped++;
              framesDropped++;
            } else ctx.record.frames.push({ direction, t: now(), body: cap(ctx, value) });
            changed();
          });
          socket.addEventListener('open', () => headersArrived(ctx, 101, now()), { once: true });
          socket.addEventListener('message', event => frame('received', event.data));
          socket.addEventListener('close', () => complete(ctx, null), { once: true });
          socket.addEventListener('error', () => {
            if (retained(ctx)) { ctx.record.error = 'WebSocket error'; changed(); }
          });
          const nativeSend = socket.send;
          socket.send = function(data) {
            'use strict';
            const result = Reflect.apply(nativeSend, this, arguments);
            if (this === socket) frame('sent', data);
            return result;
          };
        });
        return socket;
      }
    });
  }

  function stats() {
    return { version: VERSION, options: copy(config), seq, revision, count: records.length,
      pending, dropped, writesDropped, truncatedCount, framesDropped,
      persistenceError, restoreError,
      byBucket: { query: records.filter(record => record.bucket === 'query').length,
        write: records.filter(record => record.bucket === 'write').length } };
  }
  window.__IMPTC_REC__ = Object.freeze({
    version: VERSION,
    stats,
    dump: () => ({ ...snapshot(), persistenceError, restoreError }),
    clear: () => {
      generation++;
      active.clear();
      records = [];
      pending = dropped = writesDropped = truncatedCount = framesDropped = 0;
      restoreError = null;
      changed();
      persist();
      return stats();
    },
    flush: () => { persist(); return stats(); }
  });
  return stats();
})
