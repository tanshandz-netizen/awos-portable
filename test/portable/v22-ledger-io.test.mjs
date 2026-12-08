import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTaskRecord, writeTaskRecord, readTaskRecord, loadState, persistTransition, checkDispatchAllowed, recoverTask, LedgerError } from "../../core/v22-ledger.mjs";

const H = "a".repeat(64);
const fixture = () => createTaskRecord({
  task_id: "AWOS-IO-001", attempt: 1, authorization_id: "AUTH-IO-001",
  authorization_valid_until_utc: "2030-01-01T00:00:00Z", target: { provider_instance: "codex", model: "gpt-6-sol", reasoning_effort: "high" },
  runtime_mode: "auto-accept-edits", allowed_paths: ["src/a.mjs"], retry_limit: 0,
  soft_timeout_minutes: 30, acceptance: ["works"], stop_conditions: ["stop"], payload: "body",
  created_utc: "2026-12-05T22:00:00Z",
});
const fault = (code, message = "/private/secret evidence-value") => Object.assign(new Error(message), { code });
async function dir(t) { const root = await fs.mkdtemp(path.join(os.tmpdir(), "awos-ledger-io-")); t.after(() => fs.rm(root, { recursive: true, force: true })); return root; }
const finalRecord = (root) => path.join(root, "AWOS-IO-001", "task.json");
const transitionDir = (root) => path.join(root, "AWOS-IO-001", "task.transitions");
const finalEntry = (root, version = 2) => path.join(transitionDir(root), `${String(version).padStart(6, "0")}.json`);
async function missing(file) { await assert.rejects(fs.readFile(file), { code: "ENOENT" }); }
async function noTemps(folder) { assert.deepEqual((await fs.readdir(folder)).filter((x) => x.endsWith(".tmp")), []); }
function injector({ step, code, log = [], when } = {}) {
  let published = false;
  const hit = (name, p, flags) => step === name && (!when || when(p, flags, published));
  return {
    log,
    fs: {
      mkdir: async (...args) => { log.push("mkdir"); if (hit("mkdir", args[0])) throw fault(code); return fs.mkdir(...args); },
      open: async (p, flags) => {
        log.push(`open:${flags}`);
        if (hit(flags === "wx" ? "file_open" : "dir_open", p, flags)) throw fault(code);
        const h = await fs.open(p, flags);
        return {
          writeFile: async (...args) => { log.push("file_write"); if (hit("file_write", p, flags)) throw fault(code); return h.writeFile(...args); },
          sync: async () => { log.push(flags === "wx" ? "file_sync" : "dir_sync"); if (hit(flags === "wx" ? "file_sync" : "dir_sync", p, flags)) throw fault(code); return h.sync(); },
          close: async () => { log.push(flags === "wx" ? "file_close" : "dir_close"); if (hit(flags === "wx" ? "file_close" : "dir_close", p, flags)) { await h.close(); throw fault(code); } return h.close(); },
        };
      },
      link: async (...args) => { log.push("publish"); if (hit("publish", args[1])) throw fault(code); const value = await fs.link(...args); published = true; return value; },
      rm: async (...args) => { log.push("rm"); if (hit("rm", args[0])) throw fault(code); return fs.rm(...args); },
      readFile: async (...args) => { log.push("readFile"); if (hit("verify", args[0])) throw fault(code); return fs.readFile(...args); },
      readdir: async (...args) => { log.push("readdir"); if (hit("readdir", args[0])) throw fault(code); return fs.readdir(...args); },
    },
  };
}
async function ready(t) { const root = await dir(t); await writeTaskRecord(root, fixture()); return root; }
async function persist(root, next = "DELIVERING", version = 1, evidence = {}, opts = {}) {
  return persistTransition(root, "AWOS-IO-001", 1, version, next, evidence, { now: "2026-12-05T22:00:00Z", ...opts });
}

test("LedgerError detail is frozen and optional", () => {
  const a = new LedgerError("IO_ERROR", "x", { fs_code: "EIO" });
  assert.deepEqual(a.detail, { fs_code: "EIO" }); assert.ok(Object.isFrozen(a.detail));
  assert.equal(new LedgerError("INVALID_INPUT", "x").detail, undefined);
});

