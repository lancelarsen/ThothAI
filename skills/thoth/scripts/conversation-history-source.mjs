import { spawn } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';

const methods = new Set(['initialize', 'thread/list', 'thread/read', 'thread/turns/list', 'thread/items/list']);
const maxFrame = 24 * 1024 * 1024;
const threadKinds = ['cli', 'vscode', 'exec', 'appServer', 'subAgent', 'subAgentThreadSpawn', 'subAgentOther', 'subAgentReview', 'subAgentCompact'];
const visiblePhases = new Set(['commentary', 'partial_answer', 'final_answer', 'final']);
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const safeId = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,255}$/.test(value);
const time = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const same = (left, right) => process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;

class HistorySourceError extends Error {
  constructor(message, code) { super(message); this.code = code; }
}

// A separate, read-only protocol. Never sends thread/resume, turn/start, or server replies.
export async function openConversationSource(executable, codexHome, projectRoot) {
  if (![executable, codexHome, projectRoot].every(value => typeof value === 'string' && path.isAbsolute(value))) {
    throw new Error('Conversation history requires absolute, selected host paths.');
  }
  const env = { ...process.env, CODEX_HOME: codexHome, CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED: '1' };
  for (const key of Object.keys(env)) if (key.toUpperCase() === 'CODEX_TOOL_CALL_ID') delete env[key];
  if (Object.keys(env).some(key => /^CODEX_EXEC_SERVER_(URL|NOISE.*)$/i.test(key) && env[key])) {
    throw new Error('An external Codex execution server is outside local conversation history scope.');
  }
  const child = spawn(executable, ['app-server', '--strict-config', '--listen', 'stdio://'], {
    cwd: projectRoot, env, windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'],
  });
  let pending, sequence = 0, input = '', exited = false;
  const reject = error => {
    if (!pending) return;
    const previous = pending; pending = undefined;
    clearTimeout(previous.timer); previous.reject(error);
  };
  const terminate = message => {
    reject(new HistorySourceError(message));
    if (!exited) child.kill();
  };
  const done = new Promise(resolve => child.once('close', () => {
    exited = true; reject(new HistorySourceError('Codex history connection closed.')); resolve();
  }));
  child.on('error', () => terminate('Could not start the selected Codex history interface.'));
  child.stdin.on('error', () => terminate('Codex history connection input closed.'));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', chunk => {
    input += chunk;
    let newline;
    while ((newline = input.indexOf('\n')) >= 0) {
      if (newline > maxFrame) { terminate('Codex history response exceeded the frame limit.'); return; }
      const line = input.slice(0, newline); input = input.slice(newline + 1);
      if (!line.trim()) continue;
      let frame;
      try { frame = JSON.parse(line); } catch { terminate('Invalid reply from Codex history interface.'); return; }
      if (!object(frame)) { terminate('Invalid envelope from Codex history interface.'); return; }
      if (frame.method) {
        if (Object.hasOwn(frame, 'id')) { terminate('Codex history requested an unsupported client action.'); return; }
        continue;
      }
      if (!pending || frame.id !== pending.id) { terminate('Unexpected reply from Codex history interface.'); return; }
      if (object(frame.error)) { reject(new HistorySourceError('Codex declined a history read.', frame.error.code)); continue; }
      if (!object(frame.result)) { terminate('Missing result from Codex history interface.'); return; }
      const previous = pending; pending = undefined;
      clearTimeout(previous.timer); previous.resolve(frame.result);
    }
    if (input.length > maxFrame) terminate('Codex history response exceeded the frame limit.');
  });

  const close = async () => {
    if (exited) return;
    child.stdin.end();
    const deadline = setTimeout(() => child.kill(), 1500);
    try { await done; } finally { clearTimeout(deadline); }
  };
  const request = (method, params) => new Promise((resolve, rejectRequest) => {
    if (!methods.has(method) || pending || exited) { rejectRequest(new Error('Invalid history request state.')); return; }
    const id = ++sequence;
    pending = { id, resolve, reject: rejectRequest, timer: setTimeout(() => terminate('Codex history request timed out.'), 20000) };
    child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
  });
  try {
    const initialized = await request('initialize', {
      clientInfo: { name: 'thoth_conversation_history', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    if (typeof initialized.codexHome !== 'string' || !same(await realpath(initialized.codexHome), await realpath(codexHome))) {
      throw new Error('Codex did not confirm the selected history home.');
    }
    child.stdin.write('{"method":"initialized","params":{}}\n');
    return { request, close };
  } catch (error) { await close(); throw error; }
}

async function eachPage(request, method, input, limit, consume, expired) {
  let cursor;
  const used = new Set();
  for (let page = 0; page < limit; page++) {
    if (expired()) return false;
    const result = await request(method, { ...input, ...(cursor ? { cursor } : {}) });
    if (!object(result) || !Array.isArray(result.data)) throw new Error('Invalid history page.');
    await consume(result.data);
    if (result.nextCursor === null) return true;
    if (typeof result.nextCursor !== 'string' || !result.nextCursor.length || result.nextCursor.length > 16384 || used.has(result.nextCursor)) {
      throw new Error('Invalid history cursor sequence.');
    }
    used.add(result.nextCursor); cursor = result.nextCursor;
  }
  return false;
}

const nonTextGap = 'Attachments and other non-text message parts were omitted.';
function appendMessage(messages, seen, gaps, budget, turnId, item) {
  if (!object(item) || !['userMessage', 'agentMessage', 'plan'].includes(item.type)) return;
  if (!safeId(item.id) || !safeId(turnId)) { gaps.add('A visible item lacked a stable Codex identity.'); return; }
  const key = `${turnId}\n${item.id}`;
  let message;
  if (item.type === 'userMessage' && Array.isArray(item.content)) {
    const text = item.content.filter(part => object(part) && part.type === 'text' && typeof part.text === 'string').map(part => part.text);
    if (item.content.length !== text.length) gaps.add(nonTextGap);
    if (text.length) message = { turnId, itemId: item.id, role: 'user', phase: null, text: text.join('\n') };
    if (item.content.some(part => object(part) && part.textTruncated === true)) gaps.add('Codex reported truncated user text.');
  } else if (typeof item.text === 'string' && (item.type === 'plan' || item.type === 'agentMessage' && (item.phase == null || visiblePhases.has(item.phase)))) {
    if (item.textTruncated === true) gaps.add('Codex reported truncated assistant text.');
    if (item.text.length) message = { turnId, itemId: item.id, role: 'assistant', phase: item.type === 'plan' ? 'plan' : item.phase ?? null, text: item.text };
  } else gaps.add('A message had an unsupported representation or visibility phase.');
  if (!message) return;
  if (seen.has(key)) {
    if (seen.get(key) !== message.text) gaps.add('A message changed during collection.');
    return;
  }
  const bytes = Buffer.byteLength(JSON.stringify(message));
  if (message.text.length > 2 * 1024 * 1024 || message.text.includes('\0') || budget.bytes + bytes > 8 * 1024 * 1024 || messages.length >= 45000) {
    gaps.add('A visible message exceeded the local snapshot limits or contained an unsupported NUL character.');
    return;
  }
  budget.bytes += bytes;
  seen.set(key, message.text); messages.push(message);
}

export async function collectConversationHistory(request, projectRoot, { known = new Map(), save, timeLimitMs = 180000 } = {}) {
  const started = Date.now();
  const expired = () => Date.now() - started >= timeLimitMs;
  const rows = new Map();
  const summary = { listed: 0, unchanged: 0, saved: 0, partial: 0, nonText: 0, unavailable: 0, outsideProject: 0, scanComplete: true };
  const root = await realpath(projectRoot);
  const inScope = async thread => object(thread) && typeof thread.cwd === 'string' && path.isAbsolute(thread.cwd) &&
    same(await realpath(thread.cwd).catch(() => ''), root);
  for (const archived of [false, true]) {
    const finished = await eachPage(request, 'thread/list', {
      cwd: root, archived, modelProviders: [], sourceKinds: threadKinds, useStateDbOnly: true, limit: 50, sortKey: 'updated_at', sortDirection: 'asc',
    }, 80, async data => {
      for (const row of data) {
        if (!object(row) || !safeId(row.id) || !await inScope(row)) { summary.outsideProject++; continue; }
        if (row.ephemeral === true) continue;
        const previous = rows.get(row.id);
        if (!previous || (time(row.updatedAt) ?? -1) > (time(previous.updatedAt) ?? -1)) rows.set(row.id, row);
      }
    }, expired);
    summary.scanComplete &&= finished;
  }
  summary.listed = rows.size;
  for (const row of rows.values()) {
    if (expired()) { summary.scanComplete = false; break; }
    const updatedAt = time(row.updatedAt);
    if (updatedAt !== null && (known.get(row.id) ?? -1) >= updatedAt) { summary.unchanged++; continue; }
    const messages = [], seen = new Map(), gaps = new Set(), budget = { bytes: 0 };
    let finished = false;
    let before;
    try { before = (await request('thread/read', { threadId: row.id, includeTurns: false })).thread; }
    catch { summary.unavailable++; continue; }
    if (before?.id !== row.id || !await inScope(before) || before.ephemeral === true) { summary.outsideProject++; continue; }
    try {
      try {
        finished = await eachPage(request, 'thread/items/list', { threadId: row.id, limit: 40, sortDirection: 'asc' }, 500,
          entries => { for (const entry of entries) if (object(entry)) appendMessage(messages, seen, gaps, budget, entry.turnId, entry.item); }, expired);
      } catch (error) {
        if (!(error instanceof HistorySourceError) || ![-32601, -32602, -32000].includes(error.code) || messages.length) throw error;
        finished = await eachPage(request, 'thread/turns/list', { threadId: row.id, limit: 5, sortDirection: 'asc', itemsView: 'full' }, 500,
          turns => {
            for (const turn of turns) {
              if (!object(turn) || !Array.isArray(turn.items)) { gaps.add('A Codex turn did not expose its items.'); continue; }
              if (turn.status === 'inProgress') gaps.add('A turn was still in progress.');
              for (const item of turn.items) appendMessage(messages, seen, gaps, budget, turn.id, item);
            }
          }, expired);
      }
    } catch {
      if (!messages.length) { summary.unavailable++; continue; }
      gaps.add('A Codex history read failed before completing the snapshot.');
    }
    let after;
    try { after = (await request('thread/read', { threadId: row.id, includeTurns: false })).thread; }
    catch { summary.unavailable++; continue; }
    if (after?.id !== row.id || !await inScope(after) || after.ephemeral === true) { summary.outsideProject++; continue; }
    if (time(before.updatedAt) !== time(after.updatedAt) || time(after.updatedAt) !== updatedAt ||
        before.status?.type === 'active' || after.status?.type === 'active') gaps.add('The chat was active or changed during collection.');
    if (!finished) gaps.add('Codex item pagination did not finish.');
    if (!messages.length) { summary.unavailable++; continue; }
    const complete = finished && [...gaps].every(gap => gap === nonTextGap);
    if (!complete) summary.partial++;
    if (gaps.has(nonTextGap)) summary.nonText++;
    const title = typeof row.name === 'string' && row.name.length <= 4096 && !row.name.includes('\0') ? row.name : null;
    const result = await save({ schemaVersion: 1, recordType: 'thoth-conversation', projectRoot: root,
      threadId: row.id, source: 'codex-app-server', title,
      updatedAt, messages, gaps: [...gaps].sort(), complete });
    if (result.status === 'saved') summary.saved++;
    else summary.unchanged++;
  }
  return summary;
}
