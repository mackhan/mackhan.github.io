const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const [file, key] = process.argv.slice(2);
assert.ok(file && key, '传入 Rust 生成的测试信封路径和测试密钥');
const noop = () => {};
const window = { addEventListener: noop };
const document = { getElementById: () => ({ addEventListener: noop }), addEventListener: noop };
const localStorage = { getItem: () => null };
const ctx = { window, document, localStorage, location: { hash: '' }, navigator: {},
  crypto: webcrypto, TextEncoder, TextDecoder, atob };
vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8'), ctx);

async function verify() {
  const body = fs.readFileSync(file, 'utf8');
  const live = await window.__pa.decryptOne(key, body);
  assert.match(live.ts, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.ok(Array.isArray(live.projects) && live.projects.length > 0);
  for (const project of live.projects) {
    assert.ok(typeof project.project === 'string' && project.project.length > 0);
    assert.equal(typeof project.state, 'string');
    assert.ok(!('prompt' in project) && !('text' in project));
  }
  const changed = JSON.parse(body);
  const ciphertext = Buffer.from(changed.ct, 'base64');
  ciphertext[0] ^= 1;
  changed.ct = ciphertext.toString('base64');
  await assert.rejects(window.__pa.decryptOne(key, JSON.stringify(changed)), /解密失败/);
  console.log('cross-end-live: 生产网页解开 Rust 信封，认证失败时不显示载荷');
}
verify().catch((err) => { console.error(err); process.exitCode = 1; });
