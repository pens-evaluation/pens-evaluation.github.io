// PENS Evaluation — Firebase adapter.
// Provides the same `window.claude.use('db'|'user'|'downloads')` API the app was
// written against, backed by Firebase Auth + Cloud Firestore.
// Identity = verified, lower-cased e-mail address. Roles live in people/{email}.
import { initializeApp } from 'firebase/app';
import {
  getAuth, connectAuthEmulator, onAuthStateChanged, signInWithEmailAndPassword,
  createUserWithEmailAndPassword, sendEmailVerification, sendPasswordResetEmail,
  signOut, setPersistence, browserLocalPersistence, browserSessionPersistence, reload
} from 'firebase/auth';
import {
  getFirestore, connectFirestoreEmulator, doc, collection, query, where,
  onSnapshot, getDoc, getDocs, setDoc, updateDoc, deleteDoc, writeBatch, arrayUnion
} from 'firebase/firestore';

const LOCAL = ['localhost', '127.0.0.1'].includes(location.hostname);
const IDLE_MIN = 30;                 // auto sign-out after 30 min without activity
const SCOPED = ['employees', 'evals', 'reviews', 'fb'];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const $ = id => document.getElementById(id);
const lc = s => String(s || '').trim().toLowerCase();

let app, auth, fs, me = '', person = null, admin = false, owner = false;
let readyRes; const ready = new Promise(r => (readyRes = r));

/* ---------- Firestore wrapper with the claude.db shape ---------- */
const wrapDoc = s => ({ id: s.id, exists: s.exists(), data: () => s.data(), metadata: s.metadata });
const wrapQuery = s => ({ docs: s.docs.map(wrapDoc), metadata: s.metadata, size: s.size });
const err = e => { const x = new Error(e?.message || 'error'); x.code = e?.code || 'error'; return x; };

// access[] lists who may read a doc; kept in step on every admin write.
async function empOf(id) { const s = await getDoc(doc(fs, 'employees', id)); return s.exists() ? s.data() : {}; }
const uniq = a => [...new Set(a.filter(Boolean).map(lc))];
async function reviewAccess(r) {
  const e = await empOf(r.empId);
  let anon = false, hold = false;
  if (r.cycleId) {
    const c = await getDoc(doc(fs, 'cycles', r.cycleId));
    if (c.exists()) { const d = c.data(); anon = !!d.form?.anon; hold = !!d.form?.calib && !d.published; }
  }
  const peerish = r.rel === 'peer' || r.rel === 'sub';
  // calibrated cycles: the person being evaluated sees others' results only after HR announces them
  return uniq([r.raterId, e.supervisorId, e.approverId, (!peerish || !anon) && !(hold && r.rel !== 'self') && e.userId]);
}
async function evalAccess(v) { const e = await empOf(v.empId); return uniq([e.supervisorId, e.approverId, e.userId]); }
const empAccess = e => uniq([e.userId, e.supervisorId, e.approverId, ...(e.raters || [])]);

async function refreshEmpChildren(eid) {
  const b = writeBatch(fs); let n = 0;
  for (const c of ['evals', 'reviews']) {
    const s = await getDocs(query(collection(fs, c), where('empId', '==', eid)));
    for (const d of s.docs) {
      const acc = c === 'evals' ? await evalAccess(d.data()) : await reviewAccess(d.data());
      b.update(d.ref, { access: acc }); n++;
    }
  }
  // peer feedback: the employee's current supervisor/approver read it
  const e = await empOf(eid);
  const f = await getDocs(query(collection(fs, 'fb'), where('empId', '==', eid)));
  for (const d of f.docs) { const x = d.data(); if (x.kind !== 'peer') continue; b.update(d.ref, { access: uniq([x.peer, e.supervisorId, e.approverId]) }); n++; }
  if (n) await b.commit();
}

