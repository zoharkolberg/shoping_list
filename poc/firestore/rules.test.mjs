import { test, before, after } from 'node:test';
import { readFile } from 'node:fs/promises';
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing';
import { doc, collection, getDoc, getDocs, setDoc, updateDoc, deleteDoc, serverTimestamp, Timestamp } from 'firebase/firestore';

const projectId = 'demo-shopping-family';
const valid = 'ab'.repeat(32), expired = 'cd'.repeat(32), unknown = 'ef'.repeat(32);
let env;
const path = (...parts) => ['families', 'home', ...parts].join('/');
const db = uid => env.authenticatedContext(uid, { firebase: { sign_in_provider: 'anonymous' } }).firestore();
const join = (client, uid, token) => setDoc(doc(client, path('members', uid)), { active: true, joinedAt: serverTimestamp(), inviteToken: token });
before(async () => {
  if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('Local emulator required; never run against production');
  env = await initializeTestEnvironment({ projectId, firestore: { rules: await readFile(new URL('./firestore.rules', import.meta.url), 'utf8') } });
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async context => {
    const admin = context.firestore();
    await setDoc(doc(admin, path()), { adminUid: 'owner' });
    await setDoc(doc(admin, path('invites', valid)), { expiresAt: Timestamp.fromMillis(Date.now() + 3600000) });
    await setDoc(doc(admin, path('invites', expired)), { expiresAt: Timestamp.fromMillis(Date.now() - 3600000) });
  });
});
after(async () => { await env?.cleanup(); });
test('membership and invitation authorization', async () => {
  const outsider = db('outsider'), owner = db('owner'), guest = db('guest'), other = db('other');
  const unauth = env.unauthenticatedContext().firestore();
  await assertFails(join(unauth, 'guest', valid));
  await assertFails(join(outsider, 'guest', valid));
  await assertFails(join(outsider, 'outsider', unknown));
  await assertFails(join(outsider, 'outsider', expired));
  await assertFails(getDoc(doc(outsider, path('invites', valid))));
  await assertFails(getDocs(collection(outsider, path('invites'))));
  await assertFails(setDoc(doc(outsider, path('invites', unknown)), { expiresAt: Timestamp.fromMillis(Date.now() + 3600000) }));
  await assertFails(setDoc(doc(outsider, path()), { adminUid: 'outsider' }));
  await assertFails(setDoc(doc(outsider, path('members', 'outsider')), { active: true, joinedAt: serverTimestamp(), inviteToken: valid, admin: true }));
  await assertSucceeds(join(guest, 'guest', valid));
  await assertSucceeds(getDoc(doc(guest, path('members', 'guest'))));
  await assertFails(getDoc(doc(other, path('members', 'guest'))));
  await assertFails(getDocs(collection(guest, path('members'))));
  await assertFails(updateDoc(doc(guest, path('members', 'guest')), { active: false }));
  await assertSucceeds(updateDoc(doc(owner, path('members', 'guest')), { active: false }));
  await assertFails(join(guest, 'guest', valid));
  await assertFails(deleteDoc(doc(guest, path('members', 'guest'))));
  await assertSucceeds(deleteDoc(doc(owner, path('invites', valid))));
  await assertFails(join(other, 'other', valid));
  await assertFails(setDoc(doc(owner, path('invites', unknown)), { expiresAt: Timestamp.fromMillis(Date.now() + 8 * 86400000) }));
  await assertSucceeds(setDoc(doc(owner, path('invites', unknown)), { expiresAt: Timestamp.fromMillis(Date.now() + 3600000) }));
  await assertSucceeds(join(other, 'other', unknown));
  await assertFails(getDocs(collection(guest,path('lists'))));
  await assertFails(getDocs(collection(outsider,path('lists'))));
  await assertSucceeds(getDocs(collection(other,path('lists'))));
});

