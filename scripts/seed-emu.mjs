// Seed the LOCAL emulator with fictitious test accounts (never real staff data).
// Test password for every account: PensTest#2026   (emulator only)
import { initializeTestEnvironment } from '@firebase/rules-unit-testing';
import { doc, setDoc } from 'firebase/firestore';
const PW = 'PensTest#2026';
const AUTH = 'http://127.0.0.1:9099';
const users = [
  ['admin@pens.test', 'ผู้ดูแลระบบ ทดสอบ', 'admin'],
  ['hr@pens.test', 'สมศรี ฝ่ายบุคคล', 'hr'],
  ['sup@pens.test', 'วิชัย หัวหน้าทีม', 'user'],
  ['appr@pens.test', 'ประภา ผู้จัดการ', 'user'],
  ['emp@pens.test', 'ธนา พนักงานใหม่', 'user'],
  ['peer@pens.test', 'มาลี เพื่อนร่วมงาน', 'user'],
];
await fetch(`${AUTH}/emulator/v1/projects/demo-pens/accounts`, { method: 'DELETE' });
for (const [email] of users) {
  const r = await (await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: PW }) })).json();
  await fetch(`${AUTH}/identitytoolkit.googleapis.com/v1/projects/demo-pens/accounts:update`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer owner' }, body: JSON.stringify({ localId: r.localId, emailVerified: true }) });
}
const env = await initializeTestEnvironment({ projectId: 'demo-pens', firestore: { host: '127.0.0.1', port: 8080 } });
await env.clearFirestore();
await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  await setDoc(doc(d, 'system/owners'), { emails: ['admin@pens.test'] });
  for (const [email, name, role] of users) await setDoc(doc(d, 'people', email), { name, role, active: true });
});
await env.cleanup();
console.log('seeded', users.length, 'test accounts');
