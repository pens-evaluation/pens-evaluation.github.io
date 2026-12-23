// Concurrency check on the emulator: several users signed in at the same time,
// writing in parallel and receiving a live HR change.
import { initializeApp } from 'firebase/app';
import { getAuth, connectAuthEmulator, signInWithEmailAndPassword } from 'firebase/auth';
import { getFirestore, connectFirestoreEmulator, doc, setDoc, onSnapshot, collection, query, where, getDocs } from 'firebase/firestore';
const PW = 'PensTest#2026';
const emails = ['hr@pens.test', 'sup@pens.test', 'appr@pens.test', 'emp@pens.test', 'peer@pens.test'];
const clients = await Promise.all(emails.map(async (e, i) => {
  const app = initializeApp({ apiKey: 'demo-key', projectId: 'demo-pens' }, 'c' + i);
  const auth = getAuth(app); connectAuthEmulator(auth, 'http://127.0.0.1:9099', { disableWarnings: true });
  const fs = getFirestore(app); connectFirestoreEmulator(fs, '127.0.0.1', 8080);
  await signInWithEmailAndPassword(auth, e, PW); return { e, fs };
}));
console.log('signed in at once:', clients.length);
const t0 = Date.now();
await Promise.all(clients.flatMap(c => Array.from({ length: 20 }, (_, k) => setDoc(doc(c.fs, `data/users/${c.e}/prefs`), { seenAt: new Date().toISOString(), k }))));
console.log(`100 parallel writes OK in ${Date.now() - t0} ms`);
const stamp = 'live-' + Date.now(); let got = 0;
const done = new Promise(res => clients.forEach(c => onSnapshot(doc(c.fs, 'config/contact'), s => { if (s.data()?.note === stamp && ++got === clients.length) res(); })));
await setDoc(doc(clients[0].fs, 'config/contact'), { name: 'HR', note: stamp });
await Promise.race([done, new Promise((_, r) => setTimeout(() => r(new Error('timeout')), 8000))]);
console.log(`live update reached all ${got} users`);
const vis = await Promise.all(clients.slice(1).map(async c => [c.e, (await getDocs(query(collection(c.fs, 'evals'), where('access', 'array-contains', c.e)))).size]));
console.log('evals visible per user:', vis.map(v => v.join('=')).join(', '));
process.exit(0);
