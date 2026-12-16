const assert = require('node:assert/strict');
const { test } = require('node:test');
const { chromium, expect } = require('playwright/test');

const app = 'http://127.0.0.1:8765/shoping_list/poc/app/';
const drive = 'https://www.googleapis.com/drive/v3/files';
const sheets = 'https://sheets.googleapis.com/v4/spreadsheets';
const scope = 'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email openid';
const listName = 'רשימת ענן לדוגמה';
const itemName = 'מלפפון';
let browser;

test.before(async () => {
  browser = await chromium.launch({ executablePath: process.env.POC_CHROMIUM });
});
test.after(async () => browser?.close());

function syntheticCloud() {
  const files = new Map();
  const calls = [];
  const hooks = { abortAfterCreate: false, abortAfterValues: false, blockValuesReads: false, abortAfterPermissionDelete: false };

  async function google(route, pickerAccess) {
    const request = route.request();
    const url = new URL(request.url());
    const method = request.method();
    const body = request.postDataJSON();
    const account = request.headers().authorization?.replace(/^Bearer /, '');
    const location = url.pathname.split('/').slice(4).join('/');
    calls.push({ method, account, url, body });
    const reply = (json, status = 200) => route.fulfill({ json, status });
    if (!['A', 'B'].includes(account)) return reply({}, 401);

    function access(file) {
      if (!file) return undefined;
      if (file.owner === account) return 'owner';
      if (!pickerAccess.has(file.id)) return undefined;
      return file.permissions.find(permission => permission.emailAddress === account.toLowerCase() + '@gmail.com')?.role;
    }

    function describe(file) {
      const role = access(file);
      const ownedByMe = role === 'owner';
      return {
        ...file.meta, id: file.id, ownedByMe, trashed: false, shared: file.permissions.length > 1,
        capabilities: { canEdit: ownedByMe || role === 'writer', canShare: ownedByMe },
        owners: [{ displayName: file.owner === 'A' ? 'בעלים לדוגמה' : 'בעלים נוספים' }],
        appProperties: ownedByMe ? file.meta.appProperties : undefined,
      };
    }

    if (url.origin === 'https://www.googleapis.com') {
      const [id, permissions, permissionId] = location.split('/');
      if (!id && method === 'POST') {
        const id = 'synthetic-file-' + files.size;
        const file = {
          id, owner: account, meta: body, tabs: ['Sheet1'], values: {},
          permissions: [{ id: 'owner', type: 'user', role: 'owner', emailAddress: account.toLowerCase() + '@gmail.com' }],
        };
        files.set(id, file);
        if (hooks.abortAfterCreate) {
          hooks.abortAfterCreate = false;
          return route.abort('failed');
        }
        return reply(describe(file));
      }
      if (!id) return reply({ files: [...files.values()].filter(access).map(describe) });
      const file = files.get(id);
      if (!access(file)) return reply({}, 404);
      if (permissions) {
        if (file.owner !== account) return reply({}, 403);
        if (method === 'POST') {
          const permission = { ...body, id: 'permission-' + file.permissions.length };
          file.permissions.push(permission);
          return reply(permission);
        }
        if (method === 'PATCH') {
          const permission = file.permissions.find(entry => entry.id === permissionId);
          if (!permission) return reply({}, 404);
          Object.assign(permission, body);
          return reply(permission);
        }
        if (method === 'DELETE') {
          const index = file.permissions.findIndex(entry => entry.id === permissionId && entry.role !== 'owner');
          if (index === -1) return reply({}, 404);
          file.permissions.splice(index, 1);
          if (hooks.abortAfterPermissionDelete) {
            hooks.abortAfterPermissionDelete = false;
            return route.abort('failed');
          }
          return route.fulfill({ status: 204 });
        }
        return reply({ permissions: file.permissions });
      }
      if (method === 'PATCH') {
        if (file.owner !== account) return reply({}, 403);
        Object.assign(file.meta, body);
      }
      return reply(describe(file));
    }

    const [resource, operation, range] = url.pathname.split('/').slice(3);
    const [id, action] = resource.split(':');
    const file = files.get(id);
    const role = access(file);
    if (!role) return reply({}, 404);
    if (method !== 'GET' && role === 'reader') return reply({}, 403);
    if (action === 'batchUpdate') {
      file.tabs = body.requests.map(change => (change.addSheet ?? change.updateSheetProperties).properties.title);
      return reply({});
    }
    if (operation === 'values:batchGet') {
      if (hooks.blockValuesReads) return reply({}, 503);
      const valueRanges = url.searchParams.getAll('ranges').map(name => ({
        values: file.values[name.replace(/^'|'$/g, '')],
      }));
      return reply({ valueRanges });
    }
    if (operation === 'values:batchUpdate') {
      for (const { range, values } of body.data) {
        const [tab, position] = range.split('!');
        const [, letter, digits] = /^([A-J])(\d+)/.exec(position);
        const startRow = Number(digits) - 1;
        const startColumn = letter.charCodeAt(0) - 65;
        const rows = file.values[tab.replace(/^'|'$/g, '')] ??= [];
        values.forEach((row, offset) => {
          const target = rows[startRow + offset] ??= [];
          row.forEach((value, index) => { target[startColumn + index] = value; });
        });
      }
      if (hooks.abortAfterValues) {
        hooks.abortAfterValues = false;
        // Keep background retries from completing until this test reconnects after reload.
        hooks.blockValuesReads = true;
        return route.abort('failed');
      }
      return reply({});
    }
    if (url.pathname.endsWith(':append')) {
      const tab = range.split('!')[0];
      file.values[tab].push(...body.values);
      return reply({});
    }
    return reply({
      spreadsheetId: id,
      sheets: file.tabs.map((title, sheetId) => ({ properties: { title, sheetId, sheetType: 'GRID' } })),
    });
  }

  async function profile(t, account) {
    const context = await browser.newContext({
      viewport: { width: 390, height: 820 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
    });
    t.after(() => context.close());
    const errors = [];
    const pickerAccess = new Set();
    await context.route('https://accounts.google.com/gsi/client', route => route.fulfill({
      contentType: 'text/javascript',
      body: 'window.google = {accounts:{oauth2:{initTokenClient(config) {return {requestAccessToken() {window.deliverToken = config.callback;window.requestedScope = config.scope;}};}}}};',
    }));
    await context.route('https://openidconnect.googleapis.com/v1/userinfo', route => {
      const person = route.request().headers().authorization.replace(/^Bearer /, '');
      return route.fulfill({ json: { sub: person, email: person.toLowerCase() + '@gmail.com', name: person === 'A' ? 'שם לדוגמה' : undefined } });
    });
    const contactsQueries = [];
    await context.route('https://people.googleapis.com/v1/people:searchContacts?*', route => {
      const query = new URL(route.request().url()).searchParams.get('query');
      contactsQueries.push(query);
      return route.fulfill({ json: query ? {
        results: [{ person: { names: [{ displayName: 'חבר לדוגמה' }],
          emailAddresses: [{ value: 'b@gmail.com' }, { value: 'b@example.test' }] } }],
      } : {} });
    });
    await context.route(app + 'picker-config.json', route => route.fulfill({ status: 404 }));
    await context.route('https://apis.google.com/js/api.js', route => route.fulfill({
      contentType: 'text/javascript',
      body: `
        window.gapi = {load(name, options) { options.callback(); }};
        window.google.picker = {
          ViewId: {SPREADSHEETS: 'sheets'}, DocsViewMode: {LIST: 'list'},
          Action: {PICKED: 'picked', CANCEL: 'cancel', LOADED: 'loaded'},
          DocsView: class {
            setMimeTypes() { return this; }
            setMode() { return this; }
            setFileIds(id) { window.pickerTarget = id; return this; }
          },
          PickerBuilder: class {
            addView() { return this; }
            setOAuthToken() { return this; }
            setAppId() { return this; }
            setDeveloperKey() { return this; }
            setOrigin() { return this; }
            setCallback(callback) { this.callback = callback; return this; }
            build() {
              return {setVisible: visible => { window.deliverPicker = visible ? this.callback : undefined; }};
            }
          }
        };
      `,
    }));
    for (const prefix of [drive, sheets]) await context.route(prefix + '**', route => google(route, pickerAccess));
    const page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    t.after(() => assert.deepEqual(errors, []));
    await page.goto(app);
    await page.locator('#create').waitFor();
    async function connect({ staysOpen = true } = {}) {
      await page.locator('#cloud-connect').click();
      await page.waitForFunction(() => typeof window.deliverToken === 'function');
      await page.evaluate(([access_token, scope]) => {
        const callback = window.deliverToken;
        delete window.deliverToken;
        callback({ access_token, scope, expires_in: 3600 });
      }, [account, scope]);
      if (staysOpen) await expect(page.locator('dialog[open]')).toHaveAttribute('aria-busy', 'false');
    }
    async function pick(id) {
      await page.waitForFunction(() => typeof window.deliverPicker === 'function');
      pickerAccess.add(id);
      await page.evaluate(id => window.deliverPicker({ action: 'picked', docs: [{ id }] }), id);
    }
    const configurePicker = () => page.evaluate(key => {
      document.querySelector('meta[name="google-picker-key"]').content = key;
    }, 'AIza' + 'a'.repeat(35));
    return { context, page, connect, pick, contactsQueries, authorizeFile: id => pickerAccess.add(id), configurePicker };
  }
  return { files, calls, hooks, profile };
}

async function createList(page) {
  await page.getByLabel('שם הרשימה').fill(listName);
  await page.getByRole('button', { name: 'יצירת רשימה' }).click();
  await page.getByRole('heading', { name: listName, exact: true }).waitFor();
  await page.locator('#add-name').fill(itemName);
  await page.locator('#add-name').press('Enter');
  await page.getByRole('button', { name: 'עריכת ' + itemName }).waitFor();
}

async function manageCloud(page) {
  await page.locator('#manage-list').click();
  await expect(page.locator('#manage #cloud-panel')).toBeVisible();
}

async function closeCloud(page) {
  await page.locator('dialog[open] [data-close]').click();
}

async function share(page, role) {
  await page.locator('#cloud-recipient').fill('b@gmail.com');
  await expect(page.locator('#cloud-recipient')).toHaveValue('b');
  await page.locator('#cloud-role').selectOption(role);
  await page.locator('#cloud-share-form button[type=submit]').click();
  await expect(page.locator('#cloud-status')).toHaveText('הרשימה שותפה.');
  await expect(page.locator('#cloud-error')).toBeHidden();
}

async function pullToRefresh(page) {
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const [type, clientY] of [['touchstart', 60], ['touchend', 170]]) {
      const point = new Touch({ identifier: 0, target: document.body, clientX: 40, clientY });
      document.body.dispatchEvent(new TouchEvent(type, {
        bubbles: true, touches: type === 'touchstart' ? [point] : [], changedTouches: [point],
      }));
    }
  });
  await expect(page.locator('#refresh-status')).toHaveText('הרשימות רועננו.');
}

