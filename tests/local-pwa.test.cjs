const { chromium, webkit } = require('playwright');
const { test } = require('node:test');
const assert = require('node:assert/strict');

const diagnostic = 'http://127.0.0.1:8765/shoping_list/poc/';
const app = diagnostic + 'app/';
const listName = 'קניות לדוגמה';
let browser;

test.before(async () => {
  browser = process.env.POC_BROWSER === 'webkit'
    ? await webkit.launch()
    : await chromium.launch({ executablePath: process.env.POC_CHROMIUM });
});
test.after(async () => browser?.close());

async function setup(t, width = 390) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, isMobile: true, hasTouch: true });
  t.after(() => context.close());
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(app);
  await page.locator('#create').waitFor();
  return { context, page };
}

async function create(page, name = listName) {
  await page.getByLabel('שם הרשימה').fill(name);
  await page.getByRole('button', { name: 'יצירת רשימה' }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
}

async function openList(page, name = listName) {
  await page.getByRole('button', { name: 'פתיחת ' + name, exact: true }).click();
  await page.getByRole('heading', { name, exact: true }).waitFor();
}

async function add(page, name) {
  await page.locator('#add-name').fill(name);
  await page.locator('#add-name').press('Enter');
  await page.locator('#add-name:enabled').waitFor();
}

async function snapshot(page) {
  return page.evaluate(async () => {
    const { openDatabase } = await import('./db.js');
    const db = await openDatabase();
    const names = ['accounts', 'lists', 'items', 'categories', 'operations', 'conflicts'];
    const tx = db.transaction(names);
    const results = await Promise.all(names.map((name) => new Promise((resolve, reject) => {
      const read = tx.objectStore(name).getAll();
      read.onsuccess = () => resolve(read.result);
      read.onerror = () => reject(read.error);
    })));
    db.close();
    return Object.fromEntries(names.map((name, i) => [name, results[i]]));
  });
}

for (const width of [320, 390]) {
  test('Hebrew RTL local list at ' + width + ' CSS px', async (t) => {
    const { page } = await setup(t, width);
    await create(page);
    await add(page, 'מלפפון');
    await add(page, 'אבוקדו');
    const buttons = page.locator('#active .item');
    assert.deepEqual(await buttons.evaluateAll((nodes) => nodes.map((node) => node.firstChild.textContent)),
      ['אבוקדו', 'מלפפון']);
    await page.getByRole('button', { name: 'עריכת מלפפון' }).click();
    const dialog = page.getByRole('dialog');
    assert.equal(await dialog.getByLabel('כמות', { exact: true }).inputValue(), '1');
    await dialog.getByLabel('שם הפריט').fill('עגבנייה');
    assert.equal(await dialog.getByLabel('כמות אחרת', { exact: true }).isVisible(), false);
    await dialog.getByLabel('כמות', { exact: true }).selectOption('other');
    await dialog.getByLabel('כמות אחרת', { exact: true }).fill('2.5');
    await dialog.getByLabel('יחידה').selectOption('kg');
    await dialog.getByLabel('מחלקה').selectOption('produce');
    await dialog.getByLabel('הערות').fill('טקסט דמה');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await dialog.getByRole('button', { name: 'שמירה' }).click();
    await dialog.waitFor({ state: 'hidden' });
    const item = page.getByRole('button', { name: 'עריכת עגבנייה' });
    assert.match(await item.innerText(), /2\.5 ק״ג · טקסט דמה/);
    assert.equal(await page.evaluate(() => document.documentElement.dir), 'rtl');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), width);
    await item.click();
    assert.equal(await dialog.getByLabel('כמות', { exact: true }).inputValue(), 'other');
    assert.equal(await dialog.getByLabel('כמות אחרת', { exact: true }).inputValue(), '2.5');
    await dialog.getByRole('button', { name: 'ביטול', exact: true }).click();
    const toggle = page.getByRole('checkbox', { name: 'נרכש: עגבנייה' });
    await toggle.focus();
    await toggle.press('Space');
    await page.getByText('פריטים מסומנים (1)', { exact: true }).waitFor();
    assert.equal(await page.locator('#purchased').getAttribute('open'), null);
    const before = await snapshot(page);
    await page.reload();
    await page.getByRole('heading', { name: listName }).waitFor();
    assert.deepEqual(await snapshot(page), before);
    await page.getByText('פריטים מסומנים (1)', { exact: true }).click();
    assert.equal(await toggle.isChecked(), true);
    await toggle.press('Space');
    await page.getByText('פריטים מסומנים (0)', { exact: true }).waitFor();
    await item.waitFor();
  });
}

