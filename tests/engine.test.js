// Run: node --test tests/
const test = require('node:test'), assert = require('node:assert');
const E = require('../engine.js');

function clock(t = 1e12) { const c = () => c.t; c.t = t; return c; }
// exec that finishes every stage, except the ones in `special`
function fake(special = {}) {
  const calls = [];
  const exec = async (s, item) => { calls.push(s.k); if (special[s.k]) return special[s.k](s, item); return {done: {out: s.k + '-out', prov: 'mock', cost: 0.001}}; };
  return {exec, calls};
}
async function drain(item, ctx, max = 100) { let n = 0; while (E.runnable(item, ctx.now()) && n < max) { await E.step(item, ctx); n++; } return n; }

test('full pipeline in auto mode stops at upload (no tool) and never fakes an upload', async () => {
  const now = clock(), {exec} = fake({upload: () => ({wait: 'config'}), approval: () => ({done: {out: 'auto'}}), review: () => ({skip: 'auto'})});
  const it = E.newItem({id: 1, ch: 1, mode: 'auto', now: now()});
  await drain(it, {now, exec});
  assert.equal(E.current(it).k, 'upload');
  assert.equal(it.stages.upload.st, 'WAITING');
  assert.equal(it.st, 'WAITING');
  assert.equal(it.stages.upload.out, null);
});

test('retry with backoff 1/5/15/30 min, then FAILED and notified; manual retry recovers', async () => {
  const now = clock(); let fails = 0; const notes = [];
  const ctx = {now, notify: (t, i, s) => notes.push(t + ':' + s.k), exec: async s => { if (s.k === 'research' && fails < 99) { fails++; throw new Error('boom'); } return {done: {out: 1}}; }};
  const it = E.newItem({id: 2, ch: 1, now: now()});
  await E.step(it, ctx);
  const x = it.stages.research;
  assert.equal(x.st, 'QUEUED'); assert.equal(x.next - now(), 60e3);
  assert.equal(await E.step(it, ctx), false, 'not before backoff');
  for (const wait of [60e3, 5 * 60e3, 15 * 60e3]) { now.t += wait; await E.step(it, ctx); }
  assert.equal(x.next - now(), 30 * 60e3);
  now.t += 30 * 60e3; await E.step(it, ctx);
  assert.equal(x.st, 'FAILED'); assert.equal(x.tries, 5); assert.deepEqual(notes, ['fail:research']);
  assert.ok(x.logs.length > 0 && x.err === 'boom', 'logs kept');
  fails = 99; E.act(it, 'retry', 'research', now());
  await E.step(it, ctx);
  assert.equal(x.st, 'COMPLETED');
});

test('fatal error fails at once', async () => {
  const now = clock(), it = E.newItem({id: 3, ch: 1, now: now()});
  await E.step(it, {now, exec: async () => { const e = new Error('no AI'); e.fatal = true; throw e; }});
  assert.equal(it.stages.research.st, 'FAILED');
});

test('stuck RUNNING stage (app closed mid-run) is recovered after the lease', async () => {
  const now = clock(), it = E.newItem({id: 4, ch: 1, now: now()});
  it.stages.research.st = 'RUNNING'; it.stages.research.t0 = now();
  assert.equal(E.runnable(it, now()), false);
  now.t += E.LEASE + 1;
  await E.step(it, {now, exec: async () => ({done: {out: 'ok'}})});
  assert.equal(it.stages.research.st, 'COMPLETED');
});

test('a finished upload is never redone by edit/regenerate (no duplicate uploads)', async () => {
  const now = clock(), it = E.newItem({id: 5, ch: 1, now: now()});
  for (const s of E.STAGES) { if (s.k === 'verify') break; it.stages[s.k].st = 'COMPLETED'; }
  it.stages.upload.out = {url: 'https://youtu.be/abc', vid: 'abc'};
  E.act(it, 'edit', 'title', now(), 'new title');
  assert.equal(it.stages.upload.st, 'COMPLETED');
  assert.equal(it.stages.policy.st, 'COMPLETED', 'nothing re-run after an upload');
  assert.throws(() => E.act(it, 'regen', 'upload', now()));
});

