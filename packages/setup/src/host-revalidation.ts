import type { CodexHostReview, revalidateCodexHost } from "../../codex/src/host-review.js";
import { digestRecord } from "../../contracts/src/reconciliation.js";

type Revalidation = Awaited<ReturnType<typeof revalidateCodexHost>>;

// Compare known sections only. Values may contain private paths or instruction
// bytes, so report section names and digests rather than the second raw review.
const sections: (keyof CodexHostReview)[] = [
  "schemaVersion", "recordType", "status", "transport", "projectRoot", "codexHome",
  "routingPath", "configDigest", "catalogDigest", "projectTrust", "instructions",
  "rootMarkers", "routingLocal", "host", "writing", "baseline", "issues", "limitations",
];

export function hostRevalidationFailure(previous: CodexHostReview, result: Revalidation) {
  if (result.status === "current") return null;
  const { digest: previousDigest, ...previousBody } = previous;
  return {
    status: "failed" as const,
    errors: [result.status === "unknown"
      ? "Codex host revalidation could not establish current evidence before preparation."
      : "Codex host evidence changed before preparation."],
    hostRevalidation: {
      status: result.status,
      previousDigest,
      currentDigest: result.review.digest,
      previousRecordIntegrity: digestRecord(previousBody) === previousDigest ? "matching" : "mismatch",
      changedFields: sections.filter(key => digestRecord(previous[key] ?? null) !== digestRecord(result.review[key] ?? null)),
      issueCount: result.review.issues.length,
      // These are the same scoped issues exposed by public review, bounded here
      // to keep a failed apply diagnostic small. No raw protocol error is added.
      issues: result.review.issues.slice(0, 20).map(issue => issue.slice(0, 512)),
    },
  };
}
