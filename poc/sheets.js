import { categories as builtInCategories, units } from "./app/catalog.js";

const drive = "https://www.googleapis.com/drive/v3/files";
const sheets = "https://sheets.googleapis.com/v4/spreadsheets";
const mime = "application/vnd.google-apps.spreadsheet";
const prefix = "[Shopping List POC] ";
const properties = { app_type: "shopping_list", schema_version: "1" };
const fields = "id,name,mimeType,trashed,ownedByMe,owners(displayName),shared,writersCanShare,capabilities(canEdit,canShare),appProperties";
const schemas = {
  Items: ["item_id", "name", "quantity", "unit_id", "category_id", "completed", "notes",
    "created_at", "updated_at", "deleted"],
  Categories: ["category_id", "name", "is_builtin", "active"],
  Metadata: ["key", "value"],
};
const tabs = Object.keys(schemas);
const itemGroups = [
  ["name"], ["quantity", "unit_id"], ["category_id"], ["completed"], ["notes"], ["deleted"],
];
const itemFields = schemas.Items;
const syntheticUnit = "piece";
const otherCategory = ["other", "אחר", true, true];
const fileId = value => typeof value === "string" && /^[a-zA-Z0-9_-]+$/.test(value);
const definitiveRejections = new Set([400, 401, 403, 404]);
const uuid = value => typeof value === "string" &&
  /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
const identity = value => value.toLowerCase();
const builtInCategory = id => Object.hasOwn(builtInCategories, id);
const validCategoryId = id => typeof id === "string" && (builtInCategory(id) || uuid(id));
function timestamp(value) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value)) return false;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 19) === value.slice(0, 19);
}
const text = value => typeof value === "string" && Boolean(value.trim());

export class SheetsError extends Error {
  constructor(code, status, writeOutcome) {
    super(code);
    this.code = code;
    this.status = status;
    this.writeOutcome = writeOutcome;
  }
}

function requireValid(condition, code = "schema") {
  if (!condition) throw new SheetsError(code);
}

export function googleRequest(session, isCurrent) {
  function checkSession(writeOutcome) {
    if (!isCurrent() || session.controller.signal.aborted) {
      throw new SheetsError("stale", undefined, writeOutcome);
    }
    if (Date.now() >= session.expiresAt) throw new SheetsError("expired", undefined, writeOutcome);
  }

  return async (url, method = "GET", body) => {
    const write = method !== "GET";
    const uncertain = write ? "uncertain" : undefined;
    checkSession(write ? "notSent" : undefined);
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const timer = setTimeout(cancel, 15000);
    session.controller.signal.addEventListener("abort", cancel, { once: true });
    try {
      const headers = { Authorization: "Bearer " + session.token };
      if (body) headers["Content-Type"] = "application/json";
      const response = await fetch(url, {
        method, headers, body: body && JSON.stringify(body), signal: controller.signal,
        cache: "no-store", credentials: "omit", redirect: "error",
      });
      if (definitiveRejections.has(response.status)) {
        throw new SheetsError(response.status === 401 ? "expired" : "api", response.status,
          write ? "rejected" : undefined);
      }
      checkSession(uncertain);
      if (!response.ok) {
        const transient = response.status === 408 || response.status === 429 || response.status >= 500;
        throw new SheetsError(transient ? "network" : "api", response.status, uncertain);
      }
      if (method === "DELETE" && response.status === 204) return {};
      const data = await response.json();
      checkSession(uncertain);
      if (data === null || typeof data !== "object" || Array.isArray(data) || "error" in data) {
        throw new SheetsError("response", response.status, uncertain);
      }
      return data;
    } catch (error) {
      if (error instanceof SheetsError) throw error;
      checkSession(uncertain);
      throw new SheetsError(error instanceof SyntaxError ? "response" : "network", undefined, uncertain);
    } finally {
      clearTimeout(timer);
      session.controller.signal.removeEventListener("abort", cancel);
    }
  };
}

function query(path, params) {
  const search = new URLSearchParams(params);
  return path + "?" + search;
}

function fileInfo(file, state, ownerOnly = false) {
  const props = file?.appProperties;
  const owned = file?.ownedByMe === true;
  requireValid(fileId(file?.id) && typeof file.name === "string" && file.name.startsWith(prefix) &&
    file.mimeType === mime && file.trashed === false && typeof file.capabilities?.canEdit === "boolean" &&
    (owned || (!ownerOnly && file.ownedByMe === false && file.shared === true)), "unrelated");
  if (owned || (props && Object.keys(props).length)) {
    requireValid(props?.app_type === properties.app_type && uuid(props.list_id), "unrelated");
    requireValid(props.schema_version === properties.schema_version &&
      ["initializing", "ready"].includes(props.initialization_status), "schema");
    if (state) requireValid(props.initialization_status === state, "initializing");
  }
  return file;
}

