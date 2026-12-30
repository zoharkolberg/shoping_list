import { categories, itemFields, normalizeName } from './catalog.js';

export const DATABASE = 'shopping_lists_db';
const VERSION = 2;
const ACCOUNT = 'local-fixture:task-006';
const stores = {
  accounts: 'account_id',
  lists: ['account_id', 'list_id'],
  items: ['account_id', 'list_id', 'item_id'],
  categories: ['account_id', 'list_id', 'category_id'],
  list_vocabulary: ['account_id', 'list_id', 'normalized_name'],
  personal_catalog: ['account_id', 'product_id'],
  preferences: ['account_id', 'setting_key'],
  operations: 'operation_id',
  conflicts: 'conflict_id',
};

export function openDatabase(name = DATABASE) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, VERSION);
    let blocked = false;
    request.onupgradeneeded = () => {
      for (const [name, keyPath] of Object.entries(stores)) {
        if (request.result.objectStoreNames.contains(name)) continue;
        const store = request.result.createObjectStore(name, { keyPath });
        if (name === 'lists') store.createIndex('account', 'account_id');
        if (['items', 'categories', 'operations', 'conflicts', 'list_vocabulary'].includes(name)) {
          store.createIndex('list', ['account_id', 'list_id']);
        }
        if (['operations', 'conflicts'].includes(name)) {
          store.createIndex('status', ['account_id', 'list_id', 'status']);
        }
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => {
      blocked = true;
      reject(new Error('יש לסגור חלונות אחרים של הרשימה ולנסות שוב.'));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) {
        db.close();
        return;
      }
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// Schedule requests within IDB callbacks so Safari never needs to keep an idle transaction alive.
function transact(db, names, mode, work) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(names, mode);
    let result;
    let failure;
    const guard = (fn) => {
      try {
        fn();
      } catch (error) {
        failure = error;
        tx.abort();
      }
    };
    const read = (request, fn) => {
      request.onsuccess = () => guard(() => fn(request.result));
    };
    tx.onabort = () => reject(failure ?? tx.error ?? new Error('השמירה בוטלה.'));
    tx.oncomplete = () => resolve(result);
    guard(() => work(tx, read, (value) => { result = value; }));
  });
}

const listKey = (listId, accountId = ACCOUNT) => [accountId, listId];

function readList(tx, read, listId, accountId, callback) {
  accountId ??= ACCOUNT;
  const lists = tx.objectStore('lists');
  read(lists.get(listKey(listId, accountId)), (list) => {
    if (list || accountId === ACCOUNT) {
      callback(!list?.cloud_account_id || list.cloud_account_id === accountId ? list : undefined);
      return;
    }
    read(lists.get(listKey(listId)), (local) => {
      callback(!local?.cloud_account_id || local.cloud_account_id === accountId ? local : undefined);
    });
  });
}

function builtInCategories(accountId, listId) {
  return Object.entries(categories).map(([category_id, name]) => ({
    account_id: accountId, list_id: listId, category_id, name, is_builtin: true, active: true,
  }));
}

function readCategories(tx, read, list, callback, persistDefaults = false) {
  const store = tx.objectStore('categories');
  read(store.index('list').getAll(listKey(list.list_id, list.account_id)), (rows) => {
    if (!rows.length && !list.spreadsheet_id) {
      rows = builtInCategories(list.account_id, list.list_id);
      if (persistDefaults) for (const row of rows) store.add(row);
    }
    callback(rows);
  });
}

function normalizeVocabularyName(name) {
  return normalizeName(name.replace(/\p{M}/gu, '')) || normalizeName(name);
}

export function browseLists(db, accountId = ACCOUNT) {
  accountId ??= ACCOUNT;
  return transact(db, ['lists', 'items'], 'readonly', (tx, read, done) => {
    const index = tx.objectStore('lists').index('account');
    const items = tx.objectStore('items').index('list');
    function count(entries) {
      const lists = entries.filter((list) => !list.cloud_blocked &&
        (!list.cloud_account_id || list.cloud_account_id === accountId));
      for (const list of lists) {
        if (list.trashed_at) continue;
        read(items.getAll(listKey(list.list_id, list.account_id)), (rows) => {
          const available = rows.filter((item) => !item.deleted);
          list.completedCount = available.filter((item) => item.completed).length;
          list.openCount = available.length - list.completedCount;
        });
      }
      done(lists);
    }
    read(index.getAll(ACCOUNT), (local) => {
      if (accountId === ACCOUNT) {
        count(local);
        return;
      }
      read(index.getAll(accountId), (cloud) => {
        const cloudIds = new Set(cloud.map((list) => list.list_id));
        count([...local.filter((list) => !cloudIds.has(list.list_id)), ...cloud]);
      });
    });
  });
}

