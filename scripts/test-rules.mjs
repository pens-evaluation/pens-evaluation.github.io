// Security-rules tests against the local Firestore emulator.
// Run: npm run emu   (in another terminal)   then   npm run test:rules
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import { readFileSync } from 'node:fs';
import { doc, getDoc, setDoc, updateDoc, deleteDoc, collection, getDocs, query, where } from 'firebase/firestore';

const env = await initializeTestEnvironment({
  projectId: 'demo-rules-test',
  firestore: { rules: readFileSync('firestore.rules', 'utf8'), host: '127.0.0.1', port: 8080 },
});
await env.clearFirestore();

const U = {
  owner: 'owner@pens.test', hr: 'hr@pens.test', sup: 'sup@pens.test', appr: 'appr@pens.test',
  emp: 'emp@pens.test', other: 'other@pens.test', peer: 'peer@pens.test', off: 'off@pens.test', stranger: 'x@evil.test',
};
const as = (email, verified = true) => env.authenticatedContext(email, { email, email_verified: verified }).firestore();
const now = new Date().toISOString();

await env.withSecurityRulesDisabled(async c => {
  const d = c.firestore();
  await setDoc(doc(d, 'system/owners'), { emails: [U.owner] });
  for (const [k, role] of [['hr', 'hr'], ['sup', 'user'], ['appr', 'user'], ['emp', 'user'], ['other', 'user'], ['peer', 'user']])
    await setDoc(doc(d, 'people', U[k]), { name: k, role, active: true });
  await setDoc(doc(d, 'people', U.off), { name: 'off', role: 'user', active: false });
  await setDoc(doc(d, 'employees/e1'), { name: 'Emp One', userId: U.emp, supervisorId: U.sup, approverId: U.appr, access: [U.emp, U.sup, U.appr, U.peer], raters: [U.peer] });
  await setDoc(doc(d, 'employees/e2'), { name: 'Emp Two', userId: U.other, supervisorId: U.hr, approverId: '', access: [U.other, U.hr] });
  await setDoc(doc(d, 'evals/e1-r1'), { empId: 'e1', round: 1, status: 'pending', scores: {}, access: [U.emp, U.sup, U.appr] });
  await setDoc(doc(d, 'evals/e2-r1'), { empId: 'e2', round: 1, status: 'pending', scores: {}, access: [U.other, U.hr] });
  await setDoc(doc(d, 'cycles/c1'), { name: 'Annual', status: 'open', form: { anon: true } });
  await setDoc(doc(d, 'reviews/c1_e1_sup'), { cycleId: 'c1', empId: 'e1', rel: 'sup', raterId: U.sup, status: 'pending', access: [U.sup, U.appr, U.emp] });
  await setDoc(doc(d, 'reviews/c1_e1_peer_' + U.peer), { cycleId: 'c1', empId: 'e1', rel: 'peer', raterId: U.peer, status: 'pending', access: [U.peer, U.sup, U.appr] });
  await setDoc(doc(d, `pay/${U.sup}/ev/e1-r1`), { base: 20000 });
});

let pass = 0, fail = 0;
async function t(name, p) { try { await p; pass++; console.log('  ✓', name); } catch (e) { fail++; console.log('  ✗', name, '—', e.message?.split('\n')[0]); } }

console.log('Authentication');
await t('unauthenticated cannot read anything', assertFails(getDoc(doc(env.unauthenticatedContext().firestore(), 'config/form'))));
await t('unverified e-mail is refused', assertFails(getDoc(doc(as(U.emp, false), 'config/form'))));
await t('stranger (not in people) is refused', assertFails(getDoc(doc(as(U.stranger), 'config/form'))));
await t('suspended user is refused', assertFails(getDoc(doc(as(U.off), 'config/form'))));
await t('active user reads config', assertSucceeds(getDoc(doc(as(U.emp), 'config/form'))));

console.log('People / roles');
await t('HR adds a user', assertSucceeds(setDoc(doc(as(U.hr), 'people/new@pens.test'), { name: 'n', role: 'user', active: true })));
await t('HR cannot create an Admin', assertFails(setDoc(doc(as(U.hr), 'people/new2@pens.test'), { name: 'n', role: 'admin', active: true })));
await t('HR cannot change own role', assertFails(updateDoc(doc(as(U.hr), 'people', U.hr), { role: 'admin' })));
await t('owner can create an Admin', assertSucceeds(setDoc(doc(as(U.owner), 'people/adm@pens.test'), { name: 'a', role: 'admin', active: true })));
await t('employee cannot edit people', assertFails(updateDoc(doc(as(U.emp), 'people', U.emp), { role: 'hr' })));
await t('nobody writes system/owners from the app', assertFails(setDoc(doc(as(U.owner), 'system/owners'), { emails: [U.emp] })));

