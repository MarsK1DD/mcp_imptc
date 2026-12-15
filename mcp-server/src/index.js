import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { fileURLToPath } from 'node:url';
import { readFile } from 'node:fs/promises';
import { Forensics } from '../lib/forensics.js';
import { AREAS, DATASETS, LISTING_MAX_PAGE_SIZE } from '../lib/queries.js';

const service = new Forensics({
  endpoint: process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222',
  evidenceDir: process.env.EVIDENCE_DIR || fileURLToPath(new URL('../../.private', import.meta.url)),
});
const { version } = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8'));
const server = new McpServer({ name: 'imptc-forensics', version });
const page = { pageId: z.string().regex(/^[a-zA-Z0-9_-]{1,100}$/).describe('list_pages 返回的 CDP target ID，不是 chrome-dev CLI 的数字序号') };
const hook = {
  ...page,
  captureHeaders: z.boolean().default(false).describe('保留业务头原值，需要用户知情授权；默认不保存头'),
  confirmSensitiveCapture: z.boolean().default(false),
  fullPaths: z.array(z.string().regex(/^\/out\/[a-zA-Z0-9_./-]+$/).max(300)).max(20).default([]).describe('精确请求路径，匹配时正文上限从256Ki字符提高为1Mi字符；仍须检查截断'),
};
const tools = [
  ['connect', '连接现有本机 chrome-dev，检查证据目录；不启动浏览器、不登录', { confirmSessionRecovered: z.boolean().default(false).describe('仅用户确认已恢复登录/业务状态后，解除主动查询暂停') }],
  ['list_pages', '列出允许取证的 IMPTC 标签；URL 不含查询参数，不返回页面标题', {}],
  ['hook_page', '补挂被动 fetch/XHR/WebSocket 钩子并注册 document-start；不刷新、不主动业务请求', hook],
  ['reload_with_hook', '归档后带钩重载业务页；先取得用户允许，禁止扫码/登录/人脸验证中使用', { ...hook, confirmReload: z.boolean() }],
  ['stats', '检查钩子、掉数、截断、未完成响应和自动归档状态', page],
  ['dump', '不清桶；全量缓冲落本地私密 JSON，仅返回摘要与路径，不向模型回显正文', page],
  ['archive', '归档原始缓冲与 SHA-256 清单；不清空记录器', { ...page, label: z.string().regex(/^[a-zA-Z0-9_-]{1,40}$/).default('capture') }],
  ['clear', '用户确认后先保存备份；无在途请求且记录未变化才清桶，不清登录态', { ...page, confirmClear: z.boolean() }],
  ['watch_start', '每5秒检查本地缓冲变化并自动落盘，无主动平台查询；MCP需持续运行', { ...page, durationSeconds: z.number().int().min(10).max(3600).default(1800) }],
  ['watch_stop', '停止自动归档并保存最终缓冲，不关闭浏览器，不清桶', page],
  ['query_history', '用户确认导出范围后调用已观察到的只读模板：每次单日，串行，至少31秒间隔；无任意URL或交易写入能力。listing_all 复用本标签已记录的挂牌请求体，只改品种与分页', {
    ...page,
    confirmReadOnlyExport: z.boolean(),
    dataset: z.enum(DATASETS), date: z.string().optional().describe('披露类数据集必填；listing_all 不需要'),
    energyType: z.enum(['0', '1', '2']).default('1'), area: z.enum(Object.keys(AREAS)).default('全网'),
    unitId: z.string().optional(), format: z.enum(['json', 'json_csv']).default('json'),
    reqType: z.enum(['1', '2']).default('1').describe('listing_all 品种：1=火电、2=绿电；两者共享同一接口31秒冷却'),
    currentPage: z.number().int().min(1).default(1).describe('listing_all 页码；总数超单页上限时须用户逐页确认'),
    pageSize: z.number().int().min(1).max(LISTING_MAX_PAGE_SIZE).default(LISTING_MAX_PAGE_SIZE).describe('listing_all 每页条数，上限1000'),
  }],
];
for (const [name, description, inputSchema] of tools) {
  server.registerTool(name, {
    description, inputSchema,
    annotations: { readOnlyHint: ['list_pages', 'stats'].includes(name), destructiveHint: ['clear', 'reload_with_hook'].includes(name), openWorldHint: true, idempotentHint: false },
  }, async args => {
    try {
      const result = await service.dispatch(name, args);
      return { content: [{ type: 'text', text: JSON.stringify(result) }], ...(result?.error ? { isError: true } : {}) };
    } catch (error) {
      return { isError: true, content: [{ type: 'text', text: JSON.stringify({ error: error.message }) }] };
    }
  });
}
const transport = new StdioServerTransport();
await server.connect(transport);
let stopping = false;
async function shutdown() {
  if (stopping) return;
  stopping = true;
  await service.close();
  await server.close();
}
process.once('SIGTERM', () => { shutdown().finally(() => process.exit(0)); });
process.once('SIGINT', () => { shutdown().finally(() => process.exit(0)); });
transport.onclose = () => { shutdown().finally(() => process.exit(0)); };