async function changeQuantity(page, quantity) {
  await page.getByRole('button', { name: 'עריכת ' + itemName }).click();
  const edit = page.locator('#edit');
  await edit.getByLabel('כמות', { exact: true }).selectOption(String(quantity));
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await expect(edit).toBeHidden();
}

function driveCreates(calls) {
  return calls.filter(({ url, method }) => url.pathname === '/drive/v3/files' && method === 'POST');
}

test('a lost Drive create response blocks a blank spreadsheet after reload', async t => {
  const cloud = syntheticCloud();
  const { page, connect } = await cloud.profile(t, 'A');
  await createList(page);
  await manageCloud(page);
  cloud.hooks.abortAfterCreate = true;
  await connect();
  await expect(page.locator('#cloud-error')).toBeVisible();
  assert.equal(driveCreates(cloud.calls).length, 1);
  const [created] = cloud.files.values();
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');

  await page.reload();
  await manageCloud(page);
  await connect();
  await expect(page.locator('#cloud-error')).toBeVisible();
  await expect(page.locator('#cloud-save')).toBeVisible();
  assert.equal(driveCreates(cloud.calls).length, 1);
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');
  assert.deepEqual(created.values, {});
});

test('a lost response after the first Sheets write recovers the same file after reload', async t => {
  const cloud = syntheticCloud();
  const { page, connect } = await cloud.profile(t, 'A');
  await createList(page);
  await manageCloud(page);
  cloud.hooks.abortAfterValues = true;
  await connect();
  await expect(page.locator('#cloud-error')).toBeVisible();
  const [created] = cloud.files.values();
  assert.equal(created.values.Items[1][1], itemName);
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');

  await page.reload();
  cloud.hooks.blockValuesReads = false;
  await manageCloud(page);
  await connect();
  await expect(page.locator('#cloud-status')).toHaveText('הרשימה שמורה ב־Google Drive.');
  assert.equal(driveCreates(cloud.calls).length, 1);
  assert.equal(created.meta.appProperties.initialization_status, 'ready');
});

