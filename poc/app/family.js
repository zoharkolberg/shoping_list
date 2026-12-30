import { familyStore } from '../firestore/sync.mjs';
import { invitationToken, invitationUrl, generateInviteToken } from '../firestore/invitation.mjs';
import { openDatabase } from './db.js';
import { categories } from './catalog.js';

const byId = id => document.getElementById(id);
const notice = message => {
  byId('cloud-notice').hidden = false;
  byId('cloud-notice').textContent = message;
};
const projectId = 'shopping-list-poc-516008';
const token = invitationToken(location.href);
const key = new URLSearchParams(location.hash.slice(1)).get('key') || localStorage.familyKey;
const validKey = /^AIza[\w-]{35}$/;
const read = req => new Promise((ok,fail)=>{
  req.onsuccess = () => ok(req.result);
  req.onerror = () => fail(req.error);
});
function complete(tx) {
  return new Promise((ok,fail)=>{
    tx.oncomplete = ok;
    tx.onabort = () => fail(tx.error);
  });
}
const waiting = row => !['synced','cancelled'].includes(row.status);

export async function startFamily(render) {
  byId('cloud-settings').hidden = byId('share-app').hidden = true;
  byId('notice').textContent = '';
  if (!validKey.test(key)) {
    notice('פתחו הזמנה משפחתית במכשיר הזה. להגדרה ראשונית של מנהל יש להזין את מפתח Web של הפרויקט.');
    const button = document.createElement('button');
    button.textContent = 'הגדרת מנהל';
    button.onclick = () => {
      const value = prompt('Firebase Web API key')?.trim();
      if (validKey.test(value)) { localStorage.familyKey = value; location.reload(); }
    };
    const join = document.createElement('button');
    join.textContent = 'הדבקת הזמנה משפחתית';
    join.onclick = () => {
      try {
        const link = new URL(prompt('הדביקו את הקישור שקיבלתם'));
        if (link.origin !== location.origin || link.pathname !== location.pathname || !invitationToken(link)) throw Error();
        location.hash = link.hash;
        location.reload();
      } catch { notice('הקישור אינו תקין'); }
    };
    byId('cloud-notice').after(join,button);
    return;
  }
  let uid = localStorage.familyUid;
  let db, remote, busy = false, dirty = false, verified = false, stopped = false;
  const watches = new Map();
  const controller = {
    account: () => ({sub:uid}), setActiveList(){},
    scheduleSync: () => void flush(), syncList: flush, syncAccount: flush,
    state: () => !navigator.onLine ? 'offline' : busy ? 'syncing' : verified ? 'saved' : 'pending'
  };
  async function show() {
    db = await openDatabase('family-v1-' + uid);
    await render(db,controller);
  }
  if (uid) await show();
  async function operations() {
    return (await read(db.transaction('operations').objectStore('operations').getAll()))
      .filter(o => o.account_id === uid && waiting(o)).sort((a,b)=>a.sequence-b.sequence);
  }
  async function collect(kind,rows,listId) {
    if (stopped) return;
    const tx = db.transaction(['lists','items','categories','operations'],'readwrite');
    const finished = complete(tx);
    const ops = (await read(tx.objectStore('operations').getAll())).filter(waiting);
    for (const {id,data} of rows) {
      const lid = listId || id;
      if (ops.some(o=>o.list_id===lid)) continue;
      const base = {account_id:uid,list_id:lid};
      if (kind === 'lists') {
        const lists = tx.objectStore('lists');
        const old = await read(lists.get([uid,lid]));
        lists.put({...old,...base,...data,owned_by_me:true,can_edit:true,cache_ready:true,sequence:old?.sequence||0});
        if (!old) for (const [category_id,name] of Object.entries(categories))
          tx.objectStore('categories').put({...base,category_id,name,is_builtin:true,active:true});
      } else tx.objectStore(kind).put({...base,...data,[kind==='items'?'item_id':'category_id']:id});
    }
    await finished;
    if (!listId) for (const row of rows) watch(row.id);
    if (!stopped) await render(db,controller);
  }
  function fail(error) {
    verified = false;
    if (error.code === 'permission-denied') {
      stopped = true;
      for (const stop of watches.values()) stop();
      delete localStorage.familyUid;
      document.querySelectorAll('dialog[open]').forEach(d=>d.close());
      byId('shopping').hidden = byId('list-overview').hidden = true;
      notice('אין גישה למרחב. השינויים נשמרו במכשיר. מזהה המכשיר ' + uid);
    } else notice('הסנכרון ממתין לחיבור. השינויים נשמרים במכשיר.');
  }
  function watch(id) {
    if (watches.has(id) || stopped) return;
    watches.set(id,remote.listen(id,(kind,rows)=>void collect(kind,rows,id).catch(fail),fail));
  }
  async function flush() {
    if (busy) { dirty=true; return; }
    if (!remote || stopped || !navigator.onLine) return;
    busy=true; verified=false;
    try {
      const blocked = new Set();
      for (const op of await operations()) {
        if (stopped || blocked.has(op.list_id)) continue;
        const result = await remote.send(op);
        if (result.status !== 'confirmed') {
          blocked.add(op.list_id);
          notice('שינוי מקביל ברשימה. העותק המקומי נשמר והסנכרון ממתין לבירור.');
          continue;
        }
        const tx=db.transaction('operations','readwrite');
        const done=complete(tx);
        tx.objectStore('operations').put({...op,status:'synced'});
        await done;
      }
      verified = !(await operations()).length;
      if (verified && !stopped) {
        notice('מסונכרן עם המשפחה');
        for (const stop of watches.values()) stop();
        watches.clear();
        watch(null);
      }
    } catch(e) { fail(e); }
    finally {
      busy=false;
      if (!stopped) await render(db,controller);
      if (dirty) { dirty=false; void flush(); }
    }
  }
  async function connect() {
    const [app,authApi,sdk] = await Promise.all([
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-app.js'),
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-auth.js'),
      import('https://www.gstatic.com/firebasejs/11.10.0/firebase-firestore.js')
    ]);
    const instance = app.getApps()[0] || app.initializeApp({apiKey:key,projectId,appId:'1:946282263029:web:96b6b02549826ff69d30bc'});
    const auth = authApi.getAuth(instance);
    await auth.authStateReady();
    const user = auth.currentUser || (await authApi.signInAnonymously(auth)).user;
    if (uid && uid !== user.uid) { fail({code:'permission-denied'}); return; }
    uid = user.uid;
    const cloud = sdk.getFirestore(instance);
    const home = sdk.doc(cloud,'families/home');
    const self = sdk.doc(home,'members',uid);
    let admin=false;
    try { admin=(await sdk.getDocFromServer(home)).data()?.adminUid===uid; }
    catch(e) { if(e.code!=='permission-denied') throw e; }
    if (!admin) {
      const member = await sdk.getDocFromServer(self);
      if (!member.exists() && token)
        await sdk.setDoc(self,{active:true,joinedAt:sdk.serverTimestamp(),inviteToken:token});
      else if (!member.data()?.active) { fail({code:'permission-denied'}); return; }
    }
    localStorage.familyUid=uid;
    localStorage.familyKey=key;
    if (token) history.replaceState(null,'',location.pathname);
    if (!db) await show();
    remote=familyStore(cloud,sdk,uid);
    if (admin) {
      const invite=byId('share-app');
      invite.hidden=false;
      invite.textContent='הזמנת בן משפחה';
      invite.onclick=async()=>{
        try {
          const code=generateInviteToken();
          await sdk.setDoc(sdk.doc(home,'invites',code),{expiresAt:sdk.Timestamp.fromMillis(Date.now()+6*86400000)});
          const url=invitationUrl(location.href,code)+'&key='+encodeURIComponent(key);
          prompt('העתיקו ושלחו למשפחה בלבד. הקישור תקף לשישה ימים.',url);
        } catch(e) { notice('לא ניתן ליצור הזמנה כעת.'); }
      };
    }
    watch(null);
    await flush();
  }
  const retry=()=> { if (!stopped) void (remote ? flush() : connect()).catch(fail); };
  window.addEventListener('online',retry);
  document.addEventListener('visibilitychange',()=>{
    if (!document.hidden && navigator.onLine && remote && !stopped) void flush();
  });
  window.addEventListener('offline',()=>notice('אין תקשורת · השינויים נשמרים במכשיר'));
  if (navigator.onLine) retry(); else notice('אין תקשורת');
}