function docApi(path) {
  const ref = doc(fs, path);
  const [col] = path.split('/');
  return {
    async get() { try { return wrapDoc(await getDoc(ref)); } catch (e) { throw err(e); } },
    onSnapshot(next, fail) { return onSnapshot(ref, s => next(wrapDoc(s)), e => fail && fail(err(e))); },
    async set(data) {
      try {
        data = { ...data };
        if (admin && col === 'employees' && ref.id) {
          const old = await getDoc(ref); const prev = old.exists() ? old.data() : {};
          data.raters = prev.raters || []; data.access = empAccess(data);
          await setDoc(ref, data);
          if (['userId', 'supervisorId', 'approverId'].some(k => (prev[k] || '') !== (data[k] || ''))) await refreshEmpChildren(ref.id);
          return;
        }
        if (admin && col === 'evals') data.access = await evalAccess(data);
        if (admin && col === 'reviews') {
          data.access = await reviewAccess(data);
          if (data.raterId && (data.rel === 'peer' || data.rel === 'sub'))
            await updateDoc(doc(fs, 'employees', data.empId), { raters: arrayUnion(lc(data.raterId)), access: arrayUnion(lc(data.raterId)) });
        }
        await setDoc(ref, data);
      } catch (e) { throw err(e); }
    },
    async update(data) {
      try {
        if (admin && col === 'employees') {
          const old = (await getDoc(ref)).data() || {}; const nx = { ...old, ...data };
          await updateDoc(ref, { ...data, access: empAccess(nx) });
          if (['userId', 'supervisorId', 'approverId'].some(k => k in data && (old[k] || '') !== (data[k] || ''))) await refreshEmpChildren(ref.id);
          return;
        }
        await updateDoc(ref, data);
      } catch (e) { throw err(e); }
    },
    async delete() { try { await deleteDoc(ref); } catch (e) { throw err(e); } }
  };
}
function colApi(name) {
  const q = () => (SCOPED.includes(name) && !admin) ? query(collection(fs, name), where('access', 'array-contains', me)) : collection(fs, name);
  return {
    // o.meta: also report when the data becomes confirmed by the server (fromCache true -> false with no data change)
    onSnapshot(next, fail, o) { return onSnapshot(q(), { includeMetadataChanges: !!o?.meta }, s => next(wrapQuery(s)), e => fail && fail(err(e))); },
    async get() { try { return wrapQuery(await getDocs(q())); } catch (e) { throw err(e); } }
  };
}
const dbApi = { doc: docApi, collection: colApi };

/* ---------- people directory (user API) ---------- */
let peopleCache = null;
async function people() {
  if (!peopleCache) { const s = await getDocs(collection(fs, 'people')); peopleCache = s.docs.map(d => ({ id: d.id, ...d.data() })); setTimeout(() => (peopleCache = null), 60000); }
  return peopleCache;
}
const userApi = {
  async id() { return me; },
  async canEdit() { return admin; },
  async can() { return true; },
  async me() { return { name: person?.name || me }; },
  async profiles(ids) { const all = await people(); const o = {}; ids.forEach(i => { const p = all.find(x => x.id === lc(i)); if (p) o[i] = { name: p.name || p.id }; }); return o; },
  async search(q) { const all = (await people()).filter(p => p.active !== false); q = lc(q); return all.filter(p => !q || lc(p.name).includes(q) || p.id.includes(q)).map(p => ({ id: p.id, name: p.name || p.id })); }
};
const dlApi = { async save({ filename, data }) { const u = URL.createObjectURL(data); const a = document.createElement('a'); a.href = u; a.download = filename; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000); } };

window.claude = {
  async use(cap) {
    await ready;
    if (cap === 'db') return dbApi;
    if (cap === 'user') return userApi;
    if (cap === 'downloads') return dlApi;
    throw new Error('unsupported');
  }
};

