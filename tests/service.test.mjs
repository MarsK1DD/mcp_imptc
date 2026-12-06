import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { Forensics } from '../mcp-server/lib/forensics.js';

const output = fileURLToPath(new URL('../output/', import.meta.url));
await mkdir(output, { recursive: true, mode: 0o700 });
async function fixture(run) {
  const root = await mkdtemp(path.join(output, 'service-'));
  const service = new Forensics({ endpoint: 'http://127.0.0.1:9222', evidenceDir: path.join(root, '.private') });
  try { await run(service, root); } finally { await service.close(); await rm(root, { recursive: true, force: true }); }
}

test('archive and dump never put response body in tool output', async () => {
  await fixture(async service => {
    service.recorder = async () => ({ records: [{ url: '/out/query?token=synthetic', respBody: 'private-body' }], revision: 1, seq: 1, pending: 0 });
    const result = await service.dispatch('dump', { pageId: 'fixture' });
    assert.equal(result.count, 1);
    assert.ok(result.evidence.file.endsWith('.private.json'));
    assert.equal(JSON.stringify(result).includes('private-body'), false);
    assert.equal(JSON.stringify(result).includes('synthetic'), false);
    assert.deepEqual(result.endpoints, ['/out/query']);
  });
});

test('clear requires confirmation and refuses outstanding requests', async () => {
  await fixture(async service => {
    await assert.rejects(service.dispatch('clear', { pageId: 'fixture', confirmClear: false }), /确认/);
    service.recorder = async () => ({ records: [], revision: 2, pending: 1 });
    await assert.rejects(service.dispatch('clear', { pageId: 'fixture', confirmClear: true }), /未完成/);
  });
});

test('clear archives first and refuses newly arrived data', async () => {
  await fixture(async service => {
    let cleared = false;
    service.recorder = async () => ({ records: [], revision: 2, pending: 0 });
    service.cdp = async () => ({ evaluate: expression => vm.runInNewContext(expression, {
      location: { protocol: 'https:', hostname: 'www.imptc.com' },
      window: { __IMPTC_REC__: { dump: () => ({ revision: 3, pending: 0 }), clear: () => { cleared = true; } } },
    }) });
    const result = await service.dispatch('clear', { pageId: 'fixture', confirmClear: true });
    assert.equal(cleared, false);
    assert.equal(result.result.cleared, false);
    assert.ok(result.backup.file);
  });
});

test('watch archives body completion even when sequence is unchanged', async () => {
  await fixture(async service => {
    let snapshot = { records: [{ seq: 1, url: '/out/query' }], seq: 1, revision: 1, pending: 1 };
    service.recorder = async () => snapshot;
    const watch = { running: true, archives: 0, deadline: Date.now() + 60000 };
    service.watches.set('fixture', watch);
    await service.watchTick('fixture');
    await service.watchTick('fixture');
    assert.equal(watch.archives, 1);
    snapshot = { ...snapshot, records: [{ seq: 1, url: '/out/query', respBody: '{"data":[]}' }], revision: 2, pending: 0 };
    await service.watchTick('fixture');
    assert.equal(watch.archives, 2);
    assert.equal(watch.lastSummary.pending, 0);
  });
});

test('watch stops visibly on recorder loss and does not clear buffers', async () => {
  await fixture(async service => {
    service.recorder = async () => { throw new Error('lost'); };
    service.liveTargets = async () => [{ id: 'fixture', url: 'https://www.imptc.com/xh/stc/a/index' }];
    service.watches.set('fixture', { running: true, archives: 0, deadline: Date.now() + 60000 });
    await service.watchTick('fixture');
    assert.equal(service.watchStatus('fixture').running, false);
    assert.equal(service.watchStatus('fixture').stopReason, 'capture_failed_check_page_and_disk');
  });
});

test('watch expiry exposes the final evidence and completeness summary', async () => {
  await fixture(async service => {
    service.recorder = async () => ({ records: [], revision: 5, pending: 2, dropped: 3, framesDropped: 4, restoreError: 'snapshot unavailable' });
    service.watches.set('fixture', { running: true, archives: 1, deadline: Date.now() - 1 });
    await service.watchTick('fixture');
    const status = service.watchStatus('fixture');
    assert.equal(status.running, false);
    assert.equal(status.stopReason, 'duration_reached');
    assert.equal(status.archives, 2);
    assert.equal(status.lastSummary.pending, 2);
    assert.equal(status.lastSummary.dropped, 3);
    assert.equal(status.lastSummary.framesDropped, 4);
    assert.equal(status.lastSummary.restoreError, 'snapshot unavailable');
    assert.ok(status.lastArchive.file.includes('watch-final'));
  });
});