test('two isolated Google profiles share and edit one Drive list with synthetic permissions', async t => {
  const cloud = syntheticCloud();
  const owner = await cloud.profile(t, 'A');
  await owner.page.evaluate(() => {
    navigator.share = async ({ url }) => { window.sharedAppUrl = url; };
  });
  await owner.page.locator('#share-app').click();
  assert.equal(await owner.page.evaluate(() => window.sharedAppUrl), app);
  await createList(owner.page);
  await manageCloud(owner.page);
  await owner.connect();
  await expect(owner.page.locator('#cloud-connect')).toBeHidden();
  await expect(owner.page.locator('#manage').getByRole('heading', { name: 'שיתוף', exact: true })).toBeVisible();
  await expect(owner.page.locator('#connect-contacts')).toHaveCount(0);
  assert.ok(!(await owner.page.evaluate(() => window.requestedScope)).includes('contacts'));
  await share(owner.page, 'reader');
  const [created] = cloud.files.values();
  assert.equal(created.meta.writersCanShare, false);
  assert.equal(created.values.Items[1][1], itemName);
  assert.equal(created.meta.appProperties.list_id, created.values.Metadata.find(row => row[0] === 'list_id')[1]);
  assert.deepEqual(owner.contactsQueries, []);
  await owner.page.locator('#share-list-link').click();
  const invite = await owner.page.evaluate(() => window.sharedAppUrl);
  assert.equal(invite, app + '#invite=' + created.id);
  await closeCloud(owner.page);
  await changeQuantity(owner.page, 2);
  await expect.poll(() => created.values.Items[1][2]).toBe(2);

  const invited = await cloud.profile(t, 'B');
  await invited.page.goto(invite);
  await expect(invited.page.getByRole('dialog', { name: 'פתיחת רשימה משותפת' })).toBeVisible();
  await expect(invited.page.locator('#cloud-config')).toHaveCount(0);
  await invited.connect({ staysOpen: false });
  await expect(invited.page.locator('#cloud-error')).toContainText('טרם הוגדר');
  await invited.configurePicker();
  await invited.page.locator('#cloud-open').click();
  await invited.pick(created.id);
  assert.equal(await invited.page.evaluate(() => window.pickerTarget), created.id);
  await expect(invited.page.getByRole('heading', { name: listName, exact: true })).toBeVisible();
  await expect(invited.page.locator('#active')).toContainText('2 יח׳');
  await expect(invited.page.locator('#add-name')).toBeHidden();
  assert.equal(cloud.calls.filter(call => call.account === 'B' && call.method !== 'GET').length, 0);

  const returning = await cloud.profile(t, 'B');
  returning.authorizeFile(created.id);
  const second = structuredClone(created);
  second.id = 'synthetic-second-owner';
  second.owner = 'C';
  const secondListId = '184fe5b1-75c7-471b-b024-6f8b3a3df84e';
  second.meta.appProperties.list_id = secondListId;
  second.values.Metadata.find(row => row[0] === 'list_id')[1] = secondListId;
  cloud.files.set(second.id, second);
  returning.authorizeFile(second.id);
  await returning.page.locator('#cloud-settings').click();
  await returning.connect();
  await expect(returning.page.locator('#cloud-status')).toContainText('זמינות במסך הראשי');
  await closeCloud(returning.page);
  await expect(returning.page.locator('#saved-lists')).not.toContainText(listName);
  await expect(returning.page.locator('#shared-lists')).toContainText(listName);
  const shared = returning.page.locator('#shared-lists');
  await expect(shared.getByRole('button', { name: 'פתיחת ' + listName + ' · בעלים לדוגמה' })).toHaveCount(1);
  await expect(shared.getByRole('button', { name: 'פתיחת ' + listName + ' · בעלים נוספים' })).toHaveCount(1);
  assert.equal(await returning.page.evaluate(() => window.deliverPicker), undefined);


  await manageCloud(owner.page);
  await share(owner.page, 'writer');
  await manageCloud(invited.page);
  await expect(invited.page.locator('#cloud-share')).toBeHidden();
  await closeCloud(invited.page);
  await pullToRefresh(invited.page);
  await changeQuantity(invited.page, 3);
  await expect.poll(() => created.values.Items[1][2]).toBe(3);

  await closeCloud(owner.page);
  await pullToRefresh(owner.page);
  await expect(owner.page.getByRole('button', { name: 'עריכת ' + itemName })).toContainText('3');

  await invited.context.setOffline(true);
  await changeQuantity(invited.page, 4);
  await expect(invited.page.getByRole('button', { name: 'עריכת ' + itemName })).toContainText('4');
  assert.equal(created.values.Items[1][2], 3);
  // Reopening uses the saved local operation until Google consent is renewed.
  await invited.context.setOffline(false);
  await invited.page.reload();
  await expect(invited.page.getByRole('heading', { name: listName, exact: true })).toBeVisible();
  await expect(invited.page.getByRole('button', { name: 'עריכת ' + itemName })).toContainText('4');
  await manageCloud(invited.page);
  await invited.connect();
  await closeCloud(invited.page);
  await pullToRefresh(invited.page);
  await expect.poll(() => created.values.Items[1][2]).toBe(4);

  assert.equal(driveCreates(cloud.calls).length, 1);
  const shares = cloud.calls.filter(({ method, url }) => method !== 'GET' && url.pathname.includes('/permissions'));
  assert.equal(shares[0].url.searchParams.get('sendNotificationEmail'), 'true');
  assert.deepEqual(shares.map(({ account, body }) => [account, body]), [
    ['A', { type: 'user', role: 'reader', emailAddress: 'b@gmail.com' }],
    ['A', { role: 'writer' }],
  ]);
  assert.ok(cloud.calls.some(({ method, account, url }) =>
    method === 'POST' && account === 'B' && url.pathname === '/v4/spreadsheets/' + created.id + '/values:batchUpdate'));
});

