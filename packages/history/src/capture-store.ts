import { ArtifactError, canonicalProjectRoot } from "../../filesystem/src/project-files.js";
import { NativeBridge } from "../../filesystem/src/native-bridge.js";
import { createNativeBridge } from "../../filesystem/src/platform-bridge.js";
import { readTransactionBinding } from "../../transactions/src/store.js";
import { digestInstallationState } from "../../contracts/src/installation.js";
import { privateDetachState } from "../../contracts/src/detach.js";
import { contentOf } from "../../contracts/src/reconciliation.js";
import { requireHistoryBinding, parseHistoryJson, type HistoryBinding } from "../../contracts/src/history.js";
import { CAPTURE_BOUNDS, CaptureError, captureBytes, captureCheck, captureKey, captureName, type CaptureHeaderV2, type CaptureTerminalV2 } from "../../contracts/src/capture.js";
import { openHistoryStore } from "./windows-store.js";

interface NativeSnapshot { identity: string; sha256: string; contentBase64: string; securitySha256: string; attributes: number }
export interface NativeBinding { storageRoot: string; storageRootIdentity: string; vaultIdentity: string; parentGuard: boolean; lockCreated: boolean }
export interface BatchBinding { projectRoot: string; rootIdentity: string; storageRoot: string; storageRootIdentity: string; vaultIdentity: string }
export type CaptureCheckpoint = (name: string, detail: { name?: string; sequence?: number; ordinal?: number }) => Promise<void>;
export interface CaptureArchiveIdentity { projectId: string; archiveId: string }
export async function ensureCaptureArchive(projectRoot: string, storageRoot: string, identity: CaptureArchiveIdentity & { checkoutId: string }, initialize: boolean): Promise<void> {
  const store = await openHistoryStore(storageRoot, { projectRoot, projectId: identity.projectId, checkoutId: identity.checkoutId, initialize,
    assertInstallation: installation => captureCheck(privateDetachState(installation) === null, "capture-admission-lost") });
  try {
    const catalog = await store.catalog(); let bytes = catalog.files.get("history-binding.json");
    if (!bytes) {
      captureCheck(initialize && catalog.names.length === 0 && catalog.retainedStages.length === 0, "capture-archive-not-initialized");
      const binding: HistoryBinding = { schemaVersion: 1, recordType: "history-binding", archiveId: identity.archiveId, projectId: identity.projectId,
        storageRootIdentity: store.native.storageRootIdentity, vaultIdentity: store.native.vaultIdentity,
        initialCheckout: { checkoutId: identity.checkoutId, rootIdentity: store.rootIdentity! }, createdAt: new Date().toISOString(), retention: "until-explicit-removal" };
      await store.publish("history-binding.json", binding); bytes = (await store.read("history-binding.json"))!;
    }
    const binding = requireHistoryBinding(parseHistoryJson(bytes));
    captureCheck(binding.archiveId === identity.archiveId && binding.projectId === identity.projectId && binding.storageRootIdentity === store.native.storageRootIdentity && binding.vaultIdentity === store.native.vaultIdentity, "capture-archive-binding");
    await store.verify();
  } finally { await store.close(); }
}
export async function openCaptureStore(storageRoot: string, identity: CaptureArchiveIdentity, options: { captureId?: string; owner?: boolean; createLock?: boolean; checkpoint?: CaptureCheckpoint } = {}) {
  const container = await canonicalProjectRoot(storageRoot), bridge = await createNativeBridge();
  const key = options.captureId === undefined ? "0".repeat(64) : captureKey(identity.projectId, identity.archiveId, options.captureId);
  let held = false; let verifyInstallation: (() => void) | undefined;
  try {
    const native = await bridge.request<NativeBinding>("captureInit", { storageRoot: container, parentPid: process.pid, key, owner: options.owner === true, createLock: options.createLock === true });
    captureCheck(native.parentGuard && native.storageRoot === container, "capture-native-binding");
    function snapshot(value: NativeSnapshot | null): Buffer | null {
      if (!value) return null;
      const bytes = Buffer.from(value.contentBase64, "base64");
      captureCheck(bytes.length <= CAPTURE_BOUNDS.objectBytes && bytes.toString("base64") === value.contentBase64 && contentOf(bytes).sha256 === value.sha256, "capture-readback"); return bytes;
    }
    async function binding() {
      const bytes = snapshot(await bridge.request<NativeSnapshot>("captureBinding")); captureCheck(bytes, "capture-archive-binding");
      const header = requireHistoryBinding(parseHistoryJson(bytes));
      captureCheck(header.projectId === identity.projectId && header.archiveId === identity.archiveId && header.storageRootIdentity === native.storageRootIdentity && header.vaultIdentity === native.vaultIdentity, "capture-archive-binding");
      return { bytes, sha256: contentOf(bytes).sha256, header };
    }
    async function end() { if (held) { held = false; verifyInstallation = undefined; await bridge.request("captureEnd"); } }
    async function acquire(operation: string, args: Record<string, unknown>) {
      for (let attempt = 0; ; attempt++) {
        try { return await bridge.request<BatchBinding>(operation, args); }
        catch (error) {
          if (operation === "captureBegin" && typeof args.expectedRootIdentity === "string"
            && error instanceof Error && error.message === "Capture checkout identity changed.") throw new CaptureError("capture-admission-lost");
          if (!(error instanceof Error) || error.message !== "capture-lease-busy") throw error;
          if (attempt >= 7) throw new CaptureError("capture-lease-busy");
          await new Promise(resolve => setTimeout(resolve, Math.min(50 * 2 ** attempt, 250)));
        }
      }
    }
    async function begin(projectRoot?: string, expected?: CaptureHeaderV2) {
      captureCheck(!held, "capture-batch-overlap");
      try {
        if (!projectRoot) { await acquire("captureReadBegin", { parentPid: process.pid }); held = true; await binding(); return null; }
        let root: string;
        try { root = await canonicalProjectRoot(projectRoot); }
        catch (error) {
          // A previously admitted capture has lost its live checkout proof. This is
          // distinct from transport failure; storage-only terminal closure remains valid.
          if (expected && error instanceof ArtifactError) throw new CaptureError("capture-admission-lost");
          throw error;
        }
        const bound = await acquire("captureBegin", { projectRoot: root, expectedRootIdentity: expected?.rootIdentity ?? null }); held = true;
        captureCheck(bound.projectRoot === root && bound.storageRootIdentity === native.storageRootIdentity && bound.vaultIdentity === native.vaultIdentity, "capture-admission-lost");
        // Initial admission supplies checkout identity through the header-independent option below.
        return bound;
      } catch (error) { await end(); throw error; }
    }
    function installation(bound: BatchBinding, checkoutId: string, expected?: CaptureHeaderV2) {
      const bindingInput = { canonicalProjectRoot: bound.projectRoot, rootIdentity: bound.rootIdentity, storageRootIdentity: bound.vaultIdentity, projectId: identity.projectId, checkoutId };
      const read = () => readTransactionBinding({ storageRoot: bound.storageRoot, binding: bindingInput, assertLease: () => bridge.assertAlive() });
      const before = read(); captureCheck(before.pendingTransactionIds.length === 0 && privateDetachState(before.installation) === null, "capture-admission-lost");
      const digest = digestInstallationState(before.installation);
      if (expected) captureCheck(expected.installationDigest === digest && expected.revision === before.installation.revision && expected.rootIdentity === bound.rootIdentity, "capture-admission-lost");
      verifyInstallation = () => { const after = read(); captureCheck(after.pendingTransactionIds.length === 0 && digestInstallationState(after.installation) === digest && privateDetachState(after.installation) === null, "capture-admission-lost"); };
      return { installationDigest: digest, revision: before.installation.revision };
    }
    async function read(name: string) { captureCheck(held, "capture-lease-missing"); return snapshot(await bridge.request<NativeSnapshot | null>("captureRead", { name })); }
    async function catalog() {
      captureCheck(held, "capture-lease-missing");
      const catalog = await bridge.request<{ names: string[]; stages: string[]; locks: string[]; entries: number; totalBytes: number; capacity: number }>("captureCatalog");
      captureCheck(catalog.capacity === CAPTURE_BOUNDS.catalogEntries && catalog.entries === catalog.names.length + catalog.stages.length + catalog.locks.length && catalog.entries <= CAPTURE_BOUNDS.catalogEntries, "capture-catalog-bound");
      const files = new Map<string, Buffer>(); let bytes = 0;
      for (const name of [...catalog.names, ...catalog.stages]) { const value = await read(name); captureCheck(value, "capture-catalog-changed"); files.set(name, value); bytes += value.length; }
      captureCheck(bytes === catalog.totalBytes && bytes <= CAPTURE_BOUNDS.catalogBytes, "capture-catalog-bound"); return { ...catalog, files };
    }
    async function publish(name: string, value: unknown, assertCurrentScope?: () => void) {
      captureCheck(held && verifyInstallation, "capture-live-admission-required"); verifyInstallation(); assertCurrentScope?.();
      const bytes = captureBytes(value); captureCheck(bytes.length <= CAPTURE_BOUNDS.objectBytes, "capture-object-bound");
      const prior = await read(name); if (prior) { captureCheck(prior.equals(bytes), "capture-immutable-conflict"); return; }
      const stage = await bridge.request<{ path: string; snapshot: NativeSnapshot }>("captureStage", { name, contentBase64: bytes.toString("base64") });
      captureCheck(snapshot(stage.snapshot)?.equals(bytes), "capture-stage-readback");
      await options.checkpoint?.("capture-object-staged", { name }); verifyInstallation(); assertCurrentScope?.();
      await bridge.request("captureCommit", { name, digest: stage.snapshot.sha256, path: stage.path });
      await options.checkpoint?.("capture-object-published", { name }); captureCheck((await read(name))?.equals(bytes), "capture-publication-unconfirmed");
    }
    async function closure(value: CaptureTerminalV2) {
      captureCheck(held && options.owner, "capture-owner-required");
      await options.checkpoint?.("capture-terminal-before", {});
      const bytes = snapshot(await bridge.request<NativeSnapshot>("captureClosure", { expectedHead: value.acceptedHeadSha256, captureId: value.captureId,
        collector: value.collector, transport: value.transport, task: value.task, gaps: value.gaps, closedAt: value.closedAt, source: value.closureSource, loss: value.lossAfterSequence !== null }));
      captureCheck(bytes, "capture-terminal-unconfirmed"); await options.checkpoint?.("capture-terminal-published", {}); return bytes;
    }
    return { key, container, native, begin, end, binding, installation, read, catalog, publish, closure,
      async verify() { await bridge.request("verify"); verifyInstallation?.(); },
      async ownerAvailable(candidateKey = key) { return bridge.request<boolean>("captureLockAvailable", { key: candidateKey }); },
      async close() { try { await end(); } finally { await bridge.close(); } } };
  } catch (error) { try { await bridge.close(); } catch { throw new CaptureError("capture-native-cleanup-unconfirmed"); } throw error; }
}
export type CaptureStore = Awaited<ReturnType<typeof openCaptureStore>>;