test('duplicate choices are explicit and keep units and notes distinct', async (t) => {
  const { page } = await setup(t);
  await create(page);
  await page.locator('#options summary').click();
  await page.locator('#add').getByLabel('כמות').fill('0');
  await add(page, 'עגבנייה');
  await page.getByRole('alert').waitFor();
  assert.equal((await snapshot(page)).operations.length, 1);
  await page.locator('#add').getByLabel('כמות').fill('1');
  await add(page, 'עגבנייה');
  await add(page, 'עגבניות!');
  const choices = page.getByRole('dialog', { name: 'פריט דומה ברשימה' });
  await choices.getByRole('button', { name: /^עריכה/ }).click();
  await choices.waitFor({ state: 'hidden' });
  const edit = page.getByRole('dialog', { name: 'עריכת פריט' });
  const quantity = edit.getByLabel('כמות', { exact: true });
  assert.equal(await quantity.inputValue(), '1');
  await quantity.selectOption('2');
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await edit.waitFor({ state: 'hidden' });
  assert.equal((await snapshot(page)).items[0].quantity, 2);
  const item = page.getByRole('checkbox', { name: 'נרכש: עגבנייה' });
  await item.press('Space');
  await page.getByText('פריטים מסומנים (1)', { exact: true }).waitFor();
  await add(page, 'עגבנייה');
  await page.getByText('פריטים מסומנים (0)', { exact: true }).waitFor();
  assert.equal(await choices.isVisible(), false);
  await item.waitFor();
  assert.equal((await snapshot(page)).items[0].quantity, 2);
  await add(page, 'עגבנייה');
  await choices.getByRole('button', { name: 'הוספה בשורה נפרדת' }).click();
  await choices.waitFor({ state: 'hidden' });
  await page.locator('#options summary').click();
  await page.locator('#add').getByLabel('יחידה').selectOption('kg');
  await add(page, 'עגבנייה');
  assert.equal(await choices.isVisible(), false);
  await page.locator('#options summary').click();
  await page.locator('#add').getByLabel('הערות').fill('דמה');
  await add(page, 'עגבנייה');
  assert.equal(await choices.isVisible(), false);
  assert.equal((await snapshot(page)).items.length, 4);
});

test('data and outbox abort together, preserve form input, and retry', async (t) => {
  const { page } = await setup(t);
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.add;
    window.failOutbox = true;
    IDBObjectStore.prototype.add = function (value) {
      if (this.name === 'operations' && window.failOutbox) {
        // Queue a valid outbox row followed by a duplicate-key request in the real transaction.
        original.call(this, value);
      }
      return original.call(this, value);
    };
  });
  await page.getByLabel('שם הרשימה').fill(listName);
  await page.getByRole('button', { name: 'יצירת רשימה' }).click();
  await page.getByRole('alert').waitFor();
  assert.deepEqual(await snapshot(page), {
    accounts: [], lists: [], items: [], categories: [], operations: [], conflicts: [],
  });
  await page.evaluate(() => { window.failOutbox = false; });
  await create(page);
  const before = await snapshot(page);
  assert.equal(before.operations.length, 1);
  await page.evaluate(() => { window.failOutbox = true; });
  await add(page, 'לחם');
  await page.getByRole('alert').waitFor();
  assert.equal(await page.locator('#add-name').inputValue(), 'לחם');
  assert.deepEqual(await snapshot(page), before);
  assert.notEqual(await page.locator('#notice').textContent(), 'נשמר במכשיר');
  await page.evaluate(() => { window.failOutbox = false; });
  await page.locator('#add-name').press('Enter');
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  const saved = await snapshot(page);
  assert.match(saved.lists[0].account_id, /^local-fixture:/);
  assert.equal(saved.accounts.length, 0);
  const operations = saved.operations.sort((a, b) => a.sequence - b.sequence);
  assert.deepEqual(operations.map((op) => [op.type, op.status, op.sequence]),
    [['CREATE_LIST', 'pending', 1], ['ADD_ITEM', 'pending', 2]]);
  assert.equal(operations[1].target, saved.items[0].item_id);
  assert.equal(operations[1].list_id, saved.lists[0].list_id);
  assert.equal(operations[1].account_id, saved.items[0].account_id);
});

test('concurrent mutations use the latest records and preserve operation order', async (t) => {
  const { page } = await setup(t);
  await create(page);
  await add(page, 'לחם');
  await page.evaluate(async () => {
    const { openDatabase, reopen, setItemCompleted, updateItem } = await import('./db.js');
    const first = await openDatabase();
    const second = await openDatabase();
    const { list, items: [item] } = await reopen(first, location.hash.slice('#list='.length));
    await Promise.all([
      setItemCompleted(first, list.list_id, item.item_id, true),
      setItemCompleted(second, list.list_id, item.item_id, false),
      updateItem(first, list.list_id, item.item_id, { ...item, quantity: 3 }, item),
      updateItem(second, list.list_id, item.item_id, { ...item, notes: 'דמה' }, item),
    ]);
    first.close();
    second.close();
  });
  const { items: [item], operations } = await snapshot(page);
  assert.equal(item.completed, false);
  assert.equal(item.quantity, 3);
  assert.equal(item.notes, 'דמה');
  const updates = operations.filter((op) => op.type === 'UPDATE_ITEM')
    .sort((a, b) => a.sequence - b.sequence);
  assert.deepEqual(updates.map((op) => op.sequence), [3, 4, 5, 6]);
  assert.deepEqual(updates.slice(0, 2).map((op) => op.changes.completed), [true, false]);
  assert.equal(updates[2].changes.unit_id, 'piece');
  assert.equal(updates[3].changes.quantity, undefined);
});

