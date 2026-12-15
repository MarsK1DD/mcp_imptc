import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdir, mkdtemp, readFile, lstat, rm, symlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateEndpoint, isImptcUrl } from '../mcp-server/lib/cdp.js';
import { EvidenceStore, digest, toCsv } from '../mcp-server/lib/evidence.js';
import { buildQuery, listingSnapshot, queryExpression, queryRows } from '../mcp-server/lib/queries.js';

const output = fileURLToPath(new URL('../output/', import.meta.url));
await mkdir(output, { recursive: true, mode: 0o700 });

test('CDP only permits loopback and IMPTC target origin', () => {
  assert.equal(validateEndpoint('http://127.0.0.1:9222'), 'http://127.0.0.1:9222');
  for (const endpoint of ['https://localhost:9222', 'http://remote.test:9222', 'http://127.0.0.1:9222/x', 'http://user:pass@localhost:9222']) assert.throws(() => validateEndpoint(endpoint));
  assert.ok(isImptcUrl('https://www.imptc.com/xh/stc/home'));
  for (const url of ['https://www.imptc.com.evil.test', 'https://evil.test/?imptc.com', 'http://www.imptc.com', 'https://user@www.imptc.com', 'https://www.imptc.com:444']) assert.equal(isImptcUrl(url), false);
});