test('list management shows direct participants and verifies targeted revocation', async t => {
  const cloud = syntheticCloud();
  const owner = await cloud.profile(t, 'A');
  const { page } = owner;
  await createList(page);
  await manageCloud(page);
  await owner.connect();
  await expect(page.locator('#cloud-participants-status')).toHaveText('אין משתמשים שהרשימה שותפה איתם ישירות.');
  await share(page, 'reader');
  await expect(page.locator('#cloud-participant-list bdi')).toHaveText('b@gmail.com');
  await closeCloud(page);

  const [file] = cloud.files.values();
  const recipient = file.permissions.find(entry => entry.emailAddress === 'b@gmail.com');
  recipient.displayName = 'משתמש לדוגמה';
  file.permissions.push(
    { id: 'another-user', type: 'user', role: 'writer', emailAddress: 'another@example.test' },
    { id: 'group', type: 'group', role: 'reader', emailAddress: 'group@example.test' },
  );
  await manageCloud(page);
  const rows = page.locator('#cloud-participant-list li');
  await expect(rows).toHaveCount(2);
  await expect(rows.first()).toContainText('משתמש לדוגמה');
  await expect(rows.last()).toContainText('another@example.test');
  const revoke = page.getByRole('button', { name: 'ביטול שיתוף עם משתמש לדוגמה (b@gmail.com)' });
  const deletions = () => cloud.calls.filter(({ method }) => method === 'DELETE');
  await revoke.click(); // Playwright dismisses the confirmation by default.
  assert.equal(deletions().length, 0);
  await expect(revoke).toBeVisible();

  cloud.hooks.abortAfterPermissionDelete = true;
  page.once('dialog', dialog => void dialog.accept());
  await revoke.click();
  await expect(page.locator('#cloud-error')).toContainText('טרם אומת');
  page.once('dialog', dialog => void dialog.accept());
  await revoke.click();
  await expect(page.locator('#cloud-status')).toHaveText('השיתוף בוטל.');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('another@example.test');
  assert.deepEqual(deletions().map(({ url }) => url.pathname.split('/').at(-1)), [recipient.id]);
  assert.deepEqual(file.permissions.map(({ id }) => id), ['owner', 'another-user', 'group']);

  page.once('dialog', dialog => void dialog.accept());
  await page.getByRole('button', { name: 'ביטול שיתוף עם another@example.test' }).click();
  await expect(page.locator('#cloud-status')).toHaveText('השיתוף בוטל.');
  await expect(page.locator('#cloud-participants-status')).toHaveText('אין משתמשים שהרשימה שותפה איתם ישירות.');
  assert.deepEqual(file.permissions.map(({ id }) => id), ['owner', 'group']);
});