test('checking an item in two tabs keeps it purchased and queues one change', async (t) => {
  const { context, page } = await setup(t);
  await create(page);
  await add(page, 'לחם');
  const second = await context.newPage();
  // Keep the second tab on its existing view until it saves and refreshes.
  await second.addInitScript(() => { delete window.BroadcastChannel; });
  await second.goto(page.url());
  const name = 'נרכש: לחם';
  const staleCheckbox = second.getByRole('checkbox', { name });
  await staleCheckbox.waitFor();
  await page.getByRole('checkbox', { name }).click();
  await page.getByText('פריטים מסומנים (1)', { exact: true }).waitFor();
  assert.equal(await staleCheckbox.isChecked(), false);
  await staleCheckbox.click();
  await second.getByText('פריטים מסומנים (1)', { exact: true }).waitFor({ timeout: 5000 });
  const { items: [item], operations } = await snapshot(second);
  assert.equal(item.completed, true);
  const updates = operations.filter((op) => op.type === 'UPDATE_ITEM');
  assert.deepEqual(updates.map((op) => op.changes.completed), [true]);
});

test('Hebrew product suggestions add immediately with editable quantity and catalog defaults', async (t) => {
  const { context, page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  const catalog = await (await context.request.get(app + 'products.json')).json();
  assert.ok(catalog.length >= 200 && catalog.length <= 300);
  assert.equal(new Set(catalog.map((product) => product.product_id)).size, catalog.length);

  const input = page.getByRole('combobox', { name: 'שם הפריט', exact: true });
  const menu = page.getByRole('listbox', { name: 'הצעות למוצרים' });
  await input.fill('תירס');
  await menu.getByRole('group', { name: 'קפואים' }).getByRole('option', { name: 'תירס קפוא' }).waitFor();
  await menu.getByRole('group', { name: 'שימורים' }).getByRole('option', { name: 'תירס בשימורים' }).waitFor();
  await input.press('ArrowDown');
  assert.equal(await menu.locator('[aria-selected="true"]').innerText(), 'תירס קפוא');
  await input.press('Enter');
  await page.getByRole('button', { name: 'עריכת תירס קפוא' }).waitFor();

  await input.fill('תפוחים');
  await menu.getByRole('option', { name: 'תפוח', exact: true }).tap();
  const recent = page.getByRole('region', { name: 'פריטים שנוספו עכשיו' });
  const editApple = recent.getByRole('button', { name: 'עריכת תפוח', exact: true });
  await editApple.waitFor();
  assert.equal(await recent.getByRole('checkbox').count(), 0);
  assert.ok((await editApple.textContent()).includes('לחץ לעריכה'));
  assert.equal(await input.inputValue(), '');
  assert.equal(await input.getAttribute('aria-expanded'), 'false');
  await editApple.click();
  const edit = page.locator('#edit');
  assert.equal(await edit.getByLabel('כמות', { exact: true }).inputValue(), '1');
  await edit.getByLabel('כמות', { exact: true }).selectOption('3');
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await edit.waitFor({ state: 'hidden' });

  await input.fill('בננה');
  await page.locator('#options summary').click();
  const department = page.locator('#add').getByLabel('מחלקה');
  assert.equal(await department.inputValue(), 'produce');
  await department.selectOption('other');
  await page.getByRole('button', { name: 'הוספה', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת בננה', exact: true }).waitFor();
  await input.fill('מדבקות לסימון');
  assert.equal(await menu.isVisible(), false);
  await input.press('Enter');
  await page.getByRole('button', { name: 'עריכת מדבקות לסימון' }).waitFor();

  await recent.waitFor({ state: 'hidden' });
  assert.deepEqual(await page.locator('#active h2').allTextContents(), ['ירקות ופירות', 'קפואים', 'אחר']);
  const { items } = await snapshot(page);
  const frozen = items.find((item) => item.name === 'תירס קפוא');
  assert.equal(frozen.unit_id, 'bag');
  assert.equal(items.find((item) => item.name === 'תפוח').quantity, 3);
  assert.equal(items.find((item) => item.name === 'בננה').category_id, 'other');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('Hebrew product suggestions handle touch release after the search field blurs', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  const input = page.getByRole('combobox', { name: 'שם הפריט', exact: true });
  const menu = page.getByRole('listbox', { name: 'הצעות למוצרים' });
  await input.fill('תפוחים');
  const option = menu.getByRole('option', { name: 'תפוח', exact: true });
  await option.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await option.boundingBox();
  const touch = { pointerId: 2, pointerType: 'touch', isPrimary: true, bubbles: true };
  await option.dispatchEvent('pointerdown', touch);
  await input.blur();
  assert.equal(await menu.isVisible(), true);
  assert.equal((await snapshot(page)).items.length, 0);

  await option.dispatchEvent('pointerup', { ...touch, clientX: 0, clientY: 0 });
  await option.dispatchEvent('click', { detail: 1, bubbles: true });
  assert.equal(await menu.isVisible(), true);
  assert.equal((await snapshot(page)).items.length, 0);

  await option.dispatchEvent('pointerdown', touch);
  await option.dispatchEvent('pointerup', { ...touch, clientX: x + width / 2, clientY: y + height / 2 });
  await page.getByRole('button', { name: 'עריכת תפוח', exact: true }).waitFor();
  assert.deepEqual((await snapshot(page)).items.map((item) => [item.name, item.quantity]), [['תפוח', 1]]);

  await input.fill('בננה');
  await menu.getByRole('option', { name: 'בננה', exact: true }).waitFor();
  await page.locator('#heading').tap();
  assert.equal(await menu.isVisible(), false);
});

test('list vocabulary is opt-in, survives reopening, and is private to the selected list', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  const input = page.locator('#add-name');
  const remember = page.getByRole('checkbox', { name: 'הוספה לאוצר מילים' });
  const option = page.getByRole('option', { name: 'חליטת זוטה', exact: true });
  await input.fill('תפוחים');
  await page.getByRole('option', { name: 'תפוח', exact: true }).waitFor();
  assert.equal(await remember.isVisible(), false);
  await input.fill('חליטת זוטה');
  assert.equal(await remember.isChecked(), false);
  await remember.check();
  await page.locator('#options summary').click();
  const fields = page.locator('#add');
  await fields.getByLabel('כמות').fill('3');
  await fields.getByLabel('יחידה').selectOption('bag');
  await fields.getByLabel('מחלקה').selectOption('drinks');
  await fields.getByLabel('הערות').fill('להזמנה ראשונה');
  await fields.getByRole('button', { name: 'הוספה', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת חליטת זוטה', exact: true }).waitFor();
  await add(page, 'אבקה ירחית');
  await page.reload();
  await input.fill('אבקה ירח');
  assert.equal(await page.getByRole('option', { name: 'אבקה ירחית', exact: true }).count(), 0);
  await input.fill('חליטת זו');
  await option.tap();
  await page.waitForFunction(() => document.querySelectorAll('#active .row').length === 3);
  const { items } = await snapshot(page);
  const recalled = items.find((item) => item.name === 'חליטת זוטה' && !item.notes);
  assert.deepEqual([recalled.quantity, recalled.unit_id, recalled.category_id], [1, 'bag', 'drinks']);

  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await create(page, 'רשימת דמה אחרת');
  await input.fill('חליטת זו');
  assert.equal(await option.count(), 0);
  await remember.waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
});

test('list vocabulary remembers the category changed in an existing item', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  const input = page.locator('#add-name');
  const product = 'חליטת זוטה';
  await input.fill(product);
  await page.getByRole('checkbox', { name: 'הוספה לאוצר מילים' }).check();
  await page.getByRole('button', { name: 'הוספה', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת ' + product, exact: true }).click();
  const edit = page.getByRole('dialog');
  await edit.getByLabel('מחלקה').selectOption('drinks');
  await edit.getByLabel('הערות').fill('לפריט הזה בלבד');
  await edit.getByRole('button', { name: 'שמירה', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });

  await page.reload();
  await input.fill('חליטת זו');
  await page.getByRole('listbox')
    .getByRole('group', { name: 'משקאות', exact: true })
    .getByRole('option', { name: product, exact: true }).tap();
  await page.waitForFunction(() => document.querySelectorAll('#active .row').length === 2);
  const { items } = await snapshot(page);
  assert.deepEqual(items.map((item) => item.category_id), ['drinks', 'drinks']);
  assert.equal(items.filter((item) => item.notes === '').length, 1);
});

test('adding an item creates its department independently of vocabulary opt-in', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  const form = page.locator('#add');
  const name = form.getByLabel('שם הפריט');
  const remember = form.getByRole('checkbox', { name: 'הוספה לאוצר מילים' });
  const category = form.locator('select[name="category_id"]');
  const newName = form.locator('[name="new_category_name"]');
  const fixtures = [
    { product: 'חליטת זוטה', department: 'מדף חליטות', saveVocabulary: true },
    { product: 'אבקה ירחית', department: 'מדף תערובות', saveVocabulary: false },
  ];

  for (const { product, department, saveVocabulary } of fixtures) {
    await name.fill(product);
    assert.equal(await remember.isChecked(), false);
    if (saveVocabulary) await remember.check();
    await form.locator('#options summary').click();
    await category.selectOption({ label: 'הוספת מחלקה' });
    await newName.fill(department);
    await form.getByRole('button', { name: 'הוספה', exact: true }).click();
    const group = page.locator('.group').filter({ has: page.getByRole('heading', { name: department, exact: true }) });
    await group.getByRole('button', { name: 'עריכת ' + product, exact: true }).waitFor();
    await newName.waitFor({ state: 'hidden' });
    assert.equal(await newName.inputValue(), '');
    assert.equal(await category.inputValue(), 'other');
  }

  const { categories, items } = await snapshot(page);
  for (const { product, department } of fixtures) {
    const savedCategory = categories.find(entry => entry.name === department);
    const savedItem = items.find(entry => entry.name === product);
    assert.equal(savedCategory.active, true);
    assert.equal(savedItem.category_id, savedCategory.category_id);
    assert.equal(savedItem.list_id, savedCategory.list_id);
  }

  await name.fill('אבקה ירחית');
  await form.locator('#options summary').click();
  await category.selectOption({ label: 'הוספת מחלקה' });
  await newName.fill('מדף תערובות חלופי');
  await form.getByRole('button', { name: 'הוספה', exact: true }).click();
  const duplicate = page.getByRole('dialog', { name: 'פריט דומה ברשימה' });
  await duplicate.waitFor();
  assert.equal((await snapshot(page)).categories.some(entry => entry.name === 'מדף תערובות חלופי'), false);
  await duplicate.getByRole('button', { name: /^עריכה/ }).click();
  await duplicate.waitFor({ state: 'hidden' });
  const edit = page.getByRole('dialog', { name: 'עריכת פריט' });
  await edit.getByLabel('כמות', { exact: true }).selectOption('2');
  await edit.getByLabel('מחלקה').selectOption({ label: 'הוספת מחלקה' });
  await edit.getByLabel('שם חדש').fill('מדף תערובות חלופי');
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await edit.waitFor({ state: 'hidden' });
  const updated = await snapshot(page);
  const increased = updated.items.filter(entry => entry.name === 'אבקה ירחית');
  assert.equal(increased.length, 1);
  assert.equal(increased[0].quantity, 2);
  assert.equal(increased[0].category_id, updated.categories.find(entry => entry.name === 'מדף תערובות חלופי').category_id);

  await page.reload();
  await page.getByRole('heading', { name: listName, exact: true }).waitFor();
  await name.fill('חליטת זו');
  await page.getByRole('group', { name: 'מדף חליטות', exact: true })
    .getByRole('option', { name: 'חליטת זוטה', exact: true }).waitFor();
  await name.fill('אבקה ירח');
  await remember.waitFor();
  assert.equal(await page.getByRole('option', { name: 'אבקה ירחית', exact: true }).count(), 0);
});

test('custom departments stay in one list and move their items on removal', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  await create(page);
  await page.locator('#add-name').fill('מוצר עונתי');
  await page.getByRole('checkbox', { name: 'הוספה לאוצר מילים' }).check();
  await page.getByRole('button', { name: 'הוספה', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת מוצר עונתי' }).click();
  const edit = page.getByRole('dialog', { name: 'עריכת פריט' });
  await edit.getByLabel('מחלקה').selectOption({ label: 'הוספת מחלקה' });
  await edit.getByLabel('שם חדש').fill('מדף עונתי');
  await edit.getByRole('button', { name: 'שמירה', exact: true }).click();
  await edit.waitFor({ state: 'hidden' });

  const custom = page.locator('.group').filter({ has: page.getByRole('heading', { name: 'מדף עונתי', exact: true }) });
  await custom.getByRole('button', { name: 'עריכת מוצר עונתי' }).waitFor();
  await page.locator('#add-name').fill('מארז מיוחד');
  await page.locator('#options summary').click();
  const addCategory = page.locator('#add').getByLabel('מחלקה');
  await addCategory.selectOption({ label: 'מדף עונתי' });
  const categoryId = await addCategory.inputValue();
  await page.getByRole('button', { name: 'הוספה', exact: true }).click();
  await custom.getByRole('button', { name: 'עריכת מארז מיוחד' }).waitFor();
  await page.reload();
  await custom.getByRole('button', { name: 'עריכת מוצר עונתי' }).waitFor();
  await custom.getByRole('button', { name: 'עריכת מארז מיוחד' }).waitFor();
  await page.locator('#add-name').fill('מוצר עונ');
  await page.getByRole('listbox').getByRole('group', { name: 'מדף עונתי' })
    .getByRole('option', { name: 'מוצר עונתי' }).waitFor();

  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await create(page, 'רשימה אחרת');
  await add(page, 'מוצר חדש');
  await page.getByRole('button', { name: 'עריכת מוצר חדש' }).click();
  assert.equal(await edit.locator('option').filter({ hasText: 'מדף עונתי' }).count(), 0);
  await edit.getByRole('button', { name: 'ביטול', exact: true }).click();
  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await openList(page);
  await page.getByRole('button', { name: 'ניהול רשימה', exact: true }).click();
  await page.getByRole('button', { name: 'ניהול מחלקות', exact: true }).click();
  const management = page.getByRole('dialog', { name: 'ניהול מחלקות' });
  await management.getByLabel('מחלקה להסרה').selectOption(categoryId);
  await management.getByLabel('מחלקת יעד').selectOption('produce');
  await management.getByRole('button', { name: 'העברה והסרה' }).click();
  await management.waitFor({ state: 'hidden' });
  await page.locator('#manage [data-close]').click();
  const destination = page.locator('.group').filter({ has: page.getByRole('heading', { name: 'ירקות ופירות', exact: true }) });
  await destination.getByRole('button', { name: 'עריכת מוצר עונתי' }).waitFor();
  await destination.getByRole('button', { name: 'עריכת מארז מיוחד' }).waitFor();
  assert.equal(await addCategory.locator(`option[value="${categoryId}"]`).count(), 0);
  const state = await snapshot(page);
  assert.equal(state.categories.find(category => category.category_id === categoryId).active, false);
  assert.equal(state.items.find(item => item.name === 'מוצר חדש').category_id, 'other');
});

test('list vocabulary upgrades an existing v1 database without losing local data', async (t) => {
  const context = await browser.newContext();
  t.after(() => context.close());
  const seed = new URL('seed-v1', app).href;
  await context.route(seed, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html>' }));
  const page = await context.newPage();
  await page.goto(seed);
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open('shopping_lists_db', 1);
    request.onupgradeneeded = () => {
      const account_id = 'local-fixture:task-006';
      const list_id = crypto.randomUUID();
      const created_at = new Date().toISOString();
      const lists = request.result.createObjectStore('lists', { keyPath: ['account_id', 'list_id'] });
      lists.createIndex('account', 'account_id');
      const items = request.result.createObjectStore('items', { keyPath: ['account_id', 'list_id', 'item_id'] });
      items.createIndex('list', ['account_id', 'list_id']);
      lists.add({ account_id, list_id, created_at, name: 'רשימה מגרסה קודמת',
        list_type: 'shopping', owned_by_me: true, can_edit: true, sequence: 2 });
      items.add({ account_id, list_id, created_at, item_id: crypto.randomUUID(), name: 'חלב',
        quantity: 2, unit_id: 'piece', category_id: 'dairy', notes: '', completed: false });
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error);
  }));
  await page.goto(app);
  await openList(page, 'רשימה מגרסה קודמת');
  await page.getByRole('button', { name: 'עריכת חלב', exact: true }).waitFor({ timeout: 5000 });
  const { items } = await snapshot(page);
  assert.equal(items[0].quantity, 2);
  await page.locator('#add-name').fill('חליטת זוטה');
  await page.getByRole('checkbox', { name: 'הוספה לאוצר מילים' }).check();
  await page.getByRole('button', { name: 'הוספה', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת חליטת זוטה' }).waitFor();
  await page.locator('#add-name').fill('חליטת זו');
  await page.getByRole('option', { name: 'חליטת זוטה', exact: true }).waitFor();
});

test('legacy lists can be opened, renamed, trashed, restored and kept separate from new lists', async (t) => {
  const { page } = await setup(t, 320);
  const legacyId = await page.evaluate(async () => {
    const { openDatabase } = await import('./db.js');
    const db = await openDatabase();
    const account_id = 'local-fixture:task-006';
    const list_id = crypto.randomUUID();
    const item_id = crypto.randomUUID();
    const created_at = new Date().toISOString();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['lists', 'items'], 'readwrite');
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error);
      tx.objectStore('lists').add({ account_id, list_id, name: 'רשימה ותיקה', list_type: 'shopping',
        created_at, owned_by_me: true, can_edit: true, cache_ready: true, sequence: 2 });
      tx.objectStore('items').add({ account_id, list_id, item_id, name: 'לחם',
        created_at, quantity: 1, unit_id: 'piece', category_id: 'other', notes: '', completed: false });
    });
    db.close();
    return list_id;
  });
  await page.reload();
  await openList(page, 'רשימה ותיקה');
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await create(page, 'רשימה חדשה');
  await add(page, 'חלב');
  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await page.getByRole('button', { name: 'ניהול רשימה ותיקה', exact: true }).click();
  await page.getByLabel('שם חדש לרשימה').fill('קניות לסוף השבוע');
  await page.locator('#manage').getByRole('button', { name: 'שמירה' }).click();
  await openList(page, 'קניות לסוף השבוע');
  assert.equal(await page.getByRole('button', { name: 'עריכת חלב', exact: true }).count(), 0);
  const oldUrl = page.url();
  await page.getByRole('button', { name: 'ניהול רשימה', exact: true }).click();
  await page.getByRole('button', { name: 'העברה לסל המחזור' }).click();
  await page.getByRole('button', { name: 'ביטול', exact: true }).click();
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  await page.getByRole('button', { name: 'ניהול רשימה', exact: true }).click();
  await page.getByRole('button', { name: 'העברה לסל המחזור' }).click();
  await page.getByRole('button', { name: 'העברה לסל המחזור' }).click();
  await page.getByRole('heading', { name: 'הרשימות שלי' }).waitFor();
  await page.goto(oldUrl);
  await page.getByRole('heading', { name: 'הרשימות שלי' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'פתיחת קניות לסוף השבוע' }).count(), 0);
  await page.getByText('סל המחזור (1)', { exact: true }).click();
  await page.getByRole('button', { name: 'שחזור קניות לסוף השבוע' }).click();
  await openList(page, 'קניות לסוף השבוע');
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  const { lists, items, operations } = await snapshot(page);
  assert.equal(lists.length, 2);
  assert.equal(items.find((item) => item.name === 'לחם').list_id, legacyId);
  assert.deepEqual(operations.filter((op) => op.list_id === legacyId)
    .sort((a, b) => a.sequence - b.sequence).map((op) => [op.type, op.status]),
  [['RENAME_LIST', 'pending'], ['DELETE_LIST', 'cancelled']]);
});

test('trash deletion requires confirmation and removes only the selected local list', async (t) => {
  const { page } = await setup(t, 320);
  page.setDefaultTimeout(5000);
  const deletedName = 'רשימה למחיקה';
  const keptName = 'רשימה לשמירה';
  await create(page, keptName);
  await add(page, 'לחם');
  await page.getByRole('button', { name: 'כל הרשימות' }).click();
  await create(page, deletedName);
  await add(page, 'חלב');
  await page.getByRole('button', { name: 'ניהול רשימה', exact: true }).click();
  await page.getByRole('button', { name: 'העברה לסל המחזור' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'העברה לסל המחזור' }).click();
  await page.getByText('סל המחזור (1)', { exact: true }).click();
  const restore = page.getByRole('button', { name: 'שחזור ' + deletedName });
  const remove = page.getByRole('button', { name: 'מחיקת ' + deletedName });
  const dialog = page.getByRole('dialog', { name: 'מחיקת רשימה לצמיתות' });
  const before = await snapshot(page);
  const { list_id: deletedId } = before.lists.find((list) => list.name === deletedName);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);
  await remove.tap();
  assert.match(await dialog.innerText(), /רשימה למחיקה/);
  await dialog.getByRole('button', { name: 'ביטול' }).tap();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await restore.isVisible(), true);
  assert.deepEqual(await snapshot(page), before);

  await remove.tap();
  await dialog.getByRole('button', { name: 'מחיקה לצמיתות' }).tap();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await restore.count(), 0);
  await page.reload();
  await openList(page, keptName);
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  const after = await snapshot(page);
  for (const store of ['lists', 'items', 'categories', 'operations', 'conflicts']) {
    assert.deepEqual(after[store], before[store].filter((entry) => entry.list_id !== deletedId));
  }
});

