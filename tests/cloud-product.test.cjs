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
  const hooks = { abortAfterCreate: false, abortAfterValues: false };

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
        return reply({ permissions: file.permissions });
      }
      if (method === 'PATCH') {
        if (file.owner !== account) return reply({}, 403);
        Object.assign(file.meta, body);
      }
      return reply(describe(file));
    }

    const [resource, operation] = url.pathname.split('/').slice(3);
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
        return route.abort('failed');
      }
      return reply({});
    }
    if (url.pathname.endsWith(':append')) {
      file.values.Items.push(...body.values);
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
      return route.fulfill({ json: { sub: person, email: person.toLowerCase() + '@gmail.com' } });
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
    let configured = false;
    await context.route(app + 'picker-config.json', route => configured
      ? route.fulfill({ json: { apiKey: 'AIza' + 'a'.repeat(35) } })
      : route.fulfill({ status: 404 }));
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
      if (staysOpen) await expect(page.locator('#cloud-dialog')).toContainText(account.toLowerCase() + '@gmail.com');
    }
    async function pick(id) {
      await page.waitForFunction(() => typeof window.deliverPicker === 'function');
      pickerAccess.add(id);
      await page.evaluate(id => window.deliverPicker({ action: 'picked', docs: [{ id }] }), id);
    }
    return { context, page, connect, pick, contactsQueries, authorizeFile: id => pickerAccess.add(id), configurePicker: () => { configured = true; } };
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
  await page.locator('#manage-cloud').click();
}

async function closeCloud(page) {
  await page.locator('[data-close=cloud-dialog]').click();
}

async function share(page, role) {
  await page.locator('#cloud-share').click();
  await page.locator('#cloud-recipient').fill('b@gmail.com');
  await expect(page.locator('#cloud-recipient')).toHaveValue('b');
  await page.locator('#cloud-role').selectOption(role);
  await page.locator('#cloud-share-form button[type=submit]').click();
  await expect(page.locator('#cloud-status')).toHaveText('הרשימה שותפה.');
  await expect(page.locator('#cloud-error')).toBeHidden();
}

async function changeQuantity(page, quantity) {
  await page.getByRole('button', { name: 'עריכת ' + itemName }).click();
  const edit = page.locator('#edit');
  await edit.getByLabel('כמות').fill(String(quantity));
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
  await connect();

  cloud.hooks.abortAfterCreate = true;
  await page.locator('#cloud-save').click();
  await expect(page.locator('#cloud-error')).toBeVisible();
  assert.equal(driveCreates(cloud.calls).length, 1);
  const [created] = cloud.files.values();
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');

  await page.reload();
  await manageCloud(page);
  await connect();
  await page.locator('#cloud-save').click();
  await expect(page.locator('#cloud-error')).toBeVisible();
  await expect(page.locator('#cloud-share')).toBeHidden();
  assert.equal(driveCreates(cloud.calls).length, 1);
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');
  assert.deepEqual(created.values, {});
});

