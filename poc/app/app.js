import {
  addItem, browseLists, createList, deleteTrashedList, openDatabase, removeItem, renameList, reopen,
  resetPurchased, restoreList, setItemCompleted, trashList, undoRemoveItem, updateItem,
} from './db.js';
import { categories, units } from './catalog.js';
import { attachProductPicker } from './product-picker.js';

const byId = (id) => document.getElementById(id);
const addForm = byId('add');
const editForm = byId('edit-form');
const editDialog = byId('edit');
const duplicateDialog = byId('duplicate');
const purchased = byId('purchased');
const manageDialog = byId('manage');
const trashDialog = byId('confirm-trash');
const deleteListDialog = byId('confirm-delete-list');
const collator = new Intl.Collator('he');
let db;
let current;
let editing;
let duplicateInput;
let managedList;
let listToDelete;
const removeDialog = byId('confirm-remove');
const resetDialog = byId('confirm-reset');
let resetSelection;
let recentPurchase;
let refreshRevision = 0;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function addFields(container) {
  const quantity = document.createElement('input');
  Object.assign(quantity, {
    name: 'quantity', type: 'number', step: 'any', inputMode: 'decimal',
    required: true, defaultValue: '1',
  });
  const notes = document.createElement('textarea');
  Object.assign(notes, { name: 'notes', rows: 2, maxLength: 500 });
  function select(name, entries) {
    const input = document.createElement('select');
    input.name = name;
    for (const [value, label] of Object.entries(entries)) input.add(new Option(label, value));
    return input;
  }
  const category = select('category_id', categories);
  category.options[category.options.length - 1].defaultSelected = true;
  for (const [label, input] of [
    ['כמות', quantity], ['יחידה', select('unit_id', units)], ['מחלקה', category], ['הערות', notes],
  ]) {
    const wrapper = element('label', label);
    wrapper.append(input);
    container.append(wrapper);
  }
}

addFields(byId('add-fields'));
addFields(byId('edit-fields'));
attachProductPicker(addForm);

function showError(id, error) {
  const node = byId(id);
  node.textContent = error
    ? (error.constructor === Error ? error.message : 'השמירה לא הושלמה. אפשר לנסות שוב.')
    : '';
  node.hidden = !error;
}

function openEdit(item) {
  editing = item;
  for (const field of ['name', 'quantity', 'unit_id', 'category_id', 'notes']) {
    editForm.elements.namedItem(field).value = item[field];
  }
  showError('edit-error');
  editDialog.showModal();
  byId('edit-name').focus();
}

function row(item) {
  const li = document.createElement('li');
  li.className = 'row';
  const label = document.createElement('label');
  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = item.completed;
  toggle.dataset.item = item.item_id;
  toggle.setAttribute('aria-label', 'נרכש: ' + item.name);
  toggle.addEventListener('change', async () => {
    const completed = toggle.checked;
    toggle.checked = item.completed;
    toggle.disabled = true;
    try {
      const { ok } = await commit(() => setItemCompleted(db, item.list_id, item.item_id, completed));
      if (ok && completed && current?.list.list_id === item.list_id) {
        recentPurchase = item.item_id;
        renderPurchaseFeedback();
      }
    } finally {
      toggle.disabled = false;
    }
  });
  label.append(toggle);
  const edit = element('button', item.name);
  edit.type = 'button';
  edit.className = 'item';
  edit.dataset.item = item.item_id;
  edit.setAttribute('aria-label', 'עריכת ' + item.name);
  const info = element('span', item.quantity + ' ' + units[item.unit_id] +
    (item.notes ? ' · ' + item.notes : ''));
  edit.append(info);
  edit.addEventListener('click', () => openEdit(item));
  li.append(label, edit);
  return li;
}

function renderGroups(container, items) {
  container.replaceChildren();
  for (const [category, title] of Object.entries(categories)) {
    const group = items.filter((item) => item.category_id === category);
    if (!group.length) continue;
    group.sort((a, b) => collator.compare(a.name, b.name) || a.item_id.localeCompare(b.item_id));
    const section = document.createElement('section');
    section.className = 'group';
    const list = document.createElement('ul');
    list.append(...group.map(row));
    section.append(element('h2', title), list);
    container.append(section);
  }
}

function listButton(label, action) {
  const button = element('button', label);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}

function renderPurchaseFeedback() {
  const item = current?.items.find((entry) =>
    entry.item_id === recentPurchase && entry.completed && !entry.deleted);
  if (!item) recentPurchase = null;
  byId('purchase-feedback').hidden = !item;
  byId('purchase-message').textContent = item ? 'סומן כנרכש: ' + item.name : '';
}

