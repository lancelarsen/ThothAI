import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { constants, DatabaseSync } from "node:sqlite";
import { digestInstallationState, validateInstallationState, type InstallationState } from "../../contracts/src/installation.js";
import { contentOf, digestRecord, MAX_PREVIEW_ARTIFACTS, validateReconciliationRequest } from "../../contracts/src/reconciliation.js";
import { parseSyncState, SYNC_STATE_PATH } from "../../contracts/src/sync.js";
import { type MutationEdge, type MutationIntent, type TransactionRecord } from "./index.js";

export const TRANSACTION_STORE_FILENAME = "state.sqlite3";
const MAX_JOURNAL_BYTES = 96 * 1024 * 1024;
const MAX_INSTALLATION_BYTES = 12 * 1024 * 1024;
const MAX_MUTATION_BYTES = 3 * 1024 * 1024;
const MAX_RECORDS = 1000;
// One SHA-256 per frozen receipt plus the original binding budget.
const MAX_BINDING_BYTES = 65536 + MAX_RECORDS * 68 + 64;
// Keep both full-history readers within the existing physical read-only limit.
const MAX_STORE_BYTES = 256 * 1024 * 1024;
const RECOVERY_RESERVE_BYTES = 32 * 1024 * 1024;
const MAX_STAGED_INTENTS = 100000;
const identifier = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const same = (a: unknown, b: unknown): boolean => digestRecord(a) === digestRecord(b);
const exact = (value: object, keys: string[]): boolean => same(Object.keys(value).sort(),keys.sort());

export interface StoreBinding {
  canonicalProjectRoot: string;
  rootIdentity: string;
  storageRootIdentity: string;
  projectId?: string;
  checkoutId?: string;
}
export interface OpenTransactionStoreOptions {
  /** Explicit canonical private directory outside the project; never created here. */
  storageRoot: string;
  binding: StoreBinding;
  /** Caller holds a verified private-root lease AND checkout lock for this store's lifetime. */
  assertLease: () => void;
  /** Create-only candidate, ignored for an existing valid database. */
  initialInstallation?: unknown;
}
interface BoundIdentity extends Required<StoreBinding> {
  storageRoot: string;
  /** Only these exact terminal records can be read under their former paths. */
  frozenReceipts?: string[];
}
interface StoredMutation { transactionId: string; intent: MutationIntent; }
type Row = Record<string, unknown>;

export class TransactionStoreError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name = "TransactionStoreError"; }
}
const fail = (code: string, message: string): never => { throw new TransactionStoreError(code,message); };

const tables = {
  metadata: "CREATE TABLE metadata (id INTEGER PRIMARY KEY CHECK(id=1), schema_version INTEGER NOT NULL, binding_json TEXT NOT NULL) STRICT",
  installation: "CREATE TABLE installation (id INTEGER PRIMARY KEY CHECK(id=1), record_json TEXT NOT NULL, record_digest TEXT NOT NULL) STRICT",
  staged_mutations: "CREATE TABLE staged_mutations (token TEXT PRIMARY KEY, transaction_id TEXT NOT NULL, path TEXT NOT NULL, record_json TEXT NOT NULL, record_digest TEXT NOT NULL, UNIQUE(transaction_id,path)) STRICT",
  transactions: "CREATE TABLE transactions (transaction_id TEXT PRIMARY KEY, core_digest TEXT NOT NULL, record_json TEXT NOT NULL, record_digest TEXT NOT NULL, phase TEXT NOT NULL, direction TEXT NOT NULL) STRICT",
};
const edgeInfo: Record<MutationEdge,{from:string;to:string;direction:string}> = {
  "retain-original":{from:"before",to:"gap",direction:"forward"},
  "publish-replacement":{from:"gap",to:"after",direction:"forward"},
  "retain-replacement":{from:"after",to:"gap",direction:"rollback"},
  "restore-original":{from:"gap",to:"before",direction:"rollback"},
};