test('a lost response after the first Sheets write recovers the same file after reload', async t => {
  const cloud = syntheticCloud();
  const { page, connect } = await cloud.profile(t, 'A');
  await createList(page);
  await manageCloud(page);
  await connect();

  cloud.hooks.abortAfterValues = true;
  await page.locator('#cloud-save').click();
  await expect(page.locator('#cloud-error')).toBeVisible();
  const [created] = cloud.files.values();
  assert.equal(created.values.Items[1][1], itemName);
  assert.equal(created.meta.appProperties.initialization_status, 'initializing');

  await page.reload();
  await manageCloud(page);
  await connect();
  await page.locator('#cloud-save').click();
  await expect(page.locator('#cloud-share')).toBeVisible();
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
  await owner.page.locator('#cloud-save').click();
  await expect(owner.page.locator('#cloud-share')).toBeVisible();
  const [created] = cloud.files.values();
  assert.equal(created.meta.writersCanShare, false);
  assert.equal(created.values.Items[1][1], itemName);
  assert.equal(created.meta.appProperties.list_id, created.values.Metadata.find(row => row[0] === 'list_id')[1]);
  assert.ok(!(await owner.page.evaluate(() => window.requestedScope)).includes('contacts'));
  await owner.page.locator('#cloud-share').click();
  const contactsScope = 'openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/contacts.readonly';
  async function approveContacts(sub) {
    await owner.page.locator('#connect-contacts').click();
    await owner.page.waitForFunction(() => typeof window.deliverToken === 'function');
    await owner.page.evaluate(([access_token, scope]) => {
      const callback = window.deliverToken;
      delete window.deliverToken;
      callback({ access_token, scope, expires_in: 3600 });
    }, [sub, contactsScope]);
  }
  await approveContacts('B');
  await expect(owner.page.locator('#contacts-status')).toContainText('אותו חשבון');
  assert.deepEqual(owner.contactsQueries, []);
  await approveContacts('A');
  await expect(owner.page.locator('#contacts-status')).toContainText('לפחות שתי אותיות');
  await owner.page.locator('#cloud-recipient').fill('חבר לדוגמה');
  await owner.page.getByRole('button', { name: 'חבר לדוגמה · b@gmail.com' }).click();
  await expect(owner.page.locator('#cloud-recipient')).toHaveValue('b');
  assert.deepEqual(owner.contactsQueries, ['', 'חבר לדוגמה']);
  await owner.page.locator('#cloud-share-form button[type=submit]').click();
  await expect(owner.page.locator('#cloud-status')).toHaveText('הרשימה שותפה.');
  await owner.page.evaluate(() => {
    navigator.share = async ({ url }) => { window.sharedAppUrl = url; };
  });
  await closeCloud(owner.page);
  await owner.page.locator('#manage-list').click();
  await owner.page.locator('#manage-share-link').click();
  const invite = await owner.page.evaluate(() => window.sharedAppUrl);
  assert.equal(invite, app + '#invite=' + created.id);
  await owner.page.locator('[data-close=manage]').click();
  await changeQuantity(owner.page, 2);
  await expect.poll(() => created.values.Items[1][2]).toBe(2);

  const invited = await cloud.profile(t, 'B');
  await invited.page.goto(invite);
  await expect(invited.page.getByRole('dialog', { name: 'פתיחת רשימה משותפת' })).toBeVisible();
  await expect(invited.page.locator('#cloud-config')).toHaveCount(0);
  await invited.connect({ staysOpen: false });
  await expect(invited.page.locator('#cloud-error')).toContainText('טרם הוגדר');
  invited.configurePicker();
  await invited.page.locator('#cloud-open').click();
  await invited.pick(created.id);
  assert.equal(await invited.page.evaluate(() => window.pickerTarget), created.id);
  await expect(invited.page.getByRole('heading', { name: listName, exact: true })).toBeVisible();
  await expect(invited.page.locator('#active')).toContainText('2 יח׳');
  await expect(invited.page.locator('#add-name')).toBeHidden();
  assert.equal(cloud.calls.filter(call => call.account === 'B' && call.method !== 'GET').length, 0);

  const returning = await cloud.profile(t, 'B');
  returning.authorizeFile(created.id);
  await returning.page.locator('#cloud-settings').click();
  await returning.connect();
  await expect(returning.page.locator('#cloud-status')).toContainText('זמינות במסך הראשי');
  await closeCloud(returning.page);
  await expect(returning.page.locator('#saved-lists')).toContainText(listName);
  assert.equal(await returning.page.evaluate(() => window.deliverPicker), undefined);


  await manageCloud(owner.page);
  await share(owner.page, 'writer');
  await manageCloud(invited.page);
  await expect(invited.page.locator('#cloud-share')).toBeHidden();
  await invited.page.locator('#cloud-sync').click();
  await expect(invited.page.locator('#cloud-status')).toContainText('סנכרון');
  await closeCloud(invited.page);
  await changeQuantity(invited.page, 3);
  await expect.poll(() => created.values.Items[1][2]).toBe(3);

  await owner.page.locator('#cloud-sync').click();
  await expect(owner.page.locator('#cloud-status')).toContainText('סנכרון');
  await closeCloud(owner.page);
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
  await invited.page.locator('#cloud-sync').click();
  await expect(invited.page.locator('#cloud-status')).toContainText('סנכרון');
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