for (const step of ["file_open", "file_write", "file_sync", "file_close", "mkdir"]) {
  test(`writeTaskRecord ${step} failure is NOT_PUBLISHED`, async (t) => {
    const root = await dir(t), rec = fixture(), injected = injector({ step, code: "EIO" });
    await assert.rejects(writeTaskRecord(root, rec, { fs: injected.fs }), (e) => e.code === "IO_ERROR" && e.detail.step === step && e.detail.outcome === "NOT_PUBLISHED" && e.detail.fs_code === "EIO");
    await missing(finalRecord(root));
    if (step !== "mkdir") await noTemps(path.dirname(finalRecord(root)));
  });
}
for (const code of ["EACCES", "EPERM", "ENOSPC", "EIO", "EROFS", "EDQUOT", "EMFILE", "EBUSY"]) {
  test(`writeTaskRecord file_write classifies ${code} and redacts paths`, async (t) => {
    const root = await dir(t);
    await assert.rejects(writeTaskRecord(root, fixture(), { fs: injector({ step: "file_write", code }).fs }), (e) => {
      assert.equal(e.code, "IO_ERROR"); assert.equal(e.detail.fs_code, code);
      assert.equal(e.detail.step, "file_write"); assert.equal(e.detail.outcome, "NOT_PUBLISHED");
      assert.doesNotMatch(JSON.stringify({ message: e.message, detail: e.detail }), /private|secret|evidence-value/);
      return true;
    });
  });
}
test("file sync precedes close, publish, and directory sync", async (t) => {
  const root = await dir(t), log = [], result = await writeTaskRecord(root, fixture(), { fs: injector({ log }).fs });
  const order = ["file_write", "file_sync", "file_close", "publish", "dir_sync"];
  for (let i = 1; i < order.length; i++) assert.ok(log.indexOf(order[i - 1]) < log.lastIndexOf(order[i]), log.join(","));
  assert.equal(result.durability.file_sync, "OK"); assert.equal(result.durability.dir_sync, "OK");
});
test("new directory syncs parent before file open", async (t) => {
  const root = await dir(t), log = [];
  await writeTaskRecord(root, fixture(), { fs: injector({ log }).fs });
  assert.ok(log.indexOf("dir_sync") < log.indexOf("open:wx"));
});
test("parent directory sync failure stays NOT_PUBLISHED", async (t) => {
  const root = await dir(t), injected = injector({ step: "dir_sync", code: "EIO" });
  await assert.rejects(writeTaskRecord(root, fixture(), { fs: injected.fs }), (e) => e.code === "IO_ERROR" && e.detail.step === "dir_sync" && e.detail.outcome === "NOT_PUBLISHED");
  await missing(finalRecord(root));
});
for (const step of ["dir_open", "dir_sync", "dir_close"]) {
  test(`post-publish ${step} failure is visible but not durable`, async (t) => {
    const root = await dir(t); await fs.mkdir(path.dirname(finalRecord(root)), { recursive: true });
    const injected = injector({ step, code: "EIO" });
    await assert.rejects(writeTaskRecord(root, fixture(), { fs: injected.fs }), (e) => e.code === "IO_ERROR" && e.detail.step === step && e.detail.outcome === "PUBLISHED_NOT_DURABLE");
    assert.equal((await readTaskRecord(root, "AWOS-IO-001")).status, "READY"); await noTemps(path.dirname(finalRecord(root)));
  });
}
for (const code of ["EINVAL", "ENOTSUP", "EOPNOTSUPP", "ENOSYS"]) {
  test(`directory sync ${code} reports UNSUPPORTED`, async (t) => {
    const root = await dir(t); await fs.mkdir(path.dirname(finalRecord(root)), { recursive: true });
    const r = await writeTaskRecord(root, fixture(), { fs: injector({ step: "dir_sync", code }).fs });
    assert.deepEqual(r.durability, { file_sync: "OK", dir_sync: "UNSUPPORTED" });
  });
}
test("link EIO has UNKNOWN outcome and does not claim publication", async (t) => {
  const root = await dir(t);
  await assert.rejects(writeTaskRecord(root, fixture(), { fs: injector({ step: "publish", code: "EIO" }).fs }), (e) => e.code === "IO_ERROR" && e.detail.step === "publish" && e.detail.outcome === "UNKNOWN");
  await noTemps(path.dirname(finalRecord(root)));
});
test("read-back EIO is PUBLISHED_UNVERIFIED", async (t) => {
  const root = await dir(t), injected = injector({ step: "verify", code: "EIO", when: (_p, _f, published) => published });
  await assert.rejects(writeTaskRecord(root, fixture(), { fs: injected.fs }), (e) => e.code === "IO_ERROR" && e.detail.step === "verify" && e.detail.outcome === "PUBLISHED_UNVERIFIED");
  assert.equal((await readTaskRecord(root, "AWOS-IO-001")).status, "READY");
});
test("successful publish ignores temp cleanup failure", async (t) => {
  const root = await dir(t), injected = injector({ step: "rm", code: "EIO" });
  const r = await writeTaskRecord(root, fixture(), { fs: injected.fs });
  assert.equal(r.result, "CREATED"); assert.equal((await readTaskRecord(root, "AWOS-IO-001")).status, "READY");
});
test("failure cleanup does not replace original error", async (t) => {
  const root = await dir(t), injected = injector({ step: "file_write", code: "ENOSPC" });
  injected.fs.rm = async () => { throw fault("EIO"); };
  await assert.rejects(writeTaskRecord(root, fixture(), { fs: injected.fs }), (e) => e.detail.fs_code === "ENOSPC" && e.detail.step === "file_write");
});
for (const step of ["file_open", "file_write", "file_sync", "file_close"]) {
  test(`transition ${step} failure leaves READY and no final entry`, async (t) => {
    const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true });
    await assert.rejects(persist(root, "DELIVERING", 1, {}, { fs: injector({ step, code: "EIO" }).fs }), (e) => e.code === "IO_ERROR" && e.detail.outcome === "NOT_PUBLISHED");
    await missing(finalEntry(root)); assert.equal((await loadState(root, "AWOS-IO-001")).status, "READY"); await noTemps(transitionDir(root));
    assert.equal((await checkDispatchAllowed(root, "AWOS-IO-001")).code, "READY");
  });
}
test("transition directory sync EIO leaves DELIVERING and recovery stops", async (t) => {
  const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true });
  await assert.rejects(persist(root, "DELIVERING", 1, {}, { fs: injector({ step: "dir_sync", code: "EIO" }).fs }), (e) => e.code === "IO_ERROR" && e.detail.outcome === "PUBLISHED_NOT_DURABLE");
  assert.equal((await loadState(root, "AWOS-IO-001")).status, "DELIVERING");
  assert.equal((await checkDispatchAllowed(root, "AWOS-IO-001")).code, "UNCERTAIN");
  assert.equal((await recoverTask(root, "AWOS-IO-001")).status, "STOPPED_UNCERTAIN");
  assert.equal((await checkDispatchAllowed(root, "AWOS-IO-001")).redispatch_allowed, false);
});
test("transition sync order is file then publish then directory", async (t) => {
  const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true }); const log = [];
  const r = await persist(root, "DELIVERING", 1, {}, { fs: injector({ log }).fs });
  for (const [a, b] of [["file_write", "file_sync"], ["file_sync", "file_close"], ["file_close", "publish"], ["publish", "dir_sync"]]) assert.ok(log.indexOf(a) < log.indexOf(b));
  assert.deepEqual(r.durability, { file_sync: "OK", dir_sync: "OK" });
});
test("transition verify failure is PUBLISHED_UNVERIFIED with visible entry", async (t) => {
  const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true });
  const injected = injector({ step: "verify", code: "EIO", when: (p, _f, published) => published && p.endsWith("000002.json") });
  await assert.rejects(persist(root, "DELIVERING", 1, {}, { fs: injected.fs }), (e) => e.code === "IO_ERROR" && e.detail.step === "verify" && e.detail.outcome === "PUBLISHED_UNVERIFIED" && e.detail.fs_code === "EIO");
  assert.equal((await loadState(root, "AWOS-IO-001")).status, "DELIVERING");
});
test("transition link EIO has UNKNOWN outcome", async (t) => {
  const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true });
  await assert.rejects(persist(root, "DELIVERING", 1, {}, { fs: injector({ step: "publish", code: "EIO" }).fs }), (e) => e.code === "IO_ERROR" && e.detail.outcome === "UNKNOWN");
});
test("transition directory sync unsupported reports UNSUPPORTED", async (t) => {
  const root = await ready(t); await fs.mkdir(transitionDir(root), { recursive: true });
  const r = await persist(root, "DELIVERING", 1, {}, { fs: injector({ step: "dir_sync", code: "EINVAL" }).fs });
  assert.deepEqual(r.durability, { file_sync: "OK", dir_sync: "UNSUPPORTED" });
});
test("failed DISPATCHED persistence keeps DELIVERING and refuses deliver", async (t) => {
  const root = await ready(t); await persist(root);
  await assert.rejects(persist(root, "DISPATCHED", 2, { run_id: "r", host_task_id: "h", child_thread_id: "c" }, { fs: injector({ step: "file_sync", code: "EIO" }).fs }), (e) => e.detail.outcome === "NOT_PUBLISHED");
  assert.equal((await loadState(root, "AWOS-IO-001")).status, "DELIVERING");
  assert.equal((await checkDispatchAllowed(root, "AWOS-IO-001")).code, "UNCERTAIN");
  assert.equal((await checkDispatchAllowed(root, "AWOS-IO-001")).ok, false);
});
test("transition duplicate is read-only and has no durability field", async (t) => {
  const root = await ready(t); await persist(root);
  const r = await persist(root);
  assert.equal(r.result, "DUPLICATE_SAME"); assert.equal(Object.hasOwn(r, "durability"), false);
});
test("record duplicate is read-only and has no durability field", async (t) => {
  const root = await ready(t), injected = injector({ step: "file_open", code: "EIO" });
  const r = await writeTaskRecord(root, fixture(), { fs: injected.fs });
  assert.equal(r.result, "DUPLICATE_SAME"); assert.equal(Object.hasOwn(r, "durability"), false); assert.ok(!injected.log.includes("open:wx"));
});
test("two transition writers still produce one winner", async (t) => {
  const root = await ready(t);
  const results = await Promise.allSettled([persist(root), persist(root)]);
  assert.equal(results.filter((x) => x.status === "fulfilled" && x.value.result === "PERSISTED").length, 1);
  assert.equal(results.filter((x) => x.status === "fulfilled" && x.value.result === "DUPLICATE_SAME").length, 1);
});
test("readTaskRecord EIO is IO_ERROR", async (t) => {
  const root = await ready(t);
  await assert.rejects(readTaskRecord(root, "AWOS-IO-001", 1, { fs: { readFile: async () => { throw fault("EIO"); } } }), (e) => e.code === "IO_ERROR" && e.detail.fs_code === "EIO");
});
test("loadState readdir EACCES is IO_ERROR", async (t) => {
  const root = await ready(t);
  await assert.rejects(loadState(root, "AWOS-IO-001", 1, { fs: { readdir: async () => { throw fault("EACCES"); } } }), { code: "IO_ERROR" });
});
test("transition entry read EIO is IO_ERROR rather than CORRUPT", async (t) => {
  const root = await ready(t); await persist(root);
  await assert.rejects(loadState(root, "AWOS-IO-001", 1, { fs: { readFile: async (p, ...args) => { if (p.endsWith("000002.json")) throw fault("EIO"); return fs.readFile(p, ...args); } } }), { code: "IO_ERROR" });
});
test("checkDispatchAllowed reports IO_ERROR without READY", async (t) => {
  const root = await ready(t);
  const r = await checkDispatchAllowed(root, "AWOS-IO-001", 1, { fs: { readFile: async () => { throw fault("EACCES"); } } });
  assert.deepEqual(r, { ok: false, code: "IO_ERROR", reason: "filesystem error EACCES", version: null, status: null, redispatch_allowed: false });
});
test("recoverTask propagates IO_ERROR", async (t) => {
  const root = await ready(t);
  await assert.rejects(recoverTask(root, "AWOS-IO-001", 1, { fs: { readFile: async () => { throw fault("EIO"); } } }), { code: "IO_ERROR" });
});
test("filesystem getter throwing is INVALID_INPUT with redacted detail", async (t) => {
  const root = await dir(t);
  await assert.rejects(readTaskRecord(root, "AWOS-IO-001", 1, { fs: { readFile: async () => { throw Object.defineProperty({}, "code", { get() { throw Error("secret"); } }); } } }), (e) => e.code === "INVALID_INPUT" && e.detail.error_type === "unknown" && !JSON.stringify(e).includes("secret"));
});
test("filesystem proxy throwing is INVALID_INPUT", async (t) => {
  const root = await dir(t), hostile = new Proxy({}, { get() { throw Error("secret"); }, getPrototypeOf() { throw Error("secret"); } });
  await assert.rejects(readTaskRecord(root, "AWOS-IO-001", 1, { fs: { readFile: async () => { throw hostile; } } }), { code: "INVALID_INPUT" });
});
test("stray temp files do not make loadState CORRUPT", async (t) => {
  const root = await ready(t); await fs.writeFile(path.join(root, "AWOS-IO-001", ".task-left.tmp"), "partial");
  await fs.mkdir(transitionDir(root), { recursive: true }); await fs.writeFile(path.join(transitionDir(root), ".entry-left.tmp"), "partial");
  assert.equal((await loadState(root, "AWOS-IO-001")).status, "READY");
});
for (const invalidFs of [null, [], { readFile: 1 }, { bogus: () => {} }]) {
  test("invalid fs adapter is rejected as INVALID_INPUT", async (t) => {
    const root = await dir(t); await assert.rejects(readTaskRecord(root, "AWOS-IO-001", 1, { fs: invalidFs }), { code: "INVALID_INPUT" });
  });
}
test("real chmod denial is IO_ERROR when enforced", async (t) => {
  const root = await dir(t), folder = path.join(root, "AWOS-IO-001"); await fs.mkdir(folder);
  await fs.chmod(folder, 0o500);
  try {
    let effective = false;
    try { await fs.writeFile(path.join(folder, "probe"), "x"); } catch (e) { effective = e.code === "EACCES" || e.code === "EPERM"; }
    if (!effective) { t.skip("root or chmod does not prevent writes"); return; }
    await assert.rejects(writeTaskRecord(root, fixture()), (e) => e.code === "IO_ERROR" && ["EACCES", "EPERM"].includes(e.detail.fs_code));
  } finally { await fs.chmod(folder, 0o700); }
});

