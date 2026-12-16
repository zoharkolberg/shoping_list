const assert = require('node:assert/strict');
const { test } = require('node:test');

const listId = '19b11bc4-2272-4acb-b996-1f14d42e133b';
const itemId = 'f3b0d0be-df64-4fec-aa4d-d60dec98dcb9';
const newItemId = 'ddf2caa5-4fb5-4cc4-9e2d-4acda2cfa9b0';
const categoryId = '755c8fbb-8916-4f37-a795-a59a1c6889a7';
const id = 'mock';
const originalTime = '2026-12-07T22:00:00.000Z';
const editTime = '2026-12-07T23:00:00.000Z';
const account = { id: 'user-a', email: 'a@example.test' };

async function fixture() {
  const { shoppingSheets, SheetsError } = await import('../poc/sheets.js');
  const file = {
    id, name: '[Shopping List POC] דוגמה', mimeType: 'application/vnd.google-apps.spreadsheet',
    trashed: false, ownedByMe: true, capabilities: { canEdit: true, canShare: true }, writersCanShare: false,
    appProperties: { app_type: 'shopping_list', schema_version: '1', list_id: listId, initialization_status: 'ready' },
  };
  const tabs = ['Items', 'Categories', 'Metadata'];
  const values = {
    Items: [
      ['item_id', 'name', 'quantity', 'unit_id', 'category_id', 'completed', 'notes', 'created_at', 'updated_at', 'deleted'],
      [itemId, 'אורז', 3, 'kg', 'other', false, '', originalTime, originalTime, false],
    ],
    Categories: [['category_id', 'name', 'is_builtin', 'active'], ['other', 'אחר', true, true]],
    Metadata: [['key', 'value'], ['app_type', 'shopping_list'], ['schema_version', '1'],
      ['list_id', listId], ['list_type', 'shopping'], ['created_at', originalTime]],
  };
  const writes = [];
  const hooks = { loseResponse: false };
  async function request(url, method = 'GET', body) {
    const { hostname, pathname } = new URL(url);
    if (hostname.startsWith('openidconnect')) return { sub: account.id, email: account.email };
    if (pathname.endsWith(':batchGet')) {
      return { valueRanges: tabs.map(tab => ({ values: structuredClone(values[tab]) })) };
    }
    if (hostname === 'www.googleapis.com') {
      if (method === 'PATCH') {
        writes.push(body);
        Object.assign(file, body);
      }
      return pathname.endsWith('/files') ? { files: [file] } : file;
    }
    if (pathname.endsWith(':batchUpdate')) {
      writes.push(body);
      for (const { range, values: cellValues } of body.data) {
        const [, tab, column, row] = /^(Items|Categories)!([A-J])(\d+)$/.exec(range);
        values[tab][Number(row) - 1]['ABCDEFGHIJ'.indexOf(column)] = cellValues[0][0];
      }
      if (hooks.loseResponse) throw new SheetsError('network', undefined, 'uncertain');
      return {};
    }
    if (pathname.endsWith(':append')) {
      writes.push(body);
      const [, tab] = /\/(Items|Categories)!/.exec(pathname);
      values[tab].push(...body.values);
      if (hooks.loseResponse) throw new SheetsError('network', undefined, 'uncertain');
      return {};
    }
    return {
      spreadsheetId: id,
      sheets: tabs.map((title, sheetId) => ({ properties: { title, sheetId, sheetType: 'GRID' } })),
    };
  }

  const operation = {
    operation_id: 'update-1', account_id: account.id, list_id: listId, target: itemId, type: 'UPDATE_ITEM',
    base_values: { quantity: 2, unit_id: 'kg', completed: false, notes: '' },
    changes: { quantity: 2, unit_id: 'gram', completed: true, notes: '=1+1', updated_at: editTime },
  };
  const pending = {};
  const service = shoppingSheets(request, pending, account);
  const restarted = shoppingSheets(request, {}, account);
  return { apply: service.applyItemOperation.bind(service, id, listId),
    applyAfterRestart: restarted.applyItemOperation.bind(restarted, id, listId), operation, writes, pending, hooks, values };
}