console.log('Employees');
await t('HR reads all employees', assertSucceeds(getDocs(collection(as(U.hr), 'employees'))));
await t('employee cannot list all employees', assertFails(getDocs(collection(as(U.emp), 'employees'))));
await t('employee lists own linked records', assertSucceeds(getDocs(query(collection(as(U.emp), 'employees'), where('access', 'array-contains', U.emp)))));
await t('employee cannot read another employee', assertFails(getDoc(doc(as(U.emp), 'employees/e2'))));
await t('supervisor cannot edit employee', assertFails(updateDoc(doc(as(U.sup), 'employees/e1'), { supervisorId: U.emp })));

console.log('Probation evaluations');
await t('supervisor reads own team eval', assertSucceeds(getDoc(doc(as(U.sup), 'evals/e1-r1'))));
await t('other employee cannot read it', assertFails(getDoc(doc(as(U.other), 'evals/e1-r1'))));
await t('employee cannot write attendance analysis', assertFails(updateDoc(doc(as(U.emp), 'evals/e1-r1'), { attAuto: { level: 5 } })));
await t('supervisor saves EzyHR attendance analysis', assertSucceeds(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { attAuto: { level: 4, S: { absent: 0 }, hist: [] }, scores: { 8: 4 } })));
await t('HR saves attendance criteria', assertSucceeds(setDoc(doc(as(U.hr), 'config/attendance'), { days: [1, 2, 3, 4, 5], levels: { 5: { absent: 0 } } })));
await t('supervisor cannot change attendance criteria', assertFails(setDoc(doc(as(U.sup), 'config/attendance'), { days: [1], levels: {} })));
await t('HR saves salary policy', assertSucceeds(setDoc(doc(as(U.hr), 'hr/sal_c1'), { rows: { A: { raise: 5, bonus: 2 } } })));
await t('employee cannot read salary policy', assertFails(getDoc(doc(as(U.emp), 'hr/sal_c1'))));
await t('supervisor cannot read salary policy', assertFails(getDoc(doc(as(U.sup), 'hr/sal_c1'))));
const P = { kind: 'peer', evId: 'e1-r1', empId: 'e1', peer: 'peer@pens.test', status: 'pending', access: ['peer@pens.test', 'sup@pens.test', 'appr@pens.test'] };
const pid = 'fb/e1-r1~p~peer@pens.test';
await t('employee cannot ask peers about themselves', assertFails(setDoc(doc(as(U.emp), pid), P)));
await t('supervisor cannot add strangers to feedback access', assertFails(setDoc(doc(as(U.sup), pid), { ...P, access: [...P.access, 'other@pens.test'] })));
await t('supervisor cannot ask the employee as a peer', assertFails(setDoc(doc(as(U.sup), 'fb/e1-r1~p~emp@pens.test'), { ...P, peer: 'emp@pens.test', access: ['emp@pens.test', 'sup@pens.test'] })));
await t('supervisor asks a peer for feedback', assertSucceeds(setDoc(doc(as(U.sup), pid), P)));
await t('employee cannot read peer feedback', assertFails(getDoc(doc(as(U.emp), pid))));
await t('peer lists own feedback requests', assertSucceeds(getDocs(query(collection(as(U.peer), 'fb'), where('access', 'array-contains', U.peer)))));
await t('other user cannot answer for the peer', assertFails(updateDoc(doc(as(U.other), pid), { scores: { 1: 5 }, status: 'done', at: now })));
await t('peer cannot change who is asked', assertFails(updateDoc(doc(as(U.peer), pid), { peer: 'other@pens.test', status: 'done' })));
await t('peer answers feedback', assertSucceeds(updateDoc(doc(as(U.peer), pid), { scores: { 1: 5, 2: 4 }, note: 'ok', status: 'done', at: now })));
await t('peer cannot change answer after sending', assertFails(updateDoc(doc(as(U.peer), pid), { note: 'x', status: 'done', at: now })));
await t('approver reads peer feedback', assertSucceeds(getDoc(doc(as(U.appr), pid))));
await t('supervisor cannot delete answered feedback', assertFails(deleteDoc(doc(as(U.sup), pid))));
const O = { kind: 'org', evId: 'e1-r1', empId: 'e1', by: 'emp@pens.test', scores: { 1: 4 }, access: ['emp@pens.test'] };
await t('other user cannot send org feedback for the employee', assertFails(setDoc(doc(as(U.other), 'fb/e1-r1~o'), { ...O, by: 'other@pens.test', access: ['other@pens.test'] })));
await t('employee cannot share org feedback with supervisor', assertFails(setDoc(doc(as(U.emp), 'fb/e1-r1~o'), { ...O, access: ['emp@pens.test', 'sup@pens.test'] })));
await t('employee sends organisation feedback', assertSucceeds(setDoc(doc(as(U.emp), 'fb/e1-r1~o'), O)));
await t('supervisor cannot read organisation feedback', assertFails(getDoc(doc(as(U.sup), 'fb/e1-r1~o'))));
await t('HR restores answered peer feedback from backup', assertSucceeds(setDoc(doc(as(U.hr), 'fb/e1-r1~p~other@pens.test'), { ...P, peer: 'other@pens.test', status: 'done', access: ['other@pens.test', 'sup@pens.test'] })));
await t('HR reads organisation feedback', assertSucceeds(getDoc(doc(as(U.hr), 'fb/e1-r1~o'))));
await t('employee cannot fill supervisor scores', assertFails(updateDoc(doc(as(U.emp), 'evals/e1-r1'), { scores: { 1: 5 } })));
await t('employee submits self-assessment', assertSucceeds(updateDoc(doc(as(U.emp), 'evals/e1-r1'), { self: { scores: { 1: 4 } }, updatedAt: now, log: [] })));
await t('approver cannot approve before submit', assertFails(updateDoc(doc(as(U.appr), 'evals/e1-r1'), { status: 'approved' })));
await t('supervisor saves draft', assertSucceeds(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { scores: { 1: 5 }, status: 'draft', updatedAt: now })));
await t('supervisor cannot self-approve', assertFails(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { status: 'approved' })));
await t('supervisor cannot change access list', assertFails(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { access: [U.sup, U.other] })));
await t('supervisor submits', assertSucceeds(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { status: 'submitted', percent: 90, submittedAt: now })));
await t('supervisor cannot edit after submit', assertFails(updateDoc(doc(as(U.sup), 'evals/e1-r1'), { scores: { 1: 1 } })));
await t('employee cannot acknowledge before approval', assertFails(updateDoc(doc(as(U.emp), 'evals/e1-r1'), { status: 'acknowledged' })));
await t('approver approves', assertSucceeds(updateDoc(doc(as(U.appr), 'evals/e1-r1'), { status: 'approved', updatedAt: now })));
await t('employee acknowledges', assertSucceeds(updateDoc(doc(as(U.emp), 'evals/e1-r1'), { status: 'acknowledged', updatedAt: now })));
await t('only HR deletes evals', assertFails(deleteDoc(doc(as(U.sup), 'evals/e1-r1'))));