export function reopen(db, listId, accountId = ACCOUNT) {
  return transact(db, ['lists', 'items', 'categories', 'list_vocabulary', 'operations'], 'readonly', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list || list.trashed_at || list.cloud_blocked) {
        done(null);
        return;
      }
      const key = listKey(listId, list.account_id);
      const snapshot = { list, items: [], categories: [], vocabulary: [], pendingCloudChanges: false };
      read(tx.objectStore('operations').index('list').getAll(key), (operations) => {
        snapshot.pendingCloudChanges = operations.some(operation => activeOperations.has(operation.status));
      });
      readCategories(tx, read, list, (rows) => { snapshot.categories = rows; });
      read(tx.objectStore('items').index('list').getAll(key), (items) => {
        snapshot.items = items;
      });
      read(tx.objectStore('list_vocabulary').index('list').getAll(key), (vocabulary) => {
        snapshot.vocabulary = vocabulary;
      });
      done(snapshot);
    });
  });
}

function enqueue(tx, list, type, target, base_values, changes) {
  const sequence = list.sequence + 1;
  tx.objectStore('lists').put({ ...list, sequence });
  const operation_id = crypto.randomUUID();
  tx.objectStore('operations').add({
    operation_id, account_id: list.account_id, list_id: list.list_id,
    type, target, base_values, changes, sequence, created_at: new Date().toISOString(),
    status: 'pending', retry_count: 0, last_error: null, depends_on: [],
  });
  return operation_id;
}

function validateListName(input) {
  const name = input.trim();
  if (!name || name.length > 100) throw new Error('יש להזין שם רשימה באורך של עד 100 תווים.');
  return name;
}

export function createList(db, input, accountId = ACCOUNT) {
  accountId ??= ACCOUNT;
  const name = validateListName(input);
  return transact(db, ['lists', 'categories', 'operations'], 'readwrite', (tx, read, done) => {
    const list_id = crypto.randomUUID();
    const created_at = new Date().toISOString();
    const list = {
      account_id: accountId, list_id, name, list_type: 'shopping', created_at,
      owned_by_me: true, can_edit: true, cache_ready: true, sequence: 0,
      last_opened_at: created_at,
    };
    const initialCategories = builtInCategories(accountId, list_id);
    for (const category of initialCategories) tx.objectStore('categories').add(category);
    enqueue(tx, list, 'CREATE_LIST', list_id, {}, {
      name, list_type: list.list_type, created_at,
      categories: initialCategories.map(({ category_id, name, is_builtin, active }) =>
        ({ category_id, name, is_builtin, active })),
    });
    done(list_id);
  });
}

function manageList(db, listId, accountId, change) {
  return transact(db, ['lists', 'operations'], 'readwrite', (tx, read) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list?.owned_by_me || list.cloud_blocked || list.can_edit === false) throw new Error('הרשימה אינה זמינה לניהול.');
      change(tx, read, list);
    });
  });
}

export function renameList(db, listId, input, accountId = ACCOUNT) {
  const name = validateListName(input);
  return manageList(db, listId, accountId, (tx, read, list) => {
    if (list.trashed_at) throw new Error('כדי לשנות שם, יש לשחזר את הרשימה מסל המחזור.');
    if (name !== list.name) {
      enqueue(tx, { ...list, name }, 'RENAME_LIST', listId, { name: list.name }, { name });
    }
  });
}

export function trashList(db, listId, accountId = ACCOUNT) {
  return manageList(db, listId, accountId, (tx, read, list) => {
    if (list.trashed_at) return;
    if (list.spreadsheet_id || list.cloud_save) throw new Error('העברה לסל המחזור זמינה כרגע לרשימות מקומיות בלבד.');
    const trashed_at = new Date().toISOString();
    enqueue(tx, { ...list, trashed_at }, 'DELETE_LIST', listId, { trashed_at: null }, { trashed_at });
  });
}

