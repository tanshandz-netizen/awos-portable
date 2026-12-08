// AWOS host profile loader. Pure data validation; the only I/O is reading the profile JSON that ships next to this module.
// The default profile is the T3 profile (T3 Code 0.1.12), so callers that pass no profile keep the V2.2 behaviour exactly.
import { readFileSync } from "node:fs";

export class HostProfileError extends Error {
  constructor(message) {
    super(message);
    this.name = "HostProfileError";
    this.code = "INVALID_INPUT";
  }
}

const FIELD_KEYS = ["thread_id", "parent_thread_id", "provider", "model", "runtime_mode", "relationship", "created_by"];
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const nonempty = (v) => typeof v === "string" && v.length > 0;

function deepFreeze(value) {
  if (isObj(value) || Array.isArray(value)) { Object.values(value).forEach(deepFreeze); Object.freeze(value); }
  return value;
}

export function validateHostProfile(profile) {
  const bad = (why) => { throw new HostProfileError(`invalid host profile: ${why}`); };
  if (!isObj(profile) || profile.schema !== "awos-host-profile-v1") bad("schema");
  if (!nonempty(profile.profile_id) || !["native", "manual"].includes(profile.kind)) bad("profile_id/kind");
  const p = profile.provenance;
  if (!isObj(p) || typeof p.available !== "boolean") bad("provenance.available");
  if (p.available) {
    if (!isObj(p.field_map) || FIELD_KEYS.some((k) => !nonempty(p.field_map[k]))) bad("provenance.field_map");
    if (!nonempty(p.expected_relationship) || !nonempty(p.expected_created_by)) bad("provenance expected values");
  } else if (!nonempty(p.unavailable_reason)) bad("provenance.unavailable_reason");
  const r = profile.runtime_modes;
  if (!isObj(r) || !Array.isArray(r.worker_allowed) || !r.worker_allowed.length || r.worker_allowed.some((m) => !nonempty(m))) bad("runtime_modes.worker_allowed");
  if (!isObj(r.forbidden_for_workers) || Object.values(r.forbidden_for_workers).some((m) => !nonempty(m))) bad("runtime_modes.forbidden_for_workers");
  if (r.worker_allowed.some((m) => Object.hasOwn(r.forbidden_for_workers, m))) bad("a mode cannot be both allowed and forbidden");
  return profile;
}

export function loadHostProfileFile(url) {
  let parsed;
  try { parsed = JSON.parse(readFileSync(url, "utf8")); } catch { throw new HostProfileError("invalid host profile: unreadable or not JSON"); }
  return deepFreeze(validateHostProfile(parsed));
}

export const T3_PROFILE = loadHostProfileFile(new URL("../adapters/host-t3/host-profile.json", import.meta.url));
export const MANUAL_PROFILE = loadHostProfileFile(new URL("../adapters/host-manual/host-profile.json", import.meta.url));
export function profileById(id) {
  if (id === "host-t3" || id === "t3") return T3_PROFILE;
  if (id === "host-manual" || id === "manual") return MANUAL_PROFILE;
  throw new HostProfileError(`unknown host profile ${String(id)}`);
}
