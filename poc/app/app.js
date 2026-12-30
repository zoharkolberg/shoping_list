const familyMode = location.pathname.endsWith('/family.html');
import {
  addItem, browseLists, createList, deleteTrashedList, openDatabase, removeCategory, removeItem, removePurchased, renameList, reopen,
  resetPurchased, restoreList, setItemCompleted, trashList, undoRemoveItem, updateItem,
} from './db.js';
import { categories, units } from './catalog.js';
import { attachProductPicker } from './product-picker.js';
import { createCloudController } from './cloud.js';
import { cloudSaveState } from './cloud-sync.js';

const byId = (id) => document.getElementById(id);
const addForm = byId('add');
const editForm = byId('edit-form');
const editDialog = byId('edit');
const duplicateDialog = byId('duplicate');
const purchased = byId('purchased');
const manageDialog = byId('manage');
const categoriesDialog = byId('manage-categories');
const categoryRemovalForm = byId('category-removal-form');
const sourceCategory = byId('remove-category-source');
const destinationCategory = byId('remove-category-destination');
const cloudDialog = byId('cloud-dialog');
const cloudPanel = byId('cloud-panel');
const cloudConnect = byId('cloud-connect');
const cloudShare = byId('cloud-share-form');
const participantList = byId('cloud-participant-list');
const participantsStatus = byId('cloud-participants-status');
let participantsRequest = 0;
const trashDialog = byId('confirm-trash');
const deleteListDialog = byId('confirm-delete-list');
const collator = new Intl.Collator('he');
let db;
let cloud;
let cloudList;
let cloudBusy = false;
const invitedFile = () => /^#invite=([A-Za-z0-9_-]{1,200})$/.exec(location.hash)?.[1];
let activeCloudKey;
const accountId = () => cloud?.account()?.sub;
let current;
let editing;
let duplicateInput;
let managedList;
let managedCategories;
let listToDelete;
const removeDialog = byId('confirm-remove');
const resetDialog = byId('confirm-reset');
let resetSelection;
let refreshRevision = 0;

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function addFields(container, useQuantityChoices = false) {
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
  const quantityFields = [['כמות', quantity]];
  if (useQuantityChoices) {
    const choices = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [i + 1, i + 1]));
    quantityFields.splice(0, 1,
      ['כמות', select('quantity_choice', { ...choices, other: 'אחר' })],
      ['כמות אחרת', quantity]);
  }
  const category = select('category_id', {});
  const newCategory = document.createElement('input');
  Object.assign(newCategory, { name: 'new_category_name', type: 'text', maxLength: 100 });
  for (const [label, input] of [
    ...quantityFields, ['יחידה', select('unit_id', units)], ['מחלקה', category],
    ['שם חדש', newCategory], ['הערות', notes],
  ]) {
    const wrapper = element('label', label);
    wrapper.classList.toggle('wide-field', ['category_id', 'new_category_name', 'notes'].includes(input.name));
    wrapper.hidden = input === newCategory;
    if (useQuantityChoices && input.name === 'quantity_choice') input.setAttribute('aria-label', label);
    wrapper.append(input);
    container.append(wrapper);
  }
}

addFields(byId('add-fields'));
addFields(byId('edit-fields'), true);
const editQuantityChoice = editForm.elements.namedItem('quantity_choice');
const editQuantity = editForm.elements.namedItem('quantity');
function updateEditQuantity() {
  const other = editQuantityChoice.value === 'other';
  editQuantity.parentElement.hidden = !other;
  editQuantity.required = other;
}
editQuantityChoice.addEventListener('change', () => {
  updateEditQuantity();
  if (editQuantity.required) editQuantity.focus();
});
let addCategories = new Map();
const addCategorySelect = addForm.elements.namedItem('category_id');
const editCategorySelect = editForm.elements.namedItem('category_id');
const addCategoryName = addForm.elements.namedItem('new_category_name');
const editCategoryName = editForm.elements.namedItem('new_category_name');
const newCategoryOption = 'new-category';
const recentItemIds = new Set();
let submittingSuggestion = false;
const setProductChoices = attachProductPicker(addForm, () => {
  submittingSuggestion = true;
  try {
    addForm.requestSubmit();
  } finally {
    submittingSuggestion = false;
  }
});

function categoryChoices(rows) {
  const active = new Map(rows.filter(row => row.active).map(row => [row.category_id, row.name]));
  const ordered = new Map();
  for (const id of Object.keys(categories)) {
    if (id !== 'other' && active.has(id)) ordered.set(id, active.get(id));
  }
  for (const [id, name] of active) {
    if (!Object.hasOwn(categories, id)) ordered.set(id, name);
  }
  ordered.set('other', active.get('other') ?? categories.other);
  return ordered;
}

function setCategoryOptions(select, choices, selected, allowCreation = false) {
  const options = Array.from(choices, ([id, name]) => new Option(name, id, id === 'other'));
  if (allowCreation) options.push(new Option('הוספת מחלקה', newCategoryOption));
  select.replaceChildren(...options);
  if (choices.has(selected) || (allowCreation && selected === newCategoryOption)) select.value = selected;
  else if (choices.has('other')) select.value = 'other';
}

