/* Content OS — workflow engine, task queue, agent gateway, policy gate, duplicate check.
   Pure logic: no DOM, no network. The app gives it an `exec` function per stage.
   Works in the browser (window.COSEngine) and in Node (module.exports) for tests. */
(function (root) {
'use strict';

/* ---------- stages ---------- */
// kind: ai = AI text provider, local = runs on the phone, human = a person decides,
//       ext = needs an outside tool (voice, video, upload…) — waits until one is configured or done by hand
const STAGES = [
  {k: 'research', n: 'রিসার্চ', kind: 'ai', cap: 'research'},
  {k: 'topic', n: 'টপিক বাছাই', kind: 'ai', cap: 'text'},
  {k: 'script', n: 'স্ক্রিপ্ট', kind: 'ai', cap: 'text'},
  {k: 'fact', n: 'তথ্য যাচাই', kind: 'ai', cap: 'analyze'},
  {k: 'review', n: 'স্ক্রিপ্ট রিভিউ', kind: 'human'},
  {k: 'voice', n: 'ভয়েস', kind: 'ext', cap: 'audio'},
  {k: 'visual', n: 'ছবি ও ভিডিও উপকরণ', kind: 'ext', cap: 'media'},
  {k: 'render', n: 'ভিডিও এডিট / রেন্ডার', kind: 'ext', cap: 'video'},
  {k: 'thumb', n: 'থাম্বনেইল', kind: 'ext', cap: 'image'},
  {k: 'title', n: 'টাইটেল', kind: 'ai', cap: 'text'},
  {k: 'desc', n: 'ডেসক্রিপশন', kind: 'ai', cap: 'text'},
  {k: 'tags', n: 'ট্যাগ ও হ্যাশট্যাগ', kind: 'ai', cap: 'text'},
  {k: 'policy', n: 'পলিসি চেক', kind: 'local'},
  {k: 'dup', n: 'ডুপ্লিকেট চেক', kind: 'local'},
  {k: 'approval', n: 'অনুমোদন', kind: 'human'},
  {k: 'upload', n: 'আপলোড', kind: 'ext', cap: 'upload'},
  {k: 'verify', n: 'আপলোড যাচাই', kind: 'local'},
  {k: 'analytics', n: 'অ্যানালিটিক্স', kind: 'local'}
];
const SK = Object.fromEntries(STAGES.map((s, i) => [s.k, {...s, i}]));
const STATUS = {
  QUEUED: 'লাইনে আছে', RUNNING: 'চলছে', WAITING: 'আপনার অপেক্ষায়', APPROVAL_REQUIRED: 'অনুমোদন লাগবে',
  COMPLETED: 'শেষ', FAILED: 'ব্যর্থ', CANCELLED: 'বাতিল', SKIPPED: 'বাদ দেওয়া', PAUSED: 'থামানো'
};
const MODES = {auto: 'পুরো অটো', approval: 'অনুমোদন লাগবে', manual: 'শুধু খসড়া (হাতে চালাও)'};
const BACKOFF = [60e3, 5 * 60e3, 15 * 60e3, 30 * 60e3];   // 1, 5, 15, 30 minutes
const MAX_TRIES = BACKOFF.length + 1;                      // first try + 4 retries, then FAILED
const LEASE = 4 * 60e3;                                    // a RUNNING stage older than this is recovered
const LOGS = 25;

const newStage = () => ({st: 'QUEUED', out: null, prov: '', t0: 0, t1: 0, cost: 0, err: '', tries: 0, next: 0, why: '', go: false, logs: []});
function newItem({id, ch, src, mode, sched, now}) {
  const stages = {};
  for (const s of STAGES) stages[s.k] = newStage();
  return {id, ch, src: src || {kind: 'today', v: ''}, mode: MODES[mode] ? mode : 'approval', st: 'QUEUED', paused: false,
    created: now, sched: sched || '', cid: 'c' + Number(id).toString(36), stages, fp: [], policy: null, dup: null};
}
function log(x, now, msg) { x.logs.push([now, String(msg).slice(0, 300)]); if (x.logs.length > LOGS) x.logs.splice(0, x.logs.length - LOGS); }
const done = st => st === 'COMPLETED' || st === 'SKIPPED';
function current(item) { for (const s of STAGES) if (!done(item.stages[s.k].st)) return s; return null; }
function itemStatus(item) {
  if (item.st === 'CANCELLED') return 'CANCELLED';
  const s = current(item);
  if (!s) return 'COMPLETED';
  if (item.paused) return 'PAUSED';
  return item.stages[s.k].st;
}
function progress(item) { return STAGES.filter(s => done(item.stages[s.k].st)).length / STAGES.length; }
function cost(item) { return STAGES.reduce((a, s) => a + (+item.stages[s.k].cost || 0), 0); }

/* Is there work the queue can do right now for this item? */
function runnable(item, now) {
  if (item.st === 'CANCELLED' || item.paused) return false;
  const s = current(item); if (!s) return false;
  const x = item.stages[s.k];
  if (x.st === 'RUNNING') return now - x.t0 > LEASE;      // stuck → recover
  return x.st === 'QUEUED' && now >= (x.next || 0);
}

/* Run one stage of one item. ctx = {now(), exec(stage, item) → result, notify(type, item, stage, msg)}
   exec returns one of: {done:{out, prov, cost}} {wait: reason} {approval: true} {skip: reason}
   exec throws → retry with backoff (error.fatal = no retry, error.cost = money already spent). */
async function step(item, ctx) {
  const now = ctx.now();
  if (!runnable(item, now)) return false;
  const s = current(item), x = item.stages[s.k];
  if (x.st === 'RUNNING') { log(x, now, 'সময় পার হয়ে আটকে ছিল — আবার লাইনে'); x.st = 'QUEUED'; x.err = 'timeout'; }
  if (item.mode === 'manual' && s.kind === 'ai' && !x.go) {
    x.st = 'WAITING'; x.why = 'manual'; log(x, now, 'খসড়া মোড — "চালাও" চাপলে চলবে'); item.st = itemStatus(item); return true;
  }
  x.st = 'RUNNING'; x.t0 = now; x.tries++; x.err = ''; x.why = ''; x.go = false;
  log(x, now, 'শুরু (চেষ্টা ' + x.tries + ')');
  item.st = itemStatus(item);
  try {
    const r = await ctx.exec(s, item) || {};
    const t = ctx.now();
    if (item.st === 'CANCELLED') { log(x, t, 'বাতিল হয়েছে — ফল রাখা হয়নি'); x.st = 'CANCELLED'; return true; }
    if (x.st !== 'RUNNING') return true;                      // changed by the user meanwhile
    if (r.done) {
      x.st = 'COMPLETED'; x.out = r.done.out ?? null; x.prov = r.done.prov || ''; x.cost = (+x.cost || 0) + (+r.done.cost || 0); x.t1 = t;
      log(x, t, 'শেষ' + (x.prov ? ' · ' + x.prov : ''));
    } else if (r.approval) { x.st = 'APPROVAL_REQUIRED'; x.t1 = t; log(x, t, 'অনুমোদনের অপেক্ষায়'); ctx.notify && ctx.notify('approval', item, s); }
    else if (r.skip) { x.st = 'SKIPPED'; x.why = String(r.skip); x.t1 = t; log(x, t, 'বাদ: ' + r.skip); }
    else { x.st = 'WAITING'; x.why = String(r.wait || 'manual'); log(x, t, 'অপেক্ষা: ' + x.why); ctx.notify && ctx.notify('wait', item, s); }
  } catch (e) {
    const t = ctx.now();
    x.err = String((e && e.message) || e).slice(0, 300); x.cost = (+x.cost || 0) + (+(e && e.cost) || 0);
    if (x.st !== 'RUNNING') return true;
    if ((e && e.fatal) || x.tries >= MAX_TRIES) {
      x.st = 'FAILED'; x.t1 = t; log(x, t, 'ব্যর্থ: ' + x.err);
      ctx.notify && ctx.notify('fail', item, s, x.err);
    } else {
      x.st = 'QUEUED'; x.next = t + BACKOFF[Math.min(x.tries - 1, BACKOFF.length - 1)];
      log(x, t, 'সমস্যা: ' + x.err + ' — ' + Math.round((x.next - t) / 60e3) + ' মিনিট পরে আবার চেষ্টা');
    }
  }
  item.st = itemStatus(item);
  return true;
}

/* Queue: run up to `limit` steps across items, oldest scheduled first. A lock stops two tabs/loops running at once. */
async function tick(items, ctx, limit = 3) {
  let n = 0;
  const order = items.slice().sort((a, b) => (a.sched || '').localeCompare(b.sched || '') || a.created - b.created);
  for (const it of order) {
    if (n >= limit) break;
    if (ctx.blocked && ctx.blocked(it)) continue;              // e.g. budget reached
    while (n < limit && runnable(it, ctx.now())) { await step(it, ctx); n++; }
  }
  return n;
}

/* ---------- manual override ---------- */
// Stages after an edited stage that must be redone. Never resets a finished upload (no duplicate uploads).
function invalidateAfter(item, k, now) {
  const from = SK[k].i, up = item.stages.upload;
  if (done(up.st) && up.out) return;
  for (const s of STAGES.slice(from + 1)) {
    if (s.k === 'upload') break;
    const x = item.stages[s.k];
    if (x.st !== 'QUEUED' && !(s.kind === 'ext' && x.prov === 'manual')) { x.st = 'QUEUED'; x.next = 0; x.tries = 0; x.err = ''; log(x, now, 'আগের ধাপ বদলেছে — আবার হবে'); }
  }
}
const ACTIONS = {
  edit(item, k, now, out) { const x = item.stages[k]; x.out = out; x.st = 'COMPLETED'; x.prov = x.prov || 'manual'; x.t1 = now; log(x, now, 'হাতে এডিট'); invalidateAfter(item, k, now); },
  regen(item, k, now) { const x = item.stages[k]; if (k === 'upload') throw new Error('আপলোড আবার করা যাবে না'); x.st = 'QUEUED'; x.tries = 0; x.next = 0; x.err = ''; x.go = true; log(x, now, 'আবার বানাও'); invalidateAfter(item, k, now); },
  retry(item, k, now) { const x = item.stages[k]; if (x.st !== 'FAILED' && x.st !== 'WAITING') return; x.st = 'QUEUED'; x.tries = 0; x.next = 0; x.go = true; log(x, now, 'হাতে আবার চেষ্টা'); },
  run(item, k, now) { const x = item.stages[k]; if (x.st === 'WAITING' || x.st === 'QUEUED') { x.st = 'QUEUED'; x.next = 0; x.go = true; log(x, now, 'চালাও'); } },
  skip(item, k, now) { if (k === 'approval' || k === 'policy') throw new Error('এই ধাপ বাদ দেওয়া যায় না'); const x = item.stages[k]; x.st = 'SKIPPED'; x.why = 'user'; log(x, now, 'হাতে বাদ'); },
  complete(item, k, now, out) { const x = item.stages[k]; x.out = out; x.st = 'COMPLETED'; x.prov = 'manual'; x.t1 = now; log(x, now, 'হাতে সম্পন্ন'); },
  approve(item, k, now) { const x = item.stages.approval; if (x.st !== 'APPROVAL_REQUIRED') return; if (item.policy && item.policy.level === 'BLOCKED') throw new Error('পলিসি চেক আটকে দিয়েছে — আগে ঠিক করুন'); x.st = 'COMPLETED'; x.prov = 'manual'; x.t1 = now; log(x, now, 'অনুমোদিত'); },
  reject(item, k, now) { const x = item.stages.approval; x.st = 'CANCELLED'; log(x, now, 'বাতিল করা হলো'); item.st = 'CANCELLED'; },
  cancel(item, k, now) { item.st = 'CANCELLED'; const s = current(item); if (s) { const x = item.stages[s.k]; if (!done(x.st)) { x.st = 'CANCELLED'; log(x, now, 'বাতিল'); } } },
  pause(item) { item.paused = true; },
  resume(item) { item.paused = false; }
};
function act(item, a, k, now, out) {
  if (!ACTIONS[a]) throw new Error('unknown action');
  if (item.st === 'CANCELLED' && a !== 'pause') throw new Error('এটা বাতিল হয়ে গেছে');
  ACTIONS[a](item, k, now, out);
  item.st = itemStatus(item);
}

/* ---------- agent gateway ---------- */
// USD per 1M tokens (in, out) — approximate, for estimates only. Free tiers count as 0.
const PRICE = {gemini: [0, 0], openrouter: [0, 0], groq: [0, 0], cerebras: [0, 0], mistral: [0, 0], huggingface: [0, 0],
  deepseek: [0.28, 0.42], openai: [0.15, 0.6], anthropic: [3, 15], custom: [0, 0]};
const tokens = s => Math.ceil(String(s || '').length / 3.5);
function estCost(prov, inText, outText) { const p = PRICE[prov] || [0, 0]; return (tokens(inText) * p[0] + tokens(outText) * p[1]) / 1e6; }
// order providers: the user's choice first, then by strategy; unhealthy ones (many recent fails) go last
function order(provs, strategy, preferred, health = {}) {
  const score = k => { const h = health[k] || {}; return (h.fail || 0) > 2 && (h.fail || 0) > (h.ok || 0) ? 1 : 0; };
  const cheap = k => (PRICE[k] || [0, 0])[1], fast = k => (health[k] || {}).ms || 5000;
  const L = provs.slice().sort((a, b) => score(a) - score(b) ||
    (strategy === 'cheapest' ? cheap(a) - cheap(b) : strategy === 'fastest' ? fast(a) - fast(b) : strategy === 'quality' ? cheap(b) - cheap(a) : 0));
  if (preferred && L.includes(preferred)) { L.splice(L.indexOf(preferred), 1); L.unshift(preferred); }
  return L;
}
function track(health, k, ok, ms, err, now) {
  const h = health[k] ||= {ok: 0, fail: 0, ms: 0, last: 0, err: ''};
  if (ok) { h.ok++; h.ms = h.ms ? Math.round(h.ms * 0.7 + ms * 0.3) : ms; h.fail = Math.max(0, h.fail - 1); }
  else { h.fail++; h.err = String(err || '').slice(0, 160); }
  h.last = now;
}
// try each provider in order; first success wins. Throws only when all fail.
async function gateway(provs, call, opt = {}) {
  const health = opt.health || {}, now = opt.now || Date.now, errs = [];
  if (!provs.length) { const e = new Error('কোনো AI যুক্ত নেই — AI ট্যাবে একটা ফ্রি চাবি বসান'); e.fatal = true; throw e; }
  for (const k of provs) {
    const t0 = now();
    try { const r = await call(k); track(health, k, true, now() - t0, '', now()); return {...r, prov: k, tried: errs}; }
    catch (e) { track(health, k, false, 0, e && e.message, now()); errs.push(k + ': ' + ((e && e.message) || e)); }
  }
  const e = new Error('সব AI ব্যর্থ — ' + errs.join(' | ')); throw e;
}

/* ---------- policy / safety gate ---------- */
const LV = ['PASS', 'WARNING', 'REVIEW_REQUIRED', 'BLOCKED'];
const worse = (a, b) => LV.indexOf(a) > LV.indexOf(b) ? a : b;
const CLAIMS = /\b(100%\s*(guaranteed|free|real)|guaranteed|miracle|cure[sd]?|get rich|overnight|secret they|doctors hate|you won'?t believe|not clickbait)\b|গ্যারান্টি|নিশ্চিত আয়|রাতারাতি|অলৌকিক|সব রোগ/i;
const SHORT = /\b(bit\.ly|tinyurl\.com|t\.co|goo\.gl|ow\.ly|is\.gd|cutt\.ly|rb\.gy|shorturl\.at)\b/i;
const SPAM = /(sub4sub|free (money|robux|v-?bucks|gift ?card)|click (the|this) link|whatsapp me|dm for)/i;
const linksIn = s => String(s || '').match(/\bhttps?:\/\/[^\s<>"')]+/gi) || [];
function policyCheck(c, brand = {}) {
  const title = String(c.title || '').trim(), desc = String(c.desc || ''), tags = String(c.tags || ''), script = String(c.script || '');
  const all = [title, desc, tags, script].join('\n'), issues = [];
  const add = (lvl, msg) => issues.push({lvl, msg});
  if (!title) add('BLOCKED', 'টাইটেল নেই');
  if (title.length > 100) add('BLOCKED', 'টাইটেল ১০০ অক্ষরের বেশি — YouTube নেবে না');
  if (/[<>]/.test(title + desc)) add('BLOCKED', 'টাইটেল/ডেসক্রিপশনে < বা > চিহ্ন — YouTube নেবে না');
  if (desc.length > 5000) add('BLOCKED', 'ডেসক্রিপশন ৫০০০ অক্ষরের বেশি');
  if (tags.length > 500) add('WARNING', 'ট্যাগ মোট ৫০০ অক্ষরের বেশি — কিছু বাদ যাবে');
  for (const w of splitList(brand.forbid)) if (w && all.toLowerCase().includes(w.toLowerCase())) add('BLOCKED', 'নিষিদ্ধ শব্দ আছে: ' + w);
  for (const w of splitList(brand.require)) if (w && !(desc + script).toLowerCase().includes(w.toLowerCase())) add('WARNING', 'দরকারি লেখা নেই: ' + w);
  if (CLAIMS.test(title + '\n' + desc)) add('REVIEW_REQUIRED', 'বিভ্রান্তিকর/অতিরঞ্জিত দাবি থাকতে পারে');
  if (SPAM.test(all)) add('REVIEW_REQUIRED', 'স্প্যামের মতো লেখা');
  const links = linksIn(desc);
  if (links.some(l => SHORT.test(l))) add('WARNING', 'ছোট করা (short) লিংক — সন্দেহজনক দেখায়');
  if (links.some(l => /^http:\/\//i.test(l) || /^https?:\/\/\d+\.\d+\.\d+\.\d+/i.test(l))) add('WARNING', 'অনিরাপদ লিংক (http বা IP)');
  if (links.length > 15) add('WARNING', 'অনেক বেশি লিংক');
  const letters = title.replace(/[^A-Za-z]/g, ''), caps = letters.replace(/[^A-Z]/g, '');
  if (letters.length >= 12 && caps.length / letters.length > 0.6) add('WARNING', 'টাইটেলে বেশি বড় হাতের অক্ষর');
  if (/[!?]{3,}/.test(title)) add('WARNING', 'টাইটেলে অনেক !!! বা ???');
  const words = norm(script).split(' ').filter(w => w.length > 3), freq = {};
  for (const w of words) freq[w] = (freq[w] || 0) + 1;
  const top = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
  if (words.length > 80 && top && top[1] / words.length > 0.06) add('WARNING', 'একই শব্দ বারবার: ' + top[0]);
  const sents = script.split(/[.!?।\n]+/).map(s => norm(s)).filter(s => s.length > 25), seen = new Set(); let rep = 0;
  for (const s of sents) { if (seen.has(s)) rep++; seen.add(s); }
  if (rep >= 2) add('WARNING', 'স্ক্রিপ্টে একই বাক্য ' + rep + ' বার');
  const unv = (String(c.fact || '').match(/\[X\]/g) || []).length, unsure = (String(c.fact || '').match(/\[\?\]/g) || []).length;
  if (unv) add('REVIEW_REQUIRED', 'তথ্য যাচাইয়ে ' + unv + 'টা ভুল দাবি পাওয়া গেছে');
  else if (unsure) add('WARNING', unsure + 'টা দাবি যাচাই করা যায়নি');
  if (/\b(copyright|©|all rights reserved)\b/i.test(script) || /\b(full movie|full episode|official music video)\b/i.test(title)) add('REVIEW_REQUIRED', 'কপিরাইট ঝুঁকির ইঙ্গিত');
  const level = issues.reduce((a, i) => worse(a, i.lvl), 'PASS');
  return {level, issues};
}
const splitList = s => String(s || '').split(/[,\n]/).map(x => x.trim()).filter(Boolean);

/* ---------- duplicate / similarity ---------- */
function norm(s) { return String(s || '').toLowerCase().normalize('NFC').replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim(); }
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); } return h >>> 0; }
// bottom-k MinHash of word 3-shingles: small to store, good enough to spot reused scripts
function fingerprint(text, k = 200) {
  const w = norm(text).split(' ').filter(Boolean), set = new Set();
  if (w.length < 3) { if (w.length) set.add(fnv(w.join(' '))); }
  else for (let i = 0; i + 3 <= w.length; i++) set.add(fnv(w.slice(i, i + 3).join(' ')));
  return [...set].sort((a, b) => a - b).slice(0, k);
}
function similarity(a, b) {
  if (!a || !b || !a.length || !b.length) return 0;
  const k = Math.min(a.length, b.length, 200), A = new Set(a), B = new Set(b);
  const uni = [...new Set([...a, ...b])].sort((x, y) => x - y).slice(0, k);
  return uni.filter(h => A.has(h) && B.has(h)).length / uni.length;
}
function titleSim(a, b) {
  const A = new Set(norm(a).split(' ').filter(Boolean)), B = new Set(norm(b).split(' ').filter(Boolean));
  if (!A.size || !B.size) return 0;
  let i = 0; for (const x of A) if (B.has(x)) i++;
  return i / (A.size + B.size - i);
}
// others: [{id, ch, title, fp}] from all channels
function dupCheck(item, title, others) {
  let best = {level: 'PASS', sim: 0, tsim: 0, with: null};
  for (const o of others) {
    if (o.id === item.id) continue;
    const sim = similarity(item.fp, o.fp), ts = titleSim(title, o.title), exact = norm(title) && norm(title) === norm(o.title);
    let lvl = 'PASS';
    if (exact || sim >= 0.8 || ts >= 0.9) lvl = 'REVIEW_REQUIRED';
    else if (sim >= 0.45 || ts >= 0.7) lvl = 'WARNING';
    if (LV.indexOf(lvl) > LV.indexOf(best.level) || (lvl === best.level && Math.max(sim, ts) > Math.max(best.sim, best.tsim)))
      best = {level: lvl, sim: Math.round(sim * 100), tsim: Math.round(ts * 100), with: {id: o.id, ch: o.ch, title: o.title, cross: o.ch !== item.ch}};
  }
  return best;
}

/* ---------- audit ---------- */
const SECRET = /(key|token|secret|pass|pin|auth)/i;
function audit(list, e, max = 500) {
  const clean = {}; for (const [k, v] of Object.entries(e)) if (!SECRET.test(k)) clean[k] = typeof v === 'string' ? v.slice(0, 200) : v;
  list.push(clean); if (list.length > max) list.splice(0, list.length - max);
  return clean;
}

const API = {STAGES, SK, STATUS, MODES, BACKOFF, MAX_TRIES, LEASE, PRICE, LV,
  newItem, current, itemStatus, progress, cost, runnable, step, tick, act, invalidateAfter,
  estCost, order, track, gateway, policyCheck, worse, fingerprint, similarity, titleSim, dupCheck, norm, audit, splitList};
if (typeof module === 'object' && module.exports) module.exports = API; else root.COSEngine = API;
})(typeof self !== 'undefined' ? self : this);
