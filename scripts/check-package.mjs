import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = [];
async function collect(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (['node_modules', '.git', 'output', '.private', '.runtime', 'chrome-profile'].includes(entry.name)) continue;
    assert.ok(!entry.isSymbolicLink(), '分享包不能含符号链接');
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) await collect(file);
    else files.push(file);
  }
}
await collect(root);
for (const file of files) {
  const relative = path.relative(root, file).split(path.sep).join('/');
  assert.ok(!/\.private\.|(^|\/)\.env($|\.)|\.(png|zip|har|csv)$/i.test(relative), `分享包含私密或原始产物: ${relative}`);
  const text = await readFile(file, 'utf8');
  if (relative !== 'scripts/check-package.mjs') {
    assert.ok(!text.includes('/Users/kidd/'), `包含开发者绝对路径: ${relative}`);
    assert.ok(!/-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/.test(text), `包含私钥: ${relative}`);
    assert.ok(!/Bearer\s+[a-zA-Z0-9._-]{32,}/.test(text), `疑似真实认证串: ${relative}`);
  }
  assert.ok(!text.includes('TODO' + ':'), `未完成占位: ${relative}`);
}
const skill = await readFile(path.join(root, 'skill/imptc-forensics/SKILL.md'), 'utf8');
const front = skill.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n/);
assert.ok(front, 'Skill frontmatter 缺失');
assert.match(front[1], /^name: imptc-forensics$/m);
const description = front[1].match(/^description: (.+)$/m)?.[1];
assert.ok(description && description.length <= 1024);
assert.ok(skill.split('\n').length < 500);
const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
assert.match(version, /^\d+\.\d+\.\d+$/);
const skillVersion = front[1].match(/^metadata:\r?\n  version: "(\d+\.\d+\.\d+)"$/m)?.[1];
assert.equal(skillVersion, version, 'Skill 与 MCP 版本必须一致');
const lock = JSON.parse(await readFile(path.join(root, 'package-lock.json'), 'utf8'));
assert.equal(lock.version, version, '锁文件版本必须与 MCP 一致');
assert.equal(lock.packages[''].version, version, '锁文件根包版本必须与 MCP 一致');
assert.ok(skill.includes(`统一版本为 **${version}**`), 'Skill 正文版本必须一致');
const readme = await readFile(path.join(root, 'README.md'), 'utf8');
assert.ok(readme.includes(`统一版本：**${version}**`), 'README 版本必须一致');
console.log(JSON.stringify({ checkedFiles: files.length, version, skill: 'valid', packageScan: 'passed', note: '静态检查仅为补充；提交前仍须人工检查 staged diff，不保证识别所有秘密' }));