test('the home account button shows the connected name and resets when the session expires', async t => {
  const { page, connect } = await syntheticCloud().profile(t, 'A');
  await page.clock.install();
  const account = page.locator('#cloud-settings');
  await expect(account).toHaveText('Log In');
  await account.click();
  await connect();
  await closeCloud(page);
  await expect(account).toHaveText('שם לדוגמה');
  await page.clock.fastForward(3600001);
  await expect(account).toHaveText('Log In');
});

test('automatically saves an open list and syncs editor department changes in the same Drive file', async t => {
  const cloud = syntheticCloud();
  const owner = await cloud.profile(t, 'A');
  const editor = await cloud.profile(t, 'B');
  await owner.page.locator('#cloud-settings').click();
  await owner.connect();
  await closeCloud(owner.page);
  await createList(owner.page);
  await expect.poll(() => [...cloud.files.values()][0]?.meta.appProperties.initialization_status).toBe('ready');
  const [file] = cloud.files.values();
  await expect.poll(() => file.values.Items[1]?.[1]).toBe(itemName);
  await manageCloud(owner.page);
  await share(owner.page, 'writer');
  await closeCloud(owner.page);

  editor.authorizeFile(file.id);
  await editor.page.locator('#cloud-settings').click();
  await editor.connect();
  await closeCloud(editor.page);
  await editor.page.getByRole('button', { name: 'פתיחת ' + listName }).click();
  await editor.context.setOffline(true);
  await editor.page.getByRole('button', { name: 'עריכת ' + itemName }).click();
  const edit = editor.page.locator('#edit');
  await edit.getByLabel('מחלקה').selectOption({ label: 'הוספת מחלקה' });
  await edit.locator('[name=new_category_name]').fill('מדף לדוגמה');
  await edit.getByRole('button', { name: 'שמירה' }).click();
  await expect(editor.page.locator('#active').getByRole('heading', { name: 'מדף לדוגמה' })).toBeVisible();
  await editor.page.locator('#add-name').fill('מוצר דמה נוסף');
  await editor.page.locator('#options summary').click();
  const add = editor.page.locator('#add');
  await add.getByLabel('מחלקה').selectOption({ label: 'הוספת מחלקה' });
  await add.getByLabel('שם חדש').fill('מדף נוסף');
  await add.getByRole('button', { name: 'הוספה', exact: true }).click();
  await expect(editor.page.locator('#active').getByRole('heading', { name: 'מדף נוסף' })).toBeVisible();
  assert.equal(file.values.Categories.some(row => row[1] === 'מדף לדוגמה'), false);
  await editor.context.setOffline(false);
  await pullToRefresh(editor.page);
  const category = file.values.Categories.find(row => row[1] === 'מדף לדוגמה');
  assert.equal(file.values.Items[1][4], category[0]);
  const addedCategory = file.values.Categories.find(row => row[1] === 'מדף נוסף');
  assert.equal(file.values.Items.find(row => row[1] === 'מוצר דמה נוסף')[4], addedCategory[0]);
  await pullToRefresh(owner.page);
  await expect(owner.page.locator('#active').getByRole('heading', { name: 'מדף לדוגמה' })).toBeVisible();

  await manageCloud(owner.page);
  await owner.page.locator('#show-category-management').click();
  await owner.page.locator('#remove-category-source').selectOption(category[0]);
  await owner.page.locator('#remove-category-destination').selectOption('bakery');
  await owner.page.getByRole('button', { name: 'העברה והסרה' }).click();
  await expect.poll(() => file.values.Items[1][4]).toBe('bakery');
  assert.equal(category[3], false);
  assert.equal(driveCreates(cloud.calls).length, 1);
  await pullToRefresh(editor.page);
  await expect(editor.page.locator('#active').getByRole('heading', { name: 'לחמים ומאפים' })).toBeVisible();
});


