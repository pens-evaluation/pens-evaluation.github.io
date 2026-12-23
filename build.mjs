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
  ['</title>', '</title>\n<meta http-equiv="Content-Security-Policy" content="' + CSP + '">\n<meta name="referrer" content="strict-origin-when-cross-origin">\n<meta name="robots" content="noindex,nofollow">\n<link rel="icon" href="pens.ico">\n<script src="fb.js"></script>'],
];
for (const [a, b] of R) {
  const hit = typeof a === 'string' ? html.includes(a) : a.test(html);
  if (!hit) { console.error('build: text not found ->', String(a).slice(0, 80)); process.exit(1); }
  html = html.replace(a, b);
}
if (/claude\.ai|บัญชี Claude/.test(html)) { console.error('build: Claude-specific text left'); process.exit(1); }
writeFileSync('public/index.html', html);
for (const f of ['logo.png', 'logo-full.jpg', 'pens.ico']) copyFileSync(SRC + f, 'public/' + f);
await build({ entryPoints: ['src/shim.js'], bundle: true, format: 'iife', minify: true, target: 'es2020', outfile: 'public/fb.js', legalComments: 'none', define: { __FIREBASE_CONFIG__: JSON.stringify(FB) } });
writeFileSync('public/.nojekyll', '');
console.log(`build ok (${ENV}) ->`, new Date().toLocaleString('th-TH'));
