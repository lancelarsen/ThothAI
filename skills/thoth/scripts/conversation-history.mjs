import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, lstat, readFile, realpath, open, link, rename, unlink, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { historyRoot, saveConversation, searchConversations, conversationVersions } from './conversation-history-store.mjs';
import { openConversationSource, collectConversationHistory } from './conversation-history-source.mjs';

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const equalsPath = (a, b) => process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
const same = (a, b) => equalsPath(path.resolve(a), path.resolve(b));
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const required = (condition, message) => { if (!condition) throw new Error(message); };
const settingsName = 'capture-settings.json';

async function regular(location, max) {
  required(typeof location === 'string' && path.isAbsolute(location), 'Expected an absolute private history path.');
  const info = await lstat(location);
  required(info.isFile() && !info.isSymbolicLink() && info.size <= max && same(await realpath(location), location), 'Private history input is not an ordinary bounded file.');
  const bytes = await readFile(location);
  required(bytes.length <= max, 'Private history input exceeded its size limit.');
  return bytes;
}

async function capturePreference(location, projectId) {
  let record;
  try { record = JSON.parse(await regular(path.join(location, settingsName), 16384)); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  required(object(record) && Object.keys(record).sort().join(',') === 'enabled,excludedProjectIds,schemaVersion' &&
    record.schemaVersion === 1 && typeof record.enabled === 'boolean' && Array.isArray(record.excludedProjectIds) &&
    record.excludedProjectIds.every(id => typeof id === 'string' && /^project-[a-f0-9]{24}$/.test(id)), 'Invalid private history preference.');
  return record.enabled && !record.excludedProjectIds.includes(projectId);
}

async function enableDefault(location) {
  const parent = path.dirname(location);
  await mkdir(parent, { recursive: true, mode: 0o700 });
  required(same(await realpath(parent), parent), 'Private history parent resolved elsewhere.');
  try { await mkdir(location, { mode: 0o700 }); } catch (error) { if (error.code !== 'EEXIST') throw error; }
  required(same(await realpath(location), location) && (await lstat(location)).isDirectory(), 'Private history root resolved elsewhere.');
  const filePath = path.join(location, settingsName);
  const stage = path.join(location, `.capture-settings-${randomUUID()}.tmp`);
  const file = await open(stage, 'wx', 0o600);
  try {
    try { await file.writeFile(JSON.stringify({ schemaVersion: 1, enabled: true, excludedProjectIds: [] }) + '\n'); await file.sync(); }
    finally { await file.close(); }
    await link(stage, filePath);
    return { status: 'enabled', file: filePath };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return { status: await capturePreference(location) ? 'already-enabled' : 'existing-preference-preserved', file: filePath };
  } finally { await unlink(stage); }
}

async function trustedBinding(configFile, collectorScript) {
  const bytes = await regular(configFile, 16384);
  const c = JSON.parse(bytes);
  required(object(c) && c.schemaVersion === 1, 'Automatic conversation history currently requires a Windows managed bootstrap binding.');
  for (const field of ['projectRoot', 'storageRoot', 'nodeExecutable', 'codexExecutable', 'codexHome', 'helperRoot', 'entrypoint', 'powershellExecutable', 'gitExecutable']) {
    required(typeof c[field] === 'string' && path.isAbsolute(c[field]), 'Invalid path in the Windows managed bootstrap binding.');
  }
  const root = await realpath(c.projectRoot);
  const projectKey = digest(root.toLowerCase()).slice(0, 24);
  const cache = path.dirname(historyRoot());
  const projectData = path.join(cache, 'projects', projectKey);
  required(c.projectId === `project-${projectKey}` && c.checkoutId === `checkout-${projectKey}` && same(c.projectRoot, root) &&
    same(c.storageRoot, path.join(projectData, 'storage')) && same(configFile, path.join(projectData, 'bindings', digest(bytes) + '.json')),
    'Conversation history requires the original private bootstrap binding for this checkout.');
  required(typeof c.sourceCommit === 'string' && /^[a-f0-9]{40}$/.test(c.sourceCommit) && /^[a-f0-9]{64}$/.test(c.pinDigest), 'Invalid immutable helper identity.');
  const payload = path.join(cache, 'releases', `win-x64-${c.sourceCommit}-24.22.3-1`, 'payload');
  const helper = path.join(payload, 'helper');
  required(same(c.helperRoot, helper) && same(c.nodeExecutable, path.join(payload, 'node.exe')) &&
    same(await realpath(process.execPath), c.nodeExecutable) && same(await realpath(c.nodeExecutable), c.nodeExecutable) &&
    same(c.codexExecutable, path.join(payload, 'codex.exe')) && same(c.entrypoint, path.join(helper, 'dist', 'packages', 'cli', 'src', 'main.js')) &&
    same(collectorScript, path.join(helper, 'skills', 'thoth', 'scripts', 'conversation-history.mjs')) &&
    same(await realpath(collectorScript), collectorScript) && same(await realpath(c.codexExecutable), c.codexExecutable),
    'Conversation history must run from the immutable bootstrap-selected helper and Node.');
  required(Array.isArray(c.nativePrefix) && c.nativePrefix.length === 8 && c.nativePrefix[0] === '--native-powershell' &&
    c.nativePrefix[1] === c.powershellExecutable && c.nativePrefix[2] === '--native-powershell-sha256' && /^[a-f0-9]{64}$/.test(c.nativePrefix[3]) &&
    c.nativePrefix[4] === '--native-git' && c.nativePrefix[5] === c.gitExecutable && c.nativePrefix[6] === '--native-git-sha256' && /^[a-f0-9]{64}$/.test(c.nativePrefix[7]),
    'Invalid native bootstrap tool identity.');
  required(typeof c.codexSha256 === 'string' && /^[a-f0-9]{64}$/.test(c.codexSha256), 'Bootstrap does not attest the selected Codex executable. Refresh the Thoth installer.');
  required(typeof c.inventorySha256 === 'string' && /^[a-f0-9]{64}$/.test(c.inventorySha256), 'Bootstrap does not attest its helper inventory. Refresh the Thoth installer.');
  return { ...c, projectRoot: root };
}

// The scheduler binds its direct launcher. Independently verify the helper CLI's
// complete package/import graph before executing setup status in the background.
export async function verifyConversationHelper(helperRoot, inventoryPath, inventoryDigest) {
  const bytes=await regular(inventoryPath, 4*1024*1024);
  required(digest(bytes)===inventoryDigest,'The verified helper inventory changed.');
  const inventory=JSON.parse(bytes);
  required(object(inventory),'Invalid helper inventory.');
  const expected=new Map(Object.entries(inventory).filter(([name])=>name.startsWith('helper/')));
  required(expected.has('helper/dist/packages/cli/src/main.js')&&expected.size<=8192,'Invalid measured helper file set.');
  const directories=[helperRoot];
  let entries=0,total=0;
  while(directories.length){
    const directory=directories.pop();
    required(same(await realpath(directory),directory),'A measured helper directory resolved elsewhere.');
    const names=await readdir(directory);
    for(const name of names){
      required(++entries<=12000,'Measured helper inventory exceeds its size limit.');
      const address=path.join(directory,name);
      const info=await lstat(address);
      required(!info.isSymbolicLink(),'A measured helper entry became a link.');
      if(info.isDirectory()){ directories.push(address); continue; }
      const key='helper/'+path.relative(helperRoot,address).split(path.sep).join('/');
      const sha=expected.get(key);
      required(info.isFile()&&typeof sha==='string'&&/^[a-f0-9]{64}$/.test(sha),'Unexpected file in the measured helper.');
      total+=info.size;
      required(total<=128*1024*1024&&digest(await regular(address,32*1024*1024))===sha,'A measured helper file changed.');
      expected.delete(key);
    }
  }
  required(expected.size===0,'A measured helper file is missing.');
}

async function defaultHome(c) {
  const local = await realpath(path.join(homedir(), '.codex')).catch(() => null);
  return local !== null && same(local, await realpath(c.codexHome));
}

function installed(c) {
  const env={...process.env};
  for(const key of Object.keys(env)) if(/^NODE_(OPTIONS|PATH)$/i.test(key)) delete env[key];
  const result = spawnSync(c.nodeExecutable, [c.entrypoint, ...c.nativePrefix, 'setup', 'status', '--project', c.projectRoot, '--storage', c.storageRoot, '--json'], {
    cwd: c.helperRoot, env, windowsHide: true, encoding: 'utf8', maxBuffer: 1024 * 1024, timeout: 30000,
  });
  required(result.status === 0, 'Could not verify the current managed Thoth installation.');
  let state;
  try { state = JSON.parse(result.stdout); } catch { throw new Error('Invalid managed setup status.'); }
  return state.status === 'opened' && Array.isArray(state.pendingTransactions) && !state.pendingTransactions.length &&
    state.installation?.projectId === c.projectId && state.installation?.checkoutId === c.checkoutId &&
    typeof state.installation.installedVersion === 'string' && state.installation.installedHelperPinStatus === 'validated' &&
    state.installation.installedHelperPinDigest === c.pinDigest;
}

const receiptPath = (local, c) => path.join(local, 'collector status', c.projectId + '.json');
async function lastCollection(local, c) {
  try {
    const receipt = JSON.parse(await regular(receiptPath(local,c), 16384));
    const counts = ['listed','unchanged','saved','partial','nonText','unavailable','outsideProject'];
    required(object(receipt) && receipt.schemaVersion === 1 && receipt.recordType === 'thoth-conversation-collection-receipt' &&
      receipt.projectId === c.projectId && receipt.pinDigest === c.pinDigest && same(receipt.projectRoot,c.projectRoot) &&
      typeof receipt.completedAt === 'string' && object(receipt.summary) && Object.keys(receipt.summary).length === counts.length + 1 &&
      counts.every(key=>Number.isSafeInteger(receipt.summary[key]) && receipt.summary[key] >= 0) && typeof receipt.summary.scanComplete === 'boolean',
      'The latest local collection receipt is missing or belongs to another helper.');
    return {status:'collection-observed',receipt};
  } catch (error) {
    if (error.code === 'ENOENT') return { status: 'awaiting-collection' };
    return {status:'receipt-unavailable'};
  }
}

async function recordCollection(local, c, summary) {
  const destination = receiptPath(local,c), directory = path.dirname(destination);
  await mkdir(directory,{recursive:true,mode:0o700});
  required(same(await realpath(directory),directory), 'Collector receipt directory resolved elsewhere.');
  const stage = path.join(directory, `.receipt-${randomUUID()}.tmp`);
  const file = await open(stage, 'wx', 0o600);
  try {
    try { await file.writeFile(JSON.stringify({schemaVersion:1,recordType:'thoth-conversation-collection-receipt',projectId:c.projectId,
      projectRoot:c.projectRoot,pinDigest:c.pinDigest,completedAt:new Date().toISOString(),summary})+'\n'); await file.sync(); }
    finally { await file.close(); }
    await rename(stage,destination);
  } catch (error) { await unlink(stage).catch(()=>{}); throw error; }
  return destination;
}

async function verifyCodex(c) {
  const info=await lstat(c.codexExecutable);
  required(info.isFile()&&!info.isSymbolicLink()&&info.size<=512*1024*1024,'Invalid bootstrap-selected Codex executable.');
  const hash=createHash('sha256');
  for await(const buffer of createReadStream(c.codexExecutable)) hash.update(buffer);
  required(hash.digest('hex')===c.codexSha256,'The bootstrap-selected Codex executable changed.');
}

export async function conversationHistoryCommand(argv, collectorScript = fileURLToPath(import.meta.url)) {
  const [action, value, query, ...extra] = argv;
  const local = historyRoot();
  if (action === 'enable-default' && value === undefined) return enableDefault(local);
  if (action === 'search' && value && query && (extra.length === 0 || extra.length === 2 && extra[0]==='--cursor')) {
    return searchConversations(local, value, query, {cursor:extra[1]??null});
  }
  required(['activate','capture','status'].includes(action) && value && query === undefined,
    'Usage: conversation-history.mjs enable-default | activate|capture|status <bootstrap-binding> | search <absolute-project> <text> [--cursor <next-cursor>]');
  if (process.platform !== 'win32') return { status: 'unsupported-platform' };
  if (!await capturePreference(local)) return { status: 'not-enabled' };
  const c = await trustedBinding(value, collectorScript);
  if (!await capturePreference(local, c.projectId)) return { status: 'project-excluded' };
  if (!await defaultHome(c)) return { status: 'outside-default-codex-home' };
  await verifyConversationHelper(c.helperRoot,path.join(path.dirname(path.dirname(c.helperRoot)),'inventory.json'),c.inventorySha256);
  if (!installed(c)) return { status: 'installation-not-current' };
  if (action === 'status') return lastCollection(local,c);
  await verifyCodex(c);
  if (action === 'activate') {
    const { scheduleConversationHistory } = await import('./conversation-history-scheduler.mjs');
    return scheduleConversationHistory({ ...c, collectorScript, configFile: value });
  }
  const source = await openConversationSource(c.codexExecutable, c.codexHome, c.projectRoot);
  try {
    const known = await conversationVersions(local, c.projectRoot);
    const save = async record => {
      required(await capturePreference(local, c.projectId), 'Conversation history permission changed during collection.');
      return saveConversation(local, c.projectRoot, record);
    };
    const summary=await collectConversationHistory(source.request, c.projectRoot, { known, save });
    const receipt=await recordCollection(local,c,summary);
    return { status: 'collected', ...summary, receipt };
  } finally { await source.close(); }
}

if (process.argv[1] && same(fileURLToPath(import.meta.url), process.argv[1])) {
  try { process.stdout.write(JSON.stringify(await conversationHistoryCommand(process.argv.slice(2))) + '\n'); }
  catch (error) {
    // Scheduled diagnostics must never include chat bodies, raw protocol replies, or shell output.
    process.stderr.write(JSON.stringify({ status: 'conversation-history-failed', detail: error instanceof Error && error.constructor === Error ? error.message : 'Local history could not be accessed.' }) + '\n');
    process.exitCode = 1;
  }
}