function updateNewCategoryField(select, input, focus = false) {
  const creating = select.value === newCategoryOption;
  input.parentElement.hidden = !creating;
  input.required = creating;
  if (creating && focus) input.focus();
}

addCategorySelect.addEventListener('change', () => updateNewCategoryField(addCategorySelect, addCategoryName, true));
editCategorySelect.addEventListener('change', () => updateNewCategoryField(editCategorySelect, editCategoryName, true));
addCategoryName.addEventListener('invalid', () => { byId('options').open = true; });

function showError(id, error) {
  const node = byId(id);
  node.textContent = error
    ? (error.constructor === Error ? error.message : 'השמירה לא הושלמה. אפשר לנסות שוב.')
    : '';
  node.hidden = !error;
}

function openEdit(item) {
  editing = item;
  for (const field of ['name', 'quantity', 'unit_id', 'notes']) {
    editForm.elements.namedItem(field).value = item[field];
  }
  editQuantityChoice.value = Number.isInteger(item.quantity) && item.quantity >= 1 && item.quantity <= 10
    ? String(item.quantity) : 'other';
  updateEditQuantity();
  setCategoryOptions(editCategorySelect, addCategories, item.category_id, true);
  editCategoryName.value = '';
  updateNewCategoryField(editCategorySelect, editCategoryName);
  showError('edit-error');
  editDialog.showModal();
  byId('edit-name').focus();
}

function row(item) {
  const canEdit = current.list.can_edit !== false;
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
      await commit(() => setItemCompleted(db, item.list_id, item.item_id, completed, accountId()));
    } finally {
      toggle.disabled = false;
    }
  });
  toggle.disabled = !canEdit;
  label.append(toggle);
  const edit = element(canEdit ? 'button' : 'div', item.name);
  edit.className = 'item';
  if (canEdit) {
    edit.type = 'button';
    edit.dataset.item = item.item_id;
    edit.setAttribute('aria-label', 'עריכת ' + item.name);
    edit.addEventListener('click', () => openEdit(item));
  }
  const info = element('span', item.quantity + ' ' + units[item.unit_id] +
    (!addCategories.has(item.category_id) ? ' · יש לעדכן מחלקה' : '') +
    (item.notes ? ' · ' + item.notes : ''));
  edit.append(info);
  li.append(label, edit);
  return li;
}

function recentRow(item) {
  const li = document.createElement('li');
  li.className = 'recent-item';
  const edit = listButton(item.name, () => openEdit(item));
  edit.className = 'item';
  edit.dataset.item = item.item_id;
  edit.setAttribute('aria-label', 'עריכת ' + item.name);
  edit.append(element('span', 'לחץ לעריכה'));
  li.append(edit);
  return li;
}