export function restoreList(db, listId, accountId = ACCOUNT) {
  return manageList(db, listId, accountId, (tx, read, list) => {
    if (!list.trashed_at) return;
    if (db.name.startsWith('family-v1-')) {
      enqueue(tx,{...list,trashed_at:null},'RESTORE_LIST',listId,{trashed_at:list.trashed_at},{trashed_at:null});
      return;
    }
    const operations = tx.objectStore('operations');
    read(operations.index('status').getAll([list.account_id, listId, 'pending']), (pending) => {
      const deletion = pending.find((operation) => operation.type === 'DELETE_LIST');
      if (!deletion) throw new Error('לא ניתן לשחזר את הרשימה כרגע.');
      operations.put({ ...deletion, status: 'cancelled' });
      tx.objectStore('lists').put({ ...list, trashed_at: null, sequence: list.sequence + 1 });
    });
  });
}

export function deleteTrashedList(db, listId, accountId = ACCOUNT) {
  const related = ['items', 'categories', 'operations', 'conflicts', 'list_vocabulary'];
  return transact(db, ['lists', ...related], 'readwrite', (tx, read) => {
    const lists = tx.objectStore('lists');
    readList(tx, read, listId, accountId, (list) => {
      if (!list?.trashed_at || !list.owned_by_me || list.spreadsheet_id || list.cloud_save) {
        throw new Error('אפשר למחוק לצמיתות רק רשימה מקומית שנמצאת בסל המחזור.');
      }
      const key = listKey(listId, list.account_id);
      for (const name of related) {
        const store = tx.objectStore(name);
        read(store.index('list').getAllKeys(key), (keys) => {
          for (const primaryKey of keys) store.delete(primaryKey);
        });
      }
      lists.delete(key);
    });
  });
}

function writeItem(tx, list, previous, changes) {
  const now = new Date().toISOString();
  const item = previous ? { ...previous, ...changes, updated_at: now } : {
    account_id: list.account_id, list_id: list.list_id, item_id: crypto.randomUUID(),
    ...changes, created_at: now, updated_at: now, completed: false, deleted: false,
  };
  tx.objectStore('items').put(item);
  const { account_id, list_id, item_id, ...fields } = item;
  const delta = previous ? { ...changes, updated_at: now } : fields;
  const base = previous ? Object.fromEntries(Object.keys(delta).map((key) => [key, previous[key]])) : {};
  enqueue(tx, list, previous ? 'UPDATE_ITEM' : 'ADD_ITEM', item_id, base, delta);
  return item_id;
}

function changeList(db, listId, accountId, change, extraStores = []) {
  return transact(db, ['lists', 'items', 'operations', ...extraStores], 'readwrite', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list || list.trashed_at || list.cloud_blocked || list.can_edit === false) throw new Error('הרשימה אינה זמינה. יש לפתוח אותה מחדש.');
      change(tx, read, done, list);
    });
  });
}

function requestedCategoryName(input) {
  if (input.category_id !== 'new-category') return undefined;
  const name = input.new_category_name?.trim();
  if (!name || name.length > 100) throw new Error('יש להזין שם מחלקה באורך של עד 100 תווים.');
  return name;
}

function addCategoryForItem(tx, list, rows, name, fields) {
  const nameKey = value => value.normalize('NFKC').toLocaleLowerCase('he').trim().replace(/\s+/gu, ' ');
  const normalized = nameKey(name);
  if (rows.some(row => row.active && nameKey(row.name) === normalized)) {
    throw new Error('כבר יש מחלקה בשם הזה.');
  }
  const category_id = crypto.randomUUID();
  const category = { name, is_builtin: false, active: true };
  tx.objectStore('categories').add({ ...category,
    account_id: list.account_id, list_id: list.list_id, category_id,
  });
  enqueue(tx, list, 'ADD_CATEGORY', category_id, {}, category);
  fields.category_id = category_id;
  return { ...list, sequence: list.sequence + 1 };
}

