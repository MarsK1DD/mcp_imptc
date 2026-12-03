import { fileURLToPath } from 'node:url';
import { Forensics } from '../mcp-server/lib/forensics.js';

const [pageId, confirmation] = process.argv.slice(2);
if (!pageId || confirmation !== '--confirm-reload') {
  console.error('用法: node scripts/imptc-reload-with-hook.mjs <CDP-target-ID> --confirm-reload；必须先取得用户许可，禁止用于登录/扫码/人脸验证页面。');
  process.exitCode = 1;
} else {
  const service = new Forensics({
    endpoint: process.env.CDP_ENDPOINT || 'http://127.0.0.1:9222',
    evidenceDir: process.env.EVIDENCE_DIR || fileURLToPath(new URL('../.private', import.meta.url)),
  });
  try {
    const result = await service.dispatch('reload_with_hook', { pageId, confirmReload: true });
    console.log(JSON.stringify({ ...result, note: '独立脚本结束后不持续自动归档或保障后续重载；长期取证请使用 MCP hook_page + watch_start' }));
  } catch (error) {
    console.error(JSON.stringify({ error: error.message }));
    process.exitCode = 1;
  } finally { await service.close(); }
}