function renderGroups(container, items) {
  container.replaceChildren();
  for (const [category, title] of addCategories) {
    const group = items.filter(item => (addCategories.has(item.category_id) ? item.category_id : 'other') === category);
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

function renderOverview(lists) {
  if (current) {
    for (const dialog of [categoriesDialog, manageDialog, trashDialog, editDialog, duplicateDialog, removeDialog, resetDialog]) dialog.close();
  }
  current = null;
  setActiveCloudList(null);
  byId('cloud-notice').hidden = true;
  byId('list-overview').hidden = false;
  byId('shopping').hidden = true;
  byId('heading').textContent = 'הרשימות שלי';

  const active = byId('saved-lists');
  const shared = byId('shared-lists');
  shared.replaceChildren();
  const trashed = byId('trashed-lists');
  active.replaceChildren();
  trashed.replaceChildren();
  for (const list of lists.sort((a, b) => b.created_at.localeCompare(a.created_at))) {
    const row = document.createElement('li');
    if (list.trashed_at) {
      const restore = listButton('שחזור', async () => {
        restore.disabled = true;
        try {
          const { ok } = await commit(() => restoreList(db, list.list_id, accountId()));
          if (ok) byId('heading').focus();
        } finally {
          restore.disabled = false;
        }
      });
      restore.setAttribute('aria-label', 'שחזור ' + list.name);
      row.append(element('strong', list.name), restore);
      if (!familyMode && list.owned_by_me && !list.spreadsheet_id) {
        const remove = listButton('מחיקה', () => confirmDeleteList(list));
        remove.className = 'delete-trashed-list';
        remove.setAttribute('aria-label', 'מחיקת ' + list.name);
        row.append(remove);
      }
      trashed.append(row);
      continue;
    }
    const open = listButton(list.name, () => navigate(list.list_id));
    const owner = !list.owned_by_me ? list.owner_name : '';
    open.setAttribute('aria-label', 'פתיחת ' + list.name + (owner ? ' · ' + owner : ''));
    if (owner) open.append(element('span', 'בעלות: ' + owner));
    open.append(element('span', `${list.openCount} פתוחים · ${list.completedCount} נרכשו`));
    const manage = listButton('ניהול', () => openManage(list));
    manage.setAttribute('aria-label', 'ניהול ' + list.name);
    row.append(open, manage);
    (list.owned_by_me ? active : shared).append(row);
  }
  byId('shared-lists-section').hidden = !shared.childElementCount;
  byId('trash').hidden = !trashed.childElementCount;
  byId('trash-count').textContent = `סל המחזור (${trashed.childElementCount})`;
}

function renderList(snapshot) {
  const changedList = current?.list.list_id !== snapshot.list.list_id;
  if (changedList) {
    clearAdd();
    purchased.open = false;
    deleteListDialog.close();
    removeDialog.close();
    resetDialog.close();
    byId('removal-feedback').replaceChildren();
    editDialog.close();
    duplicateDialog.close();
    categoriesDialog.close();
  }
  current = snapshot;
  renderCloudSaveStatus();
  const nextCategories = categoryChoices(snapshot.categories);
  if (changedList || nextCategories.size !== addCategories.size ||
      [...nextCategories].some(([id, name]) => addCategories.get(id) !== name)) {
    setCategoryOptions(addCategorySelect, nextCategories, changedList ? 'other' : addCategorySelect.value, true);
  }
  addCategories = nextCategories;
  const listId = current.list.list_id;
  if (!listId || !activeCloudKey?.startsWith(listId + '/')) byId('cloud-notice').hidden = true;
  setActiveCloudList(listId);
  addForm.hidden = current.list.can_edit === false;
  setProductChoices(snapshot.vocabulary, addCategories);
  byId('list-overview').hidden = true;
  byId('shopping').hidden = false;
  byId('heading').textContent = current.list.name;
  const focused = document.activeElement;
  const items = current.items.filter((item) => !item.deleted);
  const active = items.filter((item) => !item.completed);
  const completed = items.filter((item) => item.completed);
  byId('shopping-progress').textContent = 'נרכשו ' + completed.length + ' מתוך ' + items.length;
  const hidePurchasedActions = !completed.length || current.list.can_edit === false;
  byId('reset-purchased').hidden = hidePurchasedActions;
  byId('delete-purchased').hidden = hidePurchasedActions;
  const isRecent = item => current.list.can_edit !== false && recentItemIds.has(item.item_id);
  const recent = active.filter(isRecent);
  const activeContainer = byId('active');
  renderGroups(activeContainer, active.filter(item => !isRecent(item)));
  if (recent.length) {
    const section = document.createElement('section');
    section.className = 'group';
    section.setAttribute('aria-label', 'פריטים שנוספו עכשיו');
    const list = document.createElement('ul');
    list.append(...recent.map(recentRow));
    section.append(list);
    activeContainer.prepend(section);
  }
  if (!active.length) byId('active').append(element('p', 'אין פריטים פתוחים.'));
  renderGroups(byId('completed'), completed);
  byId('purchased-count').textContent = 'פריטים מסומנים (' + completed.length + ')';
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
    const snapshot = await reopen(db, listId, accountId());
    if (revision !== refreshRevision) return;
    if (snapshot) {
      renderList(snapshot);
      return;
    }
    setLocation(null, true);
  }
  const lists = await browseLists(db, accountId());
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
window.addEventListener('hashchange', () => {
  refreshFromEvent();
  if (!familyMode && cloud && invitedFile() && !cloudDialog.open) openCloud();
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
  cloud?.scheduleSync();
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
    setLocation(await createList(db, name, accountId()));
  });
  if (ok) {
    byId('create').reset();
    byId('add-name').focus();
  }
});

function openManage(list) {
  if (cloudBusy) return;
  managedList = list;
  byId('manage-name').value = list.name;
  const nameAllowed = list.owned_by_me && list.can_edit !== false;
  byId('manage-name').readOnly = !nameAllowed;
  byId('manage-form').querySelector('button[type="submit"], button:not([type])').hidden = !nameAllowed;
  byId('show-trash').hidden = Boolean(list.spreadsheet_id);
  byId('show-category-management').hidden = list.can_edit === false;
  showError('manage-error');
  if (familyMode) { manageDialog.showModal(); return; }
  byId('manage-login').append(cloudConnect);
  byId('manage-sharing').append(cloudPanel);
  prepareCloudPanel(list);
  manageDialog.showModal();
  const focus = byId('manage-login').hidden ? byId('manage-name') : cloudConnect;
  focus.focus();
  void refreshParticipants();
}

byId('all-lists').addEventListener('click', () => navigate(null));
byId('manage-list').addEventListener('click', () => openManage(current.list));

function updateCategoryDestinations() {
  const choices = new Map(managedCategories);
  choices.delete(sourceCategory.value);
  setCategoryOptions(destinationCategory, choices, destinationCategory.value);
}

sourceCategory.addEventListener('change', updateCategoryDestinations);

byId('show-category-management').addEventListener('click', async () => {
  const list = managedList;
  const account = accountId();
  showError('manage-error');
  try {
    const snapshot = await reopen(db, list.list_id, account);
    if (!manageDialog.open || managedList !== list || account !== accountId()) return;
    if (!snapshot || snapshot.list.can_edit === false) throw new Error('ניהול מחלקות דורש הרשאת עריכה.');
    managedCategories = categoryChoices(snapshot.categories);
    const removable = new Map(managedCategories);
    removable.delete('other');
    setCategoryOptions(sourceCategory, removable);
    sourceCategory.prepend(new Option('בחרו מחלקה', '', true, true));
    destinationCategory.value = 'other';
    updateCategoryDestinations();
    byId('no-removable-categories').hidden = removable.size > 0;
    for (const field of categoryRemovalForm.querySelectorAll('[data-removal-control]')) field.hidden = !removable.size;
    showError('category-removal-error');
    categoriesDialog.showModal();
  } catch (error) {
    showError('manage-error', error);
  }
});