test('a quantity and unit conflict still sends independently edited fields in RAW', async () => {
  const { apply, operation, writes } = await fixture();
  const result = await apply(operation);

  assert.deepEqual(result.conflicts, [{
    item_id: itemId, field: 'quantity_unit',
    base: { quantity: 2, unit_id: 'kg' },
    local: { quantity: 2, unit_id: 'gram' },
    remote: { quantity: 3, unit_id: 'kg' },
  }]);
  assert.deepEqual(writes, [ {
    valueInputOption: 'RAW',
    data: [
      { range: 'Items!F2', values: [[true]] },
      { range: 'Items!G2', values: [['=1+1']] },
      { range: 'Items!I2', values: [[editTime]] },
    ],
  } ]);
  assert.deepEqual(result.snapshot.items[0].row.slice(2, 7), [3, 'kg', 'other', true, '=1+1']);
});

test('reset verifies a lost response, focuses on selected item IDs and avoids another write', async () => {
  const { apply, operation, writes, pending, hooks, values } = await fixture();
  values.Items[1][5] = true;
  values.Items.push([newItemId, 'מים', 1, 'bottle', 'other', true, '', originalTime, originalTime, false]);
  const reset = {
    ...operation,
    operation_id: 'reset-1',
    target: listId,
    type: 'RESET_COMPLETED',
    base_values: { completed: true },
    changes: { completed: false, item_ids: [itemId], updated_at: editTime },
  };
  hooks.loseResponse = true;
  await assert.rejects(apply(reset), { code: 'uncertain', writeOutcome: 'uncertain' });
  const result = await apply(reset, { verifyOnly: true });

  assert.equal(writes.length, 1);
  assert.equal(pending.operation, undefined);
  assert.deepEqual(result.snapshot.items.map(({ row }) => [row[0], row[5]]), [[itemId, false], [newItemId, true]]);
});

test('a fixed UUID append is idempotent and remains read-only when uncertain', async () => {
  const { apply, operation, writes } = await fixture();
  const add = {
    ...operation,
    operation_id: 'add-1',
    target: newItemId,
    type: 'ADD_ITEM',
    changes: {
      name: 'מים', quantity: 1, unit_id: 'bottle', category_id: 'other', completed: false,
      notes: '', created_at: originalTime, updated_at: editTime, deleted: false,
    },
  };
  await assert.rejects(apply(add, { verifyOnly: true }), { code: 'uncertain' });
  assert.equal(writes.length, 0);
  await apply(add);
  await apply(add, { verifyOnly: true });
  await apply(add);
  assert.equal(writes.length, 1);
});

test('a custom category is appended in RAW and verified after a lost response', async () => {
  const { apply, applyAfterRestart, operation, hooks, pending, values, writes } = await fixture();
  const add = {
    ...operation, operation_id: 'add-category', target: categoryId, type: 'ADD_CATEGORY',
    base_values: {}, changes: { name: '=1+1', is_builtin: false, active: true },
  };
  await assert.rejects(applyAfterRestart(add, { verifyOnly: true }), { code: 'uncertain' });
  hooks.loseResponse = true;
  await assert.rejects(apply(add), { code: 'uncertain' });
  assert.ok(pending.operation);
  await applyAfterRestart(add, { verifyOnly: true });
  assert.deepEqual(values.Categories[2], [categoryId, '=1+1', false, true]);
  await apply(add, { verifyOnly: true });
  assert.equal(pending.operation, undefined);
  assert.equal(writes.length, 1);
});

test('category removal moves live source items and deactivates the row in one verified write', async () => {
  const { apply, applyAfterRestart, operation, hooks, pending, values, writes } = await fixture();
  const remoteItem = '2df2caa5-4fb5-4cc4-9e2d-4acda2cfa9b1';
  const deletedItem = '3df2caa5-4fb5-4cc4-9e2d-4acda2cfa9b1';
  const remove = {
    ...operation, operation_id: 'remove-category', target: 'pantry', type: 'REMOVE_CATEGORY',
    base_values: { active: true },
    changes: { active: false, destination_id: categoryId, item_ids: [itemId, newItemId], updated_at: editTime },
  };
  values.Categories.push(['pantry', 'מזווה', true, true], [categoryId, 'מחלקה', false, true]);
  values.Items[1][4] = 'pantry';
  values.Items.push([newItemId, 'מים', 1, 'bottle', 'other', false, '', originalTime, originalTime, false],
    [remoteItem, 'אפונה', 1, 'can', 'pantry', false, '', originalTime, originalTime, false],
    [deletedItem, 'תה', 1, 'package', 'pantry', false, '', originalTime, originalTime, true]);
  hooks.loseResponse = true;
  await assert.rejects(apply(remove), { code: 'uncertain' });
  assert.ok(pending.operation);
  values.Items[1][4] = 'pantry';
  await assert.rejects(applyAfterRestart(remove, { verifyOnly: true }), { code: 'uncertain' });
  values.Items[1][4] = categoryId;
  const result = await applyAfterRestart(remove, { verifyOnly: true });
  assert.deepEqual(result.snapshot.items.map(({ row }) => [row[4], row[8]]), [
    [categoryId, editTime], ['other', originalTime], [categoryId, editTime], ['pantry', originalTime],
  ]);
  assert.equal(result.snapshot.categories.find(entry => entry.id === 'pantry').row[3], false);
  await apply(remove, { verifyOnly: true });
  assert.equal(pending.operation, undefined);
  assert.deepEqual(writes, [{ valueInputOption: 'RAW', data: [
    { range: 'Categories!D3', values: [[false]] },
    { range: 'Items!E2', values: [[categoryId]] },
    { range: 'Items!I2', values: [[editTime]] },
    { range: 'Items!E4', values: [[categoryId]] },
    { range: 'Items!I4', values: [[editTime]] },
  ] }]);
});