function rowsFor(tab, values) {
  requireValid(Array.isArray(values) && values.every(Array.isArray));
  const [header, ...rows] = values;
  const expected = schemas[tab];
  requireValid(header?.length === expected.length && expected.every((value, index) => header[index] === value));
  return rows;
}

function uniqueRows(rows, validId, duplicateCode) {
  const ids = new Set();
  return rows.flatMap((row, index) => {
    if (!row.some(value => value !== "")) return [];
    requireValid(typeof row[0] === "string" && validId(row[0]));
    const id = identity(row[0]);
    requireValid(!ids.has(id), duplicateCode);
    ids.add(id);
    return [{ id, row, number: index + 2 }];
  });
}

function inventory(itemValues, categoryValues) {
  const categoryRows = uniqueRows(categoryValues, validCategoryId, "schema");
  requireValid(categoryRows.every(({ id, row }) => row.length === 4 && text(row[1]) &&
    row[2] === builtInCategory(id) && typeof row[3] === "boolean"));
  const byCategory = new Map(categoryRows.map(category => [category.id, category]));
  requireValid(byCategory.get(otherCategory[0])?.row[3] === true);
  const itemRows = uniqueRows(itemValues, uuid, "duplicateItem");
  for (const item of itemRows) {
    const { row } = item;
    requireValid(row.length === 10 && text(row[1]) && Number.isFinite(row[2]) && row[2] > 0 &&
      typeof row[3] === "string" && Object.hasOwn(units, row[3]) && typeof row[4] === "string" &&
      validCategoryId(row[4]) &&
      typeof row[5] === "boolean" && typeof row[6] === "string" &&
      timestamp(row[7]) && timestamp(row[8]) && typeof row[9] === "boolean");
    const category = byCategory.get(identity(row[4]));
    requireValid(category);
    item.needsCategoryRepair = !category.row[3];
    item.displayCategory = (category.row[3] ? category : byCategory.get(otherCategory[0])).row[1];
  }
  return { items: itemRows, categories: categoryRows };
}

function initialRows(snapshot) {
  const { list, items, categories } = snapshot ?? {};
  requireValid(list?.owned_by_me === true && list.list_type === "shopping" &&
    !list.trashed_at && text(list.account_id) && uuid(list.list_id) &&
    text(list.name) && list.name.length <= 100 && timestamp(list.created_at) &&
    Array.isArray(items) && Array.isArray(categories), "input");
  function values(tab, rows) {
    return rows.map(row => {
      requireValid(row?.account_id === list.account_id && row.list_id === list.list_id, "input");
      return schemas[tab].map(field => row[field]);
    });
  }
  const itemValues = values("Items", items);
  const categoryValues = values("Categories", categories);
  const validated = inventory(itemValues, categoryValues);
  requireValid(validated.items.length === itemValues.length &&
    validated.categories.length === categoryValues.length, "input");
  return { items: itemValues, categories: categoryValues };
}

function hasAddedCategory(snapshot, row) {
  const category = snapshot.categories.find(entry => entry.id === identity(row[0]));
  return category && row.slice(0, 3).every((value, column) => category.row[column] === value);
}

function hasRemovedCategory(snapshot, categoryId, itemIds) {
  const category = snapshot.categories.find(entry => entry.id === categoryId);
  // Rows that have since moved elsewhere or been deleted need no further write.
  return category?.row[3] === false && !snapshot.items.some(({ id, row }) =>
    itemIds.has(id) && !row[9] && identity(row[4]) === categoryId);
}

function planItemUpdate(item, operation) {
  const { target, changes, base_values: base } = operation;
  const conflict = (field, base, local, remote) => ({ item_id: target, field, base, local, remote });
  if (!item) return { conflicts: [conflict("missing", base, changes, null)] };
  if (item.row[9] && !Object.hasOwn(changes, "deleted")) {
    return { conflicts: [conflict("deleted", false, changes, true)] };
  }

  const expected = [];
  const conflicts = [];
  for (const group of itemGroups) {
    if (!group.some(field => Object.hasOwn(changes, field))) continue;
    requireValid(group.every(field => Object.hasOwn(changes, field) && Object.hasOwn(base, field)), "input");
    const columns = group.map(field => itemFields.indexOf(field));
    const before = group.map(field => base[field]);
    const local = group.map(field => changes[field]);
    const remote = columns.map(column => item.row[column]);
    const same = (left, right) => left.every((value, index) => value === right[index]);

    if (same(local, remote) || same(local, before)) continue;
    if (same(before, remote)) {
      expected.push(...columns.map((column, index) => [column, local[index]]));
      continue;
    }
    const field = group.length === 1 ? group[0] : "quantity_unit";
    const value = values => values.length === 1 ? values[0] :
      Object.fromEntries(group.map((key, index) => [key, values[index]]));
    conflicts.push(conflict(field, value(before), value(local), value(remote)));
  }

  if (expected.length === 0) return { conflicts };
  expected.push([8, changes.updated_at]);
  const row = [...item.row];
  for (const [column, value] of expected) row[column] = value;
  return { row, expected, conflicts };
}