lock(categoryRemovalForm, async ({ source, destination }) => {
  const list = managedList;
  const { ok } = await commit(() => removeCategory(db, list.list_id, source, destination, accountId()),
    'category-removal-error');
  if (!ok) return;
  categoriesDialog.close();
  if (list.spreadsheet_id && !current && cloud.account() && !cloud.account().offline) {
    void cloud.syncList(list.list_id).catch(error => showError('manage-error', cloudError(error)));
  }
});

lock(byId('manage-form'), async ({ name }) => {
  const { ok } = await commit(() => renameList(db, managedList.list_id, name, accountId()), 'manage-error');
  if (ok) {
    if (managedList.spreadsheet_id && cloud?.account() && !cloud.account().offline && !current) {
      const listId = managedList.list_id;
      void Promise.resolve().then(() => cloud.syncList(listId)).catch((error) => showError('error', cloudError(error)));
    }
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
  const { ok } = await commit(() => trashList(db, listId, accountId()), 'trash-error');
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
  const { ok } = await commit(() => deleteTrashedList(db, listId, accountId()), 'delete-list-error');
  if (ok) {
    deleteListDialog.close();
    (current || byId('trash').hidden ? byId('heading') : byId('trash-count')).focus();
  }
});

function showMatches(matches) {
  byId('matches').replaceChildren(...matches.map((item) => {
    return listButton('עריכה · ' + item.name + ' (' + item.quantity + ' ' +
      units[item.unit_id] + ', ' + (addCategories.get(item.category_id) ?? addCategories.get('other')) + ')', () => {
      const latest = current?.items.find(entry => entry.item_id === item.item_id && !entry.deleted && !entry.completed);
      if (!latest || current.list.can_edit === false) {
        showError('duplicate-error', new Error('הפריט השתנה. נסו להוסיף אותו שוב.'));
        return;
      }
      duplicateDialog.close();
      clearAdd();
      openEdit(latest);
    });
  }));
}

function clearAdd() {
  addForm.reset();
  updateNewCategoryField(addCategorySelect, addCategoryName);
  byId('options').open = false;
}

async function saveAddedItem(listId, input, choice, fromSuggestion) {
  const result = await addItem(db, listId, input, choice, accountId());
  if (Array.isArray(result)) return result;
  if (!fromSuggestion || !result) return;
  recentItemIds.add(result);
  setTimeout(() => {
    recentItemIds.delete(result);
    if (current?.list.list_id === listId) renderList(current);
  }, 3000);
}

let duplicateFromSuggestion = false;
lock(addForm, async (input) => {
  const listId = current?.list.list_id;
  if (!listId) return;
  input.save_to_vocabulary = input.save_to_vocabulary === 'on';
  const fromSuggestion = submittingSuggestion;
  const { ok, result } = await commit(() => saveAddedItem(listId, input, undefined, fromSuggestion));
  if (!ok || current?.list.list_id !== listId) return;
  if (result) {
    duplicateInput = input;
    duplicateFromSuggestion = fromSuggestion;
    showError('duplicate-error');
    showMatches(result);
    duplicateDialog.showModal();
  } else {
    clearAdd();
  }
});

async function addSeparateItem() {
  const listId = current?.list.list_id;
  if (!listId) return;
  const controls = [...duplicateDialog.querySelectorAll('button')];
  if (controls.some((control) => control.disabled)) return;
  for (const control of controls) control.disabled = true;
  try {
    const { ok } = await commit(
      () => saveAddedItem(listId, duplicateInput, { action: 'separate' }, duplicateFromSuggestion), 'duplicate-error',
    );
    if (!ok || current?.list.list_id !== listId) return;
    clearAdd();
    duplicateDialog.close();
  } finally {
    for (const control of controls) control.disabled = false;
  }
}

byId('separate').addEventListener('click', addSeparateItem);
duplicateDialog.addEventListener('close', () => {
  if (!editDialog.open) byId('add-name').focus();
});
editDialog.addEventListener('close', () => {
  const selector = 'button[data-item="' + CSS.escape(editing.item_id) + '"]';
  document.querySelector(selector)?.focus();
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
    operationId = await removeItem(db, item.list_id, item.item_id, accountId());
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
    const { ok } = await commit(() => undoRemoveItem(db, item.list_id, item.item_id, operationId, accountId()));
    if (ok) feedback.remove();
    else button.disabled = false;
  });
  feedback.append(message, button);
  byId('removal-feedback').append(feedback);
  setTimeout(() => feedback.remove(), 5000);
}

function confirmPurchasedAction(remove) {
  const itemIds = current.items.filter((item) => item.completed && !item.deleted).map((item) => item.item_id);
  if (!itemIds.length) return;
  resetSelection = { listId: current.list.list_id, itemIds, remove };
  byId('reset-title').textContent = remove ? 'מחיקת מסומנים' : 'איפוס סימוני רכישה';
  byId('reset-confirm').textContent = remove ? 'מחיקה' : 'החזרה לרשימה';
  byId('reset-description').textContent = remove
    ? 'למחוק את הפריטים שסומנו כפריטים מסומנים (' + itemIds.length + ')?'
    : 'להחזיר לרשימה את הפריטים שפריטים מסומנים (' + itemIds.length + ')?';
  showError('reset-error');
  resetDialog.showModal();
}

