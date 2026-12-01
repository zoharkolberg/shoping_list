import { categories, itemFields, normalizeName } from './catalog.js';

export const DATABASE = 'shopping_lists_db';
const VERSION = 1;
const ACCOUNT = 'local-fixture:task-006';
const stores = {
  accounts: 'account_id',
  lists: ['account_id', 'list_id'],
  items: ['account_id', 'list_id', 'item_id'],
  categories: ['account_id', 'list_id', 'category_id'],
  personal_catalog: ['account_id', 'product_id'],
  preferences: ['account_id', 'setting_key'],
  operations: 'operation_id',
  conflicts: 'conflict_id',
};

export function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, VERSION);
    request.onupgradeneeded = () => {
      for (const [name, keyPath] of Object.entries(stores)) {
        const store = request.result.createObjectStore(name, { keyPath });
        if (name === 'lists') store.createIndex('account', 'account_id');
        if (['items', 'categories', 'operations', 'conflicts'].includes(name)) {
          store.createIndex('list', ['account_id', 'list_id']);
        }
        if (['operations', 'conflicts'].includes(name)) {
          store.createIndex('status', ['account_id', 'list_id', 'status']);
        }
      }
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('יש לסגור חלונות אחרים של הרשימה ולנסות שוב.'));
    request.onsuccess = () => {
      const db = request.result;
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

export function reopen(db) {
  return transact(db, ['lists', 'items'], 'readonly', (tx, read, done) => {
    read(tx.objectStore('lists').index('account').getAll(ACCOUNT), (lists) => {
      const [list] = lists;
      if (!list) {
        done(null);
        return;
      }
      read(tx.objectStore('items').index('list').getAll(listKey(list.list_id)), (items) => {
        done({ list, items });
      });
    });
  });
}

function enqueue(tx, list, type, target, base_values, changes) {
  const sequence = list.sequence + 1;
  tx.objectStore('lists').put({ ...list, sequence });
  tx.objectStore('operations').add({
    operation_id: crypto.randomUUID(), account_id: ACCOUNT, list_id: list.list_id,
    type, target, base_values, changes, sequence, created_at: new Date().toISOString(),
    status: 'pending', retry_count: 0, last_error: null, depends_on: [],
  });
}

export function createList(db, name) {
  name = name.trim();
  if (!name || name.length > 100) throw new Error('יש להזין שם רשימה באורך של עד 100 תווים.');
  return transact(db, ['lists', 'categories', 'operations'], 'readwrite', (tx, read) => {
    read(tx.objectStore('lists').index('account').getKey(ACCOUNT), (existing) => {
      if (existing) return;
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

function changeList(db, listId, change) {
  return transact(db, ['lists', 'items', 'operations'], 'readwrite', (tx, read, done) => {
    read(tx.objectStore('lists').get(listKey(listId)), (list) => {
      if (!list) throw new Error('הרשימה אינה זמינה. יש לפתוח אותה מחדש.');
      change(tx, read, done, list);
    });
  });
}

export function addItem(db, listId, input, choice) {
  const fields = itemFields(input);
  return changeList(db, listId, (tx, read, done, list) => {
    read(tx.objectStore('items').index('list').getAll(listKey(listId)), (items) => {
      const matches = items.filter((item) => !item.deleted && item.unit_id === fields.unit_id &&
        item.notes === fields.notes && normalizeName(item.name) === normalizeName(fields.name));
      if (choice?.action === 'separate' || (!choice && matches.length === 0)) {
        writeItem(tx, list, null, fields);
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
      writeItem(tx, list, match, changes);
    });
  });
}

function changeItem(db, listId, itemId, getChanges) {
  return changeList(db, listId, (tx, read, done, list) => {
    read(tx.objectStore('items').get([...listKey(listId), itemId]), (item) => {
      if (!item || item.deleted) throw new Error('הפריט אינו זמין.');
      const changes = getChanges(item);
      if (Object.keys(changes).length) writeItem(tx, list, item, changes);
    });
  });
}

export function setItemCompleted(db, listId, itemId, completed) {
  return changeItem(db, listId, itemId, (item) => (
    item.completed === completed ? {} : { completed }
  ));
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
  return changeItem(db, listId, itemId, () => changes);
}