function renderOverview(lists) {
  recentPurchase = null;
  if (current) {
    for (const dialog of [manageDialog, trashDialog, editDialog, duplicateDialog, removeDialog, resetDialog]) dialog.close();
  }
  current = null;
  byId('list-overview').hidden = false;
  byId('shopping').hidden = true;
  byId('heading').textContent = 'הרשימות שלי';

  const active = byId('saved-lists');
  const trashed = byId('trashed-lists');
  active.replaceChildren();
  trashed.replaceChildren();
  for (const list of lists.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const row = document.createElement('li');
    if (list.trashed_at) {
      const restore = listButton('שחזור', async () => {
        restore.disabled = true;
        try {
          const { ok } = await commit(() => restoreList(db, list.list_id));
          if (ok) byId('heading').focus();
        } finally {
          restore.disabled = false;
        }
      });
      restore.setAttribute('aria-label', 'שחזור ' + list.name);
      row.append(element('strong', list.name), restore);
      if (list.owned_by_me && !list.spreadsheet_id) {
        const remove = listButton('מחיקה', () => confirmDeleteList(list));
        remove.className = 'delete-trashed-list';
        remove.setAttribute('aria-label', 'מחיקת ' + list.name);
        row.append(remove);
      }
      trashed.append(row);
      continue;
    }
    const open = listButton(list.name, () => navigate(list.list_id));
    open.setAttribute('aria-label', 'פתיחת ' + list.name);
    open.append(element('span', `${list.openCount} פתוחים · ${list.completedCount} נרכשו`));
    const manage = listButton('ניהול', () => openManage(list));
    manage.setAttribute('aria-label', 'ניהול ' + list.name);
    row.append(open, manage);
    active.append(row);
  }
  byId('trash').hidden = !trashed.childElementCount;
  byId('trash-count').textContent = `סל המחזור (${trashed.childElementCount})`;
}

function renderList(snapshot) {
  if (current?.list.list_id !== snapshot.list.list_id) {
    clearAdd();
    purchased.open = false;
    recentPurchase = null;
    deleteListDialog.close();
    removeDialog.close();
    resetDialog.close();
    byId('removal-feedback').replaceChildren();
    editDialog.close();
    duplicateDialog.close();
  }
  current = snapshot;
  byId('list-overview').hidden = true;
  byId('shopping').hidden = false;
  byId('heading').textContent = current.list.name;
  renderPurchaseFeedback();
  const focused = document.activeElement;
  const items = current.items.filter((item) => !item.deleted);
  const active = items.filter((item) => !item.completed);
  const completed = items.filter((item) => item.completed);
  byId('shopping-progress').textContent = 'נרכשו ' + completed.length + ' מתוך ' + items.length;
  byId('reset-purchased').hidden = !completed.length;
  renderGroups(byId('active'), active);
  if (!active.length) byId('active').append(element('p', 'אין פריטים פתוחים.'));
  renderGroups(byId('completed'), completed);
  byId('purchased-count').textContent = 'נרכשו (' + completed.length + ')';
  if (focused.dataset.item) {
    const replacement = document.querySelector(
      focused.localName + '[data-item="' + CSS.escape(focused.dataset.item) + '"]',
    );
    (replacement?.getClientRects().length ? replacement : byId('purchased-count')).focus();
  }
}

function setLocation(listId, replace = false) {
  const hash = listId ? '#list=' + listId : '';
  if (location.hash === hash) return;
  history[replace ? 'replaceState' : 'pushState'](null, '', location.pathname + location.search + hash);
}

async function refresh() {
  const revision = ++refreshRevision;
  const listId = /^#list=([a-f0-9-]{36})$/.exec(location.hash)?.[1];
  if (listId) {
    const snapshot = await reopen(db, listId);
    if (revision !== refreshRevision) return;
    if (snapshot) {
      renderList(snapshot);
      return;
    }
    setLocation(null, true);
  }
  const lists = await browseLists(db);
  if (revision === refreshRevision) renderOverview(lists);
}

async function navigate(listId) {
  setLocation(listId);
  try {
    await refresh();
    byId('heading').focus();
  } catch (error) {
    showError('error', error);
  }
}

function refreshFromEvent() {
  if (db) refresh().catch((error) => showError('error', error));
}

const channel = 'BroadcastChannel' in window ? new BroadcastChannel('shopping-list-local-fixture') : null;
channel?.addEventListener('message', refreshFromEvent);
window.addEventListener('hashchange', refreshFromEvent);

