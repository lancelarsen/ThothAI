import { canonicalJson, contentOf } from "../../contracts/src/reconciliation.js";
import { CAPTURE_BOUNDS, captureCheck, captureCoverage, captureDigest, captureKey, captureName, parseCapture,
  requireCaptureHeader, requireCaptureSegment, requireCaptureCommit, requireCaptureTerminal,
  type CaptureHeaderV2, type CaptureCommitV2, type CaptureTerminalV2, type LiveObservationV2 } from "../../contracts/src/capture.js";
import type { CaptureStore } from "./capture-store.js";

export interface AcceptedCapture {
  key: string; header: CaptureHeaderV2; headerSha256: string; observations: LiveObservationV2[];
  commits: CaptureCommitV2[]; headSha256: string | null; throughSequence: number; terminal: CaptureTerminalV2 | null; pending: string[];
}
/** Only final commits accept data. Stages and standalone segments stay opaque residue. */
export async function captureCatalog(store: CaptureStore) {
  const native = await store.catalog(), binding = await store.binding();
  const captures = new Map<string, AcceptedCapture>(); const used = new Set<string>();
  for (const name of native.names) {
    if (!name.endsWith(".header.json")) continue;
    const bytes = native.files.get(name)!, header = requireCaptureHeader(parseCapture(bytes));
    const key = captureKey(header.projectId, header.archiveId, header.captureId);
    captureCheck(name === captureName(key, "header") && header.projectId === binding.header.projectId && header.archiveId === binding.header.archiveId
      && header.archiveBindingSha256 === binding.sha256 && header.storageRootIdentity === store.native.storageRootIdentity && header.vaultIdentity === store.native.vaultIdentity, "capture-header-binding");
    captureCheck(native.locks.includes(`capture-lock.${key}`), "capture-owner-evidence-missing");
    const state: AcceptedCapture = { key, header, headerSha256: contentOf(bytes).sha256, observations: [], commits: [], headSha256: null, throughSequence: 0, terminal: null, pending: [] };
    captures.set(key, state); used.add(name);
    const commitNames = native.names.filter(entry => entry.startsWith(`capture.${key}.commit.`));
    for (const [index, commitName] of commitNames.entries()) {
      captureCheck(commitName === captureName(key, "commit", index), "capture-chain-gap");
      const commitBytes = native.files.get(commitName)!, commit = requireCaptureCommit(parseCapture(commitBytes));
      captureCheck(commit.captureId === header.captureId && commit.headerSha256 === state.headerSha256 && commit.ordinal === index && commit.previousCommitSha256 === state.headSha256, "capture-chain-conflict");
      const reference = commit.segments[0]!, segmentName = captureName(key, "segment", reference.ordinal), segmentBytes = native.files.get(segmentName);
      captureCheck(segmentBytes && contentOf(segmentBytes).sha256 === reference.sha256, "capture-accepted-segment-missing");
      const segment = requireCaptureSegment(parseCapture(segmentBytes), header);
      captureCheck(segment.ordinal === index && segment.firstSequence === state.throughSequence + 1 && segment.firstSequence === reference.firstSequence && segment.lastSequence === reference.lastSequence, "capture-sequence-conflict");
      state.observations.push(...segment.observations); state.throughSequence = commit.throughSequence;
      captureCheck(canonicalJson(captureCoverage(state.observations)) === canonicalJson(commit.coverage), "capture-coverage-conflict");
      state.commits.push(commit); state.headSha256 = contentOf(commitBytes).sha256; used.add(commitName); used.add(segmentName);
    }
    const terminalName = captureName(key, "terminal"), terminalBytes = native.files.get(terminalName);
    if (terminalBytes) {
      const terminal = requireCaptureTerminal(parseCapture(terminalBytes));
      captureCheck(terminal.captureId === header.captureId && terminal.headerSha256 === state.headerSha256 && terminal.acceptedHeadSha256 === state.headSha256 && terminal.throughSequence === state.throughSequence, "capture-terminal-binding");
      state.terminal = terminal; used.add(terminalName);
    }
  }
  for (const name of native.names) {
    if (used.has(name)) continue;
    const match = /^capture\.([a-f0-9]{64})\.(.+)\.json$/u.exec(name); captureCheck(match, "capture-unknown-name");
    const state = captures.get(match[1]!);
    // Unaccepted segments are preserved, but an issued commit/terminal without its header is corruption.
    captureCheck(!match[2]!.startsWith("commit.") && match[2] !== "terminal", "capture-accepted-header-missing");
    state?.pending.push(name);
  }
  for (const name of native.stages) { const key = name.slice("capture-stage.".length, "capture-stage.".length + 64); captures.get(key)?.pending.push(name); }
  const pending = [...native.names.filter(name => !used.has(name)), ...native.stages];
  const catalogDigest = captureDigest([...native.names, ...native.stages].map(name => ({ name, sha256: contentOf(native.files.get(name)!).sha256 })).concat(native.locks.map(name => ({ name, sha256: "empty-lock" }))));
  return { ...native, binding, captures, pending, catalogDigest };
}
export function reserveCaptureCapacity(catalog: Awaited<ReturnType<typeof captureCatalog>>, proposed: { name: string; bytes: Buffer }[], key: string, opening: boolean): void {
  const open = catalog.locks.filter(name => !catalog.files.has(captureName(name.slice("capture-lock.".length), "terminal"))).length;
  captureCheck(open <= CAPTURE_BOUNDS.openCaptures, "capture-open-bound");
  let entries = catalog.entries, bytes = catalog.totalBytes;
  for (const file of proposed) {
    if (catalog.files.has(file.name)) { captureCheck(catalog.files.get(file.name)!.equals(file.bytes), "capture-immutable-conflict"); continue; }
    const stageName = `capture-stage.${key}.${contentOf(file.bytes).sha256}.json`;
    if (!catalog.files.has(stageName)) { entries++; bytes += file.bytes.length; }
    else captureCheck(catalog.files.get(stageName)!.equals(file.bytes), "capture-stage-conflict");
  }
  captureCheck(entries + open * CAPTURE_BOUNDS.closureEntries <= CAPTURE_BOUNDS.catalogEntries
    && bytes + open * CAPTURE_BOUNDS.closureBytes <= CAPTURE_BOUNDS.catalogBytes, "capture-capacity-reserve");
}
