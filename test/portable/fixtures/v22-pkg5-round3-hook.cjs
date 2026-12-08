// Test-only fault injection preload (PKG-5 Phase C Round 3, Lead-owned). NODE_OPTIONS=--require=<this file>.
//   AWOS_R3_LINK_SUFFIX + AWOS_R3_LINK_UNTIL    delay a publish (fs.link) whose destination ends with the suffix until the ISO instant (real clock)
//   AWOS_R3_FAIL_SUFFIX                         make a publish (fs.link) whose destination ends with the suffix fail with EIO
//   AWOS_R4_DIRSYNC_FAIL_AFTER_SUFFIX          (Round 4) after a publish whose destination ends with the suffix SUCCEEDED, the next directory open (the directory sync) fails with EIO
// Reproduces the Reviewer's "stale preflight + failed conservative write" input. Not shipped.
const fsp = require('node:fs/promises');
const { syncBuiltinESMExports } = require('node:module');
const link = fsp.link, open = fsp.open;
let armed = false;
const wait = async (iso) => { while (Date.now() < Date.parse(iso)) await new Promise((r) => setTimeout(r, 10)); };
fsp.link = async function (from, to, ...rest) {
  const dest = String(to);
  if (process.env.AWOS_R3_FAIL_SUFFIX && dest.endsWith(process.env.AWOS_R3_FAIL_SUFFIX)) throw Object.assign(new Error('injected publish failure'), { code: 'EIO' });
  if (process.env.AWOS_R3_LINK_SUFFIX && dest.endsWith(process.env.AWOS_R3_LINK_SUFFIX) && process.env.AWOS_R3_LINK_UNTIL) await wait(process.env.AWOS_R3_LINK_UNTIL);
  const result = await link.call(this, from, to, ...rest);
  if (process.env.AWOS_R4_DIRSYNC_FAIL_AFTER_SUFFIX && dest.endsWith(process.env.AWOS_R4_DIRSYNC_FAIL_AFTER_SUFFIX)) armed = true;
  return result;
};
fsp.open = async function (p, flags, ...rest) {
  if (armed && flags === 'r') { armed = false; throw Object.assign(new Error('injected directory sync failure'), { code: 'EIO' }); }
  return open.call(this, p, flags, ...rest);
};
syncBuiltinESMExports();