test('relative manifest, static-only worker cache and offline editing in a new tab', async (t) => {
  const { context, page } = await setup(t);
  await create(page);
  await add(page, 'לחם');
  const manifestUrl = new URL('./manifest.webmanifest', app);
  const manifest = await (await context.request.get(manifestUrl.href)).json();
  assert.deepEqual([manifest.lang, manifest.dir, manifest.display], ['he', 'rtl', 'standalone']);
  for (const field of ['start_url', 'scope']) {
    assert.equal(manifest[field], './');
    assert.equal(new URL(manifest[field], manifestUrl).href, app);
  }
  assert.deepEqual(manifest.icons.map((icon) => icon.sizes), ['192x192', '512x512', '512x512']);
  assert.equal(manifest.icons[2].purpose, 'maskable');
  for (const icon of manifest.icons) {
    const bytes = await (await context.request.get(new URL(icon.src, manifestUrl).href)).body();
    assert.equal(bytes.subarray(1, 4).toString(), 'PNG');
    assert.equal(bytes.readUInt32BE(16) + 'x' + bytes.readUInt32BE(20), icon.sizes);
  }
  const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
  assert.equal(scope, app);
  const tab = await context.newPage();
  await tab.route('https://accounts.google.com/**', (route) => route.abort());
  await tab.goto(diagnostic, { waitUntil: 'domcontentloaded' });
  assert.equal(await tab.evaluate(async () => ({
    controlled: Boolean(navigator.serviceWorker.controller),
    registered: Boolean(await navigator.serviceWorker.getRegistration(location.href)),
  })).then(({ controlled, registered }) => controlled || registered), false);
  await tab.close();
  const shell = await page.evaluate(async () => {
    const names = await caches.keys();
    const cache = await caches.open(names[0]);
    return (await cache.keys()).map((request) => request.url).sort();
  });
  assert.deepEqual(shell, [
    'app.js', 'catalog.js', 'db.js', 'icon-192.png', 'icon-512.png',
    'icon-maskable-512.png', 'index.html', 'manifest.webmanifest', 'style.css',
    'product-picker.js', 'products.json', 'cloud.js', 'cloud-sync.js',
    '../picker.js', '../sharing.js', '../sheets.js',
  ].map((path) => new URL(path, app).href).sort());
  await page.close();
  await context.setOffline(true);
  const offline = await context.newPage();
  await offline.goto(app);
  assert.equal(await offline.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);
  await openList(offline);
  await offline.getByRole('button', { name: 'עריכת לחם' }).click();
  const edit = offline.getByRole('dialog');
  await edit.getByLabel('כמות', { exact: true }).selectOption('4');
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await edit.waitFor({ state: 'hidden' });
  await offline.reload();
  assert.match(await offline.getByRole('button', { name: 'עריכת לחם' }).innerText(), /4 יח׳/);
  const saved = await snapshot(offline);
  assert.equal(saved.items[0].quantity, 4);
  assert.equal(saved.operations.find((op) => op.sequence === 3).status, 'pending');
  await offline.locator('#add-name').fill('ביצי חו');
  await offline.getByRole('option', { name: 'ביצי חופש' }).click();
  await offline.getByRole('heading', { name: 'ביצים', exact: true }).waitFor();
  const offlineItems = (await snapshot(offline)).items;
  assert.equal(offlineItems.find((item) => item.name === 'ביצי חופש').unit_id, 'pack');
});

