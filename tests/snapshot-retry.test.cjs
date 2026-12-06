const assert = require('node:assert/strict');
const { test } = require('node:test');

test('offline discovery releases the pending snapshot so a retry can reach Drive', async () => {
  const { SheetsError, shoppingSheets } = await import('../poc/sheets.js');
  const account = { id: 'A', email: 'a@example.test' };
  const key = { account_id: 'local-fixture:task-006', list_id: 'd152930a-b483-42d8-b6aa-5504e3461990' };
  const snapshot = {
    list: { ...key, list_type: 'shopping', name: 'קניות', created_at: '2026-12-01T00:00:00Z', owned_by_me: true },
    items: [],
    categories: [{ ...key, category_id: 'other', name: 'אחר', is_builtin: true, active: true }],
  };
  const pending = {};
  let offline = true;
  const writes = [];
  const service = shoppingSheets(async (url, method = 'GET') => {
    if (url.includes('/userinfo')) return { sub: account.id, email: account.email };
    if (method === 'GET') {
      if (offline) throw new SheetsError('network');
      return { files: [] };
    }
    writes.push(method);
    // Simulate a lost response after sending the request to create the file.
    throw new SheetsError('network', undefined, 'uncertain');
  }, pending, account);

  await assert.rejects(service.createFromSnapshot(snapshot), { code: 'network' });
  assert.equal(pending.operation, undefined);
  assert.deepEqual(writes, []);
  offline = false;
  await assert.rejects(service.createFromSnapshot(snapshot), { code: 'uncertain' });
  assert.ok(pending.operation);
  assert.deepEqual(writes, ['POST']);
  await assert.rejects(service.createFromSnapshot(snapshot), { code: 'pending' });
  assert.deepEqual(writes, ['POST']);
});
