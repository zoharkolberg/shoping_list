import { pickSpreadsheet, pickerConfiguration } from '../picker.js';
import { assertAccount, googleRequest, SheetsError, shoppingSheets } from '../sheets.js';
import { shoppingSharing } from '../sharing.js';
import { CLOUD_POLL_MS, cloudListSnapshot } from './cloud-sync.js';
import {
  applyCloudResult, beginCloudSave, bindCloudList, blockCloudList, browseLists, clearCloudSave,
  cloudSnapshot, importCloudList, setCloudOperationState,
} from './db.js';

const scopes = [
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/userinfo.email',
  'openid',
];
const defaultClient = '946282263029-8405d24ocaod03u98oag7cekioab0qkc.apps.googleusercontent.com';
const accountKey = 'shoping-list-poc.cloud-account';
const identityUrl = 'https://openidconnect.googleapis.com/v1/userinfo';
const contactsScope = 'https://www.googleapis.com/auth/contacts.readonly';
const contactsSearch = 'https://people.googleapis.com/v1/people:searchContacts';
const contactsScopes = [scopes[1], scopes[2], contactsScope];

let gis;
function loadIdentityLibrary() {
  if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
  if (!gis) {
    gis = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      const timer = setTimeout(fail, 15000);
      function fail() {
        clearTimeout(timer);
        script.remove();
        reject(new SheetsError('gisLoad'));
      }
      script.src = 'https://accounts.google.com/gsi/client';
      script.onerror = fail;
      script.onload = () => {
        if (!globalThis.google?.accounts?.oauth2) return fail();
        clearTimeout(timer);
        resolve();
      };
      document.head.append(script);
    }).catch(error => {
      gis = undefined;
      throw error;
    });
  }
  return gis;
}

function stored(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function persist(key, value) {
  try {
    if (value) localStorage.setItem(key, value);
    else localStorage.removeItem(key);
  } catch {
    // Current-tab use is still available when browser storage is restricted.
  }
}

async function loadPickerConfiguration(signal) {
  const projectNumber = defaultClient.split('-')[0];
  try {
    const pageKey = document.querySelector('meta[name="google-picker-key"]')?.content;
    if (pageKey) return pickerConfiguration(projectNumber, pageKey);
    const url = new URL('./picker-config.json', import.meta.url);
    const response = await fetch(url, { cache: 'no-store', credentials: 'same-origin', redirect: 'error', signal });
    if (!response.ok) throw new Error();
    const { apiKey } = await response.json();
    return pickerConfiguration(projectNumber, apiKey);
  } catch {
    throw new SheetsError(signal.aborted ? 'stale' : 'pickerConfig');
  }
}

const knownNotWritten = error => ['notSent', 'rejected'].includes(error.writeOutcome);
const inFlight = new Map();
async function exclusive(listId, work) {
  if (inFlight.has(listId)) return inFlight.get(listId).then(() => exclusive(listId, work), () => exclusive(listId, work));
  const promise = navigator.locks
    ? navigator.locks.request('shopping-list-drive:' + listId, work)
    : Promise.resolve().then(work);
  inFlight.set(listId, promise);
  try { return await promise; } finally { inFlight.delete(listId); }
}

async function authorizeToken(current, requestedScopes, options) {
  const response = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(reject, new SheetsError('oauthTimeout')), 120000);
    const abort = () => finish(reject, new SheetsError('stale'));
    function finish(callback, value) {
      clearTimeout(timer);
      current.controller.signal.removeEventListener('abort', abort);
      callback(value);
    }
    current.controller.signal.addEventListener('abort', abort, { once: true });
    try {
      globalThis.google.accounts.oauth2.initTokenClient({
        client_id: defaultClient,
        scope: requestedScopes.join(' '),
        include_granted_scopes: false,
        callback: value => finish(resolve, value),
        error_callback: error => finish(reject, new SheetsError(error.type === 'popup_closed' ? 'popupClosed' : 'oauthFailed')),
      }).requestAccessToken(options);
    } catch {
      finish(reject, new SheetsError('oauthFailed'));
    }
  });
  if (response.error) throw new SheetsError(response.error === 'access_denied' ? 'denied' : 'oauthFailed');
  const granted = new Set(typeof response.scope === 'string' ? response.scope.split(/\s+/) : []);
  if (granted.has('email')) granted.add(scopes[1]);
  if (!requestedScopes.every(scope => granted.has(scope))) throw new SheetsError('missingScopes');
  const lifetime = Number(response.expires_in) * 1000;
  if (typeof response.access_token !== 'string' || !response.access_token || !Number.isFinite(lifetime) || lifetime <= 0 || lifetime > 2147483647) {
    throw new SheetsError('oauthFailed');
  }
  current.token = response.access_token;
  current.expiresAt = Date.now() + lifetime;
}

