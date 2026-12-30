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
  // This prototype intentionally grants no access whatsoever to list data.
  await assertFails(getDoc(doc(other, path('lists', 'sample'))));
  await assertFails(setDoc(doc(other, path('lists', 'sample')), { name: 'sample' }));
  await assertFails(setDoc(doc(owner, path('lists', 'sample')), { name: 'sample' }));
});