console.log('Reviews (annual / 360)');
await t('employee cannot read anonymous peer review', assertFails(getDoc(doc(as(U.emp), 'reviews/c1_e1_peer_' + U.peer))));
await t('peer reads own review', assertSucceeds(getDoc(doc(as(U.peer), 'reviews/c1_e1_peer_' + U.peer))));
await t('peer submits own review', assertSucceeds(updateDoc(doc(as(U.peer), 'reviews/c1_e1_peer_' + U.peer), { scores: { 0: 4 }, status: 'closed', updatedAt: now })));
await t('peer cannot write supervisor review', assertFails(updateDoc(doc(as(U.peer), 'reviews/c1_e1_sup'), { scores: { 0: 1 } })));
await t('other user cannot list reviews', assertFails(getDocs(collection(as(U.other), 'reviews'))));
await env.withSecurityRulesDisabled(c => updateDoc(doc(c.firestore(), 'cycles/c1'), { status: 'closed' }));
await t('no edits after cycle closed', assertFails(updateDoc(doc(as(U.sup), 'reviews/c1_e1_sup'), { scores: { 0: 3 }, status: 'draft' })));

console.log('Salary');
await t('writer reads own salary entry', assertSucceeds(getDoc(doc(as(U.sup), `pay/${U.sup}/ev/e1-r1`))));
await t('HR reads salary', assertSucceeds(getDoc(doc(as(U.hr), `pay/${U.sup}/ev/e1-r1`))));
await t('approver cannot read salary', assertFails(getDoc(doc(as(U.appr), `pay/${U.sup}/ev/e1-r1`))));
await t('employee cannot read salary', assertFails(getDoc(doc(as(U.emp), `pay/${U.sup}/ev/e1-r1`))));

console.log('Preferences');
await t('user writes own prefs', assertSucceeds(setDoc(doc(as(U.emp), `data/users/${U.emp}/prefs`), { seenAt: now })));
await t('user cannot read others prefs', assertFails(getDoc(doc(as(U.other), `data/users/${U.emp}/prefs`))));

await env.cleanup();
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
