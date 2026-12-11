import {
  addItem, browseLists, createList, deleteTrashedList, openDatabase, removeItem, renameList, reopen,
  resetPurchased, restoreList, setItemCompleted, trashList, undoRemoveItem, updateItem,
} from './db.js';
import { categories, units } from './catalog.js';
import { attachProductPicker } from './product-picker.js';
import { createCloudController } from './cloud.js';

const byId = (id) => document.getElementById(id);
const addForm = byId('add');
const editForm = byId('edit-form');
const editDialog = byId('edit');
const duplicateDialog = byId('duplicate');
const purchased = byId('purchased');
const manageDialog = byId('manage');
const cloudDialog = byId('cloud-dialog');
const cloudShare = byId('cloud-share-form');
const shareDialog = byId('share-list');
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
const setVocabulary = attachProductPicker(addForm);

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
    (item.notes ? ' · ' + item.notes : ''));
  edit.append(info);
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

function renderOverview(lists) {
  if (current) {
    for (const dialog of [manageDialog, trashDialog, editDialog, duplicateDialog, removeDialog, resetDialog]) dialog.close();
  }
  current = null;
  setActiveCloudList(null);
  byId('cloud-notice').hidden = true;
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
          const { ok } = await commit(() => restoreList(db, list.list_id, accountId()));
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
    deleteListDialog.close();
    removeDialog.close();
    resetDialog.close();
    byId('removal-feedback').replaceChildren();
    editDialog.close();
    duplicateDialog.close();
  }
  current = snapshot;
  const listId = current.list.spreadsheet_id ? current.list.list_id : null;
  if (!listId || !activeCloudKey?.startsWith(listId + '/')) byId('cloud-notice').hidden = true;
  setActiveCloudList(listId);
  addForm.hidden = current.list.can_edit === false;
  setVocabulary(snapshot.vocabulary);
  byId('list-overview').hidden = true;
  byId('shopping').hidden = false;
  byId('heading').textContent = current.list.name;
  const focused = document.activeElement;
  const items = current.items.filter((item) => !item.deleted);
  const active = items.filter((item) => !item.completed);
  const completed = items.filter((item) => item.completed);
  byId('shopping-progress').textContent = 'נרכשו ' + completed.length + ' מתוך ' + items.length;
  byId('reset-purchased').hidden = !completed.length || current.list.can_edit === false;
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
  if (cloud && invitedFile() && !cloudDialog.open) openCloud();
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
  managedList = list;
  byId('manage-name').value = list.name;
  const nameAllowed = list.owned_by_me && list.can_edit !== false;
  byId('manage-name').readOnly = !nameAllowed;
  byId('manage-form').querySelector('button[type="submit"], button:not([type])').hidden = !nameAllowed;
  byId('show-trash').hidden = Boolean(list.spreadsheet_id);
  byId('manage-share-link').hidden = !list.spreadsheet_id;
  showError('manage-error');
  manageDialog.showModal();
  (nameAllowed ? byId('manage-name') : byId('manage-cloud')).focus();
}

byId('all-lists').addEventListener('click', () => navigate(null));
byId('manage-list').addEventListener('click', () => openManage(current.list));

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
  input.save_to_vocabulary = input.save_to_vocabulary === 'on';
  const { ok, result } = await commit(() => addItem(db, listId, input, undefined, accountId()));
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
      () => addItem(db, listId, duplicateInput, choice, accountId()), 'duplicate-error',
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
  const { ok } = await commit(() => resetPurchased(db, listId, itemIds, accountId()), 'reset-error');
  if (ok) {
    resetDialog.close();
    byId('purchased-count').focus();
  }
});

