import { readFile } from 'node:fs/promises';
import { Cdp, isImptcUrl, listTargets, validateEndpoint } from './cdp.js';
import { EvidenceStore, digest, snapshotSummary, toCsv } from './evidence.js';
import { buildQuery, listingSnapshot, queryExpression, queryRows } from './queries.js';

const sourceUrl = new URL('../../scripts/imptc-recorder-inject-fn.js', import.meta.url);
const originGuard = `location.protocol === 'https:' && (!location.port || location.port === '443') && ['www.imptc.com','imptc.com'].includes(location.hostname)`;

export class Forensics {
  constructor({ endpoint, evidenceDir }) {
    this.endpoint = validateEndpoint(endpoint);
    this.store = new EvidenceStore(evidenceDir);
    this.connections = new Map();
    this.hooks = new Map();
    this.watches = new Map();
    this.blocked = new Set();
    this.chain = Promise.resolve();
  }

  async pages() {
    return (await this.liveTargets()).map(target => ({
      pageId: target.id,
      url: new URL(target.url).origin + new URL(target.url).pathname,
    }));
  }

  async liveTargets() {
    return listTargets(this.endpoint);
  }

  async releaseClosedSessions(keepPageId) {
    const hooked = [...this.hooks.keys()].filter(id => id !== keepPageId);
    if (!hooked.length) return [];
    const live = new Set((await this.liveTargets()).map(target => target.id));
    const released = [];
    for (const id of hooked) {
      if (live.has(id)) continue;
      const watch = this.watches.get(id);
      if (watch) { clearInterval(watch.timer); watch.running = false; watch.stopReason = 'target_closed'; }
      this.connections.get(id)?.close();
      this.connections.delete(id);
      this.hooks.delete(id);
      released.push(id);
    }
    return released;
  }

  async cdp(pageId) {
    const target = (await this.liveTargets()).find(page => page.id === pageId);
    if (!target || !isImptcUrl(target.url)) throw new Error('未找到指定 IMPTC 标签；重新 list_pages，勿猜 ID；若该标签已关闭，watch_stop 或 hook_page 新标签会自动释放旧会话');
    let connection = this.connections.get(pageId);
    if (!connection?.ready) {
      connection?.close();
      connection = await Cdp.open(this.endpoint, target);
      this.connections.set(pageId, connection);
      this.hooks.delete(pageId);
    }
    return connection;
  }

  async recorder(pageId, method) {
    const cdp = await this.cdp(pageId);
    const result = await cdp.evaluate(`(() => {
      if (!(${originGuard})) return {error:'wrong_origin'};
      if (!window.__IMPTC_REC__) return {error:'hook_missing'};
      return window.__IMPTC_REC__.${method}();
    })()`);
    if (!result || result.error) throw new Error('取证钩子不在当前页面；停止操作并重新确认标签');
    return result;
  }

  async archive(pageId, label = 'capture') {
    const snapshot = await this.recorder(pageId, 'dump');
    const evidence = await this.store.write(label, { capturedAt: new Date().toISOString(), pageId, snapshot });
    const summary = snapshotSummary(snapshot);
    const manifest = await this.store.write(`${label}-manifest`, { ...evidence, ...summary });
    return { evidence, manifest, ...summary };
  }