export function addItem(db, listId, input, choice, accountId = ACCOUNT) {
  const fields = itemFields(input);
  const categoryName = requestedCategoryName(input);
  const saveToVocabulary = input.save_to_vocabulary === true;
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    function write(previous, changes, rows) {
      const latestList = categoryName ? addCategoryForItem(tx, list, rows, categoryName, fields) : list;
      if (categoryName) changes.category_id = fields.category_id;
      done(writeItem(tx, latestList, previous, changes));
      if (!saveToVocabulary) return;
      const { name, unit_id, category_id } = fields;
      const normalized_name = normalizeVocabularyName(name);
      tx.objectStore('list_vocabulary').put({
        account_id: list.account_id, list_id: listId, normalized_name, name, aliases: [],
        default_unit_id: unit_id, default_category_id: category_id,
      });
    }

    readCategories(tx, read, list, (rows) => {
      if (!categoryName && !rows.some(row => row.category_id === fields.category_id && row.active)) {
        throw new Error('המחלקה אינה זמינה. בחרו מחלקה אחרת.');
      }
      read(tx.objectStore('items').index('list').getAll(listKey(listId, list.account_id)), items => finish(items, rows));
    }, Boolean(categoryName));

    function finish(items, rows) {
      const matches = items.filter((item) => !item.deleted && item.unit_id === fields.unit_id &&
        item.notes === fields.notes && normalizeName(item.name) === normalizeName(fields.name));
      if (choice?.action === 'separate' || (!choice && matches.length === 0)) {
        write(null, fields, rows);
        return;
      }
      const openMatches = matches.filter(item => !item.completed);
      if (openMatches.length) {
        done(openMatches);
        return;
      }
      write(matches[0], { completed: false }, rows);
    }
  }, saveToVocabulary ? ['categories', 'list_vocabulary'] : ['categories']);
}

function changeItem(db, listId, itemId, accountId, change, extraStores) {
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    read(tx.objectStore('items').get([...listKey(listId, list.account_id), itemId]), (item) => {
      if (!item || item.deleted) throw new Error('הפריט אינו זמין.');
      change({ tx, read, list, item });
    });
  }, extraStores);
}

export function setItemCompleted(db, listId, itemId, completed, accountId = ACCOUNT) {
  return changeItem(db, listId, itemId, accountId, ({ tx, list, item }) => {
    if (item.completed !== completed) writeItem(tx, list, item, { completed });
  });
}

export function updateItem(db, listId, itemId, input, original, accountId = ACCOUNT) {
  const fields = itemFields(input);
  const categoryName = requestedCategoryName(input);
  const vocabularyName = normalizeVocabularyName(original.name ?? '');
  return changeItem(db, listId, itemId, accountId, ({ tx, read, list, item }) => {
    readCategories(tx, read, list, (rows) => {
      let latestList = list;
      if (categoryName) {
        latestList = addCategoryForItem(tx, list, rows, categoryName, fields);
      } else if (!rows.some(row => row.category_id === fields.category_id && row.active)) {
        throw new Error('המחלקה אינה זמינה. בחרו מחלקה אחרת.');
      }
      const changes = Object.fromEntries(Object.entries(fields).filter(([key, value]) => value !== original[key]));
      if ('quantity' in changes || 'unit_id' in changes) {
        changes.quantity = fields.quantity;
        changes.unit_id = fields.unit_id;
      }
      if (!Object.keys(changes).length) return;
      writeItem(tx, latestList, item, changes);
      if (!('category_id' in changes) || normalizeVocabularyName(fields.name) !== vocabularyName ||
          normalizeVocabularyName(item.name) !== vocabularyName) return;

      const vocabulary = tx.objectStore('list_vocabulary');
      read(vocabulary.get([...listKey(listId, list.account_id), vocabularyName]), (entry) => {
        if (entry && entry.default_category_id !== changes.category_id) {
          vocabulary.put({ ...entry, default_category_id: changes.category_id });
        }
      });
    }, Boolean(categoryName));
  }, ['categories', 'list_vocabulary']);
}