test('cloud save feedback follows offline edits and login reconciles closed lists in both directions', async t => {
  const cloud = syntheticCloud();
  const owner = await cloud.profile(t, 'A');
  const { page, context } = owner;
  await createList(page);
  const indicator = page.locator('#cloud-save-status');
  await expect(indicator).toHaveText('יש לבצע LogIn');
  await manageCloud(page);
  await owner.connect();
  await closeCloud(page);
  await expect(indicator).toHaveAttribute('data-state', 'saved');
  const [file] = cloud.files.values();

  await context.setOffline(true);
  await changeQuantity(page, 4);
  await expect(indicator).toHaveAttribute('data-state', 'offline');
  await expect(indicator).toHaveText('אין תקשורת');
  await expect(indicator.locator('.cloud-x')).toBeVisible();
  assert.notEqual(file.values.Items[1][2], 4);
  await page.evaluate(() => {
    window.scrollTo(0, 0);
    for (const [type, y] of [['touchstart', 60], ['touchmove', 170]]) {
      const point = new Touch({ identifier: 0, target: document.body, clientX: 40, clientY: y });
      document.body.dispatchEvent(new TouchEvent(type, { bubbles: true, touches: [point], changedTouches: [point] }));
    }
  });
  await expect(page.locator('#refresh-status')).toHaveText('שחרר לסנכרון בענן');
  await page.evaluate(() => document.body.dispatchEvent(new TouchEvent('touchcancel', { bubbles: true })));
  await expect(page.locator('#refresh-status')).toBeHidden();

  await page.locator('#all-lists').click();
  await context.setOffline(false);
  await page.reload();
  // Simulate an independent remote edit to a different field while logged out.
  file.values.Items[1][5] = true;
  await page.locator('#cloud-settings').click();
  await owner.connect();
  await closeCloud(page);
  assert.equal(file.values.Items[1][2], 4, 'login uploads pending operations for a closed list');
  assert.equal(file.values.Items[1][5], true, 'login preserves independent remote edits');
  await page.getByRole('button', { name: 'פתיחת ' + listName }).click();
  await expect(page.locator('#purchased-count')).toHaveText('פריטים מסומנים (1)');
  await expect(indicator).toHaveAttribute('data-state', 'saved');
});
