const assert = require('node:assert/strict');
const { test } = require('node:test');

const listId = '19b11bc4-2272-4acb-b996-1f14d42e133b';
const itemId = 'f3b0d0be-df64-4fec-aa4d-d60dec98dcb9';
const newItemId = 'ddf2caa5-4fb5-4cc4-9e2d-4acda2cfa9b0';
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
        const match = /^Items!([A-J])(\d+)$/.exec(range);
        const rowIndex = Number(match[2]) - 1;
        const columnIndex = 'ABCDEFGHIJ'.indexOf(match[1]);
        values.Items[rowIndex][columnIndex] = cellValues[0][0];
      }
      if (hooks.loseResponse) throw new SheetsError('network', undefined, 'uncertain');
      return {};
    }
    if (pathname.endsWith(':append')) {
      writes.push(body);
      values.Items.push(...body.values);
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
  return { apply: service.applyItemOperation.bind(service, id, listId), service, operation, writes, pending, hooks, values };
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
