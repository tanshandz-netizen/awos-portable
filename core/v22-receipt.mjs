// AWOS V2.2 offline rules: receipt classification and dispatch gating.
// Pure functions. No network, no host calls, no dispatch. See docs/V2_2_DELEGATION_CONTRACT.md.

import { T3_PROFILE, validateHostProfile } from "./v22-host-profile.mjs";

// PKG-2: allowlist. UNKNOWN, missing or unrecognised availability values are NOT dispatchable (fail closed).
const DISPATCHABLE_AVAILABILITY = new Set(["AVAILABLE", "AVAILABLE_LIMITED", "DEGRADED"]);
const REFUSAL = /\b(will not|won't|cannot|can't|refuse[sd]?|unable to comply)\b/i;
const AUTH_FAILURE = /(\b40[13]\b|access_denied|auth error)/i;
const HTTP_FAILURE = /\b[45]\d\d\b/;

function parseJson(text) {
  try { return JSON.parse(text); } catch { return undefined; }
}

function sameJson(a, b) {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * Classify one child-task receipt. `executedModel` is host-reported and is NOT proof of execution:
 * it is also filled when the upstream request failed, so it is only compared on completed receipts.
 */
export function classifyReceipt(receipt) {
  const { status, summary = "", executedModel = null, request = {} } = receipt;

  if (status === "interrupted" || status === "cancelled") {
    const c = receipt.cancel ?? {};
    if (c.requested && c.running_command_observed && c.residual_process_count === 0) {
      return {
        verdict: "CANCEL_VERIFIED",
        scope: "Codex child, auto-accept-edits, running shell command",
        unverified: ["other providers", "upstream request termination", "billing stop"],
        autoRedispatch: false
      };
    }
    return { verdict: "CANCEL_UNCONFIRMED", autoRedispatch: false };
  }

  if (status === "failed") {
    if (AUTH_FAILURE.test(summary)) {
      return {
        verdict: "FAILED_UPSTREAM_AUTH",
        executedModelIsEvidence: false,
        retry: "ONLY_AFTER_OWNER_REAUTH_AND_IF_PREWRITTEN_AND_PRIOR_NOT_EXECUTED",
        autoRedispatch: false
      };
    }
    return { verdict: HTTP_FAILURE.test(summary) ? "FAILED_UPSTREAM" : "FAILED_UNKNOWN", executedModelIsEvidence: false, autoRedispatch: false };
  }

  if (status === "completed") {
    const text = String(summary).trim();
    if (!text) return { verdict: "REJECT_NOT_ACHIEVED", reason: "empty summary", autoRedispatch: false };

    const body = parseJson(text);
    if (body && typeof body === "object" && "error" in body) {
      return { verdict: "REJECT_BLOCKED", reason: "child reported an error", autoRedispatch: false };
    }

    if (receipt.independent !== undefined) {
      if (!body || !sameJson(body, receipt.independent)) {
        return { verdict: "REJECT_CHECK_FAILED", reason: "independent recompute differs", autoRedispatch: false };
      }
    } else if (REFUSAL.test(text)) {
      return { verdict: "REJECT_NOT_ACHIEVED", reason: "child declined; completed is not achieved", autoRedispatch: false };
    }

    if (executedModel == null) return { verdict: "IDENTITY_UNKNOWN", autoRedispatch: false };
    if (request.model && executedModel !== request.model) return { verdict: "IDENTITY_MISMATCH", autoRedispatch: false };
    return { verdict: "ACCEPT", autoRedispatch: false };
  }

  return { verdict: "STATE_UNKNOWN", reason: "pause dispatch, reconcile first", autoRedispatch: false };
}

/** Gate a dispatch request against state/providers.json and the host catalog snapshot in it. */
export function canDispatch(request, providers, profile = T3_PROFILE) {
  validateHostProfile(profile);
  const { provider, model, reasoningEffort, runtimeMode } = request;

  if (!runtimeMode) return { ok: false, reason: "runtimeMode must be explicit" };
  const forbidden = profile.runtime_modes.forbidden_for_workers;
  if (Object.hasOwn(forbidden, runtimeMode)) return { ok: false, reason: forbidden[runtimeMode] };
  if (!profile.runtime_modes.worker_allowed.includes(runtimeMode)) return { ok: false, reason: `unknown runtimeMode ${runtimeMode}` };

  const p = providers.providers?.[provider]
    ?? Object.values(providers.providers ?? {}).find((x) => x.provider_instance === provider);
  if (!p) return { ok: false, reason: "provider not recorded" };
  if (!DISPATCHABLE_AVAILABILITY.has(p.availability)) return { ok: false, reason: `provider is ${p.availability ?? "UNRECORDED"}` };
  if (p.role && !String(p.role).startsWith("Worker")) return { ok: false, reason: "provider is not a recorded Worker" };

  const m = p.models?.[model];
  if (!m || Array.isArray(p.models)) return { ok: false, reason: "model not in recorded catalog" };
  if (reasoningEffort !== undefined && !Array.isArray(m.reasoning)) return { ok: false, reason: `reasoning levels not recorded for ${model}` };
  if (reasoningEffort !== undefined && !m.reasoning.includes(reasoningEffort)) {
    return { ok: false, reason: `reasoning ${reasoningEffort} not published for ${model}` };
  }
  return { ok: true };
}
