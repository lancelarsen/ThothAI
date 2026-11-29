import assert from 'node:assert/strict';
import { test } from 'node:test';
import { requireHistoryBinding } from '../src/history.js';
import { checkObservation } from '../../memory/src/windows-index-store.js';

test('history and index readers retain Windows identities and accept distinct POSIX identities', () => {
  for (const prefix of ['windows', 'posix']) {
    const identity = `${prefix}:${'a'.repeat(48)}`;
    const binding = { schemaVersion: 1, recordType: 'history-binding', archiveId: 'archive-one', projectId: 'Project',
      storageRootIdentity: identity, vaultIdentity: identity, initialCheckout: { checkoutId: 'Checkout', rootIdentity: identity },
      createdAt: '2026-11-29T00:00:00.000Z', retention: 'until-explicit-removal' };
    assert.equal(requireHistoryBinding(binding).vaultIdentity, identity);
    checkObservation({ identity, sha256: 'b'.repeat(64), securitySha256: 'c'.repeat(64), attributes: 0o600 });
    for (const invalid of [`${prefix}:${'a'.repeat(47)}`, `${prefix}:${'a'.repeat(49)}`, `other:${'a'.repeat(48)}`]) {
      assert.throws(() => requireHistoryBinding({ ...binding, vaultIdentity: invalid }));
      assert.throws(() => checkObservation({ identity: invalid, sha256: 'b'.repeat(64), securitySha256: 'c'.repeat(64), attributes: 0o600 }));
    }
  }
});