export function removeCategory(db, listId, sourceId, destinationId, accountId = ACCOUNT) {
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    readCategories(tx, read, list, (rows) => {
      const source = rows.find(row => row.category_id === sourceId && row.active);
      const destination = rows.find(row => row.category_id === destinationId && row.active);
      if (!source || sourceId === 'other' || !destination || source === destination) {
        throw new Error('בחרו מחלקה פעילה אחרת שאליה יועברו הפריטים.');
      }
      const key = listKey(listId, list.account_id);
      const items = tx.objectStore('items');
      const updated_at = new Date().toISOString();
      read(items.index('list').getAll(key), (entries) => {
        const moved = entries.filter(item => !item.deleted && item.category_id === sourceId);
        for (const item of moved) items.put({ ...item, category_id: destinationId, updated_at });
        tx.objectStore('categories').put({ ...source, active: false });
        enqueue(tx, list, 'REMOVE_CATEGORY', sourceId, { active: true }, {
          active: false, destination_id: destinationId, item_ids: moved.map(item => item.item_id), updated_at,
        });
      });
      const vocabulary = tx.objectStore('list_vocabulary');
      read(vocabulary.index('list').getAll(key), (entries) => {
        for (const entry of entries) {
          if (entry.default_category_id === sourceId) {
            vocabulary.put({ ...entry, default_category_id: destinationId });
          }
        }
      });
    }, true);
  }, ['categories', 'list_vocabulary']);
}

function markItemDeleted(tx, list, item, updated_at) {
  tx.objectStore('items').put({ ...item, deleted: true, updated_at });
  return enqueue(tx, list, 'DELETE_ITEM', item.item_id,
    { deleted: false, updated_at: item.updated_at }, { deleted: true, updated_at });
}

export function removePurchased(db, listId, itemIds, accountId = ACCOUNT) {
  const selected = new Set(itemIds);
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    const items = tx.objectStore('items').index('list');
    read(items.getAll(listKey(listId, list.account_id)), entries => {
      const updated_at = new Date().toISOString();
      const purchased = entries.filter(item => selected.has(item.item_id) && item.completed && !item.deleted);
      purchased.forEach((item, offset) => {
        markItemDeleted(tx, { ...list, sequence: list.sequence + offset }, item, updated_at);
      });
    });
  });
}

export function removeItem(db, listId, itemId, accountId = ACCOUNT) {
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    const items = tx.objectStore('items');
    read(items.get([...listKey(listId, list.account_id), itemId]), (item) => {
      if (!item || item.deleted) throw new Error('הפריט אינו זמין.');
      done(markItemDeleted(tx, list, item, new Date().toISOString()));
    });
  });
}

export function undoRemoveItem(db, listId, itemId, operationId, accountId = ACCOUNT) {
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    const operations = tx.objectStore('operations');
    const items = tx.objectStore('items');
    read(operations.get(operationId), (op) => {
      if (!op || op.account_id !== list.account_id || op.list_id !== listId || op.target !== itemId ||
          op.type !== 'DELETE_ITEM' || !['pending', 'sending', 'uncertain', 'synced'].includes(op.status)) {
        throw new Error('לא ניתן לבטל את ההסרה המקומית.');
      }
      read(items.get([...listKey(listId, list.account_id), itemId]), (item) => {
        if (!item?.deleted || item.updated_at !== op.changes.updated_at) {
          throw new Error('הפריט השתנה מאז ההסרה.');
        }
        if (db.name.startsWith('family-v1-') || op.status !== 'pending' || list.cloud_save?.list.sequence >= op.sequence) {
          writeItem(tx, list, item, { deleted: false });
          return;
        }
        items.put({ ...item, ...op.base_values });
        operations.put({ ...op, status: 'cancelled' });
        tx.objectStore('lists').put({ ...list, sequence: list.sequence + 1 });
      });
    });
  });
}

export function resetPurchased(db, listId, itemIds, accountId = ACCOUNT) {
  const selected = new Set(itemIds);
  return changeList(db, listId, accountId, (tx, read, done, list) => {
    const items = tx.objectStore('items');
    read(items.index('list').getAll(listKey(listId, list.account_id)), (entries) => {
      const reset = entries.filter((item) => selected.has(item.item_id) && item.completed && !item.deleted);
      const updated_at = new Date().toISOString();
      for (const item of reset) items.put({ ...item, completed: false, updated_at });
      if (reset.length) enqueue(tx, list, 'RESET_COMPLETED', listId, { completed: true },
        { item_ids: reset.map((item) => item.item_id), completed: false, updated_at });
    });
  });
}