test('editing the script re-runs later AI and checks, keeps manual outside work', async () => {
  const now = clock(), it = E.newItem({id: 6, ch: 1, now: now()});
  for (const s of E.STAGES) { if (s.k === 'upload') break; it.stages[s.k].st = 'COMPLETED'; }
  it.stages.voice.prov = 'manual';
  E.act(it, 'edit', 'script', now(), 'better script');
  assert.equal(it.stages.script.out, 'better script');
  assert.equal(it.stages.fact.st, 'QUEUED');
  assert.equal(it.stages.title.st, 'QUEUED');
  assert.equal(it.stages.policy.st, 'QUEUED');
  assert.equal(it.stages.voice.st, 'COMPLETED');
  assert.equal(E.current(it).k, 'fact');
});

test('approval: blocked content cannot be approved; reject cancels', () => {
  const now = clock(), it = E.newItem({id: 7, ch: 1, now: now()});
  it.stages.approval.st = 'APPROVAL_REQUIRED'; it.policy = {level: 'BLOCKED'};
  assert.throws(() => E.act(it, 'approve', 'approval', now()));
  it.policy = {level: 'WARNING'}; E.act(it, 'approve', 'approval', now());
  assert.equal(it.stages.approval.st, 'COMPLETED');
  const it2 = E.newItem({id: 8, ch: 1, now: now()}); it2.stages.approval.st = 'APPROVAL_REQUIRED';
  E.act(it2, 'reject', 'approval', now());
  assert.equal(it2.st, 'CANCELLED');
  assert.equal(E.runnable(it2, now()), false);
  assert.throws(() => E.act(it2, 'approve', 'approval', now()));
  assert.throws(() => E.act(it, 'skip', 'approval', now()), 'approval cannot be skipped');
});

test('cancel during a run drops the result; pause stops the queue', async () => {
  const now = clock(), it = E.newItem({id: 9, ch: 1, now: now()});
  await E.step(it, {now, exec: async (s, item) => { E.act(item, 'cancel', null, now()); return {done: {out: 'late'}}; }});
  assert.equal(it.st, 'CANCELLED'); assert.equal(it.stages.research.out, null);
  const it2 = E.newItem({id: 10, ch: 1, now: now()}); E.act(it2, 'pause', null, now());
  assert.equal(E.runnable(it2, now()), false); assert.equal(it2.st, 'PAUSED');
  E.act(it2, 'resume', null, now()); assert.equal(E.runnable(it2, now()), true);
});

test('manual/draft mode waits for "run" on AI stages', async () => {
  const now = clock(), {exec, calls} = fake(), it = E.newItem({id: 11, ch: 1, mode: 'manual', now: now()});
  await E.step(it, {now, exec});
  assert.equal(it.stages.research.st, 'WAITING'); assert.equal(calls.length, 0);
  E.act(it, 'run', 'research', now()); await E.step(it, {now, exec});
  assert.equal(it.stages.research.st, 'COMPLETED');
});

test('tick respects the limit and a budget block', async () => {
  const now = clock(), {exec} = fake();
  const a = E.newItem({id: 12, ch: 1, now: now()}), b = E.newItem({id: 13, ch: 2, now: now() + 1});
  assert.equal(await E.tick([a, b], {now, exec}, 3), 3);
  assert.equal(await E.tick([a, b], {now, exec, blocked: () => true}, 3), 0);
});

