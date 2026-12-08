import { T3_PROFILE, validateHostProfile } from "./v22-host-profile.mjs";

export class ProvenanceError extends Error {
  constructor(message) {
    super(message);
    this.name = "ProvenanceError";
    this.code = "INVALID_INPUT";
  }
}

export const SCOPE_LADDER = Object.freeze([10, 25, 50]);
const BODY_KEYS = new Set(["messages", "text", "items", "content", "activity"]);
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value) && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
function invalid() { throw new ProvenanceError("invalid provenance input"); }
function exactKeys(value, names) {
  if (!plain(value) || Reflect.ownKeys(value).some((key) => typeof key !== "string" || !names.includes(key)) || names.some((key) => !Object.hasOwn(value, key))) invalid();
}
function nonempty(value) { return typeof value === "string" && value.length > 0; }

export function verifyProvenance(input, profile = T3_PROFILE) {
  try {
    validateHostProfile(profile);
    if (!profile.provenance.available) return { ok: false, code: "UNAVAILABLE", reason: profile.provenance.unavailable_reason, thread_read_allowed: false };
    const F = profile.provenance.field_map;
    const REQUIRED = [F.parent_thread_id, F.provider, F.model, F.runtime_mode];
    exactKeys(input, ["expected", "attempts"]);
    const { expected, attempts } = input;
    exactKeys(expected, REQUIRED);
    if (REQUIRED.some((key) => !nonempty(expected[key]))) invalid();
    if (!Array.isArray(attempts) || attempts.length < 1 || attempts.length > 3) invalid();
    for (let i = 0; i < attempts.length; i += 1) {
      const attempt = attempts[i];
      exactKeys(attempt, ["limit", "response"]);
      if (attempt.limit !== SCOPE_LADDER[i]) invalid();
      const { response } = attempt;
      exactKeys(response, ["currentThreadId", "threads"]);
      if (!nonempty(response.currentThreadId) || !Array.isArray(response.threads)) invalid();
      for (const row of response.threads) {
        if (!plain(row) || Reflect.ownKeys(row).some((key) => typeof key !== "string" || BODY_KEYS.has(key))) invalid();
        if (!nonempty(row[F.thread_id])) invalid();
      }
      const own = response.threads.filter((row) => row[F.thread_id] === response.currentThreadId);
      if (own.length > 1) return { ok: false, code: "UNVERIFIED_AMBIGUOUS", thread_read_allowed: false };
      if (own.length === 0) continue;
      const row = own[0];
      for (const [field, wanted] of [
        [F.parent_thread_id, expected[F.parent_thread_id]], [F.relationship, profile.provenance.expected_relationship],
        [F.created_by, profile.provenance.expected_created_by], [F.provider, expected[F.provider]],
        [F.model, expected[F.model]], [F.runtime_mode, expected[F.runtime_mode]],
      ]) if (row[field] !== wanted) return { ok: false, code: "UNVERIFIED_MISMATCH", field, thread_read_allowed: false };
      return {
        ok: true, code: "VERIFIED", scope_limit_used: attempt.limit, attempts_used: i + 1, thread_read_allowed: false,
        evidence: {
          own_thread_id: row[F.thread_id], parent_thread_id: row[F.parent_thread_id],
          relationship: row[F.relationship], created_by: row[F.created_by],
          provider: row[F.provider], model: row[F.model], runtime_mode: row[F.runtime_mode],
        },
      };
    }
    if (attempts.length < SCOPE_LADDER.length) return { ok: false, code: "NEED_WIDER_SCOPE", next_limit: SCOPE_LADDER[attempts.length], thread_read_allowed: false };
    return { ok: false, code: "UNVERIFIED_STOP", action: "STOP_AND_REPORT", thread_read_allowed: false };
  } catch (error) {
    if (error instanceof ProvenanceError) throw error;
    invalid();
  }
}