const cloudStores = ['lists', 'items', 'categories', 'operations'];
const activeOperations = new Set(['pending', 'sending', 'uncertain', 'conflict', 'retry_wait', 'blocked', 'failed']);

function readCloudRows(tx, read, list, done) {
  const key = listKey(list.list_id, list.account_id);
  const snapshot = { list };
  const names = ['items', 'categories', 'operations'];
  let remaining = names.length;
  for (const name of names) {
    read(tx.objectStore(name).index('list').getAll(key), (rows) => {
      snapshot[name] = rows;
      if (--remaining !== 0) return;
      if (!snapshot.categories.length && !list.spreadsheet_id) {
        snapshot.categories = builtInCategories(list.account_id, list.list_id);
      }
      snapshot.operations.sort((a, b) => a.sequence - b.sequence);
      done(snapshot);
    });
  }
}

function cloudAccount(accountId) {
  if (typeof accountId !== 'string' || !accountId || accountId === ACCOUNT) {
    throw new Error('יש להתחבר לחשבון Google כדי להמשיך.');
  }
}

export function cloudSnapshot(db, listId, accountId) {
  cloudAccount(accountId);
  return transact(db, cloudStores, 'readonly', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list || (list.cloud_account_id && list.cloud_account_id !== accountId)) {
        done(null);
        return;
      }
      readCloudRows(tx, read, list, done);
    });
  });
}

export function beginCloudSave(db, listId, accountId) {
  cloudAccount(accountId);
  return transact(db, cloudStores, 'readwrite', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list?.owned_by_me || list.trashed_at || list.spreadsheet_id ||
          (list.cloud_account_id && list.cloud_account_id !== accountId)) {
        throw new Error('אי אפשר לשמור רשימה זו בחשבון Google הנוכחי.');
      }
      if (list.cloud_save) {
        done({ snapshot: list.cloud_save, retry: true });
        return;
      }
      readCloudRows(tx, read, list, ({ items, categories }) => {
        const snapshot = { list, items, categories };
        tx.objectStore('lists').put({ ...list, cloud_account_id: accountId, cloud_save: snapshot });
        done({ snapshot, retry: false });
      });
    });
  });
}

export function clearCloudSave(db, listId, accountId) {
  cloudAccount(accountId);
  return transact(db, ['lists'], 'readwrite', (tx, read) => {
    readList(tx, read, listId, accountId, (list) => {
      if (list?.cloud_account_id !== accountId || !list.cloud_save) return;
      const { cloud_save, cloud_account_id, ...local } = list;
      tx.objectStore('lists').put(local);
    });
  });
}

function checkRemoteSnapshot(remote, accountId, listId) {
  cloudAccount(accountId);
  if (remote?.list?.account_id !== accountId || typeof listId !== 'string' || !listId ||
      remote.list.list_id !== listId ||
      typeof remote.list.spreadsheet_id !== 'string' || !remote.list.spreadsheet_id ||
      [remote.items, remote.categories].some((rows) => !Array.isArray(rows) ||
        rows.some((row) => row.account_id !== accountId || row.list_id !== listId))) {
    throw new Error('נתוני הרשימה בענן אינם תואמים לחשבון הנוכחי.');
  }
}

function cloudListRecord(local, remote) {
  const { cloud_save, cloud_blocked, ...existing } = local ?? {};
  return {
    sequence: 0, last_opened_at: new Date().toISOString(), ...existing, ...remote.list,
    cloud_account_id: remote.list.account_id,
  };
}