  async hook(pageId, { captureHeaders = false, fullPaths = [], confirmSensitiveCapture = false }) {
    if (captureHeaders && !confirmSensitiveCapture) throw new Error('记录业务头原值需要用户明确知情授权');
    const releasedClosedTabs = await this.releaseClosedSessions(pageId);
    if ([...this.hooks.keys()].some(id => id !== pageId)) throw new Error('单次会话只挂一个标签；旧标签仍存活时先归档、watch_stop 并重启 MCP，旧标签已关闭时会自动释放');
    const cdp = await this.cdp(pageId);
    if (await cdp.evaluate(`Boolean(window.__TRADEX_REC__)`)) throw new Error('页面已有其他取证记录器，不叠加；使用独立浏览器或先完成原取证');
    const options = { captureHeaders, maxRecords: 600, bodyLimit: 262144, fullPaths };
    const source = await readFile(sourceUrl, 'utf8');
    const expression = `(() => { if (window.top !== window || !(${originGuard})) return null; return (${source.trim()})(${JSON.stringify(options)}); })()`;
    const previous = this.hooks.get(pageId);
    if (previous && JSON.stringify(previous.options) !== JSON.stringify(options)) throw new Error('本次会话配置不可中途变更；先归档，再重启 MCP 并使用新标签');
    const stats = await cdp.evaluate(expression);
    if (!stats || stats.error) throw new Error('记录器安装失败或现有选项不一致');
    if (!previous) {
      await cdp.send('Page.enable');
      const registration = await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: expression });
      this.hooks.set(pageId, { identifier: registration.identifier, options });
    }
    return { hooked: true, stats, releasedClosedTabs, note: '已补挂当前页并注册后续 document-start；首屏已完成请求不会补录，新标签需单独确认' };
  }

  async watchTick(pageId) {
    const watch = this.watches.get(pageId);
    if (!watch || watch.busy || !watch.running) return;
    watch.busy = true;
    try {
      if (Date.now() >= watch.deadline) {
        const final = await this.archive(pageId, 'watch-final');
        const { evidence, manifest, ...summary } = final;
        watch.lastArchive = { ...evidence, manifest: manifest.file };
        watch.lastSummary = summary;
        watch.archives++;
        clearInterval(watch.timer);
        watch.running = false;
        watch.stopReason = 'duration_reached';
        return;
      }
      const snapshot = await this.recorder(pageId, 'dump');
      const hash = digest(JSON.stringify(snapshot));
      if (hash !== watch.hash) {
        const evidence = await this.store.write('watch', { capturedAt: new Date().toISOString(), pageId, snapshot });
        const manifest = await this.store.write('watch-manifest', { ...evidence, ...snapshotSummary(snapshot) });
        watch.hash = hash;
        watch.lastArchive = { ...evidence, manifest: manifest.file };
        watch.archives++;
        watch.lastSummary = snapshotSummary(snapshot);
      }
    } catch {
      clearInterval(watch.timer);
      watch.running = false;
      const stillLive = await this.liveTargets().then(targets => targets.some(target => target.id === pageId)).catch(() => true);
      watch.stopReason = stillLive ? 'capture_failed_check_page_and_disk' : 'target_closed';
    } finally { watch.busy = false; }
  }

  watchStatus(pageId) {
    const watch = this.watches.get(pageId);
    if (!watch) return { running: false };
    const { timer, hash, busy, ...publicStatus } = watch;
    return publicStatus;
  }

  async dispatch(name, args = {}) {
    const run = this.chain.then(() => this.call(name, args));
    this.chain = run.catch(() => {});
    return run;
  }

  async call(name, args) {
    const { pageId } = args;
    switch (name) {
      case 'connect': {
        await this.store.ensure();
        if (args.confirmSessionRecovered) this.blocked.clear();
        return { endpoint: this.endpoint, evidenceDir: this.store.root, pages: await this.pages(), note: '只连接现有浏览器，不启动、登录或关闭浏览器' };
      }
      case 'list_pages': return { pages: await this.pages() };
      case 'hook_page': return this.hook(pageId, args);
      case 'stats': return { stats: await this.recorder(pageId, 'stats'), watch: this.watchStatus(pageId), queryBlocked: this.blocked.has(pageId) };
      case 'dump': return this.archive(pageId, 'dump');
      case 'archive': return this.archive(pageId, args.label || 'capture');
      case 'reload_with_hook': {
        if (!args.confirmReload) throw new Error('重载需要用户确认；禁止重载登录/扫码/人脸验证页面');
        await this.hook(pageId, args);
        const stats = await this.recorder(pageId, 'stats');
        if (stats.pending) throw new Error('仍有请求未完成，禁止重载');
        const before = await this.archive(pageId, 'before-reload');
        const cdp = await this.cdp(pageId);
        const safe = await cdp.evaluate(`(${originGuard}) && /^\\/(xh|zcq|js)\\/stc\\//.test(location.pathname) && !/login|auth|face|qr|captcha|verify/i.test(location.pathname)`);
        if (!safe) throw new Error('只允许重载已确认的业务页面，不重载验证/登录页');
        const loaded = cdp.waitForEvent('Page.loadEventFired');
        await cdp.send('Page.reload', {});
        const loadObserved = await loaded;
        const after = loadObserved ? await this.recorder(pageId, 'stats') : null;
        return { reloadRequested: true, loadObserved, before, after, note: 'load 事件不代表所有异步响应完成；继续 stats 检查 pending 和截断，不自动再次刷新' };
      }
      case 'clear': {
        if (!args.confirmClear) throw new Error('清空必须用户确认');
        const snapshot = await this.recorder(pageId, 'dump');
        if (snapshot.pending) throw new Error('尚有未完成请求，先等待并归档，不清空');
        const backup = await this.store.write('before-clear', { capturedAt: new Date().toISOString(), pageId, snapshot });
        const cdp = await this.cdp(pageId);
        const result = await cdp.evaluate(`(() => {
          if (!(${originGuard}) || !window.__IMPTC_REC__) return {cleared:false};
          const now = window.__IMPTC_REC__.dump();
          if (now.revision !== ${JSON.stringify(snapshot.revision)} || now.pending) return {cleared:false,reason:'new_activity_retry_after_archiving'};
          return window.__IMPTC_REC__.clear();
        })()`);
        return { backup, result };
      }
      case 'watch_start': {
        if (!this.hooks.has(pageId)) throw new Error('先 hook_page，确认当前记录器归属');
        if (this.watches.get(pageId)?.running) return this.watchStatus(pageId);
        const watch = { running: true, archives: 0, deadline: Date.now() + (args.durationSeconds || 1800) * 1000 };
        this.watches.set(pageId, watch);
        await this.watchTick(pageId);
        if (watch.running) watch.timer = setInterval(() => {
          this.chain = this.chain.then(() => this.watchTick(pageId)).catch(() => {});
        }, 5000);
        return this.watchStatus(pageId);
      }
      case 'watch_stop': {
        const watch = this.watches.get(pageId);
        if (watch) { clearInterval(watch.timer); watch.running = false; watch.stopReason = 'user_stopped'; }
        const live = (await this.liveTargets()).some(target => target.id === pageId);
        if (!live) {
          await this.releaseClosedSessions();
          return { watch: this.watchStatus(pageId), final: null, note: '标签已关闭，缓冲不可达；旧会话已释放，此前归档保留，可直接 hook 新标签' };
        }
        return { watch: this.watchStatus(pageId), final: await this.archive(pageId, 'watch-stop') };
      }
      case 'query_history': {
        if (!args.confirmReadOnlyExport) throw new Error('先询问用户是否批量导出，确认日期、地区、类型、单元和格式后才可主动查询');
        if (this.blocked.has(pageId)) throw new Error('此前认证/业务请求失败，本会话查询已暂停；用户恢复会话后 connect(confirmSessionRecovered=true)');
        const job = buildQuery(args);
        this.blocked.add(pageId);
        const cdp = await this.cdp(pageId);
        const result = await cdp.evaluate(queryExpression(job), 30000);
        if (!result || result.error) {
          if (result && ['cooldown', 'another_query_running', 'endpoint_not_observed', 'template_not_observed'].includes(result.error)) this.blocked.delete(pageId);
          return result || { error: 'query_result_unknown' };
        }
        const evidence = await this.store.write('query', result);
        if (result.http === 403) {
          return { error: 'waf_or_gateway_blocked', http: result.http, evidence, guidance: '请求被防护节点拦截，未到业务层；原始响应已留存。不重试，先核对页面与登录状态，或改由用户在页面操作后被动取证' };
        }
        let rows, snapshot;
        try {
          rows = queryRows(result, job.dataset);
          if (job.dataset === 'listing_all') snapshot = listingSnapshot(result);
        }
        catch {
          this.blocked.add(pageId);
          return { error: 'query_validation_failed', evidence, guidance: '原始响应已留存；停止后续导出，检查登录或契约，不自动重试' };
        }
        let csv;
        if (args.format === 'json_csv' && rows.every(row => row && typeof row === 'object' && !Array.isArray(row))) csv = await this.store.write('query-data', toCsv(rows), 'csv');
        const summary = { dataset: job.dataset, ...(snapshot || { date: job.date, rows: rows.length }), evidence, csv, empty: rows.length === 0, csvSkipped: args.format === 'json_csv' && !csv };
        const manifest = await this.store.write('query-manifest', summary);
        this.blocked.delete(pageId);
        if (summary.incomplete) {
          return { ...summary, manifest, note: '快照不完整：总数超过本次单页上限。不自动翻页；须由用户确认后按 currentPage 逐页再查，同接口至少31秒间隔' };
        }
        return { ...summary, manifest, note: 'JSON 为原值依据；CSV 空单元格不区分 null 与空字符串。单日一次请求，继续导出须保持同接口至少31秒间隔' };
      }
      default: throw new Error('未知工具');
    }
  }

  async close() {
    for (const watch of this.watches.values()) { clearInterval(watch.timer); watch.running = false; }
    for (const [pageId, hook] of this.hooks) {
      const connection = this.connections.get(pageId);
      if (connection?.ready) {
        try { await connection.send('Page.removeScriptToEvaluateOnNewDocument', { identifier: hook.identifier }); } catch {}
      }
    }
    for (const connection of this.connections.values()) connection.close();
  }
}