export async function assertAccount(request, account) {
  const identity = await request("https://openidconnect.googleapis.com/v1/userinfo");
  requireValid(identity.sub === account.id && identity.email === account.email, "wrongAccount");
}

export function shoppingSheets(request, pending, account) {
  const driveFile = id => drive + "/" + encodeURIComponent(id);
  const spreadsheet = id => sheets + "/" + encodeURIComponent(id);

  async function listFiles(candidateOnly = true) {
    const files = new Map();
    const pages = new Set();
    let pageToken;
    do {
      const params = {
        q: "trashed = false and mimeType = '" + mime + "'" + (candidateOnly ?
          " and (appProperties has { key='app_type' and value='shopping_list' } or name contains '" + prefix + "')" : ""),
        fields: "nextPageToken,incompleteSearch,files(" + fields + ")",
        pageSize: "100",
      };
      if (pageToken) params.pageToken = pageToken;
      const page = await request(query(drive, params));
      requireValid(Array.isArray(page.files) && page.files.every(file => fileId(file?.id)) &&
        !page.incompleteSearch, "discovery");
      for (const file of page.files) files.set(file.id, file);
      pageToken = page.nextPageToken;
      requireValid(!pages.has(pageToken), "discovery");
      pages.add(pageToken);
    } while (pageToken);
    return [...files.values()];
  }

  function matchingFiles(files, listId) {
    return files.filter(file => uuid(file.appProperties?.list_id) &&
      identity(file.appProperties.list_id) === identity(listId));
  }

  async function getFile(id) {
    requireValid(fileId(id), "fileId");
    const file = await request(query(driveFile(id), { fields }));
    requireValid(file.id === id, "unrelated");
    return file;
  }

  async function structure(id) {
    const data = await request(query(spreadsheet(id), {
      fields: "spreadsheetId,sheets(properties(sheetId,title,sheetType))",
    }));
    requireValid(data.spreadsheetId === id && Array.isArray(data.sheets));
    const layouts = data.sheets.map(sheet => sheet?.properties);
    requireValid(layouts.every(layout => Number.isInteger(layout?.sheetId) && text(layout.title)));
    return layouts;
  }

  async function read(file) {
    const id = file.id;
    const layouts = await structure(id);
    requireValid(layouts.length === tabs.length &&
      tabs.every(tab => layouts.some(layout => layout.title === tab && layout.sheetType === "GRID")));
    const params = new URLSearchParams({ valueRenderOption: "UNFORMATTED_VALUE" });
    for (const tab of tabs) params.append("ranges", "'" + tab + "'");
    const { valueRanges } = await request(spreadsheet(id) + "/values:batchGet?" + params);
    requireValid(Array.isArray(valueRanges) && valueRanges.length === tabs.length);
    const metadata = rowsFor("Metadata", valueRanges[2]?.values);
    requireValid(metadata.length === 5 && metadata.every(row => row.length === 2));
    const meta = new Map(metadata);
    requireValid(meta.size === 5 &&
      meta.get("app_type") === properties.app_type && meta.get("schema_version") === properties.schema_version &&
      uuid(meta.get("list_id")) && (!file.appProperties?.list_id || meta.get("list_id") === file.appProperties.list_id) &&
      meta.get("list_type") === "shopping" &&
      timestamp(meta.get("created_at")));
    let rows;
    try {
      rows = inventory(rowsFor("Items", valueRanges[0]?.values),
        rowsFor("Categories", valueRanges[1]?.values));
    } catch (error) {
      error.listId = meta.get("list_id");
      throw error;
    }
    const validated = {
      ...file, appProperties: file.appProperties?.list_id ? file.appProperties : {
        list_id: meta.get("list_id"),
      },
    };
    return { file: validated, ...rows, metadata: meta };
  }

  function writeValues(id, data) {
    return request(spreadsheet(id) + "/values:batchUpdate", "POST", { valueInputOption: "RAW", data });
  }

  function checkInitialSnapshot(snapshot, operation) {
    function matches(actual, expected) {
      return actual.length === expected.length && expected.every((row, index) =>
        row.every((value, column) => value === actual[index].row[column]));
    }
    const initial = operation.initial ?? { items: [], categories: [otherCategory] };
    requireValid(matches(snapshot.items, initial.items) && matches(snapshot.categories, initial.categories) &&
      (!operation.createdAt || snapshot.metadata.get("created_at") === operation.createdAt), "initializing");
  }

  async function initialize(file, operation) {
    const id = file.id;
    const layouts = await structure(id);
    requireValid(layouts.length === 1 && layouts[0].sheetType === "GRID");
    const initial = operation.initial ?? { items: [], categories: [otherCategory] };
    const itemGrid = initial.items.length >= 1000 ? { rowCount: initial.items.length + 1 } : null;
    await request(spreadsheet(id) + ":batchUpdate", "POST", { requests: [
      { updateSheetProperties: {
        properties: { sheetId: layouts[0].sheetId, title: "Items", ...(itemGrid && { gridProperties: itemGrid }) },
        fields: itemGrid ? "title,gridProperties.rowCount" : "title",
      } },
      ...tabs.slice(1).map(title => {
        const properties = { title };
        if (title === "Categories" && initial.categories.length >= 1000) {
          properties.gridProperties = { rowCount: initial.categories.length + 1, columnCount: 4 };
        }
        return { addSheet: { properties } };
      }),
    ] });
    operation.createdAt ??= new Date().toISOString();
    const metadata = [
      ...Object.entries(properties), ["list_id", file.appProperties.list_id],
      ["list_type", "shopping"], ["created_at", operation.createdAt],
    ];
    await writeValues(id, [
      { range: "Items!A1:J" + (initial.items.length + 1), values: [schemas.Items, ...initial.items] },
      { range: "Categories!A1:D" + (initial.categories.length + 1), values: [schemas.Categories, ...initial.categories] },
      { range: "Metadata!A1:B6", values: [schemas.Metadata, ...metadata] },
    ]);
    checkInitialSnapshot(await read(file), operation);
    await markReady(file);
  }

  async function markReady(file) {
    const current = fileInfo(await getFile(file.id), "initializing", true);
    requireValid(current.appProperties.list_id === file.appProperties.list_id && current.capabilities.canEdit, "unrelated");
    requireValid(current.writersCanShare === false, "sharingRestriction");
    const appProperties = { ...file.appProperties, initialization_status: "ready" };
    const updated = await request(query(driveFile(file.id), { fields }), "PATCH", { appProperties });
    requireValid(fileInfo(updated, "ready", true).id === file.id &&
      updated.appProperties.list_id === appProperties.list_id);
    return updated;
  }

  async function inspectCandidates(files) {
    const candidates = [];
    const snapshots = new Map();
    const identities = new Map(files.map(file => [file.id, file]));
    for (const file of files) {
      if (typeof file.name !== "string" || !file.name.startsWith(prefix) ||
          (!file.ownedByMe && file.shared !== true)) continue;
      try {
        fileInfo(file);
        if (file.appProperties?.initialization_status === "initializing") {
          candidates.push({ file, issue: "initializing" });
          continue;
        }
        const snapshot = await read(file);
        if (!file.appProperties?.list_id) identities.set(file.id, snapshot.file);
        candidates.push({ file: snapshot.file, issue: "" });
        snapshots.set(file.id, snapshot);
      } catch (error) {
        const inaccessible = error.code === "api" && [403, 404].includes(error.status);
        if (!inaccessible && !["schema", "unrelated", "duplicateItem"].includes(error.code)) throw error;
        // A duplicate item must not hide a second spreadsheet's list identity.
        if (error.listId && !file.appProperties?.list_id) {
          identities.set(file.id, { ...file, appProperties: { list_id: error.listId } });
        }
        candidates.push({ file, issue: inaccessible ? "api" : error.code });
      }
    }
    const discovered = [...identities.values()];
    for (const candidate of candidates) {
      if (!candidate.issue && matchingFiles(discovered, candidate.file.appProperties.list_id).length > 1) {
        candidate.issue = "duplicateList";
      }
    }
    return { candidates, identities: discovered, snapshots };
  }

  async function findListMatches(listId, includeSharedMetadata) {
    const files = await listFiles();
    const matches = matchingFiles(files, listId);
    if (!includeSharedMetadata) return matches;
    const { identities } = await inspectCandidates(files.filter(file => !file.appProperties?.list_id));
    return [...matches, ...matchingFiles(identities, listId)];
  }

  async function discover() {
    return (await inspectCandidates(await listFiles())).candidates;
  }

  async function discoverShared({ includeOwned = false } = {}) {
    const { candidates, snapshots } = await inspectCandidates(await listFiles());
    return candidates
      .filter(({ file, issue }) => !issue && (includeOwned && file.ownedByMe || file.shared === true && !file.ownedByMe))
      .map(({ file }) => snapshots.get(file.id));
  }

  async function load(id, expectedListId, requireListed = true) {
    const snapshot = await read(fileInfo(await getFile(id), "ready"));
    requireValid(!expectedListId || snapshot.metadata.get("list_id") === expectedListId, "unrelated");
    const files = await listFiles();
    const listed = files.find(file => file.id === id);
    const listId = snapshot.metadata.get("list_id");
    // Drive indexing may lag after Picker. Writes still require discovery to corroborate identity.
    requireValid(!requireListed || listed, "discovery");
    requireValid(!listed?.appProperties?.list_id || listed.appProperties.list_id === listId, "unrelated");
    const others = files.filter(file => file.id !== id);
    requireValid(matchingFiles(others, listId).length === 0, "duplicateList");
    const { identities } = await inspectCandidates(others.filter(file => !file.appProperties?.list_id));
    requireValid(matchingFiles(identities, listId).length === 0, "duplicateList");
    return snapshot;
  }

  async function writable(id, expectedListId) {
    const snapshot = await load(id, expectedListId);
    await assertAccount(request, account);
    const current = fileInfo(await getFile(id), "ready");
    requireValid(current.capabilities.canEdit, "readOnly");
    requireValid(current.appProperties?.list_id === undefined ||
      current.appProperties.list_id === snapshot.metadata.get("list_id"), "unrelated");
    return snapshot;
  }

  async function diagnose(id) {
    async function report(read) {
      try {
        return await read() ? "נמצא" : "לא נמצא";
      } catch (error) {
        if (["expired", "stale"].includes(error.code)) throw error;
        return Number.isInteger(error.status) ? "HTTP " + error.status : "נכשלה";
      }
    }
    requireValid(fileId(id), "fileId");
    const listed = await report(async () => (await listFiles(false)).some(file => file.id === id));
    const fetched = await report(async () => Boolean(await getFile(id)));
    return "Drive files.list · " + listed + " | Drive files.get · " + fetched;
  }

  async function selected(id) {
    const diagnostics = await diagnose(id);
    let sheetsStatus;
    try {
      await structure(id);
      sheetsStatus = "Sheets · נקרא";
    } catch (error) {
      if (["expired", "stale"].includes(error.code)) throw error;
      sheetsStatus = "Sheets · " + (Number.isInteger(error.status) ? "HTTP " + error.status : "נכשל");
      return { diagnostics: diagnostics + " | " + sheetsStatus, error };
    }
    const report = diagnostics + " | " + sheetsStatus;
    try {
      const snapshot = await load(id, undefined, false);
      return { diagnostics: report, snapshot };
    } catch (error) {
      if (["expired", "stale"].includes(error.code)) throw error;
      return { diagnostics: report, error };
    }
  }

  async function verify(operation) {
    if (operation.type === "create") {
      const matches = await findListMatches(operation.listId, Boolean(operation.initial));
      requireValid(matches.length < 2, "duplicateList");
      requireValid(matches.length === 1, "uncertain");
      const id = matches[0].id;
      requireValid(!operation.id || operation.id === id, "uncertain");
      const file = fileInfo(await getFile(id), undefined, true);
      requireValid(file.id === id && file.appProperties.list_id === operation.listId, "uncertain");
      operation.id = id;
      const initializing = file.appProperties.initialization_status === "initializing";
      requireValid(file.writersCanShare === false, "sharingRestriction");
      const snapshot = await read(file).catch(error => {
        if (initializing && ["schema", "duplicateItem"].includes(error.code)) {
          throw new SheetsError("initializing");
        }
        throw error;
      });
      checkInitialSnapshot(snapshot, operation);
      if (initializing) {
        requireValid(file.capabilities?.canEdit === true, "readOnly");
        await assertAccount(request, account);
        snapshot.file = await markReady(file);
      }
      return { snapshot };
    }
    const snapshot = await load(operation.id, operation.listId);
    if (operation.type === "rename") {
      requireValid(snapshot.file.ownedByMe && snapshot.file.name === operation.name, "uncertain");
      return { snapshot };
    }
    if (operation.type === "addCategory") {
      requireValid(hasAddedCategory(snapshot, operation.row), "uncertain");
      return { snapshot };
    }
    if (operation.type === "removeCategory") {
      requireValid(hasRemovedCategory(snapshot, operation.categoryId, operation.itemIds), "uncertain");
      return { snapshot };
    }
    const items = new Map(snapshot.items.map(item => [item.id, item.row]));
    const targets = operation.targets ?? [{ itemId: operation.itemId, expected: operation.expected }];
    requireValid(targets.every(({ itemId, expected }) => {
      const row = items.get(identity(itemId));
      return row && expected.every(([column, value]) => row[column] === value);
    }), "uncertain");
    return { snapshot };
  }

  async function verifyAndClear(operation) {
    const result = await verify(operation);
    delete pending.operation;
    return result;
  }

  async function reconcile() {
    const operation = pending.operation;
    requireValid(operation && !operation.active && !pending.sharing, "pending");
    operation.active = true;
    try {
      return await verifyAndClear(operation);
    } finally {
      operation.active = false;
    }
  }

  async function mutate(operation, write) {
    requireValid(!pending.operation && !pending.sharing, "pending");
    pending.operation = operation;
    operation.active = true;
    try {
      try {
        await write();
      } catch (error) {
        // A later failure cannot undo a confirmed Drive create.
        if (!operation.createAccepted && ["notSent", "rejected"].includes(error.writeOutcome)) {
          delete pending.operation;
          throw error;
        }
        if (["expired", "stale", "sharingRestriction"].includes(error.code)) throw error;
        throw new SheetsError("uncertain", error.status);
      }
      return await verifyAndClear(operation);
    } finally {
      operation.active = false;
    }
  }

  async function createCloudList(operation, name) {
    const { listId } = operation;
    const appProperties = { ...properties, list_id: listId, initialization_status: "initializing" };
    await assertAccount(request, account);
    return mutate(operation, async () => {
      if (operation.initial) {
        const existing = await findListMatches(listId, true).catch(error => {
          // Discovery precedes the Drive write, so this attempt is safe to retry.
          error.writeOutcome = "notSent";
          throw error;
        });
        if (existing.length > 1 || existing.some(file => !file.ownedByMe)) {
          throw new SheetsError("duplicateList", undefined, "notSent");
        }
        if (existing.length) {
          operation.createAccepted = true;
          return;
        }
      }
      const file = await request(query(drive, { fields }), "POST", {
        name: prefix + name, mimeType: mime, appProperties, writersCanShare: false,
      });
      operation.createAccepted = true;
      fileInfo(file, "initializing", true);
      requireValid(file.appProperties.list_id === listId && file.capabilities?.canEdit === true);
      operation.id = file.id;
      const matches = await findListMatches(listId, Boolean(operation.initial));
      requireValid(matches.every(match => match.id === file.id), "duplicateList");
      await initialize(file, operation);
    });
  }

  function create() {
    const listId = crypto.randomUUID();
    return createCloudList({ type: "create", listId }, listId);
  }

  async function createFromSnapshot(snapshot, { verifyOnly = false } = {}) {
    let operation;
    try {
      const initial = initialRows(snapshot);
      const { list_id: listId, created_at: createdAt, name } = snapshot.list;
      operation = { type: "create", listId, createdAt, initial };
      if (!verifyOnly) return await createCloudList(operation, name);
      await assertAccount(request, account);
      if (!pending.operation) return await verify(operation);
      requireValid(pending.operation.type === "create" && pending.operation.listId === listId, "pending");
      return await reconcile();
    } catch (error) {
      if (!verifyOnly && !error.writeOutcome) {
        error.writeOutcome = operation && pending.operation === operation ? "uncertain" : "notSent";
      }
      throw error;
    }
  }

  async function applyItemOperation(id, listId, operation, { verifyOnly = false } = {}) {
    let writeStarted = false;
    function writing(writeOperation, write) {
      requireValid(!pending.operation && !pending.sharing, "pending");
      writeStarted = true;
      return mutate(writeOperation, write);
    }
    try {
      return await applyOperation(id, listId, operation, verifyOnly, writing);
    } catch (error) {
      if (!verifyOnly && !error.writeOutcome) error.writeOutcome = writeStarted ? "uncertain" : "notSent";
      throw error;
    }
  }

  async function applyCategoryOperation(operation, snapshot, writeOperation, verifyOnly, writing) {
    const { id } = writeOperation;
    const { type, target, changes } = operation;
    if (pending.operation) return { ...await reconcile(), conflicts: [] };
    const category = snapshot.categories.find(entry => entry.id === identity(target));

    if (type === "ADD_CATEGORY") {
      const row = [target, changes.name, changes.is_builtin, changes.active];
      if (category) {
        requireValid(hasAddedCategory(snapshot, row), "schema");
        return { snapshot, conflicts: [] };
      }
      requireValid(!verifyOnly, "uncertain");
      requireValid(snapshot.categories.every((entry, index) => entry.number === index + 2));
      const result = await writing({ ...writeOperation, type: "addCategory", row },
        () => request(query(spreadsheet(id) + "/values/Categories!A:D:append", {
          valueInputOption: "RAW", insertDataOption: "OVERWRITE",
        }), "POST", { values: [row] }));
      return { ...result, conflicts: [] };
    }

    const sourceId = identity(target);
    if (verifyOnly) {
      const itemIds = new Set(changes.item_ids.map(identity));
      requireValid(hasRemovedCategory(snapshot, sourceId, itemIds), "uncertain");
      return { snapshot, conflicts: [] };
    }
    requireValid(category, "schema");
    if (!category.row[3]) return { snapshot, conflicts: [] };
    const destination = snapshot.categories.find(entry =>
      entry.id === identity(changes.destination_id) && entry.row[3]);
    const destinationId = destination?.row[0] ?? otherCategory[0];
    const moving = snapshot.items.filter(({ row }) => !row[9] && identity(row[4]) === sourceId);
    const ranges = [{ range: "Categories!D" + category.number, values: [[false]] }];
    for (const { number } of moving) {
      ranges.push(
        { range: "Items!E" + number, values: [[destinationId]] },
        { range: "Items!I" + number, values: [[changes.updated_at]] },
      );
    }
    const itemIds = new Set(moving.map(item => item.id));
    const result = await writing({ ...writeOperation, type: "removeCategory", categoryId: sourceId, itemIds },
      () => writeValues(id, ranges));
    return { ...result, conflicts: [] };
  }

  async function applyOperation(id, listId, operation, verifyOnly, writing) {
    requireValid(uuid(listId) && operation?.list_id === listId &&
      operation.account_id === account.id, "wrongAccount");
    const { type, target, changes, base_values: base } = operation;
    const rename = type === "RENAME_LIST";
    const reset = type === "RESET_COMPLETED";
    const add = type === "ADD_ITEM";
    const update = type === "UPDATE_ITEM" || type === "RESTORE_ITEM";
    const remove = type === "DELETE_ITEM";
    const addCategory = type === "ADD_CATEGORY";
    const removeCategory = type === "REMOVE_CATEGORY";
    requireValid(text(operation.operation_id) && (removeCategory ? validCategoryId(target) : uuid(target)) &&
      (rename || addCategory || ((add || update || remove || reset || removeCategory) && timestamp(changes?.updated_at))), "input");
    if (addCategory) {
      requireValid(text(changes?.name) && changes.name.length <= 100 &&
        changes.is_builtin === false && changes.active === true, "input");
    } else if (removeCategory) {
      requireValid(target !== otherCategory[0] && base?.active === true && changes.active === false &&
        validCategoryId(changes.destination_id) && identity(changes.destination_id) !== identity(target) &&
        Array.isArray(changes.item_ids) && changes.item_ids.every(uuid), "input");
    } else if (rename) {
      requireValid(listId === target && text(base?.name) && text(changes?.name) &&
        changes.name.length <= 100, "input");
    } else if (reset) {
      requireValid(target === listId && Array.isArray(changes.item_ids) &&
        changes.item_ids.length > 0 && changes.item_ids.every(uuid) &&
        base?.completed === true && changes.completed === false, "input");
    } else if (!add) {
      const editable = itemGroups.flat();
      requireValid(base && Object.keys(changes).every(field => field === "updated_at" ||
        (editable.includes(field) && (field !== "deleted" || remove ||
          (changes.deleted === false && base.deleted === true)))) &&
        (!remove || changes.deleted === true), "input");
    }

    const pendingItem = pending.operation;
    requireValid(!pending.sharing && (!pendingItem || (verifyOnly && !pendingItem.active &&
      pendingItem.sourceId === operation.operation_id && pendingItem.id === id &&
      pendingItem.listId === listId)), "pending");
    const snapshot = verifyOnly ? await load(id, listId, false) : await writable(id, listId);
    if (verifyOnly) await assertAccount(request, account);
    const writeOperation = { type: "items", id, listId, sourceId: operation.operation_id };
    if (addCategory || removeCategory) {
      return applyCategoryOperation(operation, snapshot, writeOperation, verifyOnly, writing);
    }
    if (rename) {
      requireValid(snapshot.file.ownedByMe, "readOnly");
      const remote = snapshot.file.name.slice(prefix.length);
      if (pendingItem) {
        const result = await reconcile();
        return { ...result, conflicts: [] };
      }
      if (remote === changes.name || (!verifyOnly && changes.name === base.name)) {
        return { snapshot, conflicts: [] };
      }
      requireValid(!verifyOnly, "uncertain");
      if (remote !== base.name) {
        return { snapshot, conflicts: [{ item_id: listId, field: "name", base: base.name, local: changes.name, remote }] };
      }
      const name = prefix + changes.name;
      const result = await writing({ ...writeOperation, type: "rename", name },
        () => request(query(driveFile(id), { fields }), "PATCH", { name }));
      return { ...result, conflicts: [] };
    }

    const items = new Map(snapshot.items.map(item => [item.id, item]));
    const categoryRows = snapshot.categories.map(category => category.row);
    const checkRows = rows => inventory(rows, categoryRows);
    const selectedCategory = validCategoryId(changes.category_id)
      ? snapshot.categories.find(entry => entry.id === identity(changes.category_id)) : undefined;
    const itemChanges = selectedCategory?.row[3] === false
      ? { ...changes, category_id: otherCategory[0] } : changes;

    if (add) {
      const row = itemFields.map(field => field === "item_id" ? target : itemChanges[field]);
      checkRows([row]);
      const existing = items.get(identity(target));
      if (existing) {
        requireValid(row.every((value, column) => existing.row[column] === value), "duplicateItem");
        if (pendingItem) delete pending.operation;
        return { snapshot, conflicts: [] };
      }
      requireValid(!verifyOnly, "uncertain");
      requireValid(snapshot.items.every((item, index) => item.number === index + 2));
      const expected = row.map((value, column) => [column, value]);
      const result = await writing({ ...writeOperation, targets: [{ itemId: target, expected }] },
        () => request(query(spreadsheet(id) + "/values/Items!A:J:append", {
          valueInputOption: "RAW", insertDataOption: "OVERWRITE",
        }), "POST", { values: [row] }));
      return { ...result, conflicts: [] };
    }

    const targets = [];
    const ranges = [];
    const conflicts = [];
    const itemIds = reset ? new Set(changes.item_ids.map(identity)) : [target];
    for (const itemId of itemIds) {
      const item = items.get(identity(itemId));
      // A list-wide reset only touches selected items still available to edit.
      if (reset && (!item || item.row[9])) continue;
      const itemOperation = { ...operation, target: itemId, changes: itemChanges };
      const plan = planItemUpdate(item, itemOperation);
      conflicts.push(...plan.conflicts);
      if (!plan.expected) continue;
      checkRows([plan.row]);
      targets.push({ itemId, expected: plan.expected });
      for (const [column, value] of plan.expected) {
        const range = "Items!" + "ABCDEFGHIJ"[column] + item.number;
        ranges.push({ range, values: [[value]] });
      }
    }
    if (verifyOnly && pendingItem) {
      const result = await reconcile();
      return { ...result, conflicts };
    }
    if (!targets.length) return { snapshot, conflicts };
    requireValid(!verifyOnly, "uncertain");
    const result = await writing({ ...writeOperation, targets }, () => writeValues(id, ranges));
    return { ...result, conflicts };
  }

  async function append(id, expectedListId) {
    const { items, metadata } = await writable(id, expectedListId);
    requireValid(items.every((item, index) => item.number === index + 2));
    const itemId = crypto.randomUUID();
    requireValid(!items.some(item => item.id === itemId), "duplicateItem");
    const now = new Date().toISOString();
    const row = [itemId, "פריט דמה", 1, syntheticUnit, otherCategory[0], false, "=1+1", now, now, false];
    return mutate({ type: "append", id, listId: metadata.get("list_id"), itemId, expected: row.map((value, column) => [column, value]) },
      () => request(query(spreadsheet(id) + "/values/Items!A:J:append", {
        valueInputOption: "RAW", insertDataOption: "OVERWRITE",
      }), "POST", { values: [row] }));
  }

  async function update(id, itemId, field, value, expectedListId) {
    const columns = { quantity: 2, completed: 5, deleted: 9 };
    requireValid(Object.hasOwn(columns, field) && uuid(itemId) &&
      (field === "quantity" ? Number.isFinite(value) && value > 0 : value === true), "input");
    const { items, metadata } = await writable(id, expectedListId);
    const item = items.find(item => item.id === identity(itemId));
    requireValid(item && !item.row[9], "itemMissing");
    const { number } = item;
    const column = columns[field];
    const now = new Date().toISOString();
    return mutate({ type: "update", id, listId: metadata.get("list_id"), itemId, expected: [[column, value], [8, now]] },
      () => writeValues(id, [
        { range: "Items!" + "ABCDEFGHIJ"[column] + number, values: [[value]] },
        { range: "Items!I" + number, values: [[now]] },
      ]));
  }

  return {
    discover, discoverShared, load, create, createFromSnapshot, applyItemOperation, append, update,
    reconcile, diagnose, selected, getFile,
  };
}
