import { constants } from 'node:fs';
import { mkdir, lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const digest = value => createHash('sha256').update(value).digest('hex');

export class EvidenceStore {
  constructor(root) {
    if (!path.isAbsolute(root)) throw new Error('EVIDENCE_DIR 必须是绝对路径');
    this.root = path.resolve(root);
  }

  async ensure() {
    let current = path.parse(this.root).root;
    const parts = this.root.slice(current.length).split(path.sep).filter(Boolean);
    for (const part of parts) {
      current = path.join(current, part);
      try { await mkdir(current, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory()) throw new Error('证据目录不得经过符号链接或普通文件');
    }
    const info = await lstat(this.root);
    if (process.platform !== 'win32' && (info.mode & 0o077)) throw new Error('证据根目录须为 0700，请选择新的专用目录或人工修正权限');
    if (await realpath(this.root) !== this.root) throw new Error('证据目录路径不一致');
  }

  async write(label, payload, extension = 'json') {
    if (!/^[a-zA-Z0-9_-]{1,60}$/.test(label) || !['json', 'csv'].includes(extension)) throw new Error('无效证据文件名');
    await this.ensure();
    const name = `${new Date().toISOString().replace(/[:.]/g, '-')}-${label}-${randomUUID()}.private.${extension}`;
    const file = path.join(this.root, name);
    const text = extension === 'json' ? JSON.stringify(payload, null, 2) + '\n' : payload;
    const handle = await open(file, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try { await handle.writeFile(text, 'utf8'); await handle.sync(); } finally { await handle.close(); }
    return { file, bytes: Buffer.byteLength(text), sha256: digest(text) };
  }
}

export function toCsv(rows) {
  if (!Array.isArray(rows) || rows.some(row => row === null || typeof row !== 'object' || Array.isArray(row))) {
    throw new Error('CSV 导出仅支持对象数组');
  }
  const columns = [...new Set(rows.flatMap(row => Object.keys(row)))];
  const cell = value => {
    let text = value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value);
    // CSV 单元格不能把业务字符串变成电子表格公式。
    if (typeof value === 'string' && /^[\s]*[=+\-@\t\r\n]/.test(text)) text = "'" + text;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + [columns.map(cell).join(','), ...rows.map(row => columns.map(column => cell(row[column])).join(','))].join('\r\n') + '\r\n';
}

export function snapshotSummary(snapshot) {
  const records = snapshot?.records || [];
  return {
    count: records.length,
    seq: snapshot?.seq,
    revision: snapshot?.revision,
    dropped: snapshot?.dropped,
    writesDropped: snapshot?.writesDropped,
    truncatedCount: snapshot?.truncatedCount,
    framesDropped: snapshot?.framesDropped,
    pending: snapshot?.pending,
    persistenceError: snapshot?.persistenceError,
    restoreError: snapshot?.restoreError,
    endpoints: [...new Set(records.map(record => {
      try { return new URL(record.url, 'https://www.imptc.com').pathname; } catch { return '[invalid-url]'; }
    }))].slice(0,80),
  };
}
