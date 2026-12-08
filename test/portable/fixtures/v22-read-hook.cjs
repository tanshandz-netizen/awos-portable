// Test-only fault injection preload (PKG-5 Phase C Round 2). Loaded with NODE_OPTIONS=--require=<this file> by tests that spawn the real CLIs.
// It wraps fs/promises.readFile for ONE target path and acts on the Nth read of that path (env, set by the test):
//   AWOS_TEST_TARGET       absolute path to watch
//   AWOS_TEST_ON_READ      which read (1-based) triggers the action
//   AWOS_TEST_DELAY_UNTIL  ISO time: before returning that read, wait until this instant (real clock)
//   AWOS_TEST_REPLACE      path of a file copied over the target AFTER that read returned its bytes (a swap between two reads)
//   AWOS_TEST_LINK_MATCH + AWOS_TEST_LINK_DELAY_UNTIL   delay a publish (fs.link) whose destination path contains the text, until the instant (a slow write)
//   AWOS_TEST_SYNC_MATCH + AWOS_TEST_SYNC_DELAY_UNTIL    delay an fsync of a file handle opened on a path containing the text, until the instant (a slow sync)
// Not shipped as a tool; it only exists so tests can reproduce a delayed read and a file swapped between two reads.
const fs = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const read = fs.readFile;
let hits = 0;
fs.readFile = async function (path, ...options) {
  const watched = process.env.AWOS_TEST_TARGET !== undefined && String(path) === process.env.AWOS_TEST_TARGET && ++hits === Number(process.env.AWOS_TEST_ON_READ);
  if (watched && process.env.AWOS_TEST_DELAY_UNTIL) while (Date.now() < Date.parse(process.env.AWOS_TEST_DELAY_UNTIL)) await new Promise((r) => setTimeout(r, 20));
  const data = await read.call(this, path, ...options);
  if (watched && process.env.AWOS_TEST_REPLACE) await fs.copyFile(process.env.AWOS_TEST_REPLACE, path);
  return data;
};
syncBuiltinESMExports();
const waitUntil = async (iso) => { while (Date.now() < Date.parse(iso)) await new Promise((r) => setTimeout(r, 20)); };
const link = fs.link;
fs.link = async function (from, to, ...rest) {
  if (process.env.AWOS_TEST_LINK_MATCH && String(to).includes(process.env.AWOS_TEST_LINK_MATCH) && process.env.AWOS_TEST_LINK_DELAY_UNTIL) await waitUntil(process.env.AWOS_TEST_LINK_DELAY_UNTIL);
  return link.call(this, from, to, ...rest);
};
const open = fs.open;
fs.open = async function (path, ...rest) {
  const handle = await open.call(this, path, ...rest);
  if (process.env.AWOS_TEST_SYNC_MATCH && String(path).includes(process.env.AWOS_TEST_SYNC_MATCH) && process.env.AWOS_TEST_SYNC_DELAY_UNTIL) {
    const sync = handle.sync.bind(handle);
    handle.sync = async () => { await waitUntil(process.env.AWOS_TEST_SYNC_DELAY_UNTIL); return sync(); };
  }
  return handle;
};
syncBuiltinESMExports();