import * as sdk from 'firebase/firestore';
import { familyStore } from './sync.mjs';
import assert from 'node:assert/strict';
test('two clients, outbox retries, conflicts and revocation', async () => {
  const a = db('owner'), b = db('other');
  const first = familyStore(a,sdk,'owner'), second = familyStore(b,sdk,'other');
  const list = crypto.randomUUID(), id = crypto.randomUUID(), now = new Date().toISOString();
  const operation = (type,target,changes,base_values={},account_id='owner') =>
    ({type,target,changes,base_values,account_id,list_id:list,operation_id:crypto.randomUUID()});
  const create = operation('CREATE_LIST',list,{name:'סופר',list_type:'shopping',created_at:now});
  await assert.rejects(second.send(create), /wrong-account/);
  await first.send(create);
  const ref = doc(a,path('lists',list,'items',id));
  const data = {name:'חלב',quantity:1,unit_id:'piece',category_id:'dairy',notes:'',deleted:false,completed:false,created_at:now,updated_at:now};
  const add = operation('ADD_ITEM',id,data);
  await first.send(add);
  await assertFails(updateDoc(ref,{quantity:-1}));
  await assertFails(updateDoc(ref,{extra:true}));
  await assertFails(deleteDoc(ref));
  const change = operation('UPDATE_ITEM',id,{quantity:2,unit_id:'piece'},data);
  const mark = operation('UPDATE_ITEM',id,{completed:true},data,'other');
  await Promise.all([first.send(change),second.send(mark)]);
  await first.send(add);
  assert.deepEqual((await getDoc(ref)).data(),{...data,quantity:2,completed:true});
  const clash = await second.send(operation('UPDATE_ITEM',id,{quantity:3,unit_id:'piece'},data,'other'));
  assert.deepEqual(clash.fields,['quantity']);
  await new Promise((resolve,reject) => {
    const timer = setTimeout(()=>reject(Error('listener timeout')),8000);
    const stop = second.listen(list,(kind,rows)=>{
      if (kind==='items' && rows[0]?.data.quantity===2) { clearTimeout(timer); stop(); resolve(); }
    },reject);
  });
  await first.send(operation('RESET_COMPLETED',list,{item_ids:[id],updated_at:now}));
  assert.equal((await getDoc(ref)).data().completed,false);
  await first.send(operation('DELETE_ITEM',id,{deleted:true,updated_at:now},{deleted:false}));
  assert.equal((await second.send(operation('UPDATE_ITEM',id,{notes:'test'},data,'other'))).status,'conflict');
  await updateDoc(doc(a,path('members','other')),{active:false});
  await assertFails(getDoc(doc(b,ref.path)));
  await assertFails(updateDoc(doc(b,ref.path),{notes:'blocked'}));
});

import 'fake-indexeddb/auto';
import { openDatabase, createList, addItem } from '../app/db.js';
test('reopen the local database and replay actual pending records twice', async () => {
  const local = await openDatabase();
  const list = await createList(local,'משפחה','owner');
  await addItem(local,list,{name:'מים',quantity:1,unit_id:'bottle',category_id:'drinks',notes:''},undefined,'owner');
  local.close();
  const reopened = await openDatabase();
  const rows = await new Promise((resolve,reject)=>{
    const request = reopened.transaction('operations').objectStore('operations').getAll();
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  reopened.close();
  const pending = rows.filter(r=>r.list_id===list && r.status==='pending').sort((a,b)=>a.sequence-b.sequence);
  assert.deepEqual(pending.map(r=>r.type),['CREATE_LIST','ADD_ITEM']);
  const client = db('owner');
  const store = familyStore(client,sdk,'owner');
  for (const row of [...pending,...pending]) assert.equal((await store.send(row)).status,'confirmed');
  const saved = await getDocs(collection(client,path('lists',list,'items')));
  assert.equal(saved.size,1);
  assert.equal(saved.docs[0].data().name,'מים');
});