lock(editForm, async (input) => {
  const { ok } = await commit(() => updateItem(db, editing.list_id, editing.item_id, input, editing, accountId()),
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


function setActiveCloudList(listId) {
  const account = cloud?.account();
  const key = listId && account ? `${listId}/${account.sub}/${Boolean(account.offline)}` : null;
  if (activeCloudKey === key) return;
  activeCloudKey = key;
  cloud?.setActiveList(key ? listId : null);
}

const cloudErrors = {
  expired: 'יש להתחבר מחדש ל־Google כדי להמשיך.',
  network: 'החיבור ל־Google אינו זמין כרגע. אפשר לנסות שוב לאחר חידוש החיבור.',
  pickerConfig: 'Google Picker טרם הוגדר בפריסה. בפעם הראשונה דרוש אישור של הגיליון לפני שהרשימה תופיע באפליקציה.',
  pickerLoad: 'חלון הבחירה של Google לא נטען. אפשר לנסות שוב.',
  wrongContactsAccount: 'יש לבחור את אותו חשבון Google שמחובר לאפליקציה.',
  contactsExpired: 'החיבור לאנשי הקשר פג. אפשר לחבר אותו שוב.',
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

function renderCloudDialog() {
  const account = cloud.account();
  const connected = Boolean(account && !account.offline);
  const bound = Boolean(cloudList?.spreadsheet_id);
  byId('cloud-account').textContent = connected
    ? `חשבון Google · ${account.email || 'מחובר'}`
    : account?.offline ? 'הרשימות השמורות זמינות במכשיר. לחידוש הסנכרון יש להתחבר מחדש.'
      : 'כדי להשתמש ב־Drive, יש להתחבר לחשבון Google.';
  byId('cloud-connect').textContent = connected ? 'חיבור מחדש או החלפת חשבון' : 'התחברות ל־Google';
  byId('cloud-disconnect').hidden = !account;
  byId('cloud-discover').hidden = !connected || Boolean(cloudList) || Boolean(invitedFile());
  byId('cloud-open').hidden = !connected || Boolean(cloudList);
  byId('cloud-save').hidden = !connected || !cloudList || bound;
  byId('cloud-sync').hidden = !connected || !bound;
  byId('cloud-share').hidden = !connected || !bound || !cloudList.owned_by_me || cloudList.can_share === false;
  cloudDialog.setAttribute('aria-busy', String(cloudBusy));
  for (const control of cloudDialog.querySelectorAll('button, input, select')) control.disabled = cloudBusy;
}

function openCloud(list = null) {
  if (cloudBusy) return;
  cloudList = list;
  byId('cloud-title').textContent = list ? `Google Drive · ${list.name}` : invitedFile() ? 'פתיחת רשימה משותפת' : 'Google Drive';
  showError('cloud-error');
  cloudStatus(list?.spreadsheet_id ? 'הרשימה שמורה ב־Google Drive.' : '');
  cloudShare.reset();
  renderCloudDialog();
  cloudDialog.showModal();
  void cloud.prepareConnection().catch(() => {});
}

async function cloudAction(action) {
  if (cloudBusy) return;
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
  }
}

async function refreshCloudSelection() {
  if (cloudList) {
    const snapshot = await reopen(db, cloudList.list_id, accountId());
    if (snapshot) cloudList = snapshot.list;
    else {
      cloudList = null;
      byId('cloud-title').textContent = 'Google Drive';
    }
  }
  await refresh();
}

byId('cloud-settings').addEventListener('click', () => openCloud());
byId('manage-cloud').addEventListener('click', () => {
  if (cloudBusy) return;
  manageDialog.close();
  openCloud(managedList);
});
cloudDialog.addEventListener('cancel', (event) => {
  if (cloudBusy) event.preventDefault();
});
byId('cloud-connect').addEventListener('click', () => void cloudAction(async () => {
  await cloud.connect();
  activeCloudKey = undefined;
  await refreshCloudSelection();
  if (invitedFile()) return openCloudList(invitedFile());
  return refreshSharedLists();
}));
async function refreshSharedLists() {
  const count = await cloud.discoverShared();
  await refresh();
  return count ? 'הרשימות המשותפות שאושרו זמינות במסך הראשי.'
    : 'לא נמצאו רשימות משותפות שאושרו לאפליקציה. לפתיחה ראשונה השתמשו בקישור לרשימה או בבחירת גיליון.';
}

byId('cloud-discover').addEventListener('click', () => void cloudAction(refreshSharedLists));
byId('cloud-disconnect').addEventListener('click', () => void cloudAction(async () => {
  await cloud.disconnect();
  await refreshCloudSelection();
  return 'חשבון Google נותק.';
}));
byId('cloud-save').addEventListener('click', () => void cloudAction(async () => {
  await cloud.saveList(cloudList.list_id);
  await refreshCloudSelection();
  return 'הרשימה נשמרה ב־Google Drive.';
}));
byId('cloud-sync').addEventListener('click', () => void cloudAction(async () => {
  await cloud.syncList(cloudList.list_id);
  await refreshCloudSelection();
  return 'בדיקת הסנכרון הסתיימה.';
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
async function shareAppLink(title, spreadsheetId) {
  const url = new URL('./', location.href);
  if (spreadsheetId) url.hash = 'invite=' + spreadsheetId;
  if (navigator.share) {
    try {
      await navigator.share({ title, url: url.href });
      return '';
    } catch (error) {
      if (error.name === 'AbortError') return '';
    }
  }
  await navigator.clipboard.writeText(url.href);
  return 'הקישור לאפליקציה הועתק.';
}

byId('share-app').addEventListener('click', async () => {
  const status = byId('share-app-status');
  status.textContent = '';
  try {
    status.textContent = await shareAppLink('רשימת קניות');
  } catch {
    showError('error', new Error('לא ניתן לשתף את הקישור. אפשר להעתיק את כתובת האפליקציה משורת הכתובת.'));
  }
});
byId('manage-share-link').addEventListener('click', async () => {
  showError('manage-error');
  try {
    const message = await shareAppLink(managedList.name, managedList.spreadsheet_id);
    if (message) {
      manageDialog.close();
      byId('refresh-status').textContent = message;
      byId('refresh-status').hidden = false;
    }
  } catch {
    showError('manage-error', new Error('לא ניתן לשתף את הקישור לרשימה.'));
  }
});

function returnToCloudDialog() {
  if (!cloudDialog.open) cloudDialog.showModal();
}
byId('cloud-share').addEventListener('click', () => {
  cloudShare.reset();
  showError('share-error');
  cloudDialog.close();
  shareDialog.showModal();
  resetContactSuggestions();
});
shareDialog.addEventListener('close', () => {
  resetContactSuggestions();
  returnToCloudDialog();
});
shareDialog.addEventListener('cancel', event => {
  if (cloudBusy) event.preventDefault();
});
const recipientInput = byId('cloud-recipient');
const contactsButton = byId('connect-contacts');
const contactsStatus = byId('contacts-status');
const contactSuggestions = byId('contact-suggestions');
let contactTimer;
let contactRevision = 0;

function setContactsStatus(message = '') {
  contactsStatus.textContent = message;
  contactsStatus.hidden = !message;
}

function resetContactSuggestions() {
  clearTimeout(contactTimer);
  contactRevision++;
  contactSuggestions.replaceChildren();
  contactSuggestions.hidden = true;
  contactsButton.hidden = cloud.contactsEnabled();
  setContactsStatus();
}

function suggestContacts() {
  resetContactSuggestions();
  const query = recipientInput.value.trim();
  if (query.length < 2 || !cloud.contactsEnabled()) return;
  const revision = contactRevision;
  contactTimer = setTimeout(async () => {
    try {
      const results = await cloud.searchContacts(query);
      if (revision !== contactRevision || !shareDialog.open) return;
      for (const { username, name } of results) {
        const entry = document.createElement('li');
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = name ? `${name} · ${username}@gmail.com` : `${username}@gmail.com`;
        button.addEventListener('click', () => {
          recipientInput.value = username;
          resetContactSuggestions();
          recipientInput.focus();
        });
        entry.append(button);
        contactSuggestions.append(entry);
      }
      contactSuggestions.hidden = !results.length;
      if (!results.length) setContactsStatus('לא נמצאו אנשי קשר עם כתובת Gmail תואמת.');
    } catch (error) {
      if (revision !== contactRevision || !shareDialog.open) return;
      contactsButton.hidden = false;
      setContactsStatus(error.code === 'expired' ? cloudError(error).message
        : 'החיפוש באנשי הקשר אינו זמין. אפשר להזין את שם המשתמש ידנית.');
    }
  }, 250);
}

contactsButton.addEventListener('click', async () => {
  const revision = contactRevision;
  contactsButton.disabled = true;
  setContactsStatus('מתחברים לאנשי הקשר לקריאה בלבד…');
  try {
    await cloud.enableContacts();
    if (!shareDialog.open) return;
    suggestContacts();
    if (!recipientInput.value) setContactsStatus('הקלידו לפחות שתי אותיות כדי לחפש איש קשר.');
  } catch (error) {
    if (revision === contactRevision && shareDialog.open) {
      setContactsStatus(cloudError(error).message + ' אפשר להמשיך בהקלדה ידנית.');
    }
  } finally {
    contactsButton.disabled = false;
  }
});

recipientInput.addEventListener('input', () => {
  recipientInput.value = recipientInput.value.replace(/@gmail\.com$/i, '');
  suggestContacts();
});
lock(cloudShare, async ({ recipient, role }) => {
  cloudBusy = true;
  resetContactSuggestions();
  showError('share-error');
  try {
    await cloud.shareList(cloudList.list_id, recipient.trim().toLowerCase() + '@gmail.com', role);
    cloudStatus('הרשימה שותפה.');
    shareDialog.close();
  } catch (error) {
    showError('share-error', cloudError(error));
  } finally {
    cloudBusy = false;
  }
});

async function start() {
  byId('retry').hidden = true;
  showError('error');
  try {
    db ??= await openDatabase();
    cloud ??= createCloudController({
      db,
      onChange: refreshFromEvent,
      onStatus: ({ listId, message, error }) => {
        if (cloudDialog.open) renderCloudDialog();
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

byId('retry').addEventListener('click', start);
start();

let workerRegistration;
let refreshing = false;
let applyingUpdate = false;
const refreshButton = byId('refresh-app');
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
  refreshButton.disabled = true;
  refreshStatus.hidden = false;
  refreshStatus.textContent = 'מרעננים…';
  try {
    if (navigator.onLine !== false) {
      await workerRegistration?.update().catch(() => {});
      if (activateWaitingWorker()) return;
      if (cloud.account() && !cloud.account().offline) {
        if (current?.list.spreadsheet_id) await cloud.syncList(current.list.list_id);
        else if (!current) await cloud.discoverShared();
      }
    }
    await refresh();
    refreshStatus.textContent = navigator.onLine === false
      ? 'הרשימות במכשיר רועננו. אין חיבור לרשת.' : 'הרשימות רועננו.';
  } catch (error) {
    refreshStatus.textContent = cloudError(error).message;
  } finally {
    refreshing = false;
    refreshButton.disabled = false;
  }
}

refreshButton.addEventListener('click', () => void refreshApp());
byId('update').addEventListener('click', activateWaitingWorker);

let pullStart;
window.addEventListener('touchstart', event => {
  const touch = event.touches[0];
  pullStart = event.touches.length === 1 && window.scrollY <= 0 &&
    !event.target.closest('dialog, input, select, textarea, button, a')
    ? { x: touch.clientX, y: touch.clientY } : null;
}, { passive: true });
window.addEventListener('touchcancel', () => { pullStart = null; }, { passive: true });
window.addEventListener('touchend', event => {
  const start = pullStart;
  pullStart = null;
  const touch = event.changedTouches[0];
  if (start && touch && !event.touches.length && window.scrollY <= 0 &&
      touch.clientY - start.y >= 85 && Math.abs(touch.clientX - start.x) < 55) void refreshApp();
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
