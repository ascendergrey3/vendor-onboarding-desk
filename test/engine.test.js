// Unit tests for the rules engine (SPEC section 14). Run: node --test test/
const test = require('node:test');
const assert = require('node:assert/strict');
const V = require('../engine.js');

const TODAY = V.todayYMD();
const SAMPLES = V.samples(TODAY);
const run = sub => V.runAll(sub, { today: TODAY });
const clone = o => JSON.parse(JSON.stringify(o));
const findings = r => r.ctx.stages.flatMap(s => s.findings);

test('GSTIN 27AAPFU0939F1ZV is valid; changing the last character fails with checksum', () => {
  assert.deepEqual(V.validateGSTIN('27AAPFU0939F1ZV'), { ok: true });
  assert.equal(V.validateGSTIN('27AAPFU0939F1ZW').reason, 'checksum');
});

test('IBANs validate with mod-97; a changed last digit fails', () => {
  for (const i of ['DE89370400440532013000', 'GB82WEST12345698765432', 'CY17002001280000001200527600', 'GB29NWBK60161331926819']) {
    assert.equal(V.validateIBAN(i).ok, true, i);
  }
  assert.equal(V.validateIBAN('DE89370400440532013001').ok, false);
  assert.equal(V.validateIBAN('DE8937040044053201300').reason, 'length');
});

test('ABA routing checksum', () => {
  for (const r of ['021000021', '026009593', '042000314']) assert.equal(V.validateABA(r).ok, true, r);
  assert.equal(V.validateABA('021000022').ok, false);
});

test('name similarity thresholds', () => {
  assert.ok(V.nameScore('Acme Industrial Supplies Pvt Ltd', 'ACME INDUSTRIAL SUPPLY PRIVATE LIMITED') >= 0.93);
  assert.ok(V.nameScore('Rohan Anil Deshmukh', 'ROHAN A DESHMUKH') >= 0.93);
  assert.ok(V.nameScore('Rhine Valley Trading GmbH', 'Nexus Global Holdings Ltd') < 0.84);
  const c = V.nameScore('Crimson Tide Maritime FZE', 'Crimson Tyde Maritime Ltd');
  assert.ok(c >= 0.88 && c < 0.995, String(c));
});

for (const s of SAMPLES) {
  test(`scenario ${s.label} ${s.title} -> ${s.expect.status} / ${s.expect.risk} / ${s.expect.rule}`, () => {
    const r = run(clone(s.sub));
    assert.equal(r.decision.status, s.expect.status);
    assert.equal(r.decision.risk, s.expect.risk);
    assert.equal(r.decision.rule, s.expect.rule);
  });
}

test('scenario 3 asks the vendor for exactly 6 things', () => {
  const r = run(clone(SAMPLES.find(s => s.key === 's3').sub));
  assert.equal(r.message.kind, 'fix-list');
  assert.equal(r.message.asks.length, 6);
});

test('E1 has exactly one info finding, under the sole-proprietor rule', () => {
  const r = run(clone(SAMPLES.find(s => s.key === 'e1').sub));
  const info = findings(r).filter(f => f.sev === 'info');
  assert.equal(info.length, 1);
  assert.equal(info[0].rule, 'sole-proprietor');
});

test('E2 message goes to the address on file, is not polishable, and has the callback task', () => {
  const r = run(clone(SAMPLES.find(s => s.key === 'e2').sub));
  assert.equal(r.message.to, 'ap@marlowfinch.com');
  assert.equal(r.message.polishable, false);
  assert.ok(r.decision.tasks.some(t => t.rule === 'bank-change' && t.text.includes('+1 312 555 0142')));
  assert.ok(!r.decision.tasks.some(t => t.text.includes('0199')), 'callback must not use the submitted number');
});

test('E3 rejection message contains no reasons', () => {
  const r = run(clone(SAMPLES.find(s => s.key === 'e3').sub));
  assert.equal(r.message.kind, 'rejection');
  assert.equal(r.message.polishable, false);
  for (const w of ['bank', 'tax', 'gmail', 'cyprus', 'nexus', 'risk', 'name']) assert.ok(!r.message.body.toLowerCase().includes(w), w);
});

test('E4 message is generic and has a compliance task', () => {
  const r = run(clone(SAMPLES.find(s => s.key === 'e4').sub));
  assert.equal(r.message.kind, 'review-generic');
  assert.ok(!/watch|match|tide/i.test(r.message.body));
  assert.ok(r.decision.tasks.some(t => t.rule === 'watchlist-fuzzy'));
});

