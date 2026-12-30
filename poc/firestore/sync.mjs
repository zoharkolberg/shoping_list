// Inject the modular Firestore SDK so this adapter can run in a static PWA.
export function familyStore(db, sdk, uid) {
  const { doc, collection, runTransaction, serverTimestamp, onSnapshot } = sdk;
  const root = 'families/home/lists';
  const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
  function check(id) {
    if (typeof id !== 'string' || !uuid.test(id)) throw new Error('invalid-id');
    return id;
  }
  function listen(listId, receive, fail) {
    const paths = listId == null ? [root] : ['items', 'categories'].map(k => root + '/' + check(listId) + '/' + k);
    const stops = paths.map(path => onSnapshot(collection(db, path), { includeMetadataChanges: true }, snapshot => {
      if (!snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites)
        receive(path.split('/').pop(), snapshot.docs.map(row => ({ id: row.id, data: row.data() })));
    }, fail));
    return () => stops.forEach(stop => stop());
  }
  async function send(op) {
    if (!uid || op.account_id !== uid) throw new Error('wrong-account');
    const list = doc(db, root, check(op.list_id));
    const receipt = doc(list, 'receipts', check(op.operation_id));
    const target = check(op.target);
    const c = op.changes;
    const base = op.base_values;
    const item = id => doc(list, 'items', check(id));
    const category = id => doc(list, 'categories', check(id));
    return runTransaction(db, async tx => {
      if ((await tx.get(receipt)).exists()) return { status: 'confirmed' };
      const conflict = fields => ({ status: 'conflict', fields });
      const parent = (await tx.get(list)).data();
      if (op.type !== 'CREATE_LIST' && !parent) return conflict(['missing-list']);
      if (parent?.trashed_at && op.type !== 'RESTORE_LIST') return conflict(['trashed_at']);
      switch (op.type) {
        case 'CREATE_LIST':
          if (parent) return conflict(['list_id']);
          tx.set(list, { name: c.name, list_type: c.list_type, created_at: c.created_at, trashed_at: null });
          break;
        case 'RENAME_LIST':
        case 'DELETE_LIST':
        case 'RESTORE_LIST': {
          const field = op.type === 'RENAME_LIST' ? 'name' : 'trashed_at';
          if (parent[field] !== base[field] && parent[field] !== c[field]) return conflict([field]);
          tx.update(list, { [field]: c[field] });
          break;
        }
        case 'ADD_ITEM':
        case 'ADD_CATEGORY': {
          const ref = op.type === 'ADD_ITEM' ? item(target) : category(target);
          if ((await tx.get(ref)).exists()) return conflict(['id']);
          tx.set(ref, c);
          break;
        }
        case 'DELETE_ITEM':
        case 'UPDATE_ITEM': {
          const ref = item(target);
          const remote = (await tx.get(ref)).data();
          if (!remote || (remote.deleted && c.deleted !== false)) return conflict(['deleted']);
          const keys = Object.keys(c).filter(k => k !== 'updated_at');
          if (keys.includes('quantity') !== keys.includes('unit_id')) throw new Error('incomplete-quantity');
          const conflicts = keys.filter(k => remote[k] !== base[k] && remote[k] !== c[k]);
          if (conflicts.length) return { ...conflict(conflicts), remote };
          tx.update(ref, c);
          break;
        }
        case 'RESET_COMPLETED':
        case 'REMOVE_CATEGORY': {
          const move = op.type === 'REMOVE_CATEGORY';
          if (move && !(await tx.get(category(target))).data()?.active) return conflict(['active']);
          const rows = await Promise.all(c.item_ids.map(id => tx.get(item(id))));
          for (const row of rows) {
            const data = row.data();
            if (!data || data.deleted) continue;
            if (move && data.category_id === target)
              tx.update(row.ref, { category_id: c.destination_id, updated_at: c.updated_at });
            if (!move && data.completed) tx.update(row.ref, { completed: false, updated_at: c.updated_at });
          }
          if (move) tx.update(category(target), { active: false });
          break;
        }
        default: throw new Error('unsupported-operation');
      }
      tx.set(receipt, { at: serverTimestamp() });
      return { status: 'confirmed' };
    });
  }
  return { send, listen };
}