test('evidence uses private unique files, hash and no symlink/traversal', async () => {
  const dir = await mkdtemp(path.join(output, 'store-'));
  try {
    const store = new EvidenceStore(path.join(dir, '.private'));
    const a = await store.write('sample', { records: [] });
    const b = await store.write('sample', { records: [] });
    assert.notEqual(a.file, b.file);
    assert.equal(a.sha256, digest(await readFile(a.file)));
    if (process.platform !== 'win32') {
      assert.equal((await lstat(a.file)).mode & 0o777, 0o600);
      assert.equal((await lstat(store.root)).mode & 0o777, 0o700);
      await symlink(store.root, path.join(dir, 'linked'));
      await assert.rejects(new EvidenceStore(path.join(dir, 'linked')).ensure(), /符号链接/);
    }
    await assert.rejects(store.write('../outside', {}), /无效/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('CSV quotes and prevents formula injection without changing numeric negatives', () => {
  const csv = toCsv([{ label: '=1+1', number: -19, nil: null, raw: 'a,"b' }, { label: ' @SUM(A1)', number: 0 }]);
  assert.ok(csv.includes('"\'=1+1"'));
  assert.ok(csv.includes('"-19"'));
  assert.ok(csv.includes('"a,""b"'));
  assert.ok(csv.includes('"\' @SUM(A1)"'));
  assert.throws(() => toCsv([[1,2]]));
});

test('query templates restrict date, datasets, cities and unit IDs', () => {
  const wind = buildQuery({ dataset: 'renewable', date: '2026-11-28', area: '鄂尔多斯+薛家湾', energyType: '1' });
  assert.equal(wind.body.area, "'鄂尔多斯','薛家湾'");
  assert.ok(wind.url.includes('declare//out/'));
  assert.equal(buildQuery({ dataset: 'clearing_price', date: '2026-11-28' }).method, 'GET');
  for (const options of [
    { dataset: 'delete', date: '2026-11-28' }, { dataset: 'load', date: '2026-02-30' },
    { dataset: 'renewable', date: '2026-11-28', area: "x');fetch('evil')" },
    { dataset: 'renewable', date: '2026-11-28', energyType: '0', area: '乌海' },
    { dataset: 'daily_settlement', date: '2026-11-28', unitId: '../other' },
  ]) assert.throws(() => buildQuery(options));
});

test('business success, null, empty data and truncated bodies are distinct', () => {
  assert.deepEqual(queryRows({ http: 200, respBody: '{"code":0,"data":[]}' }, 'load'), []);
  assert.deepEqual(queryRows({ http: 200, respBody: '{"status":1,"data":{"table":[{"v":null}]}}' }, 'daily_settlement'), [{ v: null }]);
  for (const response of [
    { http: 401, respBody: '{}' }, { http: 200, respBody: '{"code":1,"data":[]}' },
    { http: 200, respBody: '{"code":0,"ok":false,"data":[]}' }, { http: 200, respBody: '{"code":0,"data":null}' },
    { http: 200, truncated: true, respBody: '{"code":0,"data":[]}' },
  ]) assert.throws(() => queryRows(response, 'load'));
});

function queryContext(records, respBody = '{"code":0,"data":[{"v":0}]}') {
  const storage = new Map([['token', JSON.stringify('synthetic-test-session')]]);
  let calls = 0;
  let sent = null;
  const ctx = vm.createContext({
    URL, Date, JSON, Math, Number, AbortSignal, TextDecoder,
    location: { protocol: 'https:', hostname: 'www.imptc.com', href: 'https://www.imptc.com/xh/stc/home' },
    window: { __IMPTC_REC__: { dump: () => ({ records }) } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    navigator: { locks: { request: async (_name, _options, callback) => callback({}) } },
    fetch: async (_url, options) => {
      calls++;
      sent = options.body ? JSON.parse(options.body) : null;
      assert.equal(options.redirect, 'error');
      assert.equal(options.headers.Authorization, 'Bearer synthetic-test-session');
      return new Response(respBody, { status: 200 });
    },
  });
  return { ctx, storage, calls: () => calls, sent: () => sent };
}

test('historical query requires observed endpoint and enforces persisted cooldown', async () => {
  const job = buildQuery({ dataset: 'load', date: '2026-11-28' });
  const unobserved = queryContext([]);
  assert.equal((await vm.runInContext(queryExpression(job), unobserved.ctx)).error, 'endpoint_not_observed');
  assert.equal(unobserved.calls(), 0);
  const live = queryContext([{ url: job.url, t1: 0 }]);
  const first = await vm.runInContext(queryExpression(job), live.ctx);
  assert.equal(first.http, 200);
  assert.equal(first.respBody, '{"code":0,"data":[{"v":0}]}');
  assert.equal(JSON.stringify(first).includes('synthetic-test-session'), false);
  const second = await vm.runInContext(queryExpression(job), live.ctx);
  assert.equal(second.error, 'cooldown');
  assert.ok(second.retryAfterMs > 0);
  assert.equal(live.calls(), 1);
});

test('historical query rejects non-default HTTPS ports after navigation', async () => {
  const job = buildQuery({ dataset: 'load', date: '2026-11-28' });
  const live = queryContext([{ url: job.url, t1: 0 }]);
  live.ctx.location.port = '8443';
  assert.equal((await vm.runInContext(queryExpression(job), live.ctx)).error, 'wrong_origin');
  assert.equal(live.calls(), 0);
});

test('observed recent user query also prevents immediate proactive request', async () => {
  const job = buildQuery({ dataset: 'renewable', date: '2026-11-28' });
  const live = queryContext([{ url: job.url, t1: Date.now() }]);
  const result = await vm.runInContext(queryExpression(job), live.ctx);
  assert.equal(result.error, 'cooldown');
  assert.equal(live.calls(), 0);
});

test('listing snapshot query reuses observed request body and only overrides variety and paging', async () => {
  const job = buildQuery({ dataset: 'listing_all', reqType: '2', currentPage: 1, pageSize: 1000 });
  assert.equal(job.method, 'POST');
  assert.equal(job.date, undefined);
  for (const options of [
    { dataset: 'listing_all', reqType: '3' }, { dataset: 'listing_all', pageSize: 1001 },
    { dataset: 'listing_all', pageSize: 0 }, { dataset: 'listing_all', currentPage: 0 },
    { dataset: 'listing_all', currentPage: 1.5 },
  ]) assert.throws(() => buildQuery(options));

  const template = { seqId: 'SYNTH01', tradeUnitId: 'SYNTHUNIT', startDate: '2030-01-01', endDate: '2030-12-31', sortCode: 1, sortType: 'd', reqType: '1', page: { currentPage: 3, pageSize: 20 } };
  const record = { url: job.url, t1: 0, reqBody: JSON.stringify(template) };
  const noTemplate = queryContext([{ url: job.url, t1: 0, reqBody: null }]);
  assert.equal((await vm.runInContext(queryExpression(job), noTemplate.ctx)).error, 'template_not_observed');
  assert.equal(noTemplate.calls(), 0);

  const live = queryContext([record], '{"code":0,"data":{"page":{"currentPage":1,"pageSize":1000,"totalSize":2,"totalPage":1},"datalist":[{"code":"SYNTH"}]}}');
  const result = await vm.runInContext(queryExpression(job), live.ctx);
  assert.equal(result.http, 200);
  assert.deepEqual(live.sent(), { ...template, reqType: '2', page: { currentPage: 1, pageSize: 1000 } });
  assert.equal(JSON.stringify(result).includes('synthetic-test-session'), false);
  assert.deepEqual(listingSnapshot(result), { reqType: '2', seqId: 'SYNTH01', currentPage: 1, pageSize: 1000, totalSize: 2, totalPage: 1, rows: 1, incomplete: true });
});

test('listing snapshot rows come from datalist and multi-page totals are flagged incomplete', () => {
  const ok = { http: 200, respBody: '{"code":0,"data":{"page":{"currentPage":1,"pageSize":1000,"totalSize":1,"totalPage":1},"datalist":[{"code":"SYNTH"}]}}', request: { reqType: '1' } };
  assert.deepEqual(queryRows(ok, 'listing_all'), [{ code: 'SYNTH' }]);
  assert.equal(listingSnapshot(ok).incomplete, false);
  const paged = { http: 200, respBody: '{"code":0,"data":{"page":{"currentPage":1,"pageSize":1000,"totalSize":1200,"totalPage":2},"datalist":[]}}' };
  assert.equal(listingSnapshot(paged).incomplete, true);
  for (const response of [
    { http: 200, respBody: '{"code":0,"data":[{"code":"SYNTH"}]}' },
    { http: 200, respBody: '{"code":0,"data":{"datalist":[]}}' },
    { http: 200, respBody: '{"code":1,"data":{"page":{},"datalist":[]}}' },
  ]) assert.throws(() => listingSnapshot(response));
});