function encoded(value: unknown, limit: number): string {
  const json = JSON.stringify(value);
  if (typeof json !== "string" || Buffer.byteLength(json) > limit) return fail("record-limit", "The persisted record exceeds its byte limit.");
  return json;
}
function decoded(value: unknown, limit: number): unknown {
  if (typeof value !== "string" || Buffer.byteLength(value) > limit) return fail("store-corrupt", "Persisted record is not bounded JSON text.");
  try { return JSON.parse(value); }
  catch { return fail("store-corrupt", "Persisted record is malformed JSON."); }
}
function snapshot<T>(value: T, limit: number): T {
  let copy: T;
  try { copy = structuredClone(value); }
  catch { return fail("invalid-record", "Expected a cloneable data record."); }
  encoded(copy,limit);
  return copy;
}
function checkedState(value: unknown): InstallationState {
  const checked = validateInstallationState(value);
  if (!checked.valid) return fail("invalid-installation", "Installation state is malformed or unsupported.");
  encoded(checked.value,MAX_INSTALLATION_BYTES);
  return checked.value;
}
function within(parent: string, child: string): boolean {
  const path = relative(parent,child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

/** Build the exact post-rename baseline without granting any other artifact edits. */
export function renamedInstallation(value: InstallationState, newRoot: string): InstallationState {
  const state = checkedState(value);
  const previousRoot = state.canonicalProjectRoot;
  if (newRoot === previousRoot || dirname(newRoot) !== dirname(previousRoot) || resolve(newRoot) !== newRoot) {
    fail("rename-scope", "A rename requires distinct canonical sibling directories.");
  }
  state.canonicalProjectRoot = newRoot;
  const manifestPath = ".thoth/render-manifest.json";
  const manifest = state.artifacts.find(item => item.path.toLowerCase() === manifestPath);
  const sync = state.artifacts.find(item => item.path.toLowerCase() === SYNC_STATE_PATH);
  if (sync && !manifest) fail("rename-sync", "A synced installation requires its render manifest.");
  if (manifest) {
    if (manifest.path !== manifestPath || manifest.ownership !== "managed" || !manifest.baseline) return fail("rename-manifest", "Expected a managed render manifest baseline.");
    const raw = Buffer.from(manifest.baseline.contentBase64,"base64");
    const data = decoded(raw.toString("utf8"),MAX_INSTALLATION_BYTES);
    if (!data || typeof data !== "object" || Array.isArray(data)) return fail("rename-manifest","Invalid manifest baseline.");
    const {configurationDigest,...configuration} = data as Record<string,unknown>;
    if (configuration.recordType !== "codex-render-manifest" || configuration.projectRoot !== previousRoot ||
        configuration.projectId !== state.projectId || configurationDigest !== digestRecord(configuration) ||
        !raw.equals(Buffer.from(JSON.stringify({...configuration,configurationDigest},null,2)+"\n"))) {
      fail("rename-manifest", "Render manifest scope, format or configuration digest differs from the pinned baseline.");
    }
    configuration.projectRoot = newRoot;
    const nextDigest = digestRecord(configuration);
    const nextManifest = contentOf(Buffer.from(JSON.stringify({...configuration,configurationDigest:nextDigest},null,2)+"\n"));
    if (sync) {
      if (sync.path !== SYNC_STATE_PATH || sync.ownership !== "managed" || !sync.baseline) return fail("rename-sync", "Expected a managed sync state baseline.");
      const bytes = Buffer.from(sync.baseline.contentBase64,"base64");
      const current = parseSyncState(decoded(bytes.toString("utf8"),MAX_INSTALLATION_BYTES));
      const control = current.assets.find(item => item.id === "control.render-manifest");
      if (current.projectId !== state.projectId || current.release.version !== state.installedVersion ||
          current.configurationDigest !== configurationDigest || control?.upstreamSha256 !== manifest.baseline.sha256 ||
          !bytes.equals(Buffer.from(JSON.stringify(current,null,2)+"\n"))) {
        fail("rename-sync", "Sync state scope, format or manifest fingerprints differ from the pinned baseline.");
      }
      const assets = current.assets.map(item => item === control ? {...item,upstreamSha256:nextManifest.sha256} : item);
      const nextSync = parseSyncState({...current,configurationDigest:nextDigest,assets});
      sync.baseline = contentOf(Buffer.from(JSON.stringify(nextSync,null,2)+"\n"));
    }
    manifest.baseline = nextManifest;
  }
  return checkedState(state);
}
function regularIfPresent(path: string): boolean {
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) return fail("unsafe-store-path", "Database and recovery sidecars must be ordinary singly linked files.");
    if (process.platform !== "win32" && ((stat.mode & 0o077) !== 0 || stat.uid !== process.getuid!())) {
      return fail("unsafe-store-permissions", "The database and recovery sidecars must be owned by the current user with no group or other access.");
    }
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}
function readOnlyDatabaseFingerprint(path: string): string {
  if (!regularIfPresent(path)) fail("store-missing", "Read-only binding requires an existing database.");
  for (const suffix of ["-journal","-wal","-shm"]) if (regularIfPresent(path+suffix)) fail("store-recovery-required", "Read-only binding refuses every recovery sidecar; no recovery or repair was attempted.");
  const handle = openSync(path,"r");
  try {
    const before = fstatSync(handle), header = Buffer.alloc(100);
    if (before.size > MAX_STORE_BYTES) fail("store-readonly-bound", "Read-only binding database exceeds its 256 MiB inspection limit.");
    if (!before.isFile() || before.nlink !== 1 || readSync(handle,header,0,100,0) !== 100 || !header.subarray(0,16).equals(Buffer.from("SQLite format 3\0")) || header[18] !== 1 || header[19] !== 1) fail("store-readonly-format", "Read-only binding requires a complete rollback-format SQLite database.");
    const after = fstatSync(handle), named = lstatSync(path);
    const stamp = (stat: typeof before) => [stat.dev,stat.ino,stat.size,stat.mtimeMs,stat.ctimeMs];
    if (JSON.stringify(stamp(before)) !== JSON.stringify(stamp(after)) || JSON.stringify(stamp(after)) !== JSON.stringify(stamp(named))) fail("store-readonly-drift", "Database changed during read-only inspection.");
    return JSON.stringify([...stamp(after),header.toString("hex")]);
  } finally { closeSync(handle); }
}
function validateIntent(value: MutationIntent): MutationIntent {
  const intent = snapshot(value,MAX_MUTATION_BYTES);
  if (!intent || !exact(intent,["path","before","after","token"]) || typeof intent.token !== "string" || !identifier.test(intent.token)) return fail("invalid-intent", "Mutation intent or staging token is invalid.");
  for (const observation of [intent.before,intent.after]) {
    if (!observation || !exact(observation,["content","identity"]) || (observation.content === null ? observation.identity !== null : typeof observation.identity !== "string" || !observation.identity || observation.identity.length > 256)) return fail("invalid-intent", "Mutation content and object identity must agree.");
  }
  const checked = validateReconciliationRequest({schemaVersion:1,recordType:"reconciliation-request",projectId:"store",checkoutId:"store",taskId:"store",fromVersion:null,toVersion:"store",artifacts:[{path:intent.path,ownership:"managed",baseline:intent.before.content,incoming:intent.after.content}]});
  if (!checked.valid) return fail("invalid-intent", "Mutation path or exact bytes are invalid.");
  return intent;
}

/**
 * Helper-only private storage, not an application database or an authentication
 * boundary against malicious same-user processes. The caller supplies native
 * root/lock protection; fingerprints detect inconsistency, not authenticity.
 * Each synchronous method commits one short SQLite transaction before returning.
 */
export class TransactionStore {
  readonly databasePath: string;
  private readonly db: DatabaseSync;
  private readonly bound: BoundIdentity;
  private readonly frozen = new Set<string>();
  private readonly assertLease: () => void;
  private closed = false;

  constructor(options: OpenTransactionStoreOptions, private readonly access: "read-write" | "read-only" = "read-write") {
    if (typeof options.assertLease !== "function") fail("missing-lease", "A verified private-root lease and checkout lock are required.");
    this.assertLease = options.assertLease;
    this.assertLease();
    const binding = snapshot(options.binding,65536);
    if (!binding || !exact(binding,["canonicalProjectRoot","rootIdentity","storageRootIdentity",...("projectId" in binding ? ["projectId"] : []),...("checkoutId" in binding ? ["checkoutId"] : [])])) fail("invalid-binding", "Unknown or missing store binding fields.");
    const scope = checkedState({schemaVersion:1,recordType:"installation-state",projectId:binding.projectId ?? "binding",checkoutId:binding.checkoutId ?? "binding",canonicalProjectRoot:binding.canonicalProjectRoot,rootIdentity:binding.rootIdentity,revision:0,lastTransactionId:null,installedVersion:null,artifacts:[]});
    if (typeof binding.storageRootIdentity !== "string" || !binding.storageRootIdentity || binding.storageRootIdentity.length > 256 || /[\u0000-\u001f\u007f-\u009f]/u.test(binding.storageRootIdentity)) fail("invalid-binding", "A verified private storage root identity is required.");
    if (!isAbsolute(options.storageRoot) || resolve(options.storageRoot) !== options.storageRoot || within(scope.canonicalProjectRoot,options.storageRoot) || within(options.storageRoot,scope.canonicalProjectRoot)) fail("storage-overlap", "Storage must be an explicitly selected canonical directory disjoint from the project.");
    const root = lstatSync(options.storageRoot);
    if (!root.isDirectory() || root.isSymbolicLink()) fail("unsafe-store-path", "Storage root must be the caller's verified ordinary directory.");
    if (process.platform !== "win32" && ((root.mode & 0o077) !== 0 || root.uid !== process.getuid!())) fail("unsafe-store-permissions", "The private storage directory must be owned by the current user with no group or other access.");
    this.databasePath = join(options.storageRoot,TRANSACTION_STORE_FILENAME);
    const existing = regularIfPresent(this.databasePath);
    const journalExists = regularIfPresent(`${this.databasePath}-journal`);
    const walExists = regularIfPresent(`${this.databasePath}-wal`), shmExists = regularIfPresent(`${this.databasePath}-shm`);
    if (this.access === "read-only") readOnlyDatabaseFingerprint(this.databasePath);
    if (walExists || shmExists || (!existing && journalExists)) fail("unexpected-store-files", "Unexpected SQLite recovery files require explicit diagnosis; storage will not be initialized.");
    if (existing && lstatSync(this.databasePath).size === 0) fail("store-uninitialized", "An existing empty database is not a missing store and will not be initialized.");
    const initial = existing ? null : checkedState(options.initialInstallation);
    if (initial && (initial.canonicalProjectRoot !== scope.canonicalProjectRoot || initial.rootIdentity !== scope.rootIdentity || (binding.projectId !== undefined && initial.projectId !== binding.projectId) || (binding.checkoutId !== undefined && initial.checkoutId !== binding.checkoutId))) fail("binding-mismatch", "Initial installation does not match the observed checkout binding.");
    // SQLite inherits these private creation permissions without changing the process umask.
    if (!existing && process.platform !== "win32") closeSync(openSync(this.databasePath, "wx", 0o600));
    this.db = new DatabaseSync(this.databasePath,{readOnly:this.access === "read-only",allowExtension:false,defensive:true,enableDoubleQuotedStringLiterals:false,enableForeignKeyConstraints:true,allowBareNamedParameters:false,allowUnknownNamedParameters:false,timeout:0,limits:{length:MAX_JOURNAL_BYTES+1024*1024,sqlLength:32768,attach:0,variableNumber:32}});
    try {
      this.db.exec("PRAGMA trusted_schema=OFF; PRAGMA synchronous=FULL; PRAGMA mmap_size=0; PRAGMA temp_store=MEMORY;");
      if (this.access === "read-only") {
        this.db.exec("PRAGMA query_only=ON;");
        if (this.db.prepare("PRAGMA query_only").get()?.query_only !== 1) fail("store-configuration", "Read-only query guard is unavailable.");
        let compileCount = 0;
        for (const row of this.db.prepare("PRAGMA compile_options").iterate()) if (++compileCount > 256 || row.compile_options === "TEMP_STORE=0") fail("store-configuration", "Read-only binding requires a bounded SQLite build permitting memory-only temporary storage.");
        this.db.exec("BEGIN DEFERRED;");
      }
      if (existing && this.db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete") fail("store-configuration", "An existing database has an unsupported journal mode; it will not be converted.");
      if (!existing) this.db.exec("PRAGMA journal_mode=DELETE;");
      if (this.db.prepare("PRAGMA synchronous").get()?.synchronous !== 2 || this.db.prepare("PRAGMA journal_mode").get()?.journal_mode !== "delete" || this.db.prepare("PRAGMA trusted_schema").get()?.trusted_schema !== 0 || this.db.prepare("PRAGMA mmap_size").get()?.mmap_size !== 0 || this.db.prepare("PRAGMA temp_store").get()?.temp_store !== 2) fail("store-configuration", "Required SQLite journal and schema settings were not applied.");
      if (!existing) {
        const bound: BoundIdentity = {...binding,projectId:initial!.projectId,checkoutId:initial!.checkoutId,storageRoot:options.storageRoot};
        this.write(() => {
          for (const sql of Object.values(tables)) this.db.exec(sql);
          this.db.exec("PRAGMA user_version=1;");
          this.db.prepare("INSERT INTO metadata VALUES (1,1,?)").run(encoded(bound,65536));
          this.db.prepare("INSERT INTO installation VALUES (1,?,?)").run(encoded(initial,MAX_INSTALLATION_BYTES),digestInstallationState(initial));
        });
      }
      if (this.db.prepare("PRAGMA user_version").get()?.user_version !== 1) fail("unsupported-store-version", "Only private store schema version 1 is supported.");
      const schema = this.db.prepare("SELECT name,type,tbl_name,sql FROM sqlite_schema ORDER BY name LIMIT 8").all();
      const expectedIndexes: Record<string,string> = {sqlite_autoindex_staged_mutations_1:"staged_mutations",sqlite_autoindex_staged_mutations_2:"staged_mutations",sqlite_autoindex_transactions_1:"transactions"};
      if (schema.length !== Object.keys(tables).length+Object.keys(expectedIndexes).length || schema.some(row => row.type === "table"
        ? !Object.hasOwn(tables,row.name as string) || row.sql !== tables[row.name as keyof typeof tables]
        : row.type !== "index" || !Object.hasOwn(expectedIndexes,row.name as string) || row.sql !== null || row.tbl_name !== expectedIndexes[row.name as string])) fail("store-corrupt", "The store schema is missing, changed, or contains unexpected objects.");
      if (this.db.prepare("PRAGMA quick_check(1)").get()?.quick_check !== "ok") fail("store-corrupt", "SQLite reports an inconsistent database.");
      const meta = this.db.prepare("SELECT schema_version,binding_json FROM metadata WHERE id=1").get();
      if (!meta || meta.schema_version !== 1) fail("unsupported-store-version", "Private store metadata is missing or unsupported.");
      const bound = decoded(meta!.binding_json,MAX_BINDING_BYTES) as BoundIdentity;
      if (!bound || !exact(bound,["canonicalProjectRoot","rootIdentity","storageRootIdentity","projectId","checkoutId","storageRoot",...(Object.hasOwn(bound,"frozenReceipts")?["frozenReceipts"]:[])]) || bound.storageRoot !== options.storageRoot || bound.storageRootIdentity !== binding.storageRootIdentity || bound.canonicalProjectRoot !== binding.canonicalProjectRoot || bound.rootIdentity !== binding.rootIdentity || (binding.projectId !== undefined && bound.projectId !== binding.projectId) || (binding.checkoutId !== undefined && bound.checkoutId !== binding.checkoutId)) fail("binding-mismatch", "Private storage belongs to another project, checkout, or filesystem root.");
      if (bound.frozenReceipts !== undefined) {
        const receipts = bound.frozenReceipts;
        if (!Array.isArray(receipts) || receipts.length > MAX_RECORDS || receipts.some(hash => typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash))) {
          fail("store-corrupt","Invalid frozen receipt index.");
        }
        for (const hash of receipts) this.frozen.add(hash);
        if (this.frozen.size !== receipts.length) fail("store-corrupt","Duplicate frozen receipt.");
      }
      this.bound = bound;
      this.db.setAuthorizer((action,table,functionName,database,origin) => {
        if (origin !== null || database !== null && database !== "main") return constants.SQLITE_DENY;
        if (action === constants.SQLITE_PRAGMA && this.access === "read-write" && functionName === null && (table === "page_count" || table === "page_size")) return constants.SQLITE_OK;
        if (action === constants.SQLITE_SELECT || action === constants.SQLITE_TRANSACTION && this.access === "read-write") return constants.SQLITE_OK;
        if (this.access === "read-only" && [constants.SQLITE_INSERT,constants.SQLITE_UPDATE].includes(action)) return constants.SQLITE_DENY;
        if ([constants.SQLITE_READ,constants.SQLITE_INSERT,constants.SQLITE_UPDATE].includes(action) && table !== null && Object.hasOwn(tables,table)) return constants.SQLITE_OK;
        if (action === constants.SQLITE_FUNCTION && (functionName === "count" || this.access === "read-only" && functionName === "length")) return constants.SQLITE_OK;
        return constants.SQLITE_DENY;
      });
      this.readInstallation();
      this.pendingTransactions();
    } catch (error) { this.db.close(); throw error; }
  }

  private active(): void { if (this.closed) fail("store-closed", "Transaction storage is closed."); this.assertLease(); }
  private write<T>(operation: () => T): T {
    this.active();
    if (this.access === "read-only") fail("store-readonly", "Read-only binding cannot mutate installation storage.");
    this.db.exec("BEGIN IMMEDIATE;");
    try { const result = operation(); this.active(); this.db.exec("COMMIT;"); return result; }
    catch (error) { if (this.db.isTransaction) this.db.exec("ROLLBACK;"); throw error; }
  }
  /** Check uncommitted growth before admitting new work. Never gate an existing recovery on reserve. */
  private checkAdmissionCapacity(): void {
    const pages = Number(this.db.prepare("PRAGMA main.page_count").get()?.page_count);
    const size = Number(this.db.prepare("PRAGMA main.page_size").get()?.page_size);
    const bytes = Math.max(pages * size, lstatSync(this.databasePath).size);
    if (!Number.isSafeInteger(bytes) || pages < 1 || size < 1 || bytes > MAX_STORE_BYTES - RECOVERY_RESERVE_BYTES) {
      fail("record-limit", "New transaction exceeds the private storage limit including the 32 MiB recovery reserve. Retained history was preserved.");
    }
  }
  private state(value: unknown, root = this.bound.canonicalProjectRoot): InstallationState {
    const state = checkedState(value);
    if (state.canonicalProjectRoot !== root) fail("binding-mismatch","Installation differs from the store's pinned checkout path.");
    for (const key of ["projectId","checkoutId","rootIdentity"] as const) if (state[key] !== this.bound[key]) fail("binding-mismatch", "Installation differs from the store's pinned checkout identity.");
    return state;
  }
  readInstallation(): InstallationState {
    this.active();
    const row = this.db.prepare("SELECT record_json,record_digest FROM installation WHERE id=1").get();
    if (!row) return fail("store-corrupt", "Installation state is missing; the store will not be reseeded.");
    const state = this.state(decoded(row.record_json,MAX_INSTALLATION_BYTES));
    if (row.record_digest !== digestInstallationState(state)) return fail("store-corrupt", "Installation fingerprint does not match its saved record.");
    return state;
  }
  registerMutation(transactionId: string, value: MutationIntent): void {
    if (typeof transactionId !== "string" || !identifier.test(transactionId)) fail("invalid-record", "Invalid transaction identifier.");
    const intent = validateIntent(value);
    this.write(() => {
      const existing = this.db.prepare("SELECT transaction_id,path,record_json,record_digest FROM staged_mutations WHERE token=?").get(intent.token);
      if (existing) {
        const retained = this.mutationRow(existing);
        if (retained.transactionId !== transactionId || !same(retained.intent,intent)) fail("immutable-intent", "A retained staging token cannot be rebound or rewritten.");
        return;
      }
      if (this.db.prepare("SELECT 1 AS found FROM transactions WHERE transaction_id=?").get(transactionId)) fail("immutable-intent", "Prepared transaction staging cannot be extended.");
      if (Number(this.db.prepare("SELECT count(*) AS count FROM staged_mutations WHERE transaction_id=?").get(transactionId)?.count) >= MAX_PREVIEW_ARTIFACTS) fail("record-limit", `A transaction cannot exceed ${MAX_PREVIEW_ARTIFACTS} staged mutations.`);
      if (Number(this.db.prepare("SELECT count(*) AS count FROM staged_mutations").get()?.count) >= MAX_STAGED_INTENTS) fail("record-limit", "Private retained and orphan staging limit exceeded; no recovery records were removed.");
      this.db.prepare("INSERT INTO staged_mutations VALUES (?,?,?,?,?)").run(intent.token,transactionId,intent.path,encoded(intent,MAX_MUTATION_BYTES),digestRecord(intent));
      this.checkAdmissionCapacity();
    });
  }
  private mutationRow(row: Row): StoredMutation {
    const intent = validateIntent(decoded(row.record_json,MAX_MUTATION_BYTES) as MutationIntent);
    if (typeof row.transaction_id !== "string" || !identifier.test(row.transaction_id) || row.path !== intent.path || row.record_digest !== digestRecord(intent)) return fail("store-corrupt", "Retained staging metadata differs from its exact intent.");
    return {transactionId:row.transaction_id,intent};
  }
  loadMutation(token: string): StoredMutation {
    this.active();
    const row = this.db.prepare("SELECT transaction_id,path,record_json,record_digest FROM staged_mutations WHERE token=?").get(token);
    if (!row) return fail("unknown-intent", "The staging token is not registered in this private store.");
    const saved = this.mutationRow(row);
    if (saved.intent.token !== token) return fail("store-corrupt", "Staging token differs from its saved record.");
    return saved;
  }
  private record(value: TransactionRecord, frozen = false): TransactionRecord {
    const record = snapshot(value,MAX_JOURNAL_BYTES);
    if (!record || !exact(record,["schemaVersion","recordType","core","coreDigest","progress","direction","phase","conflict",...(record.schemaVersion===3?['forwardPublished']:[])]) || ![2,3].includes(record.schemaVersion) || record.recordType !== "update-transaction" || !["forward","rollback"].includes(record.direction) || !["prepared","running","conflict","complete"].includes(record.phase) || !(record.conflict === null || typeof record.conflict === "string" && record.conflict.length <= 8192)) return fail("invalid-journal", "Journal envelope is invalid or unsupported.");
    if(record.schemaVersion===3&&(typeof record.forwardPublished!=='boolean'||record.phase==='prepared'&&record.forwardPublished||record.phase==='complete'&&record.direction==='forward'&&!record.forwardPublished))return fail('invalid-journal','Invalid publication provenance.');
    const core = record.core;
    if (!core || !exact(core,["transactionId","planDigest","plan","readSet","before","after","rollback","mutations"]) || typeof core.transactionId !== "string" || !identifier.test(core.transactionId) || record.coreDigest !== digestRecord(core) || !Array.isArray(core.mutations) || core.mutations.length > MAX_PREVIEW_ARTIFACTS || !Array.isArray(core.readSet) || core.readSet.length > MAX_PREVIEW_ARTIFACTS) return fail("invalid-journal", "Prepared journal core is invalid or inconsistent.");
    if (frozen && record.phase !== "complete") fail("store-corrupt", "A pre-rename receipt must remain complete.");
    const root = frozen ? core.before?.canonicalProjectRoot : this.bound.canonicalProjectRoot;
    const before = this.state(core.before,root), after = this.state(core.after,root), rollback = this.state(core.rollback,root);
    if (after.revision !== before.revision+1 || rollback.revision !== before.revision+2 || after.lastTransactionId !== core.transactionId || rollback.lastTransactionId !== core.transactionId || !same({...rollback,revision:before.revision,lastTransactionId:before.lastTransactionId},before)) fail("invalid-journal", "Prepared installation generations are inconsistent.");
    const plan = core.plan;
    if (!plan || !exact(plan,["schemaVersion","recordType","projectRoot","projectId","checkoutId","taskId","fromVersion","toVersion","requestDigest","planDigest","status","artifacts","limitations"]) || ![1,2,3,4].includes(plan.schemaVersion) || plan.recordType !== "reconciliation-preview" || plan.status !== "clean" || !Array.isArray(plan.artifacts) || !Array.isArray(plan.limitations) || !plan.limitations.every(item => typeof item === "string") || core.planDigest !== plan.planDigest || plan.projectRoot !== root || plan.projectId !== this.bound.projectId || plan.checkoutId !== this.bound.checkoutId || plan.fromVersion !== before.installedVersion || plan.toVersion !== after.installedVersion) fail("invalid-journal", "Retained plan differs from its pinned checkout or generations.");
    const {planDigest,...planBody} = plan;
    if (planDigest !== digestRecord(planBody)) fail("invalid-journal", "Retained preview fingerprint does not match.");
    for (const artifact of plan.artifacts) {
      const fields = ["path","ownership","baseline","incoming","local","action","status","proposal","conflict","reason"];
      if (plan.schemaVersion >= 2 && artifact && Object.hasOwn(artifact,"routing")) fields.push("routing");
      if (plan.schemaVersion === 3 && artifact && Object.hasOwn(artifact,"seed")) fields.push("seed");
      if (plan.schemaVersion === 4 && artifact && Object.hasOwn(artifact,"detach")) fields.push("detach");
      if (!artifact || !exact(artifact,fields)) fail("invalid-journal", "Retained artifact fields differ from their preview schema.");
    }
    const request = validateReconciliationRequest({schemaVersion:plan.schemaVersion,recordType:"reconciliation-request",projectId:plan.projectId,checkoutId:plan.checkoutId,taskId:plan.taskId,fromVersion:plan.fromVersion,toVersion:plan.toVersion,artifacts:plan.artifacts.map(({path,ownership,baseline,incoming,...rest}) => ({path,ownership,baseline,incoming,...(Object.hasOwn(rest,"routing")?{routing:rest.routing}:{}),...(Object.hasOwn(rest,"seed")?{seed:rest.seed}:{}),...(Object.hasOwn(rest,"detach")?{detach:rest.detach}:{})}))});
    if (!request.valid || plan.requestDigest !== digestRecord(request.value) || core.readSet.length !== plan.artifacts.length || Object.keys(core.mutations).length !== core.mutations.length || Object.keys(core.readSet).length !== core.readSet.length) fail("invalid-journal", "Retained request or read-set scope is inconsistent.");
    for (const [index,input] of core.readSet.entries()) {
      if (!input || !exact(input,["path","before"]) || input.path !== plan.artifacts[index]!.path || !same(input.before?.content,plan.artifacts[index]!.local)) fail("invalid-journal", "Read-set observations differ from the retained plan.");
      validateIntent({path:input.path,before:input.before,after:{content:null,identity:null},token:"validation"});
    }
    if (!Array.isArray(record.progress) || record.progress.length !== core.mutations.length || Object.keys(record.progress).length !== record.progress.length) fail("invalid-journal", "Journal progress does not cover every mutation.");
    const tokens = new Set<string>(); let pending = 0;
    for (const [index,raw] of core.mutations.entries()) {
      const mutation = validateIntent(raw), progress = record.progress[index]!;
      if (tokens.has(mutation.token)) fail("invalid-journal", "Staging tokens cannot be shared by mutations.");
      tokens.add(mutation.token);
      if (!progress || !exact(progress,["path","position","pending"]) || progress.path !== mutation.path || !["before","gap","after"].includes(progress.position)) fail("invalid-journal", "Mutation progress has invalid path or position.");
      if (progress.pending !== null) {
        if (typeof progress.pending !== "string" || !Object.hasOwn(edgeInfo,progress.pending)) fail("invalid-journal", "Unknown pending move edge.");
        const edge = edgeInfo[progress.pending];
        if (++pending > 1 || edge.from !== progress.position || edge.direction === "rollback" && record.direction !== "rollback") fail("invalid-journal", "Pending move does not match its acknowledged position or requested direction.");
      }
      if (record.phase === "prepared" && (record.direction !== "forward" || progress.position !== "before" || progress.pending !== null)) fail("invalid-journal", "Prepared journals cannot contain file progress.");
      if (record.phase === "complete" && (progress.position !== (record.direction === "forward" ? "after" : "before") || progress.pending !== null)) fail("invalid-journal", "Completed journals need fully acknowledged final positions.");
      const staged = this.loadMutation(mutation.token);
      if (staged.transactionId !== core.transactionId || !same(staged.intent,mutation)) fail("immutable-intent", "Journal intent differs from privately registered staging.");
    }
    if (record.phase === "prepared" && record.direction !== "forward") fail("invalid-journal", "Prepared journals must start forward.");
    return record;
  }
  private recordRow(row: Row): TransactionRecord {
    const record = this.record(decoded(row.record_json,MAX_JOURNAL_BYTES) as TransactionRecord,this.frozen.has(row.record_digest as string));
    if (row.transaction_id !== record.core.transactionId || row.core_digest !== record.coreDigest || row.record_digest !== digestRecord(record) || row.phase !== record.phase || row.direction !== record.direction) return fail("store-corrupt", "Saved journal indexes/fingerprints differ from the record.");
    return record;
  }
  loadTransaction(transactionId: string): TransactionRecord {
    this.active();
    const row = this.db.prepare("SELECT * FROM transactions WHERE transaction_id=?").get(transactionId);
    if (!row) return fail("unknown-transaction", "No private transaction journal exists for that identifier.");
    return this.recordRow(row);
  }
  pendingTransactions(): string[] {
    this.active();
    if (this.access === "read-only") {
      let count = 0, bytes = 0;
      for (const row of this.db.prepare("SELECT length(CAST(record_json AS BLOB)) AS bytes FROM transactions ORDER BY transaction_id LIMIT 1001").iterate()) {
        if (++count > MAX_RECORDS || typeof row.bytes !== "number" || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || (bytes += row.bytes) > MAX_STORE_BYTES) fail("store-readonly-bound", "Read-only transaction receipt inventory exceeds its 256 MiB aggregate bound.");
      }
    }
    this.active();
    // Validate indexes against every retained record, so corrupt phase metadata
    // cannot silently hide unfinished work from a WHERE phase filter.
    const pending: string[] = []; let count = 0;
    const missing = new Set(this.frozen);
    for (const row of this.db.prepare("SELECT * FROM transactions ORDER BY transaction_id LIMIT 1001").iterate()) {
      if (++count > MAX_RECORDS) fail("record-limit", "Private transaction receipt limit exceeded.");
      const record = this.recordRow(row);
      missing.delete(row.record_digest as string);
      if (record.phase !== "complete") pending.push(record.core.transactionId);
    }
    if (missing.size) fail("store-corrupt","A pre-rename transaction receipt is missing or changed.");
    return pending;
  }
  private transition(previous: TransactionRecord, next: TransactionRecord): void {
    if(previous.schemaVersion!==next.schemaVersion||previous.schemaVersion===3&&next.schemaVersion===3&&previous.forwardPublished!==next.forwardPublished)fail('immutable-publication','Only atomic generation publication may issue journal publication provenance.');
    if (!same(previous.core,next.core) || previous.coreDigest !== next.coreDigest) fail("immutable-core", "Prepared transaction core cannot be replaced.");
    if (previous.direction === "rollback" && next.direction !== "rollback") fail("invalid-transition", "A durable rollback request cannot resume forward.");
    const directionChanged = previous.direction !== next.direction;
    if (directionChanged && (next.phase !== "running" || !same(previous.progress,next.progress))) fail("invalid-transition", "A rollback request must retain the exact unresolved progress.");
    if (previous.phase === "complete" && !same(previous,next) && !directionChanged) fail("immutable-receipt", "Completed receipts cannot be rewritten as unfinished work.");
    let changes = 0;
    for (const [index,before] of previous.progress.entries()) {
      const after = next.progress[index]!;
      if (same(before,after)) continue;
      if (++changes > 1 || directionChanged) fail("invalid-transition", "Persist only one move edge or acknowledgment at a time.");
      if (before.pending === null) {
        if (after.pending === null || after.position !== before.position || edgeInfo[after.pending].direction !== next.direction) fail("invalid-transition", "A new pending edge must match the requested direction and acknowledged position.");
      } else {
        const edge = edgeInfo[before.pending];
        const cancelled = next.direction === "rollback" && edge.direction === "forward" && after.position === before.position;
        if (after.pending !== null || !(after.position === edge.to || cancelled)) fail("invalid-transition", "Resolve the retained pending edge before any later move.");
      }
    }
    if (next.phase === "prepared" && !same(previous,next)) fail("invalid-transition", "An existing journal cannot return to preparation.");
  }
  saveTransaction(value: TransactionRecord): void {
    this.active();
    const record = this.record(value);
    this.write(() => {
      const existing = this.db.prepare("SELECT * FROM transactions WHERE transaction_id=?").get(record.core.transactionId);
      const currentDigest = digestInstallationState(this.readInstallation());
      if (existing) {
        const previous = this.recordRow(existing);
        if (this.frozen.has(existing.record_digest as string)) fail("immutable-receipt", "Transactions from before a rename cannot be reopened.");
        this.transition(previous,record);
        if (previous.phase === "complete" && previous.direction !== record.direction && currentDigest !== digestInstallationState(previous.core.after)) fail("state-cas-conflict", "A superseded receipt cannot be reopened for rollback.");
      } else {
        if(record.schemaVersion===3&&record.forwardPublished)fail('invalid-transition','New preparation cannot claim prior publication.');
        if (record.phase !== "prepared" || this.pendingTransactions().length || currentDigest !== digestInstallationState(record.core.before)) fail("invalid-transition", "New preparation requires the exact current generation and no unfinished transaction.");
        if (Number(this.db.prepare("SELECT count(*) AS count FROM transactions").get()?.count) >= MAX_RECORDS) fail("record-limit", "Private transaction receipt limit exceeded.");
      }
      if (record.phase === "complete" && currentDigest !== digestInstallationState(record.direction === "forward" ? record.core.after : record.core.rollback)) fail("invalid-transition", "Completion requires the corresponding published installation generation.");
      this.db.prepare("INSERT INTO transactions VALUES (?,?,?,?,?,?) ON CONFLICT(transaction_id) DO UPDATE SET record_json=excluded.record_json,record_digest=excluded.record_digest,phase=excluded.phase,direction=excluded.direction").run(record.core.transactionId,record.coreDigest,encoded(record,MAX_JOURNAL_BYTES),digestRecord(record),record.phase,record.direction);
      if (!existing) this.checkAdmissionCapacity();
    });
  }
  commitInstallation(expectedDigest: string, value: InstallationState): void {
    this.active();
    const state = this.state(value);
    this.write(() => {
      const current = this.readInstallation();
      if (digestInstallationState(current) !== expectedDigest) fail("state-cas-conflict", "Installation generation changed before publication.");
      if (state.lastTransactionId === null) fail("invalid-transition", "A published generation must name its prepared transaction.");
      const record = this.loadTransaction(state.lastTransactionId!);
      const target = record.direction === "forward" ? record.core.after : record.core.rollback;
      const allowed = record.direction === "forward" ? [record.core.before] : [record.core.before,record.core.after];
      if (record.phase !== "running" || !same(state,target) || !allowed.some(item => same(item,current)) || record.progress.some(item => item.pending !== null || item.position !== (record.direction === "forward" ? "after" : "before"))) fail("invalid-transition", "Generation publication requires its exact running journal and acknowledged final progress.");
      this.db.prepare("UPDATE installation SET record_json=?,record_digest=? WHERE id=1 AND record_digest=?").run(encoded(state,MAX_INSTALLATION_BYTES),digestInstallationState(state),expectedDigest);
      const published:TransactionRecord={...record,schemaVersion:3,forwardPublished:record.direction==='forward'||record.schemaVersion===3&&record.forwardPublished||record.schemaVersion===2&&same(current,record.core.after)};
      this.db.prepare('UPDATE transactions SET record_json=?,record_digest=? WHERE transaction_id=?').run(encoded(published,MAX_JOURNAL_BYTES),digestRecord(published),record.core.transactionId);
    });
  }
  /** Validated historical generations; ambiguous old rollback is not acceptance. */
  publicationHistory():{accepted:InstallationState[];ambiguous:InstallationState[]} {
    this.active();const accepted=new Map<string,InstallationState>(),ambiguous=new Map<string,InstallationState>();
    const add=(map:Map<string,InstallationState>,state:InstallationState)=>map.set(digestInstallationState(state),state);
    add(accepted,this.readInstallation());let count=0,total=0;
    for(const row of this.db.prepare('SELECT * FROM transactions ORDER BY transaction_id LIMIT 1001').iterate()){
      if(++count>MAX_RECORDS)fail('record-limit','Publication history exceeds its receipt bound.');
      if(typeof row.record_json!=='string'||(total+=Buffer.byteLength(row.record_json))>MAX_STORE_BYTES)fail('record-limit','Publication history exceeds its 256 MiB read bound.');
      const record=this.recordRow(row);add(accepted,record.core.before);
      if(record.schemaVersion===3?record.forwardPublished:record.direction==='forward'&&record.phase==='complete')add(accepted,record.core.after);
      else if(record.schemaVersion===2&&record.direction==='rollback')add(ambiguous,record.core.after);
    }
    for(const digest of accepted.keys())ambiguous.delete(digest);
    return {accepted:[...accepted.values()],ambiguous:[...ambiguous.values()]};
  }
  /** Closing releases SQLite resources even after the caller's native lease was lost. */
  close(): void { if (!this.closed) { this.db.close(); this.closed = true; } }

  /** The caller holds the native lease on the renamed directory and its existing vault.
   * Use its observed identities, never IDs inferred from a new path or a copied marker.
   * The checkout's file operations and their recovery receipt belong to the caller.
   */
  static rebind(
    options: Omit<OpenTransactionStoreOptions,"initialInstallation">,
    request: {previousRoot:string;expectedDigest:string},
  ): InstallationState {
    const {storageRoot,assertLease} = options;
    const {previousRoot,expectedDigest} = request;
    const binding = snapshot(options.binding,65536);
    const newRoot = binding.canonicalProjectRoot;
    if (!binding.projectId || !binding.checkoutId || within(newRoot,storageRoot) || within(storageRoot,newRoot)) {
      fail("rename-scope","Specify both original IDs and a destination disjoint from private storage.");
    }
    const store = new TransactionStore({storageRoot,binding:{...binding,canonicalProjectRoot:previousRoot},assertLease});
    try {
      return store.write(() => {
        const current = store.readInstallation();
        if (digestInstallationState(current) !== expectedDigest) fail("state-cas-conflict","The reviewed installation changed before rename.");
        if (store.pendingTransactions().length) fail("rename-pending","Resolve pending transactions before renaming the checkout.");
        const next = renamedInstallation(current,newRoot);
        const frozenReceipts = store.db.prepare("SELECT record_digest FROM transactions ORDER BY transaction_id LIMIT 1001").all().map(row => row.record_digest as string);
        const updated = {...store.bound,canonicalProjectRoot:newRoot,frozenReceipts};
        store.db.prepare("UPDATE metadata SET binding_json=? WHERE id=1").run(encoded(updated,MAX_BINDING_BYTES));
        store.db.prepare("UPDATE installation SET record_json=?,record_digest=? WHERE id=1").run(encoded(next,MAX_INSTALLATION_BYTES),digestInstallationState(next));
        store.checkAdmissionCapacity();
        return next;
      });
    } finally { store.close(); }
  }
}

export const rebindTransactionStore = TransactionStore.rebind;

export function openTransactionStore(options: OpenTransactionStoreOptions): TransactionStore { return new TransactionStore(options); }

/** Existing-only bounded snapshot. Caller keeps the verified native roots and checkout lock held. */
export function readTransactionBinding(options: Omit<OpenTransactionStoreOptions,"initialInstallation">): {installation: InstallationState; pendingTransactionIds: string[]} {
  if (typeof options.assertLease !== "function") fail("missing-lease", "Read-only binding requires a verified held lease.");
  options.assertLease();
  if (!isAbsolute(options.storageRoot) || resolve(options.storageRoot) !== options.storageRoot || within(options.binding.canonicalProjectRoot,options.storageRoot) || within(options.storageRoot,options.binding.canonicalProjectRoot)) fail("storage-overlap", "Read-only storage must be an explicit canonical disjoint directory.");
  const location = join(options.storageRoot,TRANSACTION_STORE_FILENAME), before = readOnlyDatabaseFingerprint(location);
  const store = new TransactionStore(options,"read-only");
  try {
    const installation = store.readInstallation(), pendingTransactionIds = store.pendingTransactions();
    options.assertLease();
    return {installation,pendingTransactionIds};
  } finally {
    store.close(); options.assertLease();
    if (readOnlyDatabaseFingerprint(location) !== before) fail("store-readonly-drift", "Database changed during read-only binding inspection.");
  }
}