// P5-A-R3: every directory whose entry list changed must be synchronised, whatever the segment names or depth.
async function syncedDirs(root, segments) {
  const synced = [];
  const io = { open: async (p, flags) => { const h = await fs.open(p, flags); return { writeFile: (...a) => h.writeFile(...a), sync: async () => { if (flags === "r") synced.push(p); return h.sync(); }, close: () => h.close() }; } };
  const result = await writeTaskRecord(path.join(root, ...segments), fixture(), { fs: io });
  const expected = []; let cur = root;
  for (const s of [...segments, "AWOS-IO-001"]) { cur = path.join(cur, s); expected.push(cur); }
  return { result, expected, synced: new Set(synced) };
}
test("a legal directory name starting with two dots does not stop the multi-level sync", async (t) => {
  const root = await dir(t);
  const { result, expected, synced } = await syncedDirs(root, ["a", "..x", "c", "d"]);
  assert.equal(result.durability.dir_sync, "OK");
  assert.ok(synced.has(root), "parent of the first created directory");
  for (const d of expected) assert.ok(synced.has(d), `synchronised: ${d}`);
});
test("a 68-level publication synchronises every level instead of capping silently", async (t) => {
  const root = await dir(t);
  const { expected, synced } = await syncedDirs(root, Array.from({ length: 68 }, (_, i) => `d${i}`));
  assert.equal(expected.length, 69);
  for (const d of expected) assert.ok(synced.has(d), `synchronised: ${d.slice(root.length)}`);
});
test("a base that already exists in part synchronises only the changed levels plus the first parent", async (t) => {
  const root = await dir(t);
  await fs.mkdir(path.join(root, "a"));
  const { synced } = await syncedDirs(root, ["a", "b", "c"]);
  assert.ok(synced.has(path.join(root, "a")) && synced.has(path.join(root, "a", "b")) && synced.has(path.join(root, "a", "b", "c")));
  assert.ok(!synced.has(root), "root entry list did not change");
});
