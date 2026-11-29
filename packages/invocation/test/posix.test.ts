import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, mkdir, realpath, readFile, stat, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseInvocationCommand } from '../src/command.js';
import { posixInvocationEnvironment } from '../src/environment.js';
import { parseRegistration, parseRunArguments, supportedInvocationPlatform } from '../src/records.js';
import { RegistryGuard, type RegistrySnapshot } from '../src/registry-guard.js';
import { finishStage, publishRecord, snapshotBytes } from '../src/registry.js';
import { createHash } from 'node:crypto';

test('Unix registration binds Python and the selected Codex identity without accepting native argument injection', () => {
  const request = {
    schemaVersion: 2, recordType: 'invocation-registration-request', bindingId: 'project',
    node: { executable: '/opt/thoth/node', expectedSha256: 'a'.repeat(64) },
    helper: { root: '/opt/thoth/helper', expectedPinDigest: 'b'.repeat(64) },
    python: { executable: '/usr/bin/python3', expectedSha256: 'c'.repeat(64) },
    git: { executable: '/usr/bin/git', expectedSha256: 'd'.repeat(64) },
    codex: { executable: '/opt/codex/codex', sha256: 'e'.repeat(64), version: '0.171.0' },
    association: null,
  };
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value));
  assert.deepEqual(parseRegistration(encode(request)), request);
  assert.throws(() => parseRegistration(encode({ ...request, powershell: request.python })));
  assert.throws(() => parseRegistration(encode({ ...request, python: { ...request.python, executable: '/usr/bin/../python3' } })));
  assert.throws(() => parseRegistration(encode({ ...request, codex: { ...request.codex, version: 'unknown' } })));
  assert.throws(() => parseRunArguments(['helper', '--native-python=/tmp/python']));
  assert.throws(() => parseRunArguments(['helper', '--native-codex=/tmp/codex']));
  const command = parseInvocationCommand(['register', '--registry', '/home/test/registry', '--guard-python', '/usr/bin/python3']);
  assert.equal(command.guardPython, '/usr/bin/python3');
  assert.throws(() => parseInvocationCommand(['register', '--registry', '/home/test/registry', '--guard-python', '/usr/bin/python3', '--guard-dotnet-root', '/opt/dotnet']));
  for (const platform of ['darwin', 'linux']) for (const arch of ['arm64', 'x64']) assert.equal(supportedInvocationPlatform(platform, arch), true);
  assert.equal(supportedInvocationPlatform('linux', 'ia32'), false);
});

test('Unix child environment admits explicit profile and temporary paths with no inherited interpreter controls', () => {
  const environment = posixInvocationEnvironment({ HOME: '/home/test', TMPDIR: '/var/tmp', PYTHONPATH: '/untrusted', LD_PRELOAD: '/untrusted', SECRET: 'private' }, '/opt/node/node', '/usr/bin/python3', 'codex-local');
  assert.equal(environment.HOME, '/home/test');
  assert.equal(environment.TMPDIR, '/var/tmp');
  assert.equal(environment.PYTHONPATH, undefined);
  assert.equal(environment.LD_PRELOAD, undefined);
  assert.equal(environment.SECRET, undefined);
  assert.throws(() => posixInvocationEnvironment({ NODE_OPTIONS: '--require /untrusted' }, '/opt/node/node', '/usr/bin/python3', 'none'));
});

test('Unix registry publishes without replacement, resumes a stage, preserves read-only access, and rejects competing writers', { skip: process.platform === 'win32' }, async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'thoth-posix-registry-')));
  const registry = join(root, 'registry');
  const python = await realpath(process.env.THOTH_TEST_PYTHON ?? '/usr/bin/python3');
  const guard = await RegistryGuard.open(registry, true, python, true, python);
  const bytes = Buffer.from('{"pending":true}\n');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  let staged: RegistrySnapshot;
  try {
    const first = await publishRecord(guard, 'binding', 'example', { message: 'first' });
    assert.equal((await stat(registry)).mode & 0o777, 0o700);
    assert.equal((await stat(join(registry, first.Path))).mode & 0o777, 0o600);
    await assert.rejects(publishRecord(guard, 'binding', 'example', { message: 'replacement' }));
    await assert.rejects(RegistryGuard.open(registry, true, python, false, python));
    staged = await guard.request<RegistrySnapshot>('stage', { kind: 'measurement', key: 'pending', contentBase64: bytes.toString('base64'), sha256 });
    assert.deepEqual(snapshotBytes(staged), bytes);
  } finally {
    await guard.close();
  }
  const resumed = await RegistryGuard.open(registry, true, python, false, python);
  try {
    await finishStage(resumed, 'measurement', 'pending', staged!);
    await finishStage(resumed, 'measurement', 'pending', staged!);
    assert.deepEqual(await readFile(join(registry, 'binding-pending.measurement.json')), bytes);
  } finally {
    await resumed.close();
  }
  const reader = await RegistryGuard.open(registry, false, python, false, python);
  try {
    const read = await reader.request<RegistrySnapshot>('read', { kind: 'measurement', key: 'pending' });
    assert.deepEqual(snapshotBytes(read), bytes);
    await assert.rejects(reader.request('stage', { kind: 'binding', key: 'forbidden', contentBase64: bytes.toString('base64'), sha256 }));
  } finally {
    await reader.abort();
  }
  await mkdir(join(root, 'elsewhere'));
  await symlink(join(root, 'elsewhere'), join(registry, 'binding-alias.json'));
  await assert.rejects(RegistryGuard.open(registry, false, python, false, python));
});
