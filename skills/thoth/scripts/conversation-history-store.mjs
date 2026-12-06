import {createHash, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {lstat, mkdir, open, opendir, realpath, link, unlink} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';

// Explicit caller-selected private storage, outside the project and Git. This
// does not authenticate host authorship, install capture, or defeat same-user
// hostile directory replacement. A different checkout path is a separate scope.
const MAX_BYTES = 16 * 1024 * 1024;
const MAX_SCAN_BYTES = 64 * 1024 * 1024;
const MAX_SNAPSHOTS = 4096;
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new TypeError(message); };
const foldPath = value => process.platform === 'win32' ? value.toLowerCase() : value;
const inside = (parent, child) => {
  const rel = relative(foldPath(parent), foldPath(child));
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`));
};

export function historyRoot() {
  if (process.platform === 'win32') return join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'Thoth', 'Conversation History');
  if (process.platform === 'darwin') return join(homedir(), 'Library', 'Application Support', 'Thoth', 'Conversation History');
  const state = process.env.XDG_STATE_HOME;
  return join(state && isAbsolute(state) ? state : join(homedir(), '.local', 'state'), 'thoth', 'Conversation History');
}

function object(value, keys, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) fail(`Invalid ${name}.`);
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string') || Object.keys(descriptors).sort().join(',') !== [...keys].sort().join(',') || Object.values(descriptors).some(item => !('value' in item))) fail(`Invalid ${name} fields.`);
}
function string(value, max, name, empty = false) {
  if (typeof value !== 'string' || (!empty && !value.trim()) || value.length > max || value.includes('\0')) fail(`Invalid ${name}.`);
  return value;
}
function snapshot(record) {
  object(record, ['schemaVersion','recordType','projectRoot','threadId','source','title','updatedAt','messages','gaps','complete'], 'conversation');
  if (record.schemaVersion !== 1 || record.recordType !== 'thoth-conversation' || typeof record.complete !== 'boolean') fail('Unsupported conversation record.');
  if (record.updatedAt !== null && (!Number.isSafeInteger(record.updatedAt) || record.updatedAt < 0)) fail('Invalid conversation timestamp.');
  if (!Array.isArray(record.messages) || record.messages.length > 50000 || !Array.isArray(record.gaps) || record.gaps.length > 100) fail('Conversation collection exceeds its bounds.');
  const seen = new Set();
  const copy = {
    schemaVersion: 1, recordType: 'thoth-conversation',
    projectRoot: string(record.projectRoot, 32768, 'project path'),
    threadId: string(record.threadId, 1024, 'thread identity'),
    source: string(record.source, 2048, 'source'),
    title: record.title === null ? null : string(record.title, 4096, 'title', true),
    updatedAt: record.updatedAt,
    messages: record.messages.map(message => {
      object(message, ['turnId','itemId','role','phase','text'], 'message');
      if (!['user','assistant'].includes(message.role)) fail('Unsupported message role.');
      const item = {turnId:string(message.turnId,1024,'turn identity'),itemId:string(message.itemId,1024,'item identity'),role:message.role,phase:message.phase === null ? null : string(message.phase,128,'phase'),text:string(message.text,2*1024*1024,'message text',true)};
      const identity = JSON.stringify([item.turnId,item.itemId,item.role]);
      if (seen.has(identity)) fail('Duplicate message identity in one snapshot.');
      seen.add(identity); return item;
    }),
    gaps: record.gaps.map(gap => string(gap,4096,'coverage gap')),
    complete: record.complete
  };
  if (Buffer.byteLength(JSON.stringify(copy)) > MAX_BYTES) fail('Conversation snapshot exceeds its byte bound.');
  return copy;
}

// Resolve an explicitly selected root once, including when its final components
// are absent. This also allows readback after the original checkout was removed.
async function canonicalPath(path) {
  string(path,32768,'absolute path');
  if (!isAbsolute(path)) fail('An absolute path is required.');
  let current = resolve(path); const missing = [];
  for (;;) {
    try { return foldPath(join(await realpath(current), ...missing.reverse())); }
    catch (error) {
      if (error.code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      missing.push(current.slice(parent.length).replace(/^[/\\]+/,'')); current = parent;
    }
  }
}
async function noGitAncestors(path) {
  for (let current = path;; current = dirname(current)) {
    try { await lstat(join(current,'.git')); fail('Conversation history must be outside Git repositories.'); }
    catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error; }
    // Bare repositories have no .git entry. Refuse their ordinary layout too,
    // without running Git or reading executable configuration from ancestors.
    const bare = await Promise.all(['HEAD','objects','config'].map(async name => {
      try { return await lstat(join(current,name)); }
      catch (error) { if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return null; throw error; }
    }));
    if (bare[0]?.isFile() && bare[1]?.isDirectory() && bare[2]?.isFile()) fail('Conversation history must be outside Git repositories.');
    if (dirname(current) === current) return;
  }
}
async function scope(root, project) {
  const [storage, projectRoot] = await Promise.all([canonicalPath(root), canonicalPath(project)]);
  if (foldPath(resolve(project)) !== projectRoot) fail('Project aliases or rebound paths are not supported. Use the canonical project path.');
  if (inside(projectRoot,storage) || inside(storage,projectRoot)) fail('Conversation history must be separate from the project.');
  await noGitAncestors(storage);
  const projectId = hash(projectRoot);
  return {storage, projectRoot, projectId, directory:join(storage,'projects',projectId,'snapshots')};
}
async function directory(path, create) {
  const parent = dirname(path);
  if (parent !== path) await directory(parent,create);
  let info;
  try { info = await lstat(path); }
  catch (error) {
    if (error.code !== 'ENOENT' || !create) throw error;
    try { await mkdir(path,{mode:0o700}); } catch (made) { if (made.code !== 'EEXIST') throw made; }
    info = await lstat(path);
  }
  if (!info.isDirectory() || info.isSymbolicLink()) fail('History directory is not an ordinary directory.');
}
async function readSnapshot(path) {
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.size > MAX_BYTES) fail('Invalid snapshot file.');
  const handle = await open(path,constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
  try {
    const opened = await handle.stat();
    if (opened.dev !== before.dev || opened.ino !== before.ino || !opened.isFile() || opened.size > MAX_BYTES) fail('Snapshot changed during read.');
    const buffer = Buffer.alloc(opened.size + 1); let length = 0;
    while (length < buffer.length) { const result = await handle.read(buffer,length,buffer.length-length,null); if (!result.bytesRead) break; length += result.bytesRead; }
    const after = await handle.stat(); const leaf = await lstat(path);
    if (length !== opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || leaf.isSymbolicLink() || leaf.dev !== opened.dev || leaf.ino !== opened.ino) fail('Snapshot changed during read.');
    return buffer.subarray(0,length);
  } finally { await handle.close(); }
}

export async function saveConversation(root, project, record) {
  // Copy caller data before the first await; later caller mutation cannot alter
  // the reviewed request while path checks are in flight.
  const captured = snapshot(record);
  const bound = await scope(root,project);
  const liveProject = await lstat(bound.projectRoot);
  if (!liveProject.isDirectory() || liveProject.isSymbolicLink()) fail('Saving requires a live canonical project directory.');
  if (await canonicalPath(captured.projectRoot) !== bound.projectRoot) fail('Conversation belongs to another project.');
  captured.projectRoot = bound.projectRoot;
  const data = Buffer.from(JSON.stringify(captured,null,2)+'\n');
  if (data.length > MAX_BYTES) fail('Conversation snapshot exceeds its byte bound.');
  const sha256 = hash(data), path = join(bound.directory,`${hash(captured.threadId)}-${sha256}.json`);
  await directory(bound.directory,true); await noGitAncestors(bound.directory);
  const temporary = join(bound.directory,`.pending-${randomUUID()}`);
  const handle = await open(temporary,'wx',0o600); let status = 'saved';
  try {
    try { await handle.writeFile(data); await handle.sync(); } finally { await handle.close(); }
    await directory(bound.directory,false); await noGitAncestors(bound.directory);
    try { await link(temporary,path); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      if (!(await readSnapshot(path)).equals(data)) fail('Existing snapshot does not match its immutable identity.');
      status = 'unchanged';
    }
  } finally { await unlink(temporary); }
  if (!(await readSnapshot(path)).equals(data)) fail('Published snapshot failed verification.');
  return {status,path,sha256,projectId:bound.projectId,threadId:captured.threadId,complete:captured.complete,messageCount:captured.messages.length};
}

const snapshotName = /^[a-f0-9]{64}-[a-f0-9]{64}\.json$/;
async function collect(root,project,cursor=null) {
  const bound = await scope(root,project), records = [], warnings = [];
  try { await directory(bound.directory,false); }
  catch (error) { if (error.code === 'ENOENT') return {...bound,records,warnings,truncated:false,scannedSnapshots:0,nextCursor:null}; throw error; }
  await noGitAncestors(bound.directory);
  const names = []; let truncated = false, entries = 0;
  const listing = await opendir(bound.directory);
  for await (const entry of listing) {
    if (++entries > MAX_SNAPSHOTS * 32) { truncated = true; break; }
    if (!snapshotName.test(entry.name) || (cursor !== null && entry.name <= cursor)) continue;
    names.push(entry.name);
  }
  names.sort(); let total = 0, scannedSnapshots = 0, last = null;
  if (names.length > MAX_SNAPSHOTS) truncated=true;
  for (const name of names.slice(0,MAX_SNAPSHOTS)) {
    const path = join(bound.directory,name);
    try {
      const info = await lstat(path);
      if (info.size <= MAX_BYTES && total + info.size > MAX_SCAN_BYTES) { truncated = true; break; }
      const data = await readSnapshot(path); total += data.length; scannedSnapshots++;
      const sha256 = hash(data);
      if (name.slice(65,-5) !== sha256) fail('Snapshot hash mismatch.');
      const record = snapshot(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(data)));
      if (record.projectRoot !== bound.projectRoot || name.slice(0,64) !== hash(record.threadId)) fail('Snapshot scope mismatch.');
      records.push({record,path,sha256});
    } catch { warnings.push(`Skipped invalid snapshot ${name}.`); }
    last=name;
  }
  records.sort((a,b) => Number(b.record.complete)-Number(a.record.complete) || (b.record.updatedAt ?? -1)-(a.record.updatedAt ?? -1) || a.path.localeCompare(b.path));
  return {...bound,records,warnings,truncated,scannedSnapshots,nextCursor:truncated?last:null};
}

export async function searchConversations(root, project, query, options = {}) {
  string(query,1024,'search query');
  object(options,Object.keys(options),'search options');
  if (Object.keys(options).some(key => !['limit','excerptChars','cursor'].includes(key))) fail('Unknown search option.');
  const {limit = 20, excerptChars = 400, cursor = null} = options;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 || !Number.isSafeInteger(excerptChars) || excerptChars < 40 || excerptChars > 1000) fail('Invalid search bounds.');
  if (cursor!==null && (typeof cursor!=='string' || !snapshotName.test(cursor))) fail('Invalid search cursor.');
  const capturedQuery = query.toLowerCase(), found = await collect(root,project,cursor), matches = [], seen = new Set();
  let moreMatches = false;
  outer: for (const {record,path,sha256} of found.records) for (const message of record.messages) {
    const index = message.text.toLowerCase().indexOf(capturedQuery);
    if (index < 0) continue;
    const identity = hash(JSON.stringify([record.threadId,message.turnId,message.itemId,message.role,message.phase,message.text]));
    if (seen.has(identity)) continue;
    seen.add(identity);
    if (matches.length === limit) { moreMatches = true; break outer; }
    const start = Math.max(0,index-Math.floor(excerptChars/4));
    matches.push({threadId:record.threadId,title:record.title,source:record.source,path,sha256,turnId:message.turnId,itemId:message.itemId,role:message.role,phase:message.phase,excerpt:message.text.slice(start,start+excerptChars),complete:record.complete,gaps:[...record.gaps]});
  }
  return {projectRoot:found.projectRoot,matches,scannedSnapshots:found.scannedSnapshots,truncated:found.truncated || moreMatches,nextCursor:found.nextCursor,warnings:found.warnings};
}

export async function conversationVersions(root, project) {
  const found = await collect(root,project), versions = new Map();
  // Only exact verified snapshots can advance a watermark. An unvisited or
  // invalid file leaves its thread eligible, without discarding other proof.
  for (const {record} of found.records) if (record.complete && record.updatedAt !== null) {
    versions.set(record.threadId,Math.max(versions.get(record.threadId) ?? -1,record.updatedAt));
  }
  return versions;
}
