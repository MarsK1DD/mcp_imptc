const prefix = '/out/qctc-pm-xh-out-api-declare//out/sctjfxyyc/crqwxxfb/';
const daily = {
  load: 'getQwtdfhycData', east_export: 'getCrdsjhData', non_market: 'fsccl',
  hydro: 'sdcl', reserve: 'getCrqwbyrlData', storage: 'getSchcnjztsjhData',
};
export const AREAS = {
  '全网': '', '巴彦淖尔': "'巴彦淖尔'", '包头': "'包头'", '阿拉善盟': "'阿拉善盟'",
  '鄂尔多斯+薛家湾': "'鄂尔多斯','薛家湾'", '呼和浩特': "'呼和浩特'", '乌海': "'乌海'",
  '乌兰察布': "'乌兰察布'", '锡林郭勒': "'锡林郭勒'",
};
export const LISTING_FAMILY = '/out/qctc-pm-zcq-out-scgp/tradeScgp/findAllData';
export const LISTING_MAX_PAGE_SIZE = 1000;
export const DATASETS = [...Object.keys(daily), 'renewable', 'clearing_price', 'daily_settlement', 'listing_all'];

export function buildQuery({ dataset, date, energyType = '1', area = '全网', unitId, reqType = '1', currentPage = 1, pageSize = LISTING_MAX_PAGE_SIZE }) {
  if (dataset === 'listing_all') {
    if (!['1', '2'].includes(reqType)) throw new Error('挂牌品种无效；1=火电、2=绿电');
    if (!Number.isInteger(currentPage) || currentPage < 1) throw new Error('页码必须是正整数');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > LISTING_MAX_PAGE_SIZE) throw new Error(`每页条数须在 1..${LISTING_MAX_PAGE_SIZE}`);
    return { dataset, family: LISTING_FAMILY, url: LISTING_FAMILY, method: 'POST', templateFromRecord: true, reqType, page: { currentPage, pageSize } };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || new Date(date).toISOString().slice(0,10) !== date) {
    throw new Error('日期必须是真实 YYYY-MM-DD 日期');
  }
  if (Object.hasOwn(daily, dataset)) {
    const family = prefix + daily[dataset];
    return { dataset, date, family, url: `${family}/${date}`, method: 'POST', body: {} };
  }
  if (dataset === 'renewable') {
    if (!Object.hasOwn(AREAS, area) || !['0', '1', '2'].includes(energyType) || (energyType === '0' && area !== '全网')) throw new Error('新能源类型或地区无效；合计类型仅支持全网');
    const family = prefix + 'getXnyfdnlycData';
    return { dataset, date, family, url: family, method: 'POST', body: { time: date, name: energyType, area: AREAS[area] } };
  }
  if (dataset === 'clearing_price') {
    const family = '/out/qctc-pm-xh-out-api-report/cockpit/clearingPrice';
    return { dataset, date, family, url: `${family}?queryDate=${date}`, method: 'GET' };
  }
  if (dataset === 'daily_settlement') {
    if (typeof unitId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(unitId)) throw new Error('日清算须提供已授权交易单元 ID');
    const family = '/out/qctc-js-fwzx-server/xhjyjs/rqsjs/search/queryTable';
    return { dataset, date, family, url: family, method: 'POST', body: { ksdate: date, jsdate: date, jydyid: unitId } };
  }
  throw new Error('不支持的只读数据集；不接受任意 URL 或请求体');
}