function overlayCloudRows(remote, localItems, operations) {
  const items = new Map(remote.items.map((item) => [item.item_id, item]));
  const categories = new Map(remote.categories.map((category) => [category.category_id, category]));
  const local = new Map(localItems.map((item) => [item.item_id, item]));
  for (const operation of operations) {
    if (!activeOperations.has(operation.status)) continue;
    const { target, changes } = operation;
    if (operation.type === 'ADD_CATEGORY') {
      if (!categories.has(target)) categories.set(target, {
        ...changes, account_id: remote.list.account_id, list_id: remote.list.list_id, category_id: target,
      });
    } else if (operation.type === 'REMOVE_CATEGORY') {
      const category = categories.get(target);
      if (!category?.active) continue;
      const destination = categories.get(changes.destination_id)?.active ? changes.destination_id : 'other';
      categories.set(target, { ...category, active: false });
      for (const [id, item] of items) {
        if (!item.deleted && item.category_id === target) {
          items.set(id, { ...item, category_id: destination, updated_at: changes.updated_at });
        }
      }
    } else if (operation.type === 'RESET_COMPLETED') {
      for (const id of changes.item_ids) {
        const item = items.get(id) ?? local.get(id);
        if (item && !item.deleted) {
          items.set(id, { ...item, completed: false, updated_at: changes.updated_at });
        }
      }
    } else if (['ADD_ITEM', 'UPDATE_ITEM', 'DELETE_ITEM', 'RESTORE_ITEM'].includes(operation.type)) {
      const current = items.get(target);
      const item = current ?? local.get(target);
      const restores = ['RESTORE_ITEM', 'UPDATE_ITEM'].includes(operation.type) && changes.deleted === false;
      if (item && (!current?.deleted || restores)) {
        items.set(target, { ...item, ...changes, account_id: remote.list.account_id });
      }
    }
  }
  return { items, categories };
}

function writeCloudRows(tx, local, remote, operations, done) {
  const next = cloudListRecord(local?.list, remote);
  const pendingName = operations.findLast((operation) =>
    operation.type === 'RENAME_LIST' && activeOperations.has(operation.status));
  if (pendingName) next.name = pendingName.changes.name;

  const items = tx.objectStore('items');
  const merged = overlayCloudRows(remote, local?.items ?? [], operations);
  for (const row of local?.items ?? []) {
    if (row.account_id !== next.account_id || !merged.items.has(row.item_id)) {
      items.delete([row.account_id, row.list_id, row.item_id]);
    }
  }
  for (const item of merged.items.values()) {
    items.put({ ...item, account_id: next.account_id });
  }

  const categoryStore = tx.objectStore('categories');
  for (const row of local?.categories ?? []) {
    if (row.account_id !== next.account_id || !merged.categories.has(row.category_id)) {
      categoryStore.delete([row.account_id, row.list_id, row.category_id]);
    }
  }
  for (const row of merged.categories.values()) categoryStore.put(row);
  tx.objectStore('lists').put(next);
  done(next);
}

function moveListPrivateRows(tx, read, local, accountId) {
  for (const name of ['list_vocabulary', 'conflicts']) {
    const store = tx.objectStore(name);
    const index = store.index('list');
    const key = listKey(local.list_id, local.account_id);
    read(index.getAll(key), (rows) => {
      for (const row of rows) {
        if (name === 'list_vocabulary') store.delete([...key, row.normalized_name]);
        store.put({ ...row, account_id: accountId });
      }
    });
  }
}

export function bindCloudList(db, listId, accountId, remote, { initialSequence } = {}) {
  checkRemoteSnapshot(remote, accountId, listId);
  if (!remote.list.owned_by_me) throw new Error('רק הבעלים יכול לשמור רשימה מקומית ב־Drive.');
  return transact(db, [...cloudStores, 'list_vocabulary', 'conflicts'], 'readwrite', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (list?.spreadsheet_id === remote.list.spreadsheet_id && list.cloud_account_id === accountId) {
        done(list);
        return;
      }
      if (list?.cloud_account_id !== accountId || !list.cloud_save || list.spreadsheet_id) {
        throw new Error('שמירת הרשימה לחשבון זה אינה ממתינה לאישור.');
      }
      const savedSequence = list.cloud_save.list.sequence;
      if (initialSequence !== undefined && initialSequence !== savedSequence) {
        throw new Error('תמונת הרשימה שנשמרה השתנתה.');
      }
      readCloudRows(tx, read, list, (local) => {
        if (list.account_id !== accountId) {
          moveListPrivateRows(tx, read, list, accountId);
          tx.objectStore('lists').delete(listKey(listId, list.account_id));
        }
        const operations = local.operations.map((row) => ({
          ...row, account_id: accountId,
          status: row.status === 'pending' && row.sequence <= savedSequence ? 'synced' : row.status,
        }));
        for (const row of operations) tx.objectStore('operations').put(row);
        writeCloudRows(tx, local, remote, operations, done);
      });
    });
  });
}