/* ---------- login UI inside the existing gate card ---------- */
const CSS = `
.g-form{display:grid;gap:16px;margin:4px 0 2px}.g-form label{display:grid;gap:8px;font-weight:700;font-size:15.5px;color:#0F172A}
.g-form input[type=email],.g-form input[type=password],.g-form input[type=text]{font:inherit;font-size:16px;color:#0F172A;background:#fff no-repeat;border:1px solid #CBD5E1;border-radius:12px;padding:14px 16px 14px 62px;min-height:56px;width:100%;transition:border-color .2s,box-shadow .2s}
.g-form input{font-weight:400}.g-form input::placeholder{color:#94A3B8}
.g-form input:hover{border-color:#94A3B8}
.g-form input:focus{outline:none;border-color:#2563EB;box-shadow:0 0 0 4px rgba(37,99,235,.16)}
#gEmail{background-image:var(--ic-user),linear-gradient(#CBD5E1,#CBD5E1);background-position:18px center,50px center;background-size:22px,1px 26px}
#gPass,#gPass2{background-image:var(--ic-lock),linear-gradient(#CBD5E1,#CBD5E1);background-position:18px center,50px center;background-size:22px,1px 26px}
.g-pw{position:relative;display:block}.g-pw input{padding-right:60px!important}
.g-eye{position:absolute;right:6px;top:50%;transform:translateY(-50%);background:none;border:0;color:#475569;padding:10px;cursor:pointer;min-height:44px;min-width:44px;border-radius:10px;display:grid;place-items:center}
.g-eye:hover{background:#F1F5F9;color:#2563EB}.g-eye svg{width:22px;height:22px}
.g-row{display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;font-size:14.5px;margin-top:-4px}.g-row label{display:flex;gap:8px;font-weight:500;align-items:center;color:#475569;font-size:14.5px}
.g-row input[type=checkbox]{width:18px;height:18px;accent-color:#2563EB;min-height:0;margin:0}.g-alt{display:flex;gap:6px;justify-content:center;flex-wrap:wrap;font-size:14.5px;color:#64748B}
.g-form .g-link{margin:0;font-size:15px}.g-out{background:#fff;border:1px solid #CBD5E1;color:#0F172A;border-radius:12px;padding:10px 16px;font:inherit;font-weight:600;cursor:pointer;min-height:44px}.g-out:hover{border-color:#2563EB;color:#2563EB}
.fb-acts{display:flex;gap:8px;align-items:center;margin-inline-start:auto}.fb-hb{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.28);border-radius:12px;padding:8px 14px;font:inherit;font-size:14px;font-weight:500;cursor:pointer;color:#fff;min-height:42px;transition:background-color .2s}
dialog.fbd{border:1px solid #E2E8F0;border-radius:24px;padding:0;max-width:min(860px,96vw);width:100%;box-shadow:0 18px 50px rgba(11,23,57,.22)}dialog.fbd::backdrop{background:rgba(11,23,57,.45);backdrop-filter:blur(3px)}
.fbd .in{padding:26px;display:grid;gap:14px}.fbd table{width:100%;border-collapse:collapse;font-size:14px}.fbd th{background:#F8FAFC;color:#475569;font-weight:600}.fbd td,.fbd th{border-bottom:1px solid #E2E8F0;padding:10px;text-align:start}
.fbd input,.fbd select,.fbd textarea{font:inherit;font-size:16px;padding:10px 12px;border:1px solid #CBD5E1;border-radius:10px;width:100%}.fbd .r{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,2fr) minmax(0,1fr) auto;gap:8px;align-items:end}
.fbd .b{background:linear-gradient(180deg,#2F6FF3,#2563EB);color:#fff;border:0;border-radius:12px;padding:10px 18px;font:inherit;font-weight:600;cursor:pointer;min-height:44px;box-shadow:0 6px 14px rgba(37,99,235,.22)}.fbd .g{background:#fff;color:#2563EB;border:1px solid #BFDBFE;box-shadow:none}.fbd .g:hover{background:#EFF6FF}
.fbd .sc{max-height:46vh;overflow:auto;border:1px solid #E2E8F0;border-radius:14px}.fbd .note{font-size:13px;color:#64748B}
@media(max-width:700px){.fbd .r{grid-template-columns:minmax(0,1fr)}.fb-acts{gap:6px}.fb-hb{padding:6px 10px;font-size:13px;min-height:38px}}`;