test('category removal uses other when the selected destination is no longer active', async () => {
  const { apply, operation, values, writes } = await fixture();
  values.Categories.push(['pantry', 'מזווה', true, true], [categoryId, 'מחלקה', false, false]);
  values.Items[1][4] = 'pantry';
  const remove = {
    ...operation, operation_id: 'remove-category', target: 'pantry', type: 'REMOVE_CATEGORY',
    base_values: { active: true },
    changes: { active: false, destination_id: categoryId, item_ids: [itemId], updated_at: editTime },
  };
  await assert.rejects(apply({ ...remove, target: 'other' }), { code: 'input', writeOutcome: 'notSent' });
  assert.equal(writes.length, 0);
  const result = await apply(remove);
  assert.equal(result.snapshot.items[0].row[4], 'other');
  assert.equal(result.snapshot.categories.find(entry => entry.id === 'pantry').row[3], false);
  assert.equal(writes.length, 1);
});

test('an offline item assignment falls back to other after its category was deactivated', async () => {
  const { apply, applyAfterRestart, operation, values, writes } = await fixture();
  values.Categories.push(['pantry', 'מזווה', true, true], [categoryId, 'מחלקה', false, false]);
  values.Items[1][4] = 'pantry';
  const update = {
    ...operation, base_values: { category_id: 'pantry' },
    changes: { category_id: categoryId, updated_at: editTime },
  };
  const result = await apply(update);
  assert.equal(result.snapshot.items[0].row[4], 'other');
  await applyAfterRestart(update, { verifyOnly: true });
  assert.equal(writes.length, 1);
});


test('cloud status never shows saved for unbound lists or unresolved operations', async () => {
  const { cloudSaveState } = await import('../poc/app/cloud-sync.js');
  const bound = { list: { spreadsheet_id: 'sheet' }, pendingCloudChanges: false };
  assert.equal(cloudSaveState(bound), 'saved');
  assert.equal(cloudSaveState({ ...bound, pendingCloudChanges: true }), 'pending');
  assert.equal(cloudSaveState({ list: {}, pendingCloudChanges: false }), 'pending');
  assert.equal(cloudSaveState(bound, { busy: true }), 'syncing');
  assert.equal(cloudSaveState(bound, { error: new Error('network') }), 'unverified');
  assert.equal(cloudSaveState({ ...bound, pendingCloudChanges: true }, { error: new Error('network') }), 'pending');
});


test('connection and authorization take priority over saved or pending state, and clean polling is quiet', async () => {
  const { CLOUD_POLL_MS, cloudSaveState } = await import('../poc/app/cloud-sync.js');
  const clean = { list: { spreadsheet_id: 'sheet' }, pendingCloudChanges: false };
  const dirty = { ...clean, pendingCloudChanges: true };
  assert.equal(CLOUD_POLL_MS, 30000);
  assert.equal(cloudSaveState(clean, {}, { online: false, connected: true }), 'offline');
  assert.equal(cloudSaveState(dirty, {}, { online: false, connected: false }), 'offline');
  assert.equal(cloudSaveState(clean, {}, { connected: false }), 'login');
  assert.equal(cloudSaveState(dirty, { error: { code: 'expired' } }), 'login');
  assert.equal(cloudSaveState(dirty, { error: { code: 'network' } }), 'offline');
  assert.equal(cloudSaveState(clean, { busy: true, silent: true }), 'saved');
  assert.equal(cloudSaveState(dirty, { busy: true, silent: true }), 'syncing');
});