test('a bank account that belongs to another master vendor produces a hold', () => {
  const sub = clone(SAMPLES[1].sub);
  sub.bank_account = '000123456789';
  sub.docs.bank_proof.ref_on_doc = '000123456789';
  const r = run(sub);
  assert.ok(findings(r).some(f => f.sev === 'hold' && f.rule === 'shared-account'));
  assert.equal(r.decision.status, 'pending');
});

test('an exact watchlist name is rejected under R1', () => {
  const sub = clone(SAMPLES[1].sub);
  sub.legal_name = 'Volkov Aerospace Trading LLC';
  const r = run(sub);
  assert.equal(r.decision.status, 'rejected');
  assert.equal(r.decision.rule, 'R1');
  assert.equal(r.message.kind, 'rejection');
});

test('an unsupported country (FR) is pending with a hold', () => {
  const sub = clone(SAMPLES[1].sub);
  sub.country = 'FR'; sub.bank_country = 'FR';
  sub.tax_id = 'FR40303265045'; sub.bank_account = 'FR1420041010050500013M02606'; sub.bank_code = '';
  sub.docs.bank_proof.ref_on_doc = 'FR1420041010050500013M02606';
  sub.contact_phone = '+33 1 55 50 12 34';
  const r = run(sub);
  assert.equal(r.decision.status, 'pending');
  assert.ok(findings(r).some(f => f.sev === 'hold' && f.rule === 'unsupported-country'));
});

test('an expired tax certificate is pending', () => {
  const sub = clone(SAMPLES[0].sub);
  sub.docs.tax_cert.expiry = V.addDays(TODAY, -1);
  const r = run(sub);
  assert.equal(r.decision.status, 'pending');
  assert.ok(findings(r).some(f => f.rule === 'doc-expired'));
});

test('empty and junk submissions do not throw and still decide', () => {
  for (const x of [{}, null, undefined, [], 'text', 42, { docs: 'x' }, { legal_name: { a: 1 } }]) {
    const r = run(x);
    assert.ok(['approved', 'pending', 'rejected'].includes(r.decision.status));
    assert.notEqual(r.decision.status, 'approved');
  }
});

test('existing vendor with a hard stop is held, never auto-rejected', () => {
  const sub = clone(SAMPLES.find(s => s.key === 'e2').sub);
  sub.bank_account_holder = 'Volkov Aerospace Trading LLC';
  const r = run(sub);
  assert.equal(r.decision.status, 'pending');
  assert.match(r.decision.headline, /never auto-rejected/);
});

test('stored record masks account and PAN', () => {
  const r = run(clone(SAMPLES[0].sub));
  const rec = V.buildRecord({ id: 'R-0001', ts: 0, ctx: r.ctx, decision: r.decision, message: r.message });
  const json = JSON.stringify(rec);
  assert.ok(!json.includes('50200012345678'));
  assert.ok(!json.includes('AABCK4821F"'));
  assert.equal(rec.submission.bank_account, '••••5678');
  assert.ok(!findings(r).some(f => (f.detail + f.title).includes('AABCK4821F') && !(f.detail + f.title).includes('27AABCK4821F')));
});

test('polish guardrails', () => {
  const r = run(clone(SAMPLES[0].sub));
  const m = r.message;
  assert.equal(V.checkPolish(`Subject: Welcome\n\nDear Meera, welcome. Your vendor ID is ${m.vendorId}. Please quote it on invoices.`, m).ok, true);
  assert.equal(V.checkPolish('Subject: Welcome\n\nDear Meera, welcome aboard, please quote your ID on invoices.', m).ok, false);
  assert.equal(V.checkPolish(`Subject: Hi\n\nYou passed our sanctions screening. ID ${m.vendorId}.`, m).ok, false);
  const r3 = run(clone(SAMPLES[2].sub));
  const short = 'Subject: Items needed\n\nPlease send:\n1. PAN\n2. IFSC\n\nThanks for your help with this.';
  assert.equal(V.checkPolish(short, r3.message).ok, false);
});

test('fallback email parser extracts fields and runs through the rules', () => {
  const sub = V.parseEmailFallback(V.sampleEmail());
  assert.equal(sub.legal_name, 'Lotus Leaf Textiles Private Limited');
  assert.equal(sub.contact_email, 'anjali@lotusleaftextiles.in');
  assert.equal(sub.contact_phone, '+91 421 555 0147');
  assert.equal(sub.entity_type, 'company');
  assert.ok(sub.docs.bank_proof.attached && sub.docs.declaration.attached);
  const r = run(sub);
  assert.equal(r.decision.status, 'pending');
  assert.ok(findings(r).some(f => f.rule === 'doc-unread'));
});