const EYE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>', EYE_OFF = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 5.1A10 10 0 0 1 12 5c6.4 0 10 7 10 7a17 17 0 0 1-3.2 4.1M6.6 6.6A17 17 0 0 0 2 12s3.6 7 10 7a9.7 9.7 0 0 0 4.4-1.1"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>';
function mountLogin() {
  const st = document.createElement('style'); st.textContent = CSS; document.head.append(st);
  const card = document.querySelector('.g-card'); if (!card) return;
  const sub = card.querySelector('.g-sub'); if (sub) sub.textContent = 'ยินดีต้อนรับ กรุณาเข้าสู่ระบบด้วยอีเมลที่ HR ลงทะเบียนไว้';
  const f = document.createElement('form'); f.className = 'g-form'; f.id = 'gLogin'; f.noValidate = true; f.hidden = true;
  f.innerHTML = `
    <label>อีเมล<input type="email" id="gEmail" autocomplete="username" inputmode="email" placeholder="กรอกอีเมลที่ HR ลงทะเบียนไว้" required></label>
    <label>รหัสผ่าน<span class="g-pw"><input type="password" id="gPass" autocomplete="current-password" placeholder="กรอกรหัสผ่าน" required minlength="8"><button type="button" class="g-eye" id="gEye" aria-label="แสดงรหัสผ่าน" aria-pressed="false">${EYE}</button></span></label>
    <label id="gP2w" hidden>ยืนยันรหัสผ่าน<input type="password" id="gPass2" autocomplete="new-password" placeholder="กรอกรหัสผ่านอีกครั้ง" minlength="8"></label>
    <div class="g-row"><label><input type="checkbox" id="gKeep" checked> จดจำการเข้าสู่ระบบ</label><button type="button" class="g-link" id="gForgot">ลืมรหัสผ่าน?</button></div>
    <div class="g-msg" id="gFMsg" role="status" aria-live="polite"></div>
    <button class="g-btn" id="gSubmit" type="submit">เข้าสู่ระบบ</button>
    <div class="g-alt"><span id="gAltT">ใช้งานครั้งแรก?</span><button type="button" class="g-link" id="gMode">ตั้งรหัสผ่าน / ลงทะเบียน</button></div>`;
  const firstF = card.querySelector('.g-f'); card.insertBefore(f, firstF);
  const v = document.createElement('div'); v.id = 'gVerify'; v.hidden = true; v.className = 'g-form';
  card.insertBefore(v, firstF);
  let signup = false;
  const msg = (t, k = '') => { const m = $('gFMsg'); m.className = 'g-msg ' + k; m.textContent = t; };
  $('gEye').onclick = () => { const p = $('gPass'); const s = p.type === 'password'; p.type = s ? 'text' : 'password'; $('gEye').innerHTML = s ? EYE_OFF : EYE; $('gEye').setAttribute('aria-pressed', String(s)); $('gEye').setAttribute('aria-label', s ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'); };
  $('gMode').onclick = () => {
    signup = !signup; $('gP2w').hidden = !signup; $('gSubmit').textContent = signup ? 'ลงทะเบียน' : 'เข้าสู่ระบบ';
    $('gAltT').textContent = signup ? 'มีบัญชีแล้ว?' : 'ใช้งานครั้งแรก?'; $('gMode').textContent = signup ? 'กลับไปเข้าสู่ระบบ' : 'ตั้งรหัสผ่าน / ลงทะเบียน';
    $('gPass').autocomplete = signup ? 'new-password' : 'current-password'; $('gH').textContent = signup ? 'ลงทะเบียนใช้งานครั้งแรก' : 'เข้าสู่ระบบ';
    msg(signup ? 'ใช้อีเมลที่ HR ลงทะเบียนไว้ ตั้งรหัสผ่านอย่างน้อย 8 ตัวอักษร ระบบจะส่งลิงก์ยืนยันไปที่อีเมล' : '');
  };
  $('gForgot').onclick = async () => {
    const em = lc($('gEmail').value); if (!/^\S+@\S+\.\S+$/.test(em)) { msg('กรอกอีเมลก่อน แล้วกด "ลืมรหัสผ่าน?" อีกครั้ง', 'err'); $('gEmail').focus(); return; }
    try { await sendPasswordResetEmail(auth, em); } catch (e) { if (e?.code === 'auth/too-many-requests') return msg('ส่งคำขอบ่อยเกินไป กรุณารอสักครู่', 'err'); }
    msg('หากอีเมลนี้มีบัญชีอยู่ ระบบได้ส่งลิงก์ตั้งรหัสผ่านใหม่ไปแล้ว กรุณาตรวจกล่องจดหมาย (รวมถึงอีเมลขยะ)', 'ok');
  };
  f.onsubmit = async e => {
    e.preventDefault();
    const em = lc($('gEmail').value), pw = $('gPass').value;
    if (!/^\S+@\S+\.\S+$/.test(em)) { msg('กรุณากรอกอีเมลให้ถูกต้อง', 'err'); $('gEmail').focus(); return; }
    if (pw.length < (signup ? 8 : 6)) { msg(signup ? 'รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร' : 'กรุณากรอกรหัสผ่าน', 'err'); $('gPass').focus(); return; }
    if (signup && pw !== $('gPass2').value) { msg('รหัสผ่านทั้งสองช่องไม่ตรงกัน', 'err'); $('gPass2').focus(); return; }
    const b = $('gSubmit'); b.disabled = true; b.innerHTML = '<span class="spin" aria-hidden="true"></span>กำลังตรวจสอบ…'; msg('');
    try {
      await setPersistence(auth, $('gKeep').checked ? browserLocalPersistence : browserSessionPersistence);
      if (signup) { const c = await createUserWithEmailAndPassword(auth, em, pw); await sendEmailVerification(c.user); }
      else await signInWithEmailAndPassword(auth, em, pw);
      $('gPass').value = ''; $('gPass2').value = '';
    } catch (x) {
      const c = x?.code || '';
      msg(c === 'auth/email-already-in-use' ? 'อีเมลนี้ลงทะเบียนแล้ว กรุณาเข้าสู่ระบบ หรือกด "ลืมรหัสผ่าน?"'
        : c === 'auth/weak-password' || c === 'auth/password-does-not-meet-requirements' ? 'รหัสผ่านไม่ปลอดภัยพอ ใช้อย่างน้อย 8 ตัว ผสมตัวอักษรและตัวเลข'
        : c === 'auth/too-many-requests' ? 'ลองเข้าสู่ระบบผิดหลายครั้ง บัญชีถูกพักชั่วคราว กรุณารอสักครู่หรือกด "ลืมรหัสผ่าน?"'
        : c === 'auth/network-request-failed' ? 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาลองใหม่'
        : c === 'auth/user-disabled' ? 'บัญชีนี้ถูกระงับ กรุณาติดต่อ HR'
        : signup ? 'ลงทะเบียนไม่สำเร็จ กรุณาลองใหม่' : 'อีเมลหรือรหัสผ่านไม่ถูกต้อง', 'err');
    } finally { b.disabled = false; b.textContent = signup ? 'ลงทะเบียน' : 'เข้าสู่ระบบ'; }
  };
}
function showForm(on) {
  const card = document.querySelector('.g-card'); if (!card) return;
  $('gLogin').hidden = !on;
  card.querySelectorAll('.g-f,#gMsg,#gGo').forEach(el => (el.hidden = on));
  if (on) $('gVerify').hidden = true;
}
function showVerify(html) {
  showForm(false); const v = $('gVerify'); v.hidden = false; v.innerHTML = html;
  document.querySelectorAll('.g-card .g-f,#gMsg,#gGo').forEach(el => (el.hidden = true));
  $('gOut')?.addEventListener('click', logout);
}
async function logout() { try { await signOut(auth); } catch { } location.hash = ''; location.reload(); }

/* ---------- header: account actions ---------- */
function mountHeader() {
  const h = document.querySelector('header.top'); if (!h || $('fbActs')) return;
  const w = document.createElement('div'); w.className = 'fb-acts'; w.id = 'fbActs';
  w.innerHTML = `${admin ? '<button class="fb-hb" id="fbPeople" type="button">บัญชีผู้ใช้</button><button class="fb-hb" id="fbBackup" type="button">สำรองข้อมูล</button>' : ''}<button class="fb-hb" id="fbOut" type="button">ออกจากระบบ</button>`;
  h.insertBefore(w, $('bellBtn'));
  $('fbOut').onclick = logout;
  if (admin) { $('fbPeople').onclick = openPeople; $('fbBackup').onclick = openBackup; }
}

/* ---------- admin: people & roles ---------- */
const ROLES = { user: 'ผู้ใช้งาน (พนักงาน/หัวหน้า/ผู้อนุมัติ)', hr: 'HR', admin: 'Admin' };
function dlg(html) {
  let d = $('fbDlg'); if (!d) { d = document.createElement('dialog'); d.id = 'fbDlg'; d.className = 'fbd'; document.body.append(d); }
  d.innerHTML = `<div class="in">${html}</div>`; if (!d.open) d.showModal(); return d;
}
async function openPeople() {
  peopleCache = null; const all = (await people()).sort((a, b) => a.id.localeCompare(b.id));
  const d = dlg(`<h2 style="margin:0">บัญชีผู้ใช้และสิทธิ์</h2>
   <p class="note">เพิ่มอีเมลของพนักงานที่จะใช้ระบบ แล้วแจ้งให้เขาเปิดเว็บ กด "ตั้งรหัสผ่าน / ลงทะเบียน" ด้วยอีเมลนี้ ผู้ประเมินและผู้อนุมัติใช้บทบาท "ผู้ใช้งาน" ระบบจะให้สิทธิ์ตามที่กำหนดในทะเบียนพนักงานเอง</p>
   <form class="r" id="fbAdd"><label>อีเมล<input type="email" id="fbE" required></label><label>ชื่อ-นามสกุล<input id="fbN" required></label>
   <label>บทบาท<select id="fbR">${Object.entries(ROLES).filter(([k]) => k !== 'admin' || owner).map(([k, t]) => `<option value="${k}">${t}</option>`).join('')}</select></label><button class="b">บันทึก</button></form>
   <details><summary>เพิ่มหลายคนพร้อมกัน</summary><p class="note">วางทีละบรรทัด: อีเมล, ชื่อ-นามสกุล (บทบาทเป็นผู้ใช้งาน)</p><textarea id="fbBulk" rows="5"></textarea><button class="b" type="button" id="fbBulkGo" style="margin-top:8px">เพิ่มทั้งหมด</button></details>
   <div class="sc"><table><thead><tr><th>อีเมล</th><th>ชื่อ</th><th>บทบาท</th><th>สถานะ</th><th></th></tr></thead><tbody>
   ${all.map(p => `<tr><td>${esc(p.id)}</td><td>${esc(p.name)}</td><td>${esc(ROLES[p.role] || p.role)}</td><td>${p.active === false ? 'ระงับ' : 'ใช้งาน'}</td>
   <td style="white-space:nowrap"><button class="b g" type="button" data-ed="${esc(p.id)}">แก้ไข</button> <button class="b g" type="button" data-tg="${esc(p.id)}">${p.active === false ? 'เปิดใช้' : 'ระงับ'}</button></td></tr>`).join('') || '<tr><td colspan="5">ยังไม่มีผู้ใช้</td></tr>'}
   </tbody></table></div><p class="note" id="fbPM" role="status"></p><div style="text-align:end"><button class="b g" type="button" id="fbClose">ปิด</button></div>`);
  const pm = t => ($('fbPM').textContent = t);
  $('fbClose').onclick = () => d.close();
  const save = async (em, data) => { await setDoc(doc(fs, 'people', em), { ...data, updatedAt: new Date().toISOString(), by: me }, { merge: true }); };
  $('fbAdd').onsubmit = async e => {
    e.preventDefault(); const em = lc($('fbE').value), nm = $('fbN').value.trim();
    if (!/^\S+@\S+\.\S+$/.test(em) || !nm) return pm('กรอกอีเมลและชื่อให้ถูกต้อง');
    try { await save(em, { name: nm, role: $('fbR').value, active: true }); openPeople(); } catch (x) { pm('บันทึกไม่สำเร็จ: ' + (x.code || '')); }
  };
  $('fbBulkGo').onclick = async () => {
    const rows = $('fbBulk').value.split(/\r?\n/).map(l => l.split(/[,\t]/).map(s => s.trim())).filter(r => /^\S+@\S+\.\S+$/.test(r[0] || ''));
    if (!rows.length) return pm('ไม่พบบรรทัดที่มีอีเมลถูกต้อง');
    try { const b = writeBatch(fs); rows.forEach(([em, nm]) => { const ex = all.find(p => p.id === lc(em)); b.set(doc(fs, 'people', lc(em)), { name: nm || ex?.name || '', role: ex?.role || 'user', active: true, updatedAt: new Date().toISOString(), by: me }, { merge: true }); }); await b.commit(); openPeople(); }
    catch (x) { pm('เพิ่มไม่สำเร็จ: ' + (x.code || '')); }
  };
  d.querySelectorAll('[data-ed]').forEach(b => b.onclick = () => { const p = all.find(x => x.id === b.dataset.ed); $('fbE').value = p.id; $('fbN').value = p.name || ''; if ([...$('fbR').options].some(o => o.value === p.role)) $('fbR').value = p.role; $('fbE').focus(); });
  d.querySelectorAll('[data-tg]').forEach(b => b.onclick = async () => {
    const p = all.find(x => x.id === b.dataset.tg); if (p.id === me) return pm('ระงับบัญชีของตัวเองไม่ได้');
    try { await save(p.id, { active: p.active === false }); openPeople(); } catch (x) { pm('ไม่สำเร็จ: ' + (x.code || '')); }
  });
}

/* ---------- admin: backup & restore ---------- */
const BK = ['people', 'employees', 'evals', 'reviews', 'fb', 'forms', 'cycles', 'config', 'hr'];
async function openBackup() {
  const d = dlg(`<h2 style="margin:0">สำรองและกู้คืนข้อมูล</h2>
   <p>ดาวน์โหลดข้อมูลทั้งหมดเป็นไฟล์ .json เก็บไว้ในที่ปลอดภัย แนะนำให้สำรองทุกสัปดาห์และก่อนอัปเดตระบบ ไฟล์มีข้อมูลส่วนบุคคลและเงินเดือน ห้ามส่งต่อหรือเก็บในที่สาธารณะ</p>
   <button class="b" type="button" id="fbDl">ดาวน์โหลดไฟล์สำรองข้อมูล</button>
   <hr style="border:0;border-top:1px solid #e3e8ef;width:100%">
   <p><b>กู้คืนข้อมูล</b> — นำข้อมูลจากไฟล์สำรองกลับเข้าระบบ เอกสารที่มีรหัสเดียวกันจะถูกเขียนทับด้วยข้อมูลในไฟล์ เอกสารอื่นจะคงอยู่</p>
   <input type="file" id="fbFile" accept="application/json,.json"><button class="b g" type="button" id="fbRs">กู้คืนจากไฟล์นี้</button>
   <p class="note" id="fbBM" role="status"></p><div style="text-align:end"><button class="b g" type="button" id="fbClose">ปิด</button></div>`);
  const bm = t => ($('fbBM').textContent = t); $('fbClose').onclick = () => d.close();
  $('fbDl').onclick = async () => {
    try {
      bm('กำลังรวบรวมข้อมูล…'); const out = { app: 'pens-eval', version: 1, at: new Date().toISOString(), by: me, data: {} };
      for (const c of BK) { const s = await getDocs(collection(fs, c)); out.data[c] = Object.fromEntries(s.docs.map(x => [x.id, x.data()])); }
      out.data.pay = {};
      for (const p of Object.keys(out.data.people)) { const s = await getDocs(collection(fs, 'pay', p, 'ev')); if (s.size) out.data.pay[p] = Object.fromEntries(s.docs.map(x => [x.id, x.data()])); }
      const n = Object.values(out.data).reduce((t, o) => t + Object.keys(o).length, 0);
      await dlApi.save({ filename: `pens-eval-backup-${new Date().toLocaleDateString('sv-SE')}.json`, data: new Blob([JSON.stringify(out, null, 1)], { type: 'application/json' }) });
      bm(`ดาวน์โหลดแล้ว (${n} รายการ)`);
    } catch (x) { bm('สำรองข้อมูลไม่สำเร็จ: ' + (x.code || x.message)); }
  };
  $('fbRs').onclick = async () => {
    const f = $('fbFile').files[0]; if (!f) return bm('เลือกไฟล์สำรองข้อมูลก่อน');
    const b = $('fbRs'); if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'กดอีกครั้งเพื่อยืนยันการกู้คืน'; return; }
    try {
      const j = JSON.parse(await f.text()); if (j.app !== 'pens-eval' || !j.data) throw new Error('ไม่ใช่ไฟล์สำรองของระบบนี้');
      let n = 0, b2 = writeBatch(fs), k = 0;
      const put = async (ref, v) => { b2.set(ref, v); n++; if (++k >= 400) { await b2.commit(); b2 = writeBatch(fs); k = 0; } };
      let skip = 0;
      for (const c of BK) for (const [id, v] of Object.entries(j.data[c] || {})) {
        // HR (non-Admin) may not overwrite Admin accounts or its own account
        if (c === 'people' && !owner && (v.role === 'admin' || id === me)) { skip++; continue; }
        await put(doc(fs, c, id), v);
      }
      for (const [p, evs] of Object.entries(j.data.pay || {})) for (const [id, v] of Object.entries(evs)) await put(doc(fs, 'pay', p, 'ev', id), v);
      if (k) await b2.commit(); bm(`กู้คืนแล้ว ${n} รายการ` + (skip ? ` (ข้ามบัญชี Admin/บัญชีของคุณ ${skip} รายการ — ให้ Admin เป็นผู้กู้คืน)` : '')); b.dataset.sure = ''; b.textContent = 'กู้คืนจากไฟล์นี้';
    } catch (x) { bm('กู้คืนไม่สำเร็จ: ' + (x.code || x.message)); }
  };
}

/* ---------- idle sign-out (shared computers) ---------- */
function idleWatch() {
  let t; const reset = () => { clearTimeout(t); t = setTimeout(async () => { await signOut(auth).catch(() => { }); alertOut(); }, IDLE_MIN * 60000); };
  ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(e => addEventListener(e, reset, { passive: true, capture: true })); reset();
}
function alertOut() { sessionStorage.setItem('pensIdle', '1'); location.reload(); }

/* ---------- start ---------- */
async function start() {
  mountLogin();
  let cfg;
  // Firebase web config is public by design (security comes from Auth + rules).
  // __FIREBASE_CONFIG__ is injected at build time from firebase.config.json.
  cfg = LOCAL ? { apiKey: 'demo-key', projectId: 'demo-pens', authDomain: 'localhost' } : __FIREBASE_CONFIG__;
  if (!LOCAL && !cfg?.apiKey) { const m = $('gFMsg'); if (m) { m.className = 'g-msg err'; m.textContent = 'ระบบยังไม่ได้ตั้งค่าการเชื่อมต่อ กรุณาติดต่อผู้ดูแลระบบ'; } showForm(true); return; }
  app = initializeApp(cfg); auth = getAuth(app); auth.languageCode = 'th'; fs = getFirestore(app);
  if (LOCAL) { connectAuthEmulator(auth, `http://${location.hostname}:9099`, { disableWarnings: true }); connectFirestoreEmulator(fs, location.hostname, 8080); }
  if (sessionStorage.getItem('pensIdle')) { sessionStorage.removeItem('pensIdle'); setTimeout(() => { const m = $('gFMsg'); if (m) { m.className = 'g-msg'; m.textContent = `ออกจากระบบอัตโนมัติเพราะไม่มีการใช้งานเกิน ${IDLE_MIN} นาที`; } }, 50); }
  let resolved = false;
  onAuthStateChanged(auth, async u => {
    if (resolved) { if (!u) location.reload(); return; }
    if (!u) { showForm(true); return; }
    if (!u.emailVerified) {
      showVerify(`<p class="g-msg">ระบบส่งลิงก์ยืนยันไปที่ <b>${esc(u.email)}</b> แล้ว กรุณาเปิดอีเมล กดลิงก์ยืนยัน แล้วกด "ยืนยันแล้ว" (ตรวจอีเมลขยะด้วย)</p>
       <button class="g-btn" type="button" id="gChk">ยืนยันแล้ว</button><div class="g-row"><button type="button" class="g-link" id="gRe">ส่งลิงก์อีกครั้ง</button><button type="button" class="g-out" id="gOut">ออกจากระบบ</button></div>`);
      $('gChk').onclick = async () => { await reload(u); if (u.emailVerified) { await u.getIdToken(true); location.reload(); } else $('gVerify').querySelector('.g-msg').textContent = 'ยังไม่พบการยืนยัน กรุณากดลิงก์ในอีเมลก่อน'; };
      $('gRe').onclick = async () => { try { await sendEmailVerification(u); $('gRe').textContent = 'ส่งแล้ว'; } catch { $('gRe').textContent = 'ส่งบ่อยเกินไป รอสักครู่'; } };
      return;
    }
    me = lc(u.email);
    try {
      const s = await getDoc(doc(fs, 'people', me)); person = s.exists() ? s.data() : null;
      const o = await getDoc(doc(fs, 'system', 'owners')).catch(() => null);
      owner = !!(o && o.exists() && (o.data().emails || []).map(lc).includes(me));
    } catch { person = null; }
    if (!owner && (!person || person.active === false)) {
      showVerify(`<p class="g-msg err">บัญชี <b>${esc(me)}</b> ${person ? 'ถูกระงับการใช้งาน' : 'ยังไม่ได้รับสิทธิ์ใช้งานระบบ'} กรุณาติดต่อ HR เพื่อเพิ่มอีเมลนี้ในระบบ</p><button type="button" class="g-out" id="gOut">ออกจากระบบ</button>`);
      return;
    }
    if (!person) person = { name: me, role: 'admin' };
    admin = owner || ['hr', 'admin'].includes(person.role); owner = owner || person.role === 'admin';
    resolved = true; showForm(false); $('gVerify').hidden = true;
    mountHeader(); idleWatch();
    // enter automatically once the app has loaded the user's rights
    const go = $('gGo'); const tryGo = () => { if (go && !go.disabled && !go.dataset.retry && go.textContent.trim() === 'เข้าสู่ระบบ') { mo.disconnect(); go.click(); } };
    const mo = new MutationObserver(tryGo); if (go) mo.observe(go, { attributes: true, childList: true, subtree: true });
    readyRes();
  });
}
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