byId('reset-purchased').addEventListener('click', () => confirmPurchasedAction(false));
byId('delete-purchased').addEventListener('click', () => confirmPurchasedAction(true));

lock(byId('reset-form'), async () => {
  const { listId, itemIds, remove } = resetSelection;
  const { ok } = await commit(async () => {
    if (remove) await removePurchased(db, listId, itemIds, accountId());
    else await resetPurchased(db, listId, itemIds, accountId());
  }, 'reset-error');
  if (ok) {
    resetDialog.close();
    byId('purchased-count').focus();
  }
});

lock(editForm, async (input) => {
  if (input.quantity_choice !== 'other') input.quantity = input.quantity_choice;
  if (input.category_id !== newCategoryOption) delete input.new_category_name;
  const { ok } = await commit(() => updateItem(db, editing.list_id, editing.item_id, input, editing, accountId()),
    'edit-error');
  if (ok) editDialog.close();
});

for (const button of document.querySelectorAll('[data-close]')) {
  button.addEventListener('click', () => byId(button.dataset.close).close());
}
for (const dialog of [editDialog, duplicateDialog, manageDialog, categoriesDialog, trashDialog, deleteListDialog, removeDialog, resetDialog]) {
  dialog.addEventListener('cancel', (event) => {
    if (dialog.querySelector('button:disabled')) event.preventDefault();
  });
}


function renderCloudSaveStatus() {
  if (!current) return;
  const account = cloud?.account();
  const state = familyMode ? cloud.state() : cloudSaveState(current, cloud?.syncState(current.list.list_id), {
    online: navigator.onLine !== false, connected: Boolean(account && !account.offline),
  });
  const status = byId('cloud-save-status');
  status.dataset.state = state;
  const messages = {
    pending: 'גרור מטה לשמירה בענן',
    saved: 'כל השינויים נשמרו בענן',
    syncing: 'מסנכרן עם הענן…',
    offline: 'אין תקשורת',
    login: 'יש לבצע LogIn',
    unverified: 'לא ניתן לאמת את הסנכרון · גרור מטה לניסיון נוסף',
  };
  byId('cloud-save-label').textContent = messages[state];
}

function setActiveCloudList(listId) {
  const account = cloud?.account();
  const key = listId && account ? `${listId}/${account.sub}/${Boolean(account.offline)}` : null;
  if (activeCloudKey === key) return;
  activeCloudKey = key;
  cloud?.setActiveList(key ? listId : null, {
    createIfLocal: Boolean(current?.list.owned_by_me && !current.list.spreadsheet_id && !cloudBusy),
  });
}

const cloudErrors = {
  expired: 'יש להתחבר מחדש ל־Google כדי להמשיך.',
  network: 'החיבור ל־Google אינו זמין כרגע. אפשר לנסות שוב לאחר חידוש החיבור.',
  pickerConfig: 'Google Picker טרם הוגדר בפריסה. בפעם הראשונה דרוש אישור של הגיליון לפני שהרשימה תופיע באפליקציה.',
  pickerLoad: 'חלון הבחירה של Google לא נטען. אפשר לנסות שוב.',
  inviteAccess: 'לא ניתן לפתוח את הרשימה מהקישור. ודאו שבעל הרשימה שיתף אותה עם חשבון Google הנוכחי.',
  gisLoad: 'מסך הכניסה של Google לא נטען. אפשר לנסות שוב.',
  popupClosed: 'חלון ההתחברות נסגר לפני סיום הפעולה.',
  oauthTimeout: 'זמן ההתחברות הסתיים. אפשר לנסות שוב.',
  denied: 'ההרשאה ל־Google לא אושרה.',
  missingScopes: 'החיבור דורש את שלוש ההרשאות המוצגות במסך Google.',
  duplicateList: 'נמצאו ב־Drive כמה גיליונות עם אותו מזהה רשימה. השמירה נעצרה.',
  uncertain: 'תוצאת הכתיבה טרם אומתה. השינויים נשמרו במכשיר. אפשר לנסות לאמת שוב.',
  initializing: 'נמצא גיליון שהאתחול שלו טרם אומת. הרשימה נשמרת במכשיר כדי למנוע עותק ב־Drive.',
  readOnly: 'לחשבון הנוכחי יש גישת צפייה בלבד.',
  sharingUncertain: 'שינוי ההרשאה טרם אומת. אפשר לנסות שוב כדי לבדוק את המצב ב־Google.',
  sharingDenied: 'ניהול השיתוף דורש הרשאה מתאימה ב־Google Drive.',
  pending: 'יש פעולה קודמת שטרם אומתה. אפשר לנסות שוב את הפעולה הקודמת.',
  conflict: 'נמצאו שינויים שונים במכשיר וב־Drive. השינויים המקומיים נשמרו.',
  unrelated: 'לא נמצא גיליון מאומת עבור הרשימה.',
  schema: 'מבנה הגיליון אינו מתאים לרשימת הקניות.',
};

