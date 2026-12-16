const filePrefix = '[Shopping List POC] ';

export function cloudListSnapshot(snapshot, accountId) {
  const { file, metadata } = snapshot;
  const list_id = metadata.get('list_id');
  const key = { account_id: accountId, list_id };
  return {
    list: {
      ...key,
      spreadsheet_id: file.id,
      name: file.name.slice(filePrefix.length),
      list_type: metadata.get('list_type'),
      created_at: metadata.get('created_at'),
      owned_by_me: file.ownedByMe,
      owner_name: typeof file.owners?.[0]?.displayName === 'string' ? file.owners[0].displayName.trim() : '',
      can_edit: file.capabilities.canEdit,
      can_share: file.capabilities.canShare === true,
      cache_ready: true,
    },
    items: snapshot.items.map(({ row, needsCategoryRepair }) => {
      const [item_id, name, quantity, unit_id, category_id, completed, notes,
        created_at, updated_at, deleted] = row;
      return {
        ...key, item_id, name, quantity, unit_id, category_id, completed, notes,
        created_at, updated_at, deleted, needs_category_repair: needsCategoryRepair,
      };
    }),
    categories: snapshot.categories.map(({ row }) => {
      const [category_id, name, is_builtin, active] = row;
      return { ...key, category_id, name, is_builtin, active };
    }),
  };
}


// A green indicator requires a bound spreadsheet and no unresolved local operations.
export const CLOUD_POLL_MS = 30000;

export function cloudSaveState(snapshot, sync = {}, { online = true, connected = true } = {}) {
  if (!online) return 'offline';
  if (!connected || sync.error?.code === 'expired') return 'login';
  if (sync.busy && (!sync.silent || !snapshot?.list?.spreadsheet_id || snapshot.pendingCloudChanges)) return 'syncing';
  if (sync.error?.code === 'network' && !sync.error.status) return 'offline';
  if (!snapshot?.list?.spreadsheet_id || snapshot.pendingCloudChanges) return 'pending';
  if (sync.error) return 'unverified';
  return 'saved';
}