for (const failure of ['cdp', 'disk']) {
  test(`query pauses on ${failure} failure before results are validated`, async () => {
    await fixture(async service => {
      let calls = 0;
      service.cdp = async () => ({ evaluate: async () => {
        calls++;
        if (failure === 'cdp') throw new Error('connection lost');
        return { http: 401, respBody: '{"code":1,"data":[]}' };
      } });
      if (failure === 'disk') service.store.write = async () => { throw new Error('disk unavailable'); };
      const args = { pageId: 'fixture', dataset: 'load', date: '2026-11-28', confirmReadOnlyExport: true };
      await assert.rejects(service.dispatch('query_history', args));
      await assert.rejects(service.dispatch('query_history', args), /暂停/);
      assert.equal(calls, 1);
    });
  });
}

test('failed business query is archived then blocks subsequent proactive requests', async () => {
  await fixture(async service => {
    let calls = 0;
    service.cdp = async () => ({ evaluate: async () => { calls++; return { http: 200, respBody: '{"code":1,"data":[]}' }; } });
    const args = { pageId: 'fixture', dataset: 'load', date: '2026-11-28', confirmReadOnlyExport: true };
    const result = await service.dispatch('query_history', args);
    assert.equal(result.error, 'query_validation_failed');
    assert.ok(result.evidence.file);
    await assert.rejects(service.dispatch('query_history', args), /暂停/);
    assert.equal(calls, 1);
    assert.equal((await readdir(service.store.root)).length, 1);
  });
});

test('hooking a new tab releases a closed old tab without MCP restart', async () => {
  await fixture(async service => {
    service.hooks.set('old', { identifier: 'reg-old', options: {} });
    service.watches.set('old', { running: true, archives: 0, deadline: Date.now() + 60000, timer: setInterval(() => {}, 1000) });
    service.liveTargets = async () => [{ id: 'new', url: 'https://www.imptc.com/xh/stc/a/index' }];
    service.cdp = async () => ({
      evaluate: async expression => expression.includes('__TRADEX_REC__') ? false : { seq: 0, revision: 0, count: 0, pending: 0 },
      send: async () => ({ identifier: 'reg-new' }),
    });
    const result = await service.dispatch('hook_page', { pageId: 'new' });
    assert.equal(result.hooked, true);
    assert.deepEqual(result.releasedClosedTabs, ['old']);
    assert.equal(service.hooks.has('old'), false);
    assert.equal(service.hooks.has('new'), true);
    assert.equal(service.watches.get('old').running, false);
    assert.equal(service.watches.get('old').stopReason, 'target_closed');
  });
});

test('hook still refuses a second live tab', async () => {
  await fixture(async service => {
    service.hooks.set('old', { identifier: 'reg-old', options: {} });
    service.liveTargets = async () => [{ id: 'old', url: 'https://www.imptc.com/xh/stc/a/index' }, { id: 'new', url: 'https://www.imptc.com/xh/stc/b/index' }];
    await assert.rejects(service.dispatch('hook_page', { pageId: 'new' }), /单次会话只挂一个标签/);
    assert.equal(service.hooks.has('old'), true);
  });
});

test('watch_stop on a closed tab releases the session and keeps prior archives', async () => {
  await fixture(async service => {
    service.hooks.set('gone', { identifier: 'reg-gone', options: {} });
    service.watches.set('gone', { running: true, archives: 1, deadline: Date.now() + 60000, timer: setInterval(() => {}, 1000) });
    service.liveTargets = async () => [];
    const result = await service.dispatch('watch_stop', { pageId: 'gone' });
    assert.equal(result.final, null);
    assert.match(result.note, /标签已关闭/);
    assert.equal(service.hooks.has('gone'), false);
    assert.equal(service.watches.get('gone').stopReason, 'target_closed');
  });
});

test('watch tick distinguishes closed tab from capture failure', async () => {
  await fixture(async service => {
    service.recorder = async () => { throw new Error('gone'); };
    service.liveTargets = async () => [];
    const watch = { running: true, archives: 0, deadline: Date.now() + 60000 };
    service.watches.set('fixture', watch);
    await service.watchTick('fixture');
    assert.equal(watch.running, false);
    assert.equal(watch.stopReason, 'target_closed');
  });
});