function cloudError(error) {
  if (error.constructor === Error) return error;
  const message = Object.hasOwn(cloudErrors, error.code) ? cloudErrors[error.code] : null;
  return new Error(message || 'הפעולה מול Google Drive לא הושלמה.');
}

function cloudStatus(message) {
  const status = byId('cloud-status');
  status.textContent = message || '';
  status.hidden = !message;
}

function renderAccountLabel() {
  const account = cloud.account();
  byId('cloud-settings-label').textContent = account && !account.offline
    ? account.name || account.email : 'Log In';
}

function renderCloudDialog() {
  renderAccountLabel();
  const account = cloud.account();
  const connected = Boolean(account && !account.offline);
  const bound = Boolean(cloudList?.spreadsheet_id);
  const dialog = cloudPanel.closest('dialog');
  const managing = dialog === manageDialog;
  byId('manage-login').hidden = connected;
  byId('cloud-account').hidden = managing;
  byId('cloud-explanation').hidden = managing;
  byId('cloud-account').textContent = connected
    ? `חשבון Google · ${account.email || 'מחובר'}`
    : account?.offline ? 'הרשימות השמורות זמינות במכשיר. לחידוש הסנכרון יש להתחבר מחדש.'
      : 'כדי להשתמש ב־Drive, יש להתחבר לחשבון Google.';
  byId('cloud-open').hidden = !connected || Boolean(cloudList);
  byId('cloud-save').hidden = !connected || !cloudList?.owned_by_me || bound;
  cloudShare.hidden = !cloudList?.owned_by_me || cloudList.can_share === false;
  byId('share-list-link').hidden = !managing || !bound || cloudShare.hidden;
  byId('cloud-participants').hidden = !managing || !connected || !bound || cloudShare.hidden;
  dialog.setAttribute('aria-busy', String(cloudBusy));
  for (const control of dialog.querySelectorAll('button, input, select')) control.disabled = cloudBusy;
  cloudConnect.disabled ||= connected;
  for (const control of cloudShare.elements) control.disabled ||= !connected;
}

function showParticipants(entries, message = '') {
  const rows = entries.map(participant => {
    const name = participant.name || participant.email || 'משתמש Google';
    const label = document.createElement('bdi');
    label.textContent = participant.name && participant.email && participant.name !== participant.email
      ? `${name} (${participant.email})` : name;
    const button = document.createElement('button');
    button.type = 'button';
    button.disabled = cloudBusy;
    button.textContent = 'ביטול שיתוף';
    button.setAttribute('aria-label', `ביטול שיתוף עם ${label.textContent}`);
    button.addEventListener('click', () => {
      const listId = cloudList.list_id;
      if (!window.confirm(`לבטל את השיתוף עם ${label.textContent}?`)) return;
      void cloudAction(async () => {
        await cloud.removeParticipant(listId, participant);
        await refreshParticipants();
        return 'השיתוף בוטל.';
      });
    });
    const row = document.createElement('li');
    row.append(label, button);
    return row;
  });
  participantList.replaceChildren(...rows);
  participantList.hidden = !rows.length;
  participantsStatus.textContent = message;
  participantsStatus.hidden = !message;
}

async function refreshParticipants() {
  const request = ++participantsRequest;
  const account = cloud.account();
  const list = cloudList;
  if (!manageDialog.open || !account || account.offline || !list?.spreadsheet_id ||
      !list.owned_by_me || list.can_share === false) return;
  const isCurrent = () => request === participantsRequest && manageDialog.open &&
    cloudList?.list_id === list.list_id && cloud.account()?.sub === account.sub && !cloud.account()?.offline;
  showParticipants([], 'טוען משתמשים…');
  try {
    const entries = await cloud.listParticipants(list.list_id);
    if (isCurrent()) showParticipants(entries, entries.length ? '' : 'אין משתמשים שהרשימה שותפה איתם ישירות.');
  } catch (error) {
    if (isCurrent()) showParticipants([], `טעינת המשתמשים נכשלה. ${cloudError(error).message}`);
  }
}

function prepareCloudPanel(list) {
  cloudList = list;
  participantsRequest++;
  showParticipants([]);
  showError('cloud-error');
  cloudStatus(list?.spreadsheet_id ? 'הרשימה שמורה ב־Google Drive.' : '');
  cloudShare.reset();
  renderCloudDialog();
  void cloud.prepareConnection().catch(() => {});
}

function openCloud() {
  if (cloudBusy || manageDialog.open) return;
  byId('cloud-title').textContent = invitedFile() ? 'פתיחת רשימה משותפת' : 'Log In';
  byId('cloud-login').prepend(cloudConnect);
  cloudDialog.querySelector('.actions').before(cloudPanel);
  prepareCloudPanel(null);
  cloudDialog.showModal();
}

async function cloudAction(action) {
  if (cloudBusy || (manageDialog.open && byId('manage-name').disabled)) return;
  cloudBusy = true;
  showError('cloud-error');
  cloudStatus('הפעולה מתבצעת…');
  renderCloudDialog();
  try {
    cloudStatus(await action());
  } catch (error) {
    cloudStatus('');
    showError('cloud-error', cloudError(error));
  } finally {
    cloudBusy = false;
    renderCloudDialog();
    renderCloudSaveStatus();
  }
}