test('first shell failure is visible and retryable; a complete update waits', async (t) => {
  const { createServer } = require('node:http');
  const { readFile } = require('node:fs/promises');
  const { extname, join } = require('node:path');
  const root = join(__dirname, '../poc/app');
  const mime = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json',
  };
  const directory = new URL(app).pathname;
  const dependencies = new Map(['picker.js', 'sharing.js', 'sheets.js'].map((file) =>
    [new URL('../' + file, app).pathname, '../' + file]));
  let revision = '1';
  let missingAsset = 'icon-maskable-512.png';
  const server = createServer(async (request, response) => {
    const path = new URL(request.url, app).pathname;
    const file = dependencies.get(path) ?? (path === directory ? 'index.html' : path.slice(directory.length));
    try {
      const localAsset = path.startsWith(directory) && /^[\w.-]+$/.test(file);
      if ((!localAsset && !dependencies.has(path)) || file === missingAsset) throw new Error('missing');
      let bytes = await readFile(join(root, file));
      if (file === 'sw.js') {
        bytes = bytes.toString().replace(/const version = prefix \+ '\d+';/,
          `const version = prefix + '${revision}';`);
      }
      response.writeHead(200, { 'Content-Type': mime[extname(file)], 'Cache-Control': 'no-store' });
      response.end(bytes);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const context = await browser.newContext();
  t.after(() => context.close());
  const page = await context.newPage();
  const target = 'http://127.0.0.1:' + server.address().port + directory;
  await page.goto(target);
  const preparationError = page.getByText(/לא ניתן להכין פתיחה ללא חיבור/);
  await preparationError.waitFor({ timeout: 5000 });
  await create(page);
  await add(page, 'לחם');
  missingAsset = null;
  await page.reload();
  await page.evaluate(async () => { await navigator.serviceWorker.ready; });
  assert.equal(await preparationError.isVisible(), false);
  await page.reload();
  assert.equal(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), true);

  async function update() {
    return page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      const state = new Promise((resolve) => {
        registration.addEventListener('updatefound', () => {
          const worker = registration.installing;
          worker.addEventListener('statechange', () => {
            if (['installed', 'redundant'].includes(worker.state)) resolve(worker.state);
          });
        }, { once: true });
      });
      await registration.update();
      return state;
    });
  }

  revision = '2';
  missingAsset = 'style.css';
  assert.equal(await update(), 'redundant');
  assert.equal(await preparationError.isVisible(), false);
  assert.equal(await page.evaluate(async () => (await caches.keys()).length), 1);
  await context.setOffline(true);
  await page.reload();
  await page.getByRole('button', { name: 'עריכת לחם' }).waitFor();
  await context.setOffline(false);

  revision = '3';
  missingAsset = null;
  assert.equal(await update(), 'installed');
  await page.getByText(/גרסה חדשה מוכנה/).waitFor();
  const waiting = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.ready;
    return [registration.waiting.state, registration.active === navigator.serviceWorker.controller];
  });
  assert.deepEqual(waiting, ['installed', true]);
  await add(page, 'תפוח');
  await Promise.all([
    page.waitForEvent('framenavigated', frame => frame === page.mainFrame()),
    page.evaluate(() => {
      const header = document.querySelector('header');
      const start = new Touch({ identifier: 1, target: header, clientX: 40, clientY: 15 });
      const end = new Touch({ identifier: 1, target: header, clientX: 40, clientY: 155 });
      header.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, touches: [start] }));
      header.dispatchEvent(new TouchEvent('touchend', { bubbles: true, changedTouches: [end] }));
    }),
  ]);
  await page.waitForFunction(async () => (await caches.keys()).every(key => key.endsWith(':3')));
  await page.getByRole('button', { name: 'עריכת תפוח' }).waitFor();
  assert.equal((await snapshot(page)).operations.length, 3);
});