async function commit(write, errorId = 'error') {
  showError(errorId);
  try {
    const result = await write();
    if (result) return { ok: true, result };
  } catch (error) {
    byId('notice').textContent = 'הנתונים נשמרים במכשיר הזה';
    showError(errorId, error);
    return { ok: false };
  }
  byId('notice').textContent = 'נשמר במכשיר';
  channel?.postMessage('changed');
  try {
    await refresh();
  } catch {
    showError('error', new Error('השינוי נשמר. כדי לטעון את הרשימה מחדש, רעננו את הדף.'));
  }
  return { ok: true };
}

function lock(form, handler) {
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const controls = Array.from(form.elements);
    if (controls.some((control) => control.disabled)) return;
    const input = Object.fromEntries(new FormData(form));
    for (const control of controls) control.disabled = true;
    try {
      await handler(input);
    } finally {
      for (const control of controls) control.disabled = false;
      if (form === addForm && !duplicateDialog.open) byId('add-name').focus();
    }
  });
}

lock(byId('create'), async ({ name }) => {
  const { ok } = await commit(async () => {
    setLocation(await createList(db, name));
  });
  if (ok) {
    byId('create').reset();
    byId('add-name').focus();
  }
});

function openManage(list) {
  managedList = list;
  byId('manage-name').value = list.name;
  showError('manage-error');
  manageDialog.showModal();
  byId('manage-name').focus();
}

byId('all-lists').addEventListener('click', () => navigate(null));
byId('manage-list').addEventListener('click', () => openManage(current.list));

lock(byId('manage-form'), async ({ name }) => {
  const { ok } = await commit(() => renameList(db, managedList.list_id, name), 'manage-error');
  if (ok) {
    manageDialog.close();
    if (current) byId('manage-list').focus();
    else byId('heading').focus();
  }
});

byId('show-trash').addEventListener('click', () => {
  byId('confirm-trash-description').textContent =
    `להעביר את ״${managedList.name}״ לסל המחזור? אפשר לשחזר אותה עם כל הפריטים.`;
  showError('trash-error');
  manageDialog.close();
  trashDialog.showModal();
});

lock(byId('trash-form'), async () => {
  const listId = managedList.list_id;
  const { ok } = await commit(() => trashList(db, listId), 'trash-error');
  if (ok) {
    trashDialog.close();
    byId('heading').focus();
  }
});

function confirmDeleteList(list) {
  listToDelete = list;
  byId('delete-list-description').textContent =
    `למחוק את ״${list.name}״ ואת כל הפריטים שלה? אי אפשר לשחזר רשימה שנמחקה לצמיתות.`;
  showError('delete-list-error');
  deleteListDialog.showModal();
}

lock(byId('delete-list-form'), async () => {
  const listId = listToDelete.list_id;
  const { ok } = await commit(() => deleteTrashedList(db, listId), 'delete-list-error');
  if (ok) {
    deleteListDialog.close();
    (current || byId('trash').hidden ? byId('heading') : byId('trash-count')).focus();
  }
});

function showMatches(matches) {
  byId('matches').replaceChildren(...matches.map((item) => {
    const action = item.completed ? 'restore' : 'increase';
    const verb = item.completed ? 'החזרה לרשימה' : 'הגדלת כמות';
    const button = element('button', verb + ' · ' + item.name + ' (' + item.quantity + ' ' +
      units[item.unit_id] + ', ' + categories[item.category_id] + ')');
    button.type = 'button';
    button.addEventListener('click', () => chooseDuplicate({ action, itemId: item.item_id }));
    return button;
  }));
}

function clearAdd() {
  addForm.reset();
  byId('options').open = false;
}

lock(addForm, async (input) => {
  const listId = current?.list.list_id;
  if (!listId) return;
  const { ok, result } = await commit(() => addItem(db, listId, input));
  if (!ok || current?.list.list_id !== listId) return;
  if (result) {
    duplicateInput = input;
    showError('duplicate-error');
    showMatches(result);
    duplicateDialog.showModal();
  } else {
    clearAdd();
  }
});