async function refreshCloudSelection() {
  if (cloudList) {
    const snapshot = await reopen(db, cloudList.list_id, accountId());
    cloudList = snapshot?.list ?? null;
    if (cloudList) {
      managedList = cloudList;
      byId('show-trash').hidden = Boolean(cloudList.spreadsheet_id);
      byId('show-category-management').hidden = cloudList.can_edit === false;
    }
  }
  await refresh();
}

byId('cloud-settings').addEventListener('click', () => openCloud());
cloudDialog.addEventListener('cancel', (event) => {
  if (cloudBusy) event.preventDefault();
});
cloudConnect.addEventListener('click', () => void cloudAction(async () => {
  const selectedListId = cloudList?.list_id ?? current?.list.list_id;
  await cloud.connect();
  activeCloudKey = undefined;
  let count;
  try {
    count = await cloud.syncAccount(selectedListId);
  } finally {
    await refreshCloudSelection();
  }
  if (cloudDialog.open && invitedFile()) return openCloudList(invitedFile());
  if (!cloudList) return sharedListsMessage(count);
  await refreshParticipants();
  return cloudList.spreadsheet_id ? 'הרשימה שמורה ב־Google Drive.' : '';
}));
async function refreshSharedLists() {
  const count = await cloud.discoverShared();
  await refresh();
  return sharedListsMessage(count);
}
function sharedListsMessage(count) {
  return count ? 'הרשימות המשותפות שאושרו זמינות במסך הראשי.'
    : 'לא נמצאו רשימות משותפות שאושרו לאפליקציה. לפתיחה ראשונה השתמשו בקישור לרשימה או בבחירת גיליון.';
}

byId('cloud-save').addEventListener('click', () => void cloudAction(async () => {
  await cloud.saveList(cloudList.list_id);
  await refreshCloudSelection();
  await refreshParticipants();
  return 'הרשימה שמורה ב־Google Drive.';
}));
async function openCloudList(fileId) {
  cloudDialog.close();
  let result;
  try {
    result = await cloud.openShared(fileId);
  } finally {
    if (!result) cloudDialog.showModal();
  }
  if (result) await navigate(result.list_id);
}

byId('cloud-open').addEventListener('click', () => void cloudAction(() => openCloudList(invitedFile())));
async function shareLink(title, url = new URL('./', location.href), copiedMessage = 'הקישור לאפליקציה הועתק.') {
  if (navigator.share) {
    try {
      await navigator.share({ title, url: url.href });
      return '';
    } catch (error) {
      if (error.name === 'AbortError') return '';
    }
  }
  await navigator.clipboard.writeText(url.href);
  return copiedMessage;
}

byId('share-app').addEventListener('click', async () => {
  if (familyMode) return;
  const status = byId('share-app-status');
  status.textContent = '';
  try {
    status.textContent = await shareLink('רשימת קניות');
  } catch {
    showError('error', new Error('לא ניתן לשתף את הקישור. אפשר להעתיק את כתובת האפליקציה משורת הכתובת.'));
  }
});
byId('share-list-link').addEventListener('click', async () => {
  const list = cloudList;
  if (!list?.spreadsheet_id || !list.owned_by_me || list.can_share === false) return;
  const url = new URL('./', location.href);
  url.hash = 'invite=' + list.spreadsheet_id;
  showError('cloud-error');
  const stillOpen = () => manageDialog.open && cloudList?.list_id === list.list_id;
  try {
    const message = await shareLink(list.name, url, 'הקישור לרשימה הועתק.');
    if (message && stillOpen()) cloudStatus(message);
  } catch {
    if (stillOpen()) showError('cloud-error', new Error('לא ניתן לשתף את הקישור לרשימה.'));
  }
});
const recipientInput = byId('cloud-recipient');
recipientInput.addEventListener('input', () => {
  recipientInput.value = recipientInput.value.replace(/@gmail\.com$/i, '');
});

cloudShare.addEventListener('submit', event => {
  event.preventDefault();
  if (cloudShare.hidden || byId('cloud-share').disabled) return;
  const { recipient, role } = Object.fromEntries(new FormData(cloudShare));
  void cloudAction(async () => {
    if (!cloudList.spreadsheet_id) {
      await cloud.saveList(cloudList.list_id);
      await refreshCloudSelection();
    }
    await cloud.shareList(cloudList.list_id, recipient.trim().toLowerCase() + '@gmail.com', role);
    cloudShare.reset();
    await refreshParticipants();
    return 'הרשימה שותפה.';
  });
});