test('project root opens the shopping application', async (t) => {
  const page = await browser.newPage();
  t.after(() => page.close());
  await page.goto(new URL('../../', app).href);
  await page.waitForURL(app);
  await page.getByRole('heading', { name: 'הרשימות שלי' }).waitFor();
});

test('purchase toggles, removal undo and reset persist across reload', async (t) => {
  const { page } = await setup(t);
  await create(page);
  await add(page, 'מלפפון');
  await add(page, 'אגס');
  const progress = (count, total) =>
    page.locator('#shopping-progress', { hasText: 'נרכשו ' + count + ' מתוך ' + total }).waitFor();
  const toggle = (name) => page.getByRole('checkbox', { name: 'נרכש: ' + name, exact: true });
  await progress(0, 2);
  await toggle('מלפפון').click();
  await progress(1, 2);
  assert.equal(await page.getByText(/סומן כנרכש/).count(), 0);
  await page.locator('#purchased-count').click();
  await toggle('מלפפון').click();
  await progress(0, 2);
  await page.locator('#purchased-count').click();

  await page.getByRole('button', { name: 'עריכת אגס' }).click();
  await page.locator('#remove-item').click();
  await page.locator('#remove-form').getByRole('button', { name: 'הסרה', exact: true }).click();
  await progress(0, 1);
  await page.locator('#removal-feedback button').click();
  await progress(0, 2);
  const state = await snapshot(page);
  assert.equal(state.items.filter((item) => !item.deleted).length, 2);
  assert.equal(state.operations.find((op) => op.type === 'DELETE_ITEM').status, 'cancelled');

  await toggle('אגס').click();
  await progress(1, 2);
  await toggle('מלפפון').click();
  await progress(2, 2);
  await page.locator('#purchased-count').click();
  await page.locator('#reset-purchased').click();
  await page.locator('#reset-form').getByRole('button', { name: 'ביטול' }).click();
  await progress(2, 2);
  await page.locator('#reset-purchased').click();
  await page.locator('#reset-form').getByRole('button', { name: 'החזרה לרשימה' }).click();
  await progress(0, 2);
  await page.reload();
  await progress(0, 2);
  const after = await snapshot(page);
  assert.equal(after.operations.filter((op) => op.type === 'RESET_COMPLETED').length, 1);
  assert.ok(after.items.every((item) => !item.completed && !item.deleted));
});

test('deleting checked items leaves open items and persists across reload', async (t) => {
  const { page } = await setup(t);
  await create(page);
  for (const name of ['מלפפון', 'אגס', 'תפוח']) await add(page, name);
  for (const name of ['מלפפון', 'אגס']) {
    await page.getByRole('checkbox', { name: 'נרכש: ' + name, exact: true }).click();
  }
  await page.locator('#purchased-count').click();
  await page.locator('#delete-purchased').click();
  await page.locator('#reset-form').getByRole('button', { name: 'ביטול' }).click();
  await page.locator('#delete-purchased').click();
  await page.locator('#reset-form').getByRole('button', { name: 'מחיקה', exact: true }).click();
  await page.locator('#shopping-progress', { hasText: 'נרכשו 0 מתוך 1' }).waitFor();
  assert.equal(await page.locator('#removal-feedback > *').count(), 0);
  await page.reload();
  await page.getByRole('button', { name: 'עריכת תפוח' }).waitFor();
  const state = await snapshot(page);
  assert.deepEqual(state.items.filter(item => !item.deleted).map(item => item.name), ['תפוח']);
  assert.equal(state.operations.filter(op => op.type === 'DELETE_ITEM').length, 2);
});