async function chooseDuplicate(choice) {
  const listId = current?.list.list_id;
  if (!listId) return;
  const controls = [...duplicateDialog.querySelectorAll('button')];
  if (controls.some((control) => control.disabled)) return;
  for (const control of controls) control.disabled = true;
  try {
    const { ok, result } = await commit(
      () => addItem(db, listId, duplicateInput, choice), 'duplicate-error',
    );
    if (!ok || current?.list.list_id !== listId) return;
    if (result) {
      showMatches(result);
      byId('matches').firstElementChild.focus();
    } else {
      clearAdd();
      duplicateDialog.close();
    }
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

byId('separate').addEventListener('click', () => chooseDuplicate({ action: 'separate' }));
duplicateDialog.addEventListener('close', () => byId('add-name').focus());
editDialog.addEventListener('close', () => {
  const selector = 'button[data-item="' + CSS.escape(editing.item_id) + '"]';
  document.querySelector(selector)?.focus();
});

byId('undo-purchase').addEventListener('click', async (event) => {
  const button = event.currentTarget;
  const itemId = recentPurchase;
  const listId = current?.list.list_id;
  if (!listId || !itemId) return;
  button.disabled = true;
  try {
    const { ok } = await commit(() => setItemCompleted(db, listId, itemId, false));
    if (ok && current?.list.list_id === listId) {
      document.querySelector('input[data-item="' + CSS.escape(itemId) + '"]')?.focus();
    }
  } finally {
    button.disabled = false;
  }
});

byId('remove-item').addEventListener('click', () => {
  byId('remove-description').textContent = 'להסיר את ״' + editing.name + '״ מהרשימה?';
  showError('remove-error');
  removeDialog.showModal();
});

lock(byId('remove-form'), async () => {
  const item = editing;
  let operationId;
  const { ok } = await commit(async () => {
    operationId = await removeItem(db, item.list_id, item.item_id);
  }, 'remove-error');
  if (ok) {
    removeDialog.close();
    editDialog.close();
    if (current?.list.list_id === item.list_id) {
      offerRemovalUndo(item, operationId);
      byId('add-name').focus();
    }
  }
});

function offerRemovalUndo(item, operationId) {
  const feedback = document.createElement('div');
  const message = element('span', 'הוסר מהרשימה: ' + item.name);
  message.setAttribute('role', 'status');
  const deadline = Date.now() + 5000;
  const button = listButton('ביטול הסרה', async () => {
    if (Date.now() > deadline) return;
    button.disabled = true;
    const { ok } = await commit(() => undoRemoveItem(db, item.list_id, item.item_id, operationId));
    if (ok) feedback.remove();
    else button.disabled = false;
  });
  feedback.append(message, button);
  byId('removal-feedback').append(feedback);
  setTimeout(() => feedback.remove(), 5000);
}

byId('reset-purchased').addEventListener('click', () => {
  const itemIds = current.items.filter((item) => item.completed && !item.deleted).map((item) => item.item_id);
  if (!itemIds.length) return;
  resetSelection = { listId: current.list.list_id, itemIds };
  byId('reset-description').textContent = 'להחזיר לרשימה את הפריטים שנרכשו (' + itemIds.length + ')?';
  showError('reset-error');
  resetDialog.showModal();
});

lock(byId('reset-form'), async () => {
  const { listId, itemIds } = resetSelection;
  const { ok } = await commit(() => resetPurchased(db, listId, itemIds), 'reset-error');
  if (ok) {
    resetDialog.close();
    byId('purchased-count').focus();
  }
});

lock(editForm, async (input) => {
  const { ok } = await commit(() => updateItem(db, editing.list_id, editing.item_id, input, editing),
    'edit-error');
  if (ok) editDialog.close();
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => byId(button.dataset.close).close());
}
for (const dialog of [editDialog, duplicateDialog, manageDialog, trashDialog, deleteListDialog, removeDialog, resetDialog]) {
  dialog.addEventListener('cancel', (event) => {
    if (dialog.querySelector('button:disabled')) event.preventDefault();
  });
}

async function start() {
  byId('retry').hidden = true;
  showError('error');
  try {
    db ??= await openDatabase();
    await refresh();
    byId('notice').textContent = 'הנתונים נשמרים במכשיר הזה';
  } catch {
    byId('notice').textContent = '';
    showError('error', new Error('לא ניתן לפתוח את האחסון המקומי. אפשר לנסות שוב.'));
    byId('retry').hidden = false;
  }
}

byId('retry').addEventListener('click', start);
start();

if ('serviceWorker' in navigator) {
  const preparationError = byId('offline-error');
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
    .then((registration) => {
      function showWorkerState() {
        const installing = registration.installing;
        const preparing = installing && installing.state !== 'redundant';
        preparationError.hidden = Boolean(registration.active || registration.waiting || preparing);
        byId('update').hidden = !registration.waiting;
      }
      function watchInstallation() {
        registration.installing?.addEventListener('statechange', showWorkerState);
        showWorkerState();
      }
      watchInstallation();
      registration.addEventListener('updatefound', watchInstallation);
      navigator.serviceWorker.addEventListener('controllerchange', showWorkerState);
    })
    .catch(() => {
      preparationError.hidden = false;
    });
}