function writeCloudConflicts(tx, accountId, listId, operationId, conflicts) {
  for (const { item_id, field, base, local, remote } of conflicts) {
    tx.objectStore('conflicts').put({
      conflict_id: crypto.randomUUID(), account_id: accountId, list_id: listId,
      item_id, operation_id: operationId, field, base, local, remote,
      detected_at: new Date().toISOString(), status: 'pending',
    });
  }
}

function updateCloudRows(tx, local, remote, options, done) {
  const operations = local.operations.map((row) => {
    let next = row;
    if (row.operation_id === options.operationId) {
      next = { ...row, status: options.status };
    } else if (!remote.list.can_edit && activeOperations.has(row.status)) {
      if (['sending', 'uncertain', 'conflict', 'blocked', 'failed'].includes(row.status)) return row;
      next = { ...row, status: 'blocked', last_error: 'readOnly' };
    } else if (!local.list.cloud_blocked && row.status === 'blocked' && row.last_error === 'readOnly') {
      next = { ...row, status: 'pending', last_error: null };
    }
    if (next !== row) tx.objectStore('operations').put(next);
    return next;
  });
  for (const row of operations) {
    if (row.operation_id === options.operationId && options.conflicts?.length) {
      writeCloudConflicts(tx, row.account_id, row.list_id, row.operation_id, options.conflicts);
    }
  }
  writeCloudRows(tx, local, remote, operations, done);
}

export function importCloudList(db, accountId, remote) {
  const listId = remote?.list?.list_id;
  checkRemoteSnapshot(remote, accountId, listId);
  return transact(db, [...cloudStores, 'conflicts'], 'readwrite', (tx, read, done) => {
    readList(tx, read, listId, accountId, (list) => {
      if (!list) {
        writeCloudRows(tx, null, remote, [], done);
      } else if (list.cloud_account_id === accountId && list.spreadsheet_id === remote.list.spreadsheet_id) {
        readCloudRows(tx, read, list, (local) => updateCloudRows(tx, local, remote, {}, done));
      } else {
        throw new Error('נמצאה במכשיר רשימה אחרת עם אותו מזהה.');
      }
    });
  });
}

export function applyCloudResult(db, listId, accountId, remote, options = {}) {
  checkRemoteSnapshot(remote, accountId, listId);
  return transact(db, [...cloudStores, 'conflicts'], 'readwrite', (tx, read, done) => {
    read(tx.objectStore('lists').get(listKey(listId, accountId)), (list) => {
      if (list?.cloud_account_id !== accountId || list.cloud_blocked ||
          list.spreadsheet_id !== remote.list.spreadsheet_id) return;
      readCloudRows(tx, read, list, (local) => updateCloudRows(tx, local, remote, options, done));
    });
  });
}

export function setCloudOperationState(db, listId, accountId, operationId, status) {
  cloudAccount(accountId);
  return transact(db, ['lists', 'operations'], 'readwrite', (tx, read, done) => {
    read(tx.objectStore('lists').get(listKey(listId, accountId)), (list) => {
      if (list?.cloud_account_id !== accountId || list.cloud_blocked) {
        done(false);
        return;
      }
      const operations = tx.objectStore('operations');
      read(operations.get(operationId), (row) => {
        if (row?.account_id !== accountId || row.list_id !== listId || !activeOperations.has(row.status) ||
            (status === 'sending' && (!list.can_edit || !['pending', 'retry_wait'].includes(row.status)))) {
          done(false);
          return;
        }
        operations.put({ ...row, status });
        done(true);
      });
    });
  });
}

export function blockCloudList(db, listId, accountId) {
  cloudAccount(accountId);
  return transact(db, ['lists', 'operations'], 'readwrite', (tx, read) => {
    const lists = tx.objectStore('lists');
    const key = listKey(listId, accountId);
    read(lists.get(key), (list) => {
      if (list?.cloud_account_id !== accountId) return;
      lists.put({ ...list, cloud_blocked: true, can_edit: false, can_share: false });
      const operations = tx.objectStore('operations');
      read(operations.index('list').getAll(key), (rows) => {
        for (const row of rows) {
          if (activeOperations.has(row.status)) {
            operations.put({ ...row, status: 'blocked', last_error: 'accessRevoked' });
          }
        }
      });
    });
  });
}