async function start() {
  byId('retry').hidden = true;
  showError('error');
  try {
    if (familyMode) {
      const {startFamily} = await import('./family.js');
      await startFamily(async (local,controller) => {
        db=local;
        cloud=controller;
        await refresh();
      });
      return;
    }
    db ??= await openDatabase();
    cloud ??= createCloudController({
      db,
      onChange: (listId) => {
        if (manageDialog.open && cloudList?.list_id === listId && !cloudList.spreadsheet_id && !cloudBusy) {
          void refreshCloudSelection().then(() => {
            renderCloudDialog();
            return refreshParticipants();
          }).catch(error => showError('cloud-error', error));
        } else {
          refreshFromEvent();
        }
      },
      onSyncState: (listId) => {
        if (listId !== current?.list.list_id) return;
        if (cloud.syncState(listId).busy) renderCloudSaveStatus();
        else refreshFromEvent();
      },
      onStatus: ({ listId, message, error }) => {
        renderAccountLabel();
        renderCloudSaveStatus();
        if (cloudPanel.closest('dialog').open && !byId('manage-name').disabled) renderCloudDialog();
        if (listId !== current?.list.list_id) return;
        const notice = byId('cloud-notice');
        notice.textContent = message || (error ? cloudError(error).message : '');
        notice.hidden = !notice.textContent;
      },
    });
    await refresh();
    byId('notice').textContent = 'הנתונים נשמרים במכשיר הזה';
    if (invitedFile() && !cloudDialog.open) openCloud();
  } catch {
    byId('notice').textContent = '';
    showError('error', new Error('לא ניתן לפתוח את האחסון המקומי. אפשר לנסות שוב.'));
    byId('retry').hidden = false;
  }
}

window.addEventListener('online', renderCloudSaveStatus);
window.addEventListener('offline', renderCloudSaveStatus);
byId('retry').addEventListener('click', start);
start();

let workerRegistration;
let refreshing = false;
let applyingUpdate = false;
const refreshStatus = byId('refresh-status');

function activateWaitingWorker() {
  if (!workerRegistration?.waiting || applyingUpdate) return false;
  applyingUpdate = true;
  byId('update').disabled = true;
  workerRegistration.waiting.postMessage({ type: 'ACTIVATE_UPDATE' });
  return true;
}

async function refreshApp() {
  if (!db || refreshing || applyingUpdate || document.querySelector('dialog[open]')) return;
  refreshing = true;
  refreshStatus.hidden = false;
  refreshStatus.dataset.state = 'syncing';
  refreshStatus.textContent = navigator.onLine !== false && cloud.account() && !cloud.account().offline
    ? 'מסנכרן עם הענן…' : 'מרענן את הרשימות במכשיר…';
  try {
    if (navigator.onLine !== false) {
      if (cloud.account() && !cloud.account().offline) {
        if (current) await cloud.syncList(current.list.list_id);
        else await cloud.syncAccount();
      }
      await workerRegistration?.update().catch(() => {});
      if (activateWaitingWorker()) return;
    }
    await refresh();
    if (familyMode) { refreshStatus.textContent = byId('cloud-notice').textContent; return; }
    refreshStatus.textContent = navigator.onLine === false
      ? 'אין תקשורת'
      : !cloud.account() || cloud.account().offline
        ? 'יש לבצע LogIn' : 'הרשימות רועננו.';
  } catch (error) {
    refreshStatus.textContent = error.code === 'expired' ? 'יש לבצע LogIn'
      : navigator.onLine === false || (error.code === 'network' && !error.status) ? 'אין תקשורת'
      : cloudError(error).message;
  } finally {
    refreshing = false;
    refreshStatus.dataset.state = '';
  }
}

byId('update').addEventListener('click', activateWaitingWorker);

let pullStart;
window.addEventListener('touchstart', event => {
  const touch = event.touches[0];
  pullStart = event.touches.length === 1 && window.scrollY <= 0 &&
    !event.target.closest('dialog, input, select, textarea, button, a')
    ? { x: touch.clientX, y: touch.clientY } : null;
}, { passive: true });
function clearPull() {
  if (refreshing || refreshStatus.dataset.state !== 'pull') return;
  refreshStatus.hidden = true;
  refreshStatus.dataset.state = '';
}
window.addEventListener('touchmove', event => {
  if (!pullStart || refreshing || applyingUpdate || document.querySelector('dialog[open]')) return;
  const touch = event.touches[0];
  if (event.touches.length !== 1 || window.scrollY > 0 || Math.abs(touch.clientX - pullStart.x) >= 55) {
    pullStart = null;
    clearPull();
    return;
  }
  const distance = touch.clientY - pullStart.y;
  if (distance < 15) { clearPull(); return; }
  refreshStatus.hidden = false;
  refreshStatus.dataset.state = 'pull';
  refreshStatus.textContent = distance >= 85 ? 'שחרר לסנכרון בענן' : 'גרור מטה לסנכרון בענן';
}, { passive: true });
window.addEventListener('touchcancel', () => { pullStart = null; clearPull(); }, { passive: true });
window.addEventListener('touchend', event => {
  const start = pullStart;
  pullStart = null;
  const touch = event.changedTouches[0];
  if (start && touch && !event.touches.length && window.scrollY <= 0 &&
      touch.clientY - start.y >= 85 && Math.abs(touch.clientX - start.x) < 55) void refreshApp();
  else clearPull();
}, { passive: true });

if ('serviceWorker' in navigator) {
  const preparationError = byId('offline-error');
  navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' })
    .then((registration) => {
      workerRegistration = registration;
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
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (applyingUpdate) location.reload();
        else showWorkerState();
      });
    })
    .catch(() => {
      preparationError.hidden = false;
    });
}