export function queryExpression(job) {
  return `(${async function(job) {
    if (location.protocol !== 'https:' || (location.port && location.port !== '443') || !['www.imptc.com','imptc.com'].includes(location.hostname)) return { error: 'wrong_origin' };
    const recorder = window.__IMPTC_REC__;
    if (!recorder) return { error: 'hook_missing' };
    const records = recorder.dump().records;
    const matches = records.filter(record => {
      try {
        const pathname = new URL(record.url, location.href).pathname;
        return pathname === job.family || pathname.startsWith(job.family + '/');
      } catch { return false; }
    });
    if (!matches.length) return { error: 'endpoint_not_observed', guidance: '先由用户在本标签查询此页面，确认实际接口，再批量导出' };
    if (!navigator.locks) return { error: 'browser_lock_unavailable' };
    return navigator.locks.request('imptc-forensics-read-query', { ifAvailable: true }, async lock => {
      if (!lock) return { error: 'another_query_running' };
      const key = '__IMPTC_FORENSICS_QUERY_TIMES__';
      let state;
      try { state = JSON.parse(localStorage.getItem(key) || '{}'); } catch { return { error: 'cooldown_state_unreadable' }; }
      if (!state || typeof state !== 'object' || Array.isArray(state)) return { error: 'cooldown_state_invalid' };
      const latest = Math.max(Number(state[job.family]) || 0, ...matches.map(r => Number(r.t1 || r.t0) || 0));
      const retryAfterMs = Math.max(0, 31000 - (Date.now() - latest));
      if (retryAfterMs) return { error: 'cooldown', retryAfterMs };
      let body = job.body;
      if (job.templateFromRecord) {
        const donor = [...matches].reverse().find(record => {
          try { const parsed = JSON.parse(record.reqBody); return parsed && typeof parsed === 'object' && !Array.isArray(parsed); } catch { return false; }
        });
        if (!donor) return { error: 'template_not_observed', guidance: '先由用户在本标签打开挂牌列表并查询一次，取得真实请求体模板；不接受手工拼 seqId 或交易单元' };
        body = { ...JSON.parse(donor.reqBody), reqType: job.reqType, page: { currentPage: job.page.currentPage, pageSize: job.page.pageSize } };
      }
      let token = localStorage.getItem('token');
      try { token = JSON.parse(token); } catch {}
      if (typeof token !== 'string' || !token) return { error: 'missing_session' };
      state[job.family] = Date.now();
      try { localStorage.setItem(key, JSON.stringify(state)); } catch { return { error: 'cooldown_state_not_saved' }; }
      const startedAt = new Date().toISOString();
      try {
        const response = await fetch(job.url, {
          method: job.method, redirect: 'error', signal: AbortSignal.timeout(20000),
          headers: { Authorization: 'Bearer ' + token, 'TENANT-ID': '1', Accept: 'application/json, text/plain, */*', 'Content-Type': 'application/json;charset=UTF-8' },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let respBody = '', bytes = 0, truncated = false;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          bytes += chunk.value.byteLength;
          if (bytes > 4 * 1024 * 1024) { truncated = true; await reader.cancel(); break; }
          respBody += decoder.decode(chunk.value, { stream: true });
        }
        respBody += decoder.decode();
        return { request: job, requestBody: body ?? null, startedAt, finishedAt: new Date().toISOString(), http: response.status, respBody, truncated };
      } catch { return { error: 'network_or_timeout', startedAt, guidance: '不重试；先确认页面与登录状态' }; }
    });
  }.toString()})(${JSON.stringify(job)})`;
}

export function queryRows(result, dataset) {
  if (result.error) throw new Error('只读请求未成功');
  if (result.truncated || result.http !== 200) throw new Error('HTTP 失败或响应超出保全上限');
  let body;
  try { body = JSON.parse(result.respBody); } catch { throw new Error('响应不是完整 JSON'); }
  const success = dataset === 'daily_settlement' ? Number(body.status) === 1 : body.code === 0 && body.ok !== false && body.error !== true;
  if (!success) throw new Error('业务或认证失败；停止批量查询');
  const rows = dataset === 'daily_settlement' ? body.data?.table : dataset === 'listing_all' ? body.data?.datalist : body.data;
  if (!Array.isArray(rows)) throw new Error('响应数据结构与已知契约不同；停止并重新取证');
  return rows;
}

export function listingSnapshot(result) {
  const page = JSON.parse(result.respBody).data?.page;
  if (!page || typeof page !== 'object') throw new Error('挂牌响应缺少分页元数据');
  const rows = queryRows(result, 'listing_all');
  return {
    reqType: result.requestBody?.reqType ?? result.request?.reqType,
    seqId: result.requestBody?.seqId,
    currentPage: page.currentPage, pageSize: page.pageSize,
    totalSize: page.totalSize, totalPage: page.totalPage,
    rows: rows.length,
    incomplete: Number(page.totalPage) > 1 || rows.length < Number(page.totalSize),
  };
}
