import { addItem, createList, openDatabase, reopen, setItemCompleted, updateItem } from './db.js';
import { categories, units } from './catalog.js';
import { attachProductPicker } from './product-picker.js';

const byId = (id) => document.getElementById(id);
const addForm = byId('add');
const editForm = byId('edit-form');
const editDialog = byId('edit');
const duplicateDialog = byId('duplicate');
const purchased = byId('purchased');
const collator = new Intl.Collator('he');
let db;
let current;
let editing;
let duplicateInput;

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
    await commit(() => setItemCompleted(db, item.list_id, item.item_id, completed));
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

async function refresh() {
  const snapshot = await reopen(db);
  if (current && (!snapshot || snapshot.list.sequence < current.list.sequence)) return;
  current = snapshot;
  byId('create').hidden = Boolean(current);
  byId('shopping').hidden = !current;
  byId('heading').textContent = current?.list.name ?? 'רשימת קניות';
  if (!current) return;
  const focused = document.activeElement;
  const items = current.items.filter((item) => !item.deleted);
  const active = items.filter((item) => !item.completed);
  const completed = items.filter((item) => item.completed);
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

const channel = 'BroadcastChannel' in window ? new BroadcastChannel('shopping-list-local-fixture') : null;
channel?.addEventListener('message', () => {
  if (db) refresh().catch((error) => showError('error', error));
});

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

lock(byId('create'), async () => {
  const name = byId('list-name').value;
  const { ok } = await commit(() => createList(db, name));
  if (ok) byId('add-name').focus();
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
  const { ok, result } = await commit(() => addItem(db, current.list.list_id, input));
  if (!ok) return;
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
  const controls = [...duplicateDialog.querySelectorAll('button')];
  if (controls.some((control) => control.disabled)) return;
  for (const control of controls) control.disabled = true;
  try {
    const { ok, result } = await commit(
      () => addItem(db, current.list.list_id, duplicateInput, choice), 'duplicate-error',
    );
    if (!ok) return;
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

lock(editForm, async (input) => {
  const { ok } = await commit(() => updateItem(db, editing.list_id, editing.item_id, input, editing),
    'edit-error');
  if (ok) editDialog.close();
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => byId(button.dataset.close).close());
}
for (const dialog of [editDialog, duplicateDialog]) {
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
