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

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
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

const listKey = (listId) => [ACCOUNT, listId];

function normalizeVocabularyName(name) {
  return normalizeName(name.replace(/\p{M}/gu, '')) || normalizeName(name);
}

export function browseLists(db) {
  return transact(db, ['lists', 'items'], 'readonly', (tx, read, done) => {
    read(tx.objectStore('lists').index('account').getAll(ACCOUNT), (lists) => {
      const items = tx.objectStore('items').index('list');
      done(lists);
      for (const list of lists) {
        if (list.trashed_at) continue;
        read(items.getAll(listKey(list.list_id)), (entries) => {
          const available = entries.filter((item) => !item.deleted);
          list.completedCount = available.filter((item) => item.completed).length;
          list.openCount = available.length - list.completedCount;
        });
      }
    });
  });
}

export function reopen(db, listId) {
  const key = listKey(listId);
  return transact(db, ['lists', 'items', 'list_vocabulary'], 'readonly', (tx, read, done) => {
    read(tx.objectStore('lists').get(key), (list) => {
      if (!list || list.trashed_at) {
        done(null);
        return;
      }
      const snapshot = { list, items: [], vocabulary: [] };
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
    operation_id, account_id: ACCOUNT, list_id: list.list_id,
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

export function createList(db, input) {
  const name = validateListName(input);
  return transact(db, ['lists', 'categories', 'operations'], 'readwrite', (tx, read, done) => {
    const list_id = crypto.randomUUID();
    const created_at = new Date().toISOString();
    const list = {
      account_id: ACCOUNT, list_id, name, list_type: 'shopping', created_at,
      owned_by_me: true, can_edit: true, cache_ready: true, sequence: 0,
      last_opened_at: created_at,
    };
    const initialCategories = Object.entries(categories).map(([category_id, name]) => ({
      account_id: ACCOUNT, list_id, category_id, name, is_builtin: true, active: true,
    }));
    for (const category of initialCategories) tx.objectStore('categories').add(category);
    enqueue(tx, list, 'CREATE_LIST', list_id, {}, {
      name, list_type: list.list_type, created_at,
      categories: initialCategories.map(({ category_id, name, is_builtin, active }) =>
        ({ category_id, name, is_builtin, active })),
    });
    done(list_id);
  });
}

function manageList(db, listId, change) {
  return transact(db, ['lists', 'operations'], 'readwrite', (tx, read) => {
    read(tx.objectStore('lists').get(listKey(listId)), (list) => {
      if (!list?.owned_by_me) throw new Error('הרשימה אינה זמינה לניהול.');
      change(tx, read, list);
    });
  });
}

export function renameList(db, listId, input) {
  const name = validateListName(input);
  return manageList(db, listId, (tx, read, list) => {
    if (list.trashed_at) throw new Error('כדי לשנות שם, יש לשחזר את הרשימה מסל המחזור.');
    if (name !== list.name) {
      enqueue(tx, { ...list, name }, 'RENAME_LIST', listId, { name: list.name }, { name });
    }
  });
}

export function trashList(db, listId) {
  return manageList(db, listId, (tx, read, list) => {
    if (list.trashed_at) return;
    const trashed_at = new Date().toISOString();
    enqueue(tx, { ...list, trashed_at }, 'DELETE_LIST', listId, { trashed_at: null }, { trashed_at });
  });
}

export function restoreList(db, listId) {
  return manageList(db, listId, (tx, read, list) => {
    if (!list.trashed_at) return;
    const operations = tx.objectStore('operations');
    read(operations.index('status').getAll([ACCOUNT, listId, 'pending']), (pending) => {
      const deletion = pending.find((operation) => operation.type === 'DELETE_LIST');
      if (!deletion) throw new Error('לא ניתן לשחזר את הרשימה כרגע.');
      operations.put({ ...deletion, status: 'cancelled' });
      tx.objectStore('lists').put({ ...list, trashed_at: null });
    });
  });
}

export function deleteTrashedList(db, listId) {
  const related = ['items', 'categories', 'operations', 'conflicts', 'list_vocabulary'];
  const key = listKey(listId);
  return transact(db, ['lists', ...related], 'readwrite', (tx, read) => {
    const lists = tx.objectStore('lists');
    read(lists.get(key), (list) => {
      if (!list?.trashed_at || !list.owned_by_me || list.spreadsheet_id) {
        throw new Error('אפשר למחוק לצמיתות רק רשימה מקומית שנמצאת בסל המחזור.');
      }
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
    account_id: ACCOUNT, list_id: list.list_id, item_id: crypto.randomUUID(),
    ...changes, created_at: now, updated_at: now, completed: false, deleted: false,
  };
  tx.objectStore('items').put(item);
  const { account_id, list_id, item_id, ...fields } = item;
  const delta = previous ? { ...changes, updated_at: now } : fields;
  const base = previous ? Object.fromEntries(Object.keys(delta).map((key) => [key, previous[key]])) : {};
  enqueue(tx, list, previous ? 'UPDATE_ITEM' : 'ADD_ITEM', item_id, base, delta);
}

function changeList(db, listId, change, extraStores = []) {
  return transact(db, ['lists', 'items', 'operations', ...extraStores], 'readwrite', (tx, read, done) => {
    read(tx.objectStore('lists').get(listKey(listId)), (list) => {
      if (!list || list.trashed_at) throw new Error('הרשימה אינה זמינה. יש לפתוח אותה מחדש.');
      change(tx, read, done, list);
    });
  });
}

export function addItem(db, listId, input, choice) {
  const fields = itemFields(input);
  const saveToVocabulary = input.save_to_vocabulary === true;
  return changeList(db, listId, (tx, read, done, list) => {
    function write(previous, changes) {
      writeItem(tx, list, previous, changes);
      if (!saveToVocabulary) return;
      const { name, unit_id, category_id } = fields;
      const normalized_name = normalizeVocabularyName(name);
      tx.objectStore('list_vocabulary').put({
        account_id: ACCOUNT, list_id: listId, normalized_name, name, aliases: [],
        default_unit_id: unit_id, default_category_id: category_id,
      });
    }

    read(tx.objectStore('items').index('list').getAll(listKey(listId)), (items) => {
      const matches = items.filter((item) => !item.deleted && item.unit_id === fields.unit_id &&
        item.notes === fields.notes && normalizeName(item.name) === normalizeName(fields.name));
      if (choice?.action === 'separate' || (!choice && matches.length === 0)) {
        write(null, fields);
        return;
      }
      const match = matches.find((item) => item.item_id === choice?.itemId);
      if (!choice || !match || match.completed !== (choice.action === 'restore')) {
        if (!matches.length) throw new Error('הפריט השתנה. נסו להוסיף אותו שוב.');
        done(matches);
        return;
      }
      const changes = match.completed ? { completed: false } : {
        quantity: match.quantity + fields.quantity, unit_id: match.unit_id,
      };
      if (changes.quantity !== undefined && !Number.isFinite(changes.quantity)) {
        throw new Error('הכמות גדולה מדי.');
      }
      write(match, changes);
    });
  }, saveToVocabulary ? ['list_vocabulary'] : []);
}

function changeItem(db, listId, itemId, change, extraStores) {
  return changeList(db, listId, (tx, read, done, list) => {
    read(tx.objectStore('items').get([...listKey(listId), itemId]), (item) => {
      if (!item || item.deleted) throw new Error('הפריט אינו זמין.');
      change({ tx, read, list, item });
    });
  }, extraStores);
}

export function setItemCompleted(db, listId, itemId, completed) {
  return changeItem(db, listId, itemId, ({ tx, list, item }) => {
    if (item.completed !== completed) writeItem(tx, list, item, { completed });
  });
}

export function updateItem(db, listId, itemId, input, original) {
  const fields = itemFields(input);
  const changes = Object.fromEntries(
    Object.entries(fields).filter(([key, value]) => value !== original[key]),
  );
  if ('quantity' in changes || 'unit_id' in changes) {
    changes.quantity = fields.quantity;
    changes.unit_id = fields.unit_id;
  }
  const vocabularyName = normalizeVocabularyName(original.name ?? '');
  const updateVocabulary = 'category_id' in changes &&
    normalizeVocabularyName(fields.name) === vocabularyName;
  return changeItem(db, listId, itemId, ({ tx, read, list, item }) => {
    if (!Object.keys(changes).length) return;
    writeItem(tx, list, item, changes);
    if (!updateVocabulary || normalizeVocabularyName(item.name) !== vocabularyName) return;

    const vocabulary = tx.objectStore('list_vocabulary');
    read(vocabulary.get([...listKey(listId), vocabularyName]), (entry) => {
      if (entry && entry.default_category_id !== changes.category_id) {
        vocabulary.put({ ...entry, default_category_id: changes.category_id });
      }
    });
  }, updateVocabulary ? ['list_vocabulary'] : []);
}

export function removeItem(db, listId, itemId) {
  return changeList(db, listId, (tx, read, done, list) => {
    const items = tx.objectStore('items');
    read(items.get([...listKey(listId), itemId]), (item) => {
      if (!item || item.deleted) throw new Error('הפריט אינו זמין.');
      const updated_at = new Date().toISOString();
      items.put({ ...item, deleted: true, updated_at });
      const operationId = enqueue(tx, list, 'DELETE_ITEM', itemId,
        { deleted: false, updated_at: item.updated_at }, { deleted: true, updated_at });
      done(operationId);
    });
  });
}

export function undoRemoveItem(db, listId, itemId, operationId) {
  return changeList(db, listId, (tx, read) => {
    const operations = tx.objectStore('operations');
    const items = tx.objectStore('items');
    read(operations.get(operationId), (op) => {
      if (!op || op.account_id !== ACCOUNT || op.list_id !== listId || op.target !== itemId ||
          op.type !== 'DELETE_ITEM' || op.status !== 'pending') {
        throw new Error('לא ניתן לבטל את ההסרה המקומית.');
      }
      read(items.get([...listKey(listId), itemId]), (item) => {
        if (!item?.deleted || item.updated_at !== op.changes.updated_at) {
          throw new Error('הפריט השתנה מאז ההסרה.');
        }
        items.put({ ...item, ...op.base_values });
        operations.put({ ...op, status: 'cancelled' });
      });
    });
  });
}

export function resetPurchased(db, listId, itemIds) {
  const selected = new Set(itemIds);
  return changeList(db, listId, (tx, read, done, list) => {
    const items = tx.objectStore('items');
    read(items.index('list').getAll(listKey(listId)), (entries) => {
      const reset = entries.filter((item) => selected.has(item.item_id) && item.completed && !item.deleted);
      const updated_at = new Date().toISOString();
      for (const item of reset) items.put({ ...item, completed: false, updated_at });
      if (reset.length) enqueue(tx, list, 'RESET_COMPLETED', listId, { completed: true },
        { item_ids: reset.map((item) => item.item_id), completed: false, updated_at });
    });
  });
}
