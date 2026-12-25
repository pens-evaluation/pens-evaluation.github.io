// Build the web (Firebase) edition from the original app file.
// Source of truth for the UI: app/index.html (same file as the claude.ai edition).
import { readFileSync, writeFileSync, copyFileSync, mkdirSync } from 'node:fs';
import { build } from 'esbuild';
const SRC = 'app/';
const ENV = process.env.PENS_ENV || 'prod';
let FB = {};
try { FB = JSON.parse(readFileSync('firebase.config.json', 'utf8'))[ENV] || {}; } catch { }
if (!FB.apiKey) console.warn(`build: firebase.config.json has no "${ENV}" config yet — the site will only work on localhost (emulator).`);
mkdirSync('public', { recursive: true });
let html = readFileSync(SRC + 'index.html', 'utf8');
const CSP = `default-src 'self'; script-src 'self' 'unsafe-inline' https://cdnjs.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' https://*.googleapis.com http://localhost:9099 http://localhost:8080 http://127.0.0.1:9099 http://127.0.0.1:8080; frame-src https://*.firebaseapp.com; base-uri 'self'; form-action 'self'; object-src 'none'`;

// ---- design system: theme layer + line icons (visual only) ----
const ICONS = {
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V20h14V9.5"/><path d="M10 20v-6h4v6"/>',
  award: '<circle cx="12" cy="9" r="6"/><path d="M8.6 14.2 7 21l5-3 5 3-1.6-6.8"/>',
  stamp: '<path d="M9 4.5a3 3 0 0 1 6 0c0 1.6-1 2.6-1.4 4L13.2 11h3.3A2.5 2.5 0 0 1 19 13.5V16H5v-2.5A2.5 2.5 0 0 1 7.5 11h3.3l-.4-2.5C10 7.1 9 6.1 9 4.5z"/><path d="M5 20h14"/>',
  calendar: '<rect x="3" y="5" width="18" height="16" rx="2.5"/><path d="M3 10h18M8 3v4M16 3v4"/><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01"/>',
  cycle: '<path d="M20 11a8 8 0 0 0-14.6-4.5L3 9"/><path d="M3 4v5h5"/><path d="M4 13a8 8 0 0 0 14.6 4.5L21 15"/><path d="M21 20v-5h-5"/>',
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
  briefcase: '<rect x="3" y="7" width="18" height="13" rx="2.5"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M3 12.5h18"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M21.5 20a6.5 6.5 0 0 0-4-6"/>',
  chart: '<path d="M3 20h18"/><path d="M6 16v-4M10 16V8M14 16v-6M18 16V5"/>',
  clipboard: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1a1 1 0 0 1-1 1h-4a1 1 0 0 1-1-1z"/><path d="m8.5 10 1.5 1.5L12.5 9M14 10.5h2M8.5 15.5l1.5 1.5 2.5-2.5M14 16h2"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
};
const svgUri = (n, c = '#000') => { if (!ICONS[n]) { console.error('build: unknown icon', n); process.exit(1); } return `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${c}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</svg>`)}")`; };
const THEME = readFileSync('src/theme.css', 'utf8').replace(/icon\(([\w-]+)(?:,\s*(#[0-9a-fA-F]{3,8}))?\)/g, (_, n, c) => svgUri(n, c));
const ART = readFileSync('src/login-art.svg', 'utf8').trim();
const R = [
  ['<title>ระบบประเมินทดลองงาน</title>', '<title>ระบบประเมินพนักงาน PENS</title>'],
  ['ยินดีต้อนรับ ระบบยืนยันตัวตนด้วยบัญชีผู้ใช้ Claude ขององค์กรคุณ', 'ยินดีต้อนรับ กรุณาเข้าสู่ระบบด้วยอีเมลที่ HR ลงทะเบียนไว้'],
  ['ไม่พบชื่อ — คนที่จะเลือกได้ต้องได้รับแชร์หน้านี้ก่อน', 'ไม่พบชื่อ — คนที่จะเลือกได้ต้องมีอีเมลอยู่ในเมนู "บัญชีผู้ใช้" ก่อน'],
  ['ผู้อนุมัติต้องมีสิทธิ์ Editor ในหน้านี้จึงจะเห็นข้อมูลเงินเดือน ผู้บังคับบัญชาและพนักงานให้สิทธิ์ Contributor', 'ข้อมูลเงินเดือนเห็นได้เฉพาะ HR และผู้ที่บันทึก ผู้บังคับบัญชา ผู้อนุมัติ และพนักงานใช้บทบาท "ผู้ใช้งาน" ในเมนูบัญชีผู้ใช้'],
  ['ผู้ประเมินต้องได้รับแชร์หน้านี้ (สิทธิ์ Contributor ขึ้นไป) จึงจะค้นหาชื่อเจอและเข้ามาประเมินได้', 'ผู้ประเมินต้องมีอีเมลอยู่ในเมนู "บัญชีผู้ใช้" จึงจะค้นหาชื่อเจอและเข้ามาประเมินได้'],
  ['<p>ระบบประเมินพนักงานไม่มีรหัสผ่านแยก ระบบยืนยันตัวตนจากบัญชี Claude ที่คุณใช้เปิดหน้านี้อยู่ จึงไม่ต้องตั้งหรือจำรหัสผ่านใหม่</p>', '<p>เข้าสู่ระบบด้วยอีเมลที่ HR ลงทะเบียนไว้ และรหัสผ่านที่คุณตั้งเอง</p>'],
  [/<li><b>ลืมรหัสผ่าน หรือเข้าบัญชี Claude ไม่ได้<\/b>[^\n]*<\/li>/, '<li><b>ใช้งานครั้งแรก</b> — กด "ตั้งรหัสผ่าน / ลงทะเบียน" ใช้อีเมลที่ HR แจ้ง แล้วกดลิงก์ยืนยันในอีเมล</li><li><b>ลืมรหัสผ่าน</b> — กรอกอีเมลแล้วกด "ลืมรหัสผ่าน?" ระบบจะส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่อีเมล (ตรวจอีเมลขยะด้วย)</li>'],
  ["gateSet('err','เปิดหน้านี้ผ่าน claude.ai เพื่อยืนยันตัวตนด้วยบัญชีขององค์กร'", "gateSet('err','โหลดระบบเข้าสู่ระบบไม่สำเร็จ กรุณาโหลดหน้าใหม่'"],
  ['เปิดหน้านี้จาก claude.ai เพื่อใช้งานฐานข้อมูล', 'โหลดระบบไม่สำเร็จ กรุณาโหลดหน้าใหม่'],
  ["gateSet('err','บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งานระบบ กรุณาเข้าสู่ระบบ claude.ai ด้วยบัญชีองค์กร และขอสิทธิ์จาก HR'", "gateSet('err','บัญชีนี้ยังไม่ได้รับสิทธิ์ใช้งานระบบ กรุณาติดต่อ HR'"],
  ['ต้องเข้าสู่ระบบและได้รับแชร์หน้านี้ก่อนจึงจะใช้งานได้', 'ต้องเข้าสู่ระบบและได้รับสิทธิ์จาก HR ก่อนจึงจะใช้งานได้'],
  ["admin?'HR (Editor)'", "admin?'HR'"],
  ['family=Prompt:wght@600;700&display=swap', 'family=Prompt:wght@600;700&family=Inter:wght@400;500;600;700&display=swap'],
  ['<div class="brand"><img src="logo.png" alt="PENS" class="logo">ระบบประเมินพนักงาน</div>', '<div class="brand"><img src="logo.png" alt="PENS" class="logo"><span class="bt">ระบบประเมิน<em>พนักงาน</em></span></div>'],
  ['NURTURE</p></section>', 'NURTURE</p></section>\n  <div class="g-art" aria-hidden="true">' + ART + '</div>'],
  ['<main id="app"><div class="empty">กำลังโหลดข้อมูล…</div></main>', '<main id="app"><div class="skel" role="status" aria-label="กำลังโหลดข้อมูล…"><i class="l"></i><div class="row"><i></i><i></i><i></i><i></i></div><i class="l"></i><i class="b"></i></div></main>'],
  ['</head>', '<style id="pens-theme">\n' + THEME + '\n</style>\n</head>'],
  ['</title>', '</title>\n<meta http-equiv="Content-Security-Policy" content="' + CSP + '">\n<meta name="referrer" content="strict-origin-when-cross-origin">\n<meta name="robots" content="noindex,nofollow">\n<link rel="icon" href="pens.ico">\n<script src="fb.js"></script>'],
];
for (const [a, b] of R) {
  const hit = typeof a === 'string' ? html.includes(a) : a.test(html);
  if (!hit) { console.error('build: text not found ->', String(a).slice(0, 80)); process.exit(1); }
  html = html.replace(a, b);
}
if (/claude\.ai|บัญชี Claude/.test(html)) { console.error('build: Claude-specific text left'); process.exit(1); }
for (const f of ['logo.png', 'logo-full.jpg', 'pens.ico']) copyFileSync(SRC + f, 'public/' + f);
await build({ entryPoints: ['src/shim.js'], bundle: true, format: 'iife', minify: true, target: 'es2020', outfile: 'public/fb.js', legalComments: 'none', define: { __FIREBASE_CONFIG__: JSON.stringify(FB) } });
{ const h = (await import('node:crypto')).createHash('sha256').update(readFileSync('public/fb.js')).digest('hex').slice(0, 10);
  if (!html.includes('<script src="fb.js"')) { console.error('build: fb.js tag not found'); process.exit(1); }
  html = html.replace('<script src="fb.js"', `<script src="fb.js?v=${h}"`); }
writeFileSync('public/index.html', html);
writeFileSync('public/.nojekyll', '');
console.log(`build ok (${ENV}) ->`, new Date().toLocaleString('th-TH'));