test('gateway falls back to the next provider and records health; all-fail throws', async () => {
  const health = {}, now = clock();
  const r = await E.gateway(['a', 'b'], async k => { if (k === 'a') throw new Error('down'); return {text: 'hi'}; }, {health, now});
  assert.equal(r.prov, 'b'); assert.equal(health.a.fail, 1); assert.equal(health.b.ok, 1);
  await assert.rejects(E.gateway(['a'], async () => { throw new Error('x'); }, {health, now}), /সব AI ব্যর্থ/);
  await assert.rejects(E.gateway([], async () => ({})), e => e.fatal);
  assert.deepEqual(E.order(['openai', 'gemini', 'anthropic'], 'cheapest'), ['gemini', 'openai', 'anthropic']);
  assert.deepEqual(E.order(['openai', 'gemini'], 'cheapest', 'openai'), ['openai', 'gemini']);
  assert.ok(E.estCost('anthropic', 'x'.repeat(3500), 'y'.repeat(3500)) > 0);
  assert.equal(E.estCost('gemini', 'x'.repeat(3500), ''), 0);
});

test('policy gate levels', () => {
  assert.equal(E.policyCheck({title: 'The lost city of Ubar', desc: 'A short documentary.', script: 'Long ago...'}).level, 'PASS');
  assert.equal(E.policyCheck({title: '', desc: ''}).level, 'BLOCKED');
  assert.equal(E.policyCheck({title: 'x'.repeat(101)}).level, 'BLOCKED');
  assert.equal(E.policyCheck({title: 'ok <b>'}).level, 'BLOCKED');
  assert.equal(E.policyCheck({title: 'Guaranteed cure for everything'}).level, 'REVIEW_REQUIRED');
  assert.equal(E.policyCheck({title: 'Nice video', desc: 'see https://bit.ly/abc'}).level, 'WARNING');
  assert.equal(E.policyCheck({title: 'THIS IS THE CRAZIEST THING EVER'}).level, 'WARNING');
  assert.equal(E.policyCheck({title: 'Story', desc: 'buy now'}, {forbid: 'buy now'}).level, 'BLOCKED');
  assert.equal(E.policyCheck({title: 'Story', desc: 'x'}, {require: 'Subscribe'}).level, 'WARNING');
  assert.equal(E.policyCheck({title: 'Story', fact: '[OK] a\n[X] b'}).level, 'REVIEW_REQUIRED');
  assert.equal(E.policyCheck({title: 'রাতারাতি ধনী হওয়ার উপায়'}).level, 'REVIEW_REQUIRED');
});

test('duplicate check finds reused scripts across channels, including Bengali', () => {
  const s1 = 'প্রাচীন মিশরের পিরামিড কীভাবে তৈরি হয়েছিল তা আজও এক রহস্য বিজ্ঞানীরা অনেক তত্ত্ব দিয়েছেন কিন্তু নিশ্চিত উত্তর এখনো মেলেনি';
  const a = {id: 1, ch: 1, fp: E.fingerprint(s1)}, b = {id: 2, ch: 2, title: 'পিরামিডের রহস্য', fp: E.fingerprint(s1 + ' আরও একটু')};
  const c = {id: 3, ch: 1, title: 'Ocean animals', fp: E.fingerprint('whales dolphins and sharks live in the deep blue ocean far away')};
  const r = E.dupCheck(a, 'নতুন টাইটেল', [b, c]);
  assert.equal(r.level, 'REVIEW_REQUIRED'); assert.equal(r.with.id, 2); assert.equal(r.with.cross, true);
  assert.equal(E.dupCheck(c, 'Ocean animals!', [{id: 9, ch: 1, title: 'ocean animals', fp: []}]).level, 'REVIEW_REQUIRED', 'same title');
  assert.equal(E.dupCheck(c, 'Volcano facts', [a]).level, 'PASS');
  assert.ok(E.similarity(E.fingerprint(s1), E.fingerprint(s1)) === 1);
});

test('audit log never stores secrets', () => {
  const L = [];
  const e = E.audit(L, {act: 'connect', target: 'ai', apiKey: 'sk-123', token: 'x', pin: '1234', res: 'ok'});
  assert.deepEqual(Object.keys(e).sort(), ['act', 'res', 'target']);
  for (let i = 0; i < 600; i++) E.audit(L, {act: 'x'});
  assert.equal(L.length, 500);
});