export function createCloudController({ db, onChange = () => {}, onStatus = () => {}, onSyncState = () => {} }) {
  let cachedId = stored(accountKey);
  let session;
  let attempt;
  let contactsSession;
  let activeListId;
  let pollTimer;
  let debounce;
  let expiryTimer;
  const retryAfter = new Map();
  const syncStates = new Map();
  const syncing = new Map();
  const syncState = listId => syncStates.get(listId) ?? {};

  function account() {
    return session?.account ?? (cachedId ? { id: cachedId, sub: cachedId, offline: true } : null);
  }

  function stopSession() {
    contactsSession?.controller.abort();
    contactsSession = undefined;
    session?.controller.abort();
    attempt?.controller.abort();
    session = undefined;
    attempt = undefined;
    clearTimeout(expiryTimer);
    clearTimeout(debounce);
    clearTimeout(pollTimer);
    retryAfter.clear();
    syncStates.clear();
    syncing.clear();
  }

  function disconnect() {
    stopSession();
    cachedId = null;
    persist(accountKey, null);
    activeListId = undefined;
  }

  function expire(current) {
    if (session !== current) return;
    stopSession();
    onStatus({ listId: activeListId, error: new SheetsError('expired') });
  }

  async function connect() {
    stopSession();
    const current = { controller: new AbortController() };
    attempt = current;
    try {
      return await authorize(current);
    } catch (error) {
      if (attempt === current) {
        current.controller.abort();
        attempt = undefined;
      }
      throw error;
    }
  }

  async function authorize(current) {
    await loadIdentityLibrary();
    if (attempt !== current) throw new SheetsError('stale');
    await authorizeToken(current, scopes, { prompt: 'select_account' });
    const request = googleRequest(current, () => attempt === current || session === current);
    const identity = await request(identityUrl);
    if (typeof identity?.sub !== 'string' || !identity.sub.trim() ||
        typeof identity.email !== 'string' || !identity.email.trim() || identity.email_verified === false) throw new SheetsError('identityFailed');
    if (attempt !== current) throw new SheetsError('stale');
    current.account = { id: identity.sub, sub: identity.sub, email: identity.email,
      name: typeof identity.name === 'string' ? identity.name.trim() : '',
    };
    current.request = request;
    current.pending = {};
    current.sheets = shoppingSheets(request, current.pending, current.account);
    current.sharing = shoppingSharing(request, current.sheets, current.account, current.pending);
    if (cachedId !== current.account.id) activeListId = undefined;
    cachedId = current.account.id;
    persist(accountKey, cachedId);
    session = current;
    attempt = undefined;
    expiryTimer = setTimeout(() => expire(current), Math.max(0, current.expiresAt - Date.now()));
    return current.account;
  }

  function needSession() {
    if (!session || Date.now() >= session.expiresAt) throw new SheetsError('expired');
    if (navigator.onLine === false) throw new SheetsError('network');
    return session;
  }

  function currentAccount(current) {
    if (session !== current) throw new SheetsError('stale');
    return current.account.id;
  }

  function contactsEnabled() {
    return Boolean(contactsSession?.request && Date.now() < contactsSession.expiresAt);
  }

  function searchUrl(query) {
    const url = new URL(contactsSearch);
    url.search = new URLSearchParams({ query, readMask: 'names,emailAddresses', pageSize: '10' });
    return url.href;
  }

  async function enableContacts() {
    const current = needSession();
    if (contactsEnabled()) return;
    contactsSession?.controller.abort();
    const contacts = { controller: new AbortController() };
    contactsSession = contacts;
    try {
      await authorizeToken(contacts, contactsScopes, { login_hint: current.account.id });
      const request = googleRequest(contacts, () => session === current && contactsSession === contacts);
      const identity = await request(identityUrl);
      if (identity?.sub !== currentAccount(current)) throw new SheetsError('wrongContactsAccount');
      await request(searchUrl(''));
      contacts.request = request;
    } catch (error) {
      if (contactsSession === contacts) contactsSession = undefined;
      contacts.controller.abort();
      throw error;
    }
  }

  async function searchContacts(query) {
    if (!contactsEnabled()) throw new SheetsError('contactsExpired');
    const contacts = contactsSession;
    const { results = [] } = await contacts.request(searchUrl(query)).catch(error => {
      if (error.code === 'expired' && contactsSession === contacts) {
        contacts.controller.abort();
        contactsSession = undefined;
      }
      throw error;
    });
    const suggestions = new Map();
    for (const { person } of results) {
      const name = person?.names?.[0]?.displayName;
      for (const { value } of person?.emailAddresses ?? []) {
        const match = typeof value === 'string' && /^([a-z0-9.]+)@gmail\.com$/i.exec(value);
        if (!match) continue;
        const username = match[1].toLowerCase();
        if (!suggestions.has(username)) suggestions.set(username, {
          username, name: typeof name === 'string' ? name : '',
        });
      }
    }
    return [...suggestions.values()].slice(0, 10);
  }

  async function binding(listId) {
    if (!cachedId) return null;
    const data = await cloudSnapshot(db, listId, cachedId);
    return data?.list?.spreadsheet_id ? data.list : null;
  }

  function saveList(listId) {
    const current = needSession();
    return exclusive(listId, () => saveListSnapshot(current, listId));
  }

  async function saveListSnapshot(current, listId) {
    const accountId = currentAccount(current);
    const existing = await cloudSnapshot(db, listId, accountId);
    if (existing?.list?.spreadsheet_id) return existing.list;
    if (current.pending.operation && current.pending.operation.listId !== listId) throw new SheetsError('pending');
    const { snapshot, retry } = await beginCloudSave(db, listId, accountId);
    let result;
    try {
      result = current.pending.operation
        ? await current.sheets.reconcile()
        : await current.sheets.createFromSnapshot(snapshot, { verifyOnly: retry });
    } catch (error) {
      if (!retry && !current.pending.operation && (knownNotWritten(error) || ['input', 'duplicateList'].includes(error.code))) {
        await clearCloudSave(db, listId, accountId);
      }
      throw error;
    }
    currentAccount(current);
    const remote = cloudListSnapshot(result.snapshot, accountId);
    const list = await bindCloudList(db, listId, accountId, remote, { initialSequence: snapshot.list.sequence });
    onChange(listId);
    return list;
  }

  function withSharedList(listId, action) {
    const current = needSession();
    return exclusive(listId, async () => {
      const accountId = currentAccount(current);
      const data = await cloudSnapshot(db, listId, accountId);
      const id = data?.list?.spreadsheet_id;
      if (!id) throw new SheetsError('unrelated');
      return action(current, id, data.list);
    });
  }

  function listParticipants(listId) {
    return withSharedList(listId, async (current, id) => {
      const { entries } = await current.sharing.inspect(id, listId);
      currentAccount(current);
      return entries.filter(entry => entry.controllable);
    });
  }

  function removeParticipant(listId, participant) {
    return withSharedList(listId, async (current, id) => {
      const previous = current.pending.sharing;
      if (previous) {
        await current.sharing.reconcile();
        if (previous.id === id && previous.action === 'remove' && previous.permissionId === participant.id) return;
      }
      await current.sharing.change(id, listId, 'remove', {
        permissionId: participant.id, currentRole: participant.role,
      });
    });
  }

  function shareList(listId, recipient, role) {
    return withSharedList(listId, async (current, id, list) => {
      if (current.pending.sharing) await current.sharing.reconcile();
      const email = recipient.trim();
      const desiredRole = role === 'editor' ? 'writer' : role === 'viewer' ? 'reader' : role;
      const { entries } = await current.sharing.inspect(id, listId);
      const existing = entries.find(entry => entry.email?.toLowerCase() === email.toLowerCase());
      if (existing?.controllable && existing.role === desiredRole) return list;
      if (existing?.controllable) {
        await current.sharing.change(id, listId, 'role', { permissionId: existing.id, currentRole: existing.role, role: desiredRole });
      } else {
        await current.sharing.change(id, listId, 'add', { email, role: desiredRole, notify: true });
      }
      return list;
    });
  }

  async function openShared(invitedId) {
    const current = needSession();
    let remote;
    if (invitedId) {
      try {
        remote = await current.sheets.load(invitedId, undefined, false);
      } catch (error) {
        if (![403, 404].includes(error.status)) throw error;
      }
    }
    if (!remote) {
      const config = await loadPickerConfiguration(current.controller.signal);
      const id = await pickSpreadsheet(current, config, invitedId);
      if (!id) return null;
      try {
        remote = await current.sheets.load(id, undefined, false);
      } catch (error) {
        if ([403, 404].includes(error.status) && invitedId) throw new SheetsError('inviteAccess');
        throw error;
      }
    }
    const accountId = currentAccount(current);
    const snapshot = cloudListSnapshot(remote, accountId);
    return exclusive(snapshot.list.list_id, async () => {
      const list = await importCloudList(db, currentAccount(current), snapshot);
      onChange(list.list_id);
      return { ...list, listId: list.list_id };
    });
  }

  async function discoverShared({ includeOwned = false } = {}) {
    const current = needSession();
    const snapshots = await current.sheets.discoverShared({ includeOwned });
    let imported = 0;
    for (const remote of snapshots) {
      const snapshot = cloudListSnapshot(remote, currentAccount(current));
      const listId = snapshot.list.list_id;
      await exclusive(listId, async () => {
        const accountId = currentAccount(current);
        const existing = await cloudSnapshot(db, listId, accountId);
        if (existing?.list.cloud_blocked) return;
        if (existing?.list.spreadsheet_id !== snapshot.list.spreadsheet_id) {
          // A local creation with an uncertain outcome must be recovered by saveList,
          // not imported over the local data.
          if (existing?.list.cloud_save && !existing.list.spreadsheet_id) return;
          await importCloudList(db, currentAccount(current), snapshot);
        }
        if (!snapshot.list.owned_by_me) imported++;
      });
    }
    return imported;
  }

  async function syncList(listId, { silent = false } = {}) {
    const current = needSession();
    if (syncing.has(listId)) return syncing.get(listId);
    if (activeListId === listId) clearTimeout(pollTimer);
    const state = { busy: true, silent, error: syncState(listId).error };
    syncStates.set(listId, state);
    onSyncState(listId);
    const work = syncListWork(listId, current).then(() => {
      if (session === current) {
        syncStates.set(listId, {});
        retryAfter.delete(listId);
      }
    }, error => {
      if (session === current) {
        if (error.code === 'expired') expire(current);
        else if (error.code !== 'stale') {
          syncStates.set(listId, { error });
          const delay = Math.min((retryAfter.get(listId)?.delay ?? 5000) * 2, 120000);
          retryAfter.set(listId, { delay, until: Date.now() + delay });
          onStatus({ listId, error });
        }
      }
      throw error;
    }).finally(() => {
      if (session === current) {
        syncing.delete(listId);
        onSyncState(listId);
        if (activeListId === listId) armPoll();
      }
    });
    syncing.set(listId, work);
    return work;
  }

  async function syncListWork(listId, current) {
    return exclusive(listId, async () => {
      const accountId = currentAccount(current);
      const data = await cloudSnapshot(db, listId, accountId);
      if (!data || data.list.cloud_blocked || data.list.trashed_at) return;
      const id = data?.list?.spreadsheet_id;
      if (!id) {
        if (data.list.owned_by_me) {
          await saveListSnapshot(current, listId);
          onStatus({ listId, message: 'הרשימה נשמרה ב־Google Drive.' });
        }
        return;
      }
      let remote;
      try {
        remote = await current.sheets.load(id, listId);
      } catch (error) {
        if (error.status === 404 && !data.list.owned_by_me) {
          await assertAccount(current.request, current.account);
          try {
            await current.sheets.getFile(id);
          } catch (checkError) {
            if (checkError.status !== 404) throw checkError;
            currentAccount(current);
            await blockCloudList(db, listId, accountId);
            onChange(listId);
          }
        }
        throw error;
      }
      currentAccount(current);
      if (!remote.file.capabilities?.canEdit) {
        await applyCloudResult(db, listId, accountId, cloudListSnapshot(remote, accountId));
        onChange(listId);
        return;
      }
      const targets = operation => operation.type === 'RESET_COMPLETED'
        ? operation.changes.item_ids : [operation.target];
      const blockedTargets = new Set(data.operations
        .filter(operation => operation.status === 'conflict')
        .flatMap(targets));
      for (const operation of data.operations) {
        if (!['pending', 'retry_wait', 'sending', 'uncertain'].includes(operation.status)) continue;
        const operationTargets = targets(operation);
        if (operationTargets.some(target => blockedTargets.has(target))) continue;
        const verifyOnly = ['sending', 'uncertain'].includes(operation.status);
        currentAccount(current);
        if (!verifyOnly && !await setCloudOperationState(db, listId, accountId, operation.operation_id, 'sending')) continue;
        try {
          const result = await current.sheets.applyItemOperation(id, listId, operation, { verifyOnly });
          remote = result.snapshot;
          currentAccount(current);
          await applyCloudResult(db, listId, accountId, cloudListSnapshot(remote, accountId), {
            operationId: operation.operation_id,
            status: result.conflicts.length ? 'conflict' : 'synced',
            conflicts: result.conflicts,
          });
          if (result.conflicts.length) {
            for (const target of operationTargets) blockedTargets.add(target);
          }
        } catch (error) {
          const status = verifyOnly || !knownNotWritten(error) ? 'uncertain' : 'retry_wait';
          await setCloudOperationState(db, listId, accountId, operation.operation_id, status);
          throw error;
        }
      }
      await applyCloudResult(db, listId, accountId, cloudListSnapshot(remote, accountId));
      onChange(listId);
      onStatus({ listId, error: blockedTargets.size ? new SheetsError('conflict') : undefined });
    });
  }

  // Reconcile all already-linked lists for the authenticated account. Only an
  // explicitly selected local list is eligible for first-time cloud creation.
  async function syncAccount(selectedListId) {
    const current = needSession();
    const accountId = currentAccount(current);
    const lists = await browseLists(db, accountId);
    const ids = new Set(lists.filter(list => !list.trashed_at && list.spreadsheet_id).map(list => list.list_id));
    if (selectedListId && lists.some(list => list.list_id === selectedListId && !list.trashed_at)) ids.add(selectedListId);
    let firstError;
    for (const listId of ids) {
      currentAccount(current);
      try { await syncList(listId); } catch (error) { firstError ??= error; }
    }
    currentAccount(current);
    let count;
    try { count = await discoverShared({ includeOwned: true }); } catch (error) { firstError ??= error; }
    currentAccount(current);
    if (firstError) throw firstError;
    return count;
  }

  // Poll only the foreground list, 30 seconds after the previous cycle.
  // Focus/visibility changes never start an immediate extra cloud request.
  function armPoll() {
    clearTimeout(pollTimer);
    if (!activeListId || !session || document.hidden || navigator.onLine === false) return;
    const listId = activeListId;
    if (syncing.has(listId)) return;
    const delay = Math.max(CLOUD_POLL_MS, (retryAfter.get(listId)?.until ?? 0) - Date.now());
    pollTimer = setTimeout(() => {
      if (activeListId !== listId || document.hidden || !session || navigator.onLine === false) return;
      void syncList(listId, { silent: true }).catch(() => {});
    }, delay);
  }

  function scheduleSync(immediate = false) {
    clearTimeout(debounce);
    if (!activeListId || !session || navigator.onLine === false) return;
    const listId = activeListId;
    const current = session;
    clearTimeout(pollTimer);
    const delay = Math.max(immediate ? 0 : 500, (retryAfter.get(listId)?.until ?? 0) - Date.now());
    debounce = setTimeout(async () => {
      // An edit during an existing cycle may not be in its captured outbox.
      // Wait for that cycle and then run once more for this edit.
      const existing = syncing.get(listId);
      if (existing) await existing.catch(() => {});
      if (session !== current || activeListId !== listId || navigator.onLine === false) return;
      if ((retryAfter.get(listId)?.until ?? 0) > Date.now()) { armPoll(); return; }
      void syncList(listId).catch(() => {});
    }, delay);
  }

  function setActiveList(listId, { createIfLocal = false } = {}) {
    clearTimeout(debounce);
    activeListId = listId;
    armPoll();
    // Keep the existing first-save behavior when the user selects a local list.
    if (createIfLocal && listId && !syncing.has(listId)) scheduleSync(true);
  }

  window.addEventListener('online', () => {
    retryAfter.clear();
    armPoll();
  });
  window.addEventListener('offline', () => {
    clearTimeout(pollTimer);
    clearTimeout(debounce);
  });
  document.addEventListener('visibilitychange', armPoll);

  return {
    account, binding, connect, contactsEnabled, disconnect, enableContacts, searchContacts,
    discoverShared, listParticipants, openShared, removeParticipant, saveList, scheduleSync, setActiveList, shareList, syncList, syncAccount, syncState,
    prepareConnection: () => loadIdentityLibrary(),
  };
}
