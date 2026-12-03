import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const candidates = [process.env.CHROME_PATH,
  process.platform === 'darwin' ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' : null,
  process.platform === 'linux' ? '/usr/bin/google-chrome' : null,
  process.platform === 'linux' ? '/usr/bin/chromium' : null,
  process.platform === 'win32' ? path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google/Chrome/Application/chrome.exe') : null,
].filter(Boolean);
let chrome;
for (const candidate of candidates) { try { await access(candidate); chrome = candidate; break; } catch {} }

test('isolated Chrome + stdio MCP: hook, archive, export, cooldown, reload and clear', { skip: !chrome && 'Chrome 未找到；设置 CHROME_PATH 后运行浏览器验收', timeout: 90000 }, async () => {
  await mkdir(path.join(root, 'output'), { recursive: true, mode: 0o700 });
  const work = await mkdtemp(path.join(root, 'output/browser-'));
  const child = spawn(chrome, [
    '--headless=new', '--remote-debugging-address=127.0.0.1', '--remote-debugging-port=0',
    `--user-data-dir=${path.join(work, 'profile')}`, '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--disable-default-apps', 'about:blank',
  ], { stdio: ['ignore','ignore','pipe'] });
  let browser, client, transport;
  try {
    const endpoint = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('合成测试浏览器启动超时')), 20000);
      let stderr = '';
      child.stderr.on('data', bytes => {
        stderr += bytes.toString();
        const match = stderr.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
        if (match) { clearTimeout(timer); resolve(`http://127.0.0.1:${match[1]}`); }
      });
      child.once('error', () => { clearTimeout(timer); reject(new Error('Chrome 启动失败')); });
      child.once('exit', () => { clearTimeout(timer); reject(new Error('Chrome 提前退出')); });
    });
    browser = await chromium.connectOverCDP(endpoint);
    const context = browser.contexts()[0];
    const routed = [];
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      routed.push(url.pathname);
      if (url.pathname === '/xh/stc/fixture') {
        await route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Synthetic IMPTC fixture</title><p>Local mock only</p>' });
      } else if (url.pathname.startsWith('/out/')) {
        await route.fulfill({ contentType: 'application/json', body: JSON.stringify({ code: 0, ok: true, data: [{ TIME: '00:15', YCVALUEPLUS1: 0, SCVALUE: -19, note: '=1+1' }] }) });
      } else await route.abort();
    });
    const page = await context.newPage();
    await page.goto('https://www.imptc.com/xh/stc/fixture');
    transport = new StdioClientTransport({ command: process.execPath, args: [path.join(root, 'mcp-server/src/index.js')], env: { ...process.env, CDP_ENDPOINT: endpoint, EVIDENCE_DIR: path.join(work, '.private') }, stderr: 'pipe' });
    client = new Client({ name: 'synthetic-test', version: '1.0.0' });
    await client.connect(transport);
    const packageInfo = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
    assert.equal(client.getServerVersion().version, packageInfo.version);
    const tools = await client.listTools();
    assert.equal(tools.tools.length, 11);
    const call = async (name, args = {}) => {
      const response = await client.callTool({ name, arguments: args });
      const result = JSON.parse(response.content[0].text);
      return { result, isError: response.isError };
    };
    const connected = (await call('connect')).result;
    assert.equal(connected.pages.length, 1);
    const pageId = connected.pages[0].pageId;
    assert.match(pageId, /^[a-zA-Z0-9_-]+$/);
    const hook = await call('hook_page', { pageId });
    assert.equal(hook.isError, undefined, JSON.stringify(hook));
    assert.equal(hook.result.hooked, true);
    await page.evaluate(async () => {
      localStorage.setItem('token', JSON.stringify('synthetic-test-session'));
      await fetch('/out/qctc-pm-xh-out-api-declare//out/sctjfxyyc/crqwxxfb/getQwtdfhycData/2026-11-28', { method: 'POST', body: '{}' });
    });
    await page.waitForFunction(() => window.__IMPTC_REC__.dump().records.some(r => r.respBody));
    const archive = await call('archive', { pageId, label: 'fixture' });
    assert.equal(archive.isError, undefined, JSON.stringify(archive));
    assert.ok(archive.result.count >= 1);
    assert.equal(JSON.stringify(archive.result).includes('synthetic-test-session'), false);
    const saved = JSON.parse(await readFile(archive.result.evidence.file, 'utf8'));
    assert.equal(saved.snapshot.records[0].status, 200);
    const cooldown = await call('query_history', { pageId, confirmReadOnlyExport: true, dataset: 'load', date: '2026-11-28', format: 'json_csv' });
    assert.equal(cooldown.result.error, 'cooldown');
    // 只在合成页面推进时钟，不等待真实平台限速，也不访问真实平台。
    await page.evaluate(() => { const original = Date.now; Date.now = () => original() + 32000; });
    const query = await call('query_history', { pageId, confirmReadOnlyExport: true, dataset: 'load', date: '2026-11-28', format: 'json_csv' });
    assert.equal(query.isError, undefined, JSON.stringify(query));
    assert.equal(query.result.rows, 1);
    assert.ok(query.result.csv.file.endsWith('.private.csv'));
    assert.ok((await readFile(query.result.csv.file, 'utf8')).includes("'=1+1"));
    const watch = await call('watch_start', { pageId, durationSeconds: 10 });
    assert.equal(watch.result.running, true);
    assert.equal(watch.result.archives, 1);
    const reload = await call('reload_with_hook', { pageId, confirmReload: true });
    assert.equal(reload.isError, undefined, JSON.stringify(reload));
    await page.waitForFunction(() => Boolean(window.__IMPTC_REC__));
    const after = await call('stats', { pageId });
    assert.equal(after.isError, undefined, JSON.stringify(after));
    await call('watch_stop', { pageId });
    const clear = await call('clear', { pageId, confirmClear: true });
    assert.equal(clear.isError, undefined, JSON.stringify(clear));
    assert.equal((await call('stats', { pageId })).result.stats.count, 0);
    assert.equal(await page.evaluate(() => localStorage.getItem('token')), '"synthetic-test-session"');
    assert.ok(routed.every(p => p === '/xh/stc/fixture' || p.startsWith('/out/') || p === '/favicon.ico'));
  } finally {
    if (client) await client.close();
    else if (transport) await transport.close();
    if (browser) await browser.close();
    child.kill('SIGTERM');
    await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
});
