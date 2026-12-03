/* Vendor Desk: UI. The rules live in engine.js (window.VOD). */
{
  const V = window.VOD;
  const $ = (s, r) => (r || document).querySelector(s);
  const esc = v => String(v == null ? '' : v).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const clone = o => JSON.parse(JSON.stringify(o));
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const fmtMs = ms => (ms == null ? '' : ms < 1 ? `${ms.toFixed(2)} ms` : ms < 1000 ? `${ms.toFixed(1)} ms` : `${(ms / 1000).toFixed(1)} s`);
  const plural = (n, a, b) => `${n} ${n === 1 ? a : (b || a + 's')}`;

  const SAMPLES = V.samples(V.todayYMD());
  const STATE_LABEL = { wait: 'Waiting', run: 'Running', passed: 'Passed', attention: 'Needs attention', review: 'Review', rejected: 'Rejected', approved: 'Approved', pending: 'Pending' };
  const KIND = { welcome: 'Welcome email with vendor ID', 'fix-list': 'List of what the vendor must send', 'review-generic': 'Generic "under review" note', 'update-callback': 'Call-back notice to the contact on file', rejection: 'Generic decline, no reasons' };
  const DOC_TITLE = { tax_cert: 'Tax registration certificate', bank_proof: 'Bank proof', incorporation: 'Certificate of incorporation', declaration: 'Signed declaration' };
  const GROUPS = [
    ['Company', [['legal_name', 'Legal name', 'wide'], ['trading_name', 'Trading name'], ['entity_type', 'Entity type', 'select'], ['country', 'Country', 'country', 'ISO-2'], ['owner_name', 'Owner name', '', 'sole proprietors'], ['address', 'Address', 'wide'], ['existing_vendor_id', 'Existing vendor ID', 'wide', 'only for a change to an existing vendor']]],
    ['Contact', [['contact_name', 'Contact name'], ['contact_phone', 'Phone'], ['contact_email', 'Email'], ['website', 'Website']]],
    ['Tax', [['tax_id', 'Tax ID', '', 'GSTIN, EIN, USt-IdNr, VAT'], ['pan', 'PAN', '', 'India only']]],
    ['Bank', [['bank_account_holder', 'Account holder', 'wide'], ['bank_name', 'Bank name'], ['bank_country', 'Bank country', 'country', 'ISO-2'], ['bank_account', 'Account number or IBAN', 'wide'], ['bank_code', 'Bank code', 'wide', 'IFSC, ABA routing or BIC']]],
  ];

  /* ---------------- storage ---------------- */
  const KEY = 'vod.runs.v1';
  let memRuns = [];
  function loadRuns() { try { const x = JSON.parse(localStorage.getItem(KEY) || '[]'); return Array.isArray(x) ? x : []; } catch (e) { return memRuns; } }
  function saveRuns() { runs = runs.slice(0, 300); try { localStorage.setItem(KEY, JSON.stringify(runs)); } catch (e) { memRuns = runs; } }
  let runs = loadRuns();
  const fullSubs = new Map(); // run id -> unmasked submission, this session only (for Edit and resubmit)
  function nextId() {
    const n = runs.reduce((m, r) => Math.max(m, parseInt(String(r.id).slice(2), 10) || 0), 0) + 1;
    return 'R-' + String(n).padStart(4, '0');
  }

  /* ---------------- state ---------------- */
  function normDraft(d) {
    const e = V.emptySubmission();
    const o = Object.assign(e, d && typeof d === 'object' && !Array.isArray(d) ? d : {});
    const docs = d && d.docs && typeof d.docs === 'object' ? d.docs : {};
    o.docs = {};
    for (const k of V.DOCS) o.docs[k] = Object.assign({ attached: false, name_on_doc: '', ref_on_doc: '', expiry: '' }, docs[k] && typeof docs[k] === 'object' ? docs[k] : {});
    return o;
  }
  const state = { scenario: 's1', draft: normDraft(clone(SAMPLES[0].sub)), dirty: false, mode: 'form', pace: 'demo', ai: 'on', busy: false, parentId: null, filter: 'all', q: '', lastFocus: null };

  /* ---------------- AI (Claude via the artifact's sample capability) ---------------- */
  let samplerP = null;
  function sampler() {
    if (!samplerP) samplerP = (async () => {
      for (let i = 0; i < 15 && !(window.claude && typeof window.claude.use === 'function'); i++) await sleep(100);
      if (!(window.claude && typeof window.claude.use === 'function')) return null;
      try { return await window.claude.use('sample'); } catch (e) { return null; }
    })();
    return samplerP;
  }
  function withTimeout(p, ms, onTimeout) {
    let t;
    return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => { if (onTimeout) onTimeout(); rej({ code: 'timeout', message: `no answer within ${ms / 1000} s` }); }, ms); })]).finally(() => clearTimeout(t));
  }
  async function polish(msg, ai) {
    const m = Object.assign({}, msg);
    if (!m.polishable) { m.model_note = 'The model is never used for this kind of message.'; return m; }
    if (ai === 'off') { m.model_note = 'AI assist is off.'; return m; }
    if (ai === 'batch') { m.model_note = 'Batch run, so the template was used.'; return m; }
    const t0 = performance.now();
    try {
      if (ai === 'fail') throw { code: 'forced failure' };
      const s = await withTimeout(sampler(), 3000);
      if (!s) { m.model_note = 'No AI model is connected here, so the template was used.'; return m; }
      const ac = new AbortController();
      const res = await withTimeout(s(V.polishPrompt(m), { signal: ac.signal, modelTier: 'quick', cache: false }), 15000, () => ac.abort());
      m.model_ms = performance.now() - t0;
      const chk = V.checkPolish(res && res.text, m);
      if (!chk.ok) { m.model_note = `Claude's version failed a guardrail (${chk.reason}), so the template was used.`; return m; }
      return Object.assign(m, { subject: chk.subject, body: chk.body, drafted_by: 'model', template_body: msg.body, model_note: `Polished by Claude in ${fmtMs(m.model_ms)}; passed every guardrail.` });
    } catch (e) {
      m.model_note = `Model call failed (${(e && (e.code || e.message)) || 'error'}), so the template was used.`;
      return m;
    }
  }
  function parseJSONLoose(t) {
    if (!t) return null;
    const s = String(t).replace(/```(json)?/g, '');
    const a = s.indexOf('{'), b = s.lastIndexOf('}');
    if (a < 0 || b <= a) return null;
    try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
  }

  /* ---------------- routing ---------------- */
  function route() {
    const v = (location.hash || '#run').slice(1);
    const name = ['run', 'history', 'how'].includes(v) ? v : 'run';
    for (const id of ['run', 'history', 'how']) $('#v-' + id).classList.toggle('on', id === name);
    document.querySelectorAll('nav.tabs a').forEach(a => { if (a.dataset.v === name) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    if (name === 'history') renderHistory();
  }

  /* ---------------- scenario list + editor ---------------- */
  function renderScenarios() {
    $('#scns').innerHTML = SAMPLES.map(s => `<button type="button" class="scn" data-s="${s.key}" aria-pressed="${state.scenario === s.key}">
      <span class="lb">${s.label}</span><span class="tt">${esc(s.title)}</span>
      <span class="ex">Expect ${s.expect.status} · risk ${s.expect.risk} · ${s.expect.rule}</span></button>`).join('');
  }
  function loadSample(key) {
    const s = SAMPLES.find(x => x.key === key);
    state.scenario = key; state.draft = normDraft(clone(s.sub)); state.dirty = false; state.parentId = null;
    hideBanner(); renderScenarios(); refreshEditor(); idleLine();
  }
  function fieldHTML([k, label, kind, hint]) {
    const v = state.draft[k] == null ? '' : String(state.draft[k]);
    const cls = `f${kind === 'wide' ? ' w' : ''}`;
    const lab = `${label}${hint ? ` <small>${esc(hint)}</small>` : ''}`;
    if (kind === 'select') {
      const opts = [['', 'Not given'], ['company', 'Company'], ['partnership', 'Partnership'], ['sole_proprietor', 'Sole proprietor']];
      if (v && !opts.some(o => o[0] === v)) opts.push([v, v]);
      return `<label class="${cls}" for="f-${k}">${lab}<select id="f-${k}" data-k="${k}">${opts.map(([a, b]) => `<option value="${esc(a)}"${a === v ? ' selected' : ''}>${esc(b)}</option>`).join('')}</select></label>`;
    }
    return `<label class="${cls}" for="f-${k}">${lab}<input type="text" id="f-${k}" data-k="${k}" value="${esc(v)}"${kind === 'country' ? ' list="cc"' : ''}></label>`;
  }
  function docHTML(k) {
    const x = state.draft.docs[k];
    const inp = (f, label, hint) => `<label class="f${f === 'name_on_doc' ? ' w' : ''}" for="d-${k}-${f}">${label}${hint ? ` <small>${hint}</small>` : ''}<input type="text" id="d-${k}-${f}" data-d="${k}" data-f="${f}" value="${esc(x[f])}"></label>`;
    return `<div class="doc"${x.attached ? '' : ' data-off'}><label class="chk"><input type="checkbox" id="d-${k}-attached" data-d="${k}" data-f="attached"${x.attached ? ' checked' : ''}>${DOC_TITLE[k]} attached</label>
      ${inp('name_on_doc', 'Name on document')}${inp('ref_on_doc', 'Reference shown')}${inp('expiry', 'Expiry', 'YYYY-MM-DD')}</div>`;
  }
  function renderForm() {
    $('#form').innerHTML = GROUPS.map(([t, fs]) => `<fieldset><legend>${t}</legend>${fs.map(fieldHTML).join('')}</fieldset>`).join('') +
      `<fieldset style="display:block"><legend>Documents, as read from the files</legend><div class="docs">${V.DOCS.map(docHTML).join('')}</div></fieldset>
       <datalist id="cc">${['IN', 'US', 'DE', 'GB', 'FR', 'CY', 'AE', 'SG', 'NL'].map(c => `<option value="${c}">`).join('')}</datalist>`;
  }
  function refreshEditor() {
    if (state.mode === 'form') renderForm();
    if (state.mode === 'json') { $('#json').value = JSON.stringify(state.draft, null, 2); $('#jsonErr').hidden = true; }
    $('#runTitle').textContent = state.draft.legal_name || state.draft.trading_name || 'Unnamed vendor';
  }
  function readJSON() {
    const err = $('#jsonErr');
    let obj;
    try { obj = JSON.parse($('#json').value); }
    catch (e) { err.textContent = `This is not valid JSON, so nothing was run. ${e.message}`; err.hidden = false; return false; }
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) { err.textContent = 'The JSON must be an object like {"legal_name": "...", ...}. Nothing was run.'; err.hidden = false; return false; }
    err.hidden = true;
    const next = normDraft(obj);
    if (JSON.stringify(next) !== JSON.stringify(state.draft)) state.dirty = true;
    state.draft = next;
    return true;
  }
  function setMode(m) {
    if (state.mode === 'json' && m !== 'json' && !readJSON()) return;
    state.mode = m;
    document.querySelectorAll('#modes button').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.m === m)));
    $('#form').hidden = m !== 'form'; $('#jsonBox').hidden = m !== 'json'; $('#emailBox').hidden = m !== 'email';
    refreshEditor();
  }
  function showBanner(html) { const b = $('#banner'); b.className = 'banner'; b.innerHTML = html + ' <button type="button" class="btn sm" id="bannerX">Dismiss</button>'; b.hidden = false; }
  function hideBanner() { $('#banner').hidden = true; }

  /* ---------------- the line (run view) ---------------- */
  function fdHTML(f) {
    return `<li class="fd"><span class="pill p-${f.sev}">${f.sev}</span><span class="t">${esc(f.title)}</span><span class="rk">${f.risk ? '+' + f.risk : ''}</span>
      <span class="d">${esc(f.detail)}</span>${f.ask ? `<span class="x"><b>Vendor ask:</b> ${esc(f.ask)}</span>` : ''}${f.task ? `<span class="x"><b>Internal task:</b> ${esc(f.task)}</span>` : ''}</li>`;
  }
  function findingsBody(fs) {
    const issues = fs.filter(f => f.sev !== 'pass'), passes = fs.filter(f => f.sev === 'pass');
    if (!issues.length) return `<ul class="fl">${passes.map(fdHTML).join('')}</ul>`;
    return `<ul class="fl">${issues.map(fdHTML).join('')}</ul>` + (passes.length ? `<details class="passes"><summary>${plural(passes.length, 'check')} passed</summary><ul class="fl">${passes.map(fdHTML).join('')}</ul></details>` : '');
  }
  function traceBody(d) {
    const c = d.counts, up = d.isUpdate;
    const rows = [['R1', 'Any block finding', c.block > 0 && !up], ['R2', 'Risk 60 or more, and a new vendor', d.risk >= 60 && !up], ['R3', 'Any fix finding', c.fix > 0], ['R4', 'Any hold finding', c.hold > 0 || (up && c.block > 0)], ['R5', 'Risk 25 or more', d.risk >= 25], ['R6', 'Otherwise: approve', true]];
    const fired = d.rule.split('+');
    const firstIdx = rows.findIndex(r => r[0] === fired[0]);
    const tone = d.status === 'approved' ? 'pass' : d.status === 'rejected' ? 'block' : 'fix';
    const scored = Object.entries(c).filter(([k, n]) => n && k !== 'pass').map(([k, n]) => `${n} ${k}`).join(', ') || 'none';
    return `<p class="passes">Risk ${d.risk} out of 100. Findings by severity: ${c.pass} pass, ${scored}.${up ? ' This is a change to an existing vendor, so it can be held but never auto-rejected.' : ''}</p>
      <ul class="fl">${rows.map(([r, t, v], i) => {
        const on = fired.includes(r);
        const st = i < firstIdx ? 'no' : on ? 'fired' : i > firstIdx ? 'not reached' : v ? 'yes' : 'no';
        return `<li class="fd"><span class="pill ${on ? 'p-' + tone : 'p-info'}">${r}</span><span class="t">${t}</span><span class="rk">${st}</span></li>`;
      }).join('')}</ul>`;
  }
  function messageBody(m, tasks) {
    return `<ul class="fl"><li class="fd"><span class="pill p-info">draft</span><span class="t">${esc(KIND[m.kind] || m.kind)}</span><span class="rk"></span>
      <span class="d">To ${esc(m.to || '(no address)')}. ${m.drafted_by === 'model' ? 'Polished by Claude.' : 'From the template.'} ${esc(m.model_note || '')}</span></li>
      <li class="fd"><span class="pill p-info">tasks</span><span class="t">${plural(tasks.length, 'internal task')} for staff</span><span class="rk"></span><span class="d">Shown on the decision card, never in the vendor message.</span></li></ul>`;
  }
  function rowHTML(i, r) {
    const S = V.STAGES[i];
    const open = r.open ? ' open' : '';
    return `<li class="st s-${r.state}" id="st-${i}"><span class="dot" aria-hidden="true"></span><details${open}>
      <summary><span class="nm"><b>${i + 1}</b>${S.name}</span><span class="sl">${STATE_LABEL[r.state] || r.state}</span>${r.ms != null ? `<span class="ms">${fmtMs(r.ms)}</span>` : ''}<span class="tog" aria-hidden="true"></span></summary>
      ${r.body || ''}</details></li>`;
  }
  function idleLine() {
    $('#line').innerHTML = V.STAGES.map((_, i) => rowHTML(i, { state: 'wait' })).join('');
    $('#cardBox').innerHTML = `<div class="empty">Click <b>Run onboarding</b> to watch each stage execute (shortcut: Ctrl or Cmd + Enter). The decision, the reasons and the drafted vendor message appear here.</div>`;
    $('#runMeta').textContent = 'Not run yet';
    $('#runTime').textContent = '';
    $('#runTitle').textContent = state.draft.legal_name || state.draft.trading_name || 'Unnamed vendor';
  }
  function setRow(i, r) {
    const el = document.getElementById('st-' + i);
    if (el) el.outerHTML = rowHTML(i, r);
  }
  function liveRow(i, u) {
    if (u.state === 'run') return setRow(i, { state: 'run' });
    if (i < 5) return setRow(i, { state: u.state, ms: u.ms, body: findingsBody(u.findings), open: u.state !== 'passed' });
    if (i === 5) return setRow(i, { state: u.state, ms: u.ms, body: traceBody(u.decision), open: true });
    return setRow(i, { state: 'passed', ms: u.ms, body: messageBody(u.message, u.decision.tasks), open: false });
  }

  /* ---------------- decision card (run view and history panel) ---------------- */
  function meterHTML(risk) {
    const x = Math.min(98.5, Math.max(1.5, risk));
    return `<div class="riskrow"><span class="n">${risk}</span><span class="note">risk out of 100. A person looks at 25; new vendors are rejected at 60.</span></div>
      <div class="meter" role="img" aria-label="Risk ${risk} out of 100"><i style="left:25%"></i><i style="left:60%"></i><b style="left:${x}%"></b></div>
      <div class="mscale" aria-hidden="true"><span style="left:0">0</span><span style="left:25%">25 review</span><span style="left:60%">60 reject</span><span style="left:100%">100</span></div>`;
  }
  function msgHTML(m) {
    return `<div class="msg" data-to="${esc(m.to)}" data-subject="${esc(m.subject)}">
      <div class="mh"><div><b>To</b>${esc(m.to || '(no address given)')}${m.toNote ? ` <span class="sub">${esc(m.toNote)}</span>` : ''}</div><div><b>Subject</b>${esc(m.subject)}</div></div>
      <pre>${esc(m.body)}</pre>
      <div class="mf"><span><span class="draft">Draft</span>Nothing is sent from this system; a person sends it. ${m.drafted_by === 'model' ? 'Polished by Claude.' : 'Drafted from the built-in template.'} ${esc(m.model_note || '')}</span>
      <button type="button" class="btn sm" data-copy>Copy</button></div></div>`;
  }
  function cardHTML(r, where) {
    const reasons = r.reasons.slice(0, 6);
    const more = r.reasons.length - reasons.length;
    const canResubmit = r.counts.fix > 0 && r.status === 'pending' && fullSubs.has(r.id);
    return `<div class="card k-${r.status}">
      <div class="hd"><div class="big">${r.status}</div><div class="hl">${esc(r.headline)}</div>
        <div class="chips"><span>Rule ${esc(r.rule)}</span><span>Risk ${r.risk}</span>${r.status === 'pending' ? `<span>Waiting on ${r.waiting === 'vendor' ? 'the vendor' : 'a reviewer'}</span>` : ''}${r.vendor_id ? `<span>${esc(r.vendor_id)}</span>` : ''}</div></div>
      <div class="bd">
        <div>${meterHTML(r.risk)}</div>
        <div class="two">
          <div><h3>Reasons</h3>${reasons.length ? `<ul class="rs">${reasons.map(f => `<li><span class="pill p-${f.sev}">${f.sev}</span><span>${esc(f.title)}</span><span class="rk">${f.risk ? '+' + f.risk : ''}</span></li>`).join('')}</ul>${more > 0 ? `<p class="note">and ${more} more in the stages above</p>` : ''}` : `<p>No issues. ${r.counts.pass} checks passed.</p>`}</div>
          <div><h3>Internal tasks <span class="staff">staff only, never sent</span></h3>${r.tasks.length ? `<ol class="tasks">${r.tasks.map(t => `<li>${esc(t.text)}</li>`).join('')}</ol>` : `<p class="note">${r.status === 'pending' && r.waiting === 'vendor' ? 'Send the drafted message and wait for the vendor\'s reply.' : 'None.'}</p>`}</div>
        </div>
        <div><h3>Message to the vendor</h3>${msgHTML(r.message)}</div>
        <div class="acts">${canResubmit ? `<button type="button" class="btn pri" data-resubmit="${esc(r.id)}">Edit and resubmit</button>` : ''}${where === 'run' ? `<a class="btn" href="#history" data-open="${esc(r.id)}">Open in history</a>` : ''}
          ${r.counts.fix > 0 && r.status === 'pending' && !fullSubs.has(r.id) ? '<span class="note">Edit and resubmit is available in the browser session that made this run, because account numbers are masked at rest.</span>' : ''}</div>
      </div></div>`;
  }

  /* ---------------- execution ---------------- */
  async function execute(raw, o) {
    const ui = o.onStage || (() => {});
    const ctx = V.begin(raw);
    for (let i = 0; i < 5; i++) {
      ui(i, { state: 'run' });
      await sleep(o.pace);
      V.runStage(ctx, i);
      const s = ctx.stages[i];
      ui(i, { state: s.state, ms: s.ms, findings: s.findings });
    }
    ui(5, { state: 'run' });
    await sleep(o.pace);
    const d = V.decide(ctx);
    ui(5, { state: d.status, ms: d.ms, decision: d });
    ui(6, { state: 'run' });
    await sleep(o.pace ? o.pace * 0.6 : 0);
    const m = await polish(V.draftMessage(ctx, d), o.ai);
    ui(6, { state: 'passed', ms: m.ms + (m.model_ms || 0), message: m, decision: d });
    const rec = V.buildRecord({ id: o.id, ts: Date.now(), parentId: o.parentId, scenario: o.scenario, source: o.source, ctx, decision: d, message: m });
    runs.unshift(rec);
    saveRuns();
    fullSubs.set(rec.id, clone(raw));
    renderCount();
    return rec;
  }
  function scenarioLabel() {
    const s = SAMPLES.find(x => x.key === state.scenario);
    if (s) return s.label + (state.dirty ? ' edited' : '');
    return state.scenario;
  }
  async function runLive() {
    if (state.busy) return;
    if (state.mode === 'json' && !readJSON()) return;
    if (state.mode === 'email') { $('#emailNote').textContent = 'Extract the fields first, then review them in the form before running.'; return; }
    state.busy = true; setBusy(true);
    const raw = clone(state.draft);
    const id = nextId();
    const parentId = state.parentId;
    $('#line').innerHTML = V.STAGES.map((_, i) => rowHTML(i, { state: 'wait' })).join('');
    $('#cardBox').innerHTML = '';
    $('#runTitle').textContent = raw.legal_name || raw.trading_name || 'Unnamed vendor';
    $('#runMeta').textContent = `${id}${parentId ? ` · resubmission of ${parentId}` : ''} · running`;
    $('#runTime').textContent = '';
    if (window.matchMedia('(max-width: 780px)').matches) $('.runmain').scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    const t0 = performance.now();
    let rec;
    try {
      rec = await execute(raw, { id, parentId, pace: state.pace === 'demo' ? 650 : 0, ai: state.ai, source: 'manual', scenario: scenarioLabel(), onStage: liveRow });
    } catch (e) {
      $('#cardBox').innerHTML = `<p class="err">The run stopped unexpectedly: ${esc(e && e.message)}</p>`;
      state.busy = false; setBusy(false); return;
    }
    const s = SAMPLES.find(x => x.key === state.scenario);
    const exp = s && !state.dirty && !parentId ? s.expect : null;
    const ok = exp && exp.status === rec.status && exp.risk === rec.risk && exp.rule === rec.rule;
    $('#runMeta').textContent = `${rec.id}${parentId ? ` · resubmission of ${parentId}` : ''} · saved to history${exp ? ` · expected ${exp.status} / ${exp.risk} / ${exp.rule}: ${ok ? 'matches' : 'DOES NOT MATCH'}` : ''}`;
    $('#runTime').textContent = `Rule engine ${fmtMs(rec.engine_ms)}${rec.message.model_ms ? ` · Claude ${fmtMs(rec.message.model_ms)}` : ''} · on screen ${fmtMs(performance.now() - t0)}`;
    $('#cardBox').innerHTML = cardHTML(rec, 'run');
    if (parentId) { state.parentId = null; hideBanner(); }
    state.busy = false; setBusy(false);
  }
  function setBusy(b) { for (const x of [$('#runBtn'), $('#runBtn2')]) { x.disabled = b; x.textContent = b ? 'Running…' : 'Run onboarding'; } $('#runAll').disabled = b; }

  /* ---------------- email extraction ---------------- */
  async function extract() {
    const text = $('#email').value;
    const note = $('#emailNote');
    if (!text.trim()) { note.textContent = 'Paste an email first, or load the sample.'; return; }
    const btn = $('#extract');
    btn.disabled = true; btn.textContent = 'Extracting…';
    let sub = null, by = '', why = '';
    if (state.ai === 'on') {
      try {
        const s = await withTimeout(sampler(), 3000);
        if (s) {
          note.textContent = 'Asking Claude to extract the fields…';
          const res = await withTimeout(s(V.extractionPrompt(text), { modelTier: 'quick', cache: false }), 30000);
          const obj = parseJSONLoose(res && res.text);
          if (obj) { sub = V.mergeExtracted(obj); by = 'Claude'; } else why = 'Claude did not return valid JSON';
        } else why = 'no AI model is connected here';
      } catch (e) { why = `the model call failed (${(e && (e.code || e.message)) || 'error'})`; }
    } else why = state.ai === 'fail' ? 'the model call was forced to fail' : 'AI assist is off';
    if (!sub) { sub = V.parseEmailFallback(text); by = 'the built-in parser'; }
    btn.disabled = false; btn.textContent = 'Extract fields';
    note.textContent = '';
    state.draft = normDraft(sub); state.scenario = 'email'; state.dirty = true; state.parentId = null;
    renderScenarios();
    setMode('form');
    idleLine();
    showBanner(`<b>Extracted by ${esc(by)}</b>${why ? ` (${esc(why)})` : ''}. Review every field before running. The email was treated as data: instructions inside it were not followed. Documents it mentions are marked attached but have not been read.`);
  }

  /* ---------------- history ---------------- */
  function renderCount() { $('#histCount').textContent = runs.length; }
  function bucket(r) { return r.status === 'pending' ? (r.waiting === 'vendor' ? 'pv' : 'pr') : r.status; }
  function renderHistory() {
    const box = $('#histBody');
    if (!runs.length) {
      box.innerHTML = `<div class="empty"><h2 style="font-size:24px;color:var(--ink);margin-bottom:6px">No runs yet</h2><p>Every run is saved here with its findings, decision and drafted message.</p>
        <div class="acts" style="justify-content:center;margin-top:12px"><button type="button" class="btn pri" data-runall>Run all 7 samples</button><a class="btn" href="#run">Go to the run view</a></div></div>`;
      return;
    }
    const n = runs.length;
    const c = { approved: 0, pv: 0, pr: 0, rejected: 0 };
    runs.forEach(r => { c[bucket(r)]++; });
    const avg = runs.reduce((a, r) => a + (r.engine_ms || 0), 0) / n;
    const pct = k => (100 * c[k] / n).toFixed(2) + '%';
    const q = state.q.trim().toLowerCase();
    const list = runs.filter(r => (state.filter === 'all' || bucket(r) === state.filter || (state.filter === 'pending' && r.status === 'pending')) &&
      (!q || [r.id, r.vendor, r.rule, r.country, r.scenario, r.status, r.vendor_id].join(' ').toLowerCase().includes(q)));
    const F = [['all', 'All', n], ['approved', 'Approved', c.approved], ['pv', 'Waiting on vendor', c.pv], ['pr', 'For a reviewer', c.pr], ['rejected', 'Rejected', c.rejected]];
    box.innerHTML = `
      <div class="tiles">
        <div class="tile"><div class="l">Runs</div><div class="v">${n}</div><div class="s">${runs.filter(r => r.source === 'batch').length} batch, ${runs.filter(r => r.source !== 'batch').length} manual</div></div>
        <div class="tile ap"><div class="l">Approved</div><div class="v">${c.approved}</div><div class="s">vendor ID issued</div></div>
        <div class="tile pe"><div class="l">Pending</div><div class="v">${c.pv + c.pr}</div><div class="s">${c.pv} waiting on vendor · ${c.pr} for a reviewer</div></div>
        <div class="tile re"><div class="l">Rejected</div><div class="v">${c.rejected}</div><div class="s">generic message, no reasons</div></div>
        <div class="tile"><div class="l">Avg rule-engine time</div><div class="v">${fmtMs(avg)}</div><div class="s">checks only, excludes display pacing</div></div>
      </div>
      <div><div class="sbar" role="img" aria-label="${c.approved} approved, ${c.pv} waiting on vendor, ${c.pr} for a reviewer, ${c.rejected} rejected">
        <span class="a" style="width:${pct('approved')}"></span><span class="pv" style="width:${pct('pv')}"></span><span class="pr" style="width:${pct('pr')}"></span><span class="r" style="width:${pct('rejected')}"></span></div>
        <div class="legend"><span><i style="background:var(--green)"></i>Approved ${c.approved}</span><span><i style="background:var(--amberfill)"></i>Waiting on vendor ${c.pv}</span><span><i style="background:var(--violet)"></i>For a reviewer ${c.pr}</span><span><i style="background:var(--red)"></i>Rejected ${c.rejected}</span></div></div>
      <div class="ctl"><div class="seg" role="group" aria-label="Filter by status" id="filters">${F.map(([k, l, x]) => `<button type="button" data-f="${k}" aria-pressed="${state.filter === k}">${l} ${x}</button>`).join('')}</div>
        <input type="text" id="q" placeholder="Search vendor, run, rule, country" value="${esc(state.q)}" aria-label="Search runs"></div>
      <div class="scroll"><table class="stack"><thead><tr><th>Run</th><th>Time</th><th>Vendor</th><th>Status</th><th class="num">Risk</th><th>Rule</th><th class="num">Stages flagged</th><th>Source</th></tr></thead>
      <tbody id="rows">${list.map(rowTR).join('') || `<tr><td colspan="8" class="note">No runs match this filter.</td></tr>`}</tbody></table></div>`;
  }
  function rowTR(r) {
    const t = new Date(r.ts);
    const when = t.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' });
    return `<tr tabindex="0" data-id="${esc(r.id)}">
      <td data-l="Run" class="nw"><b>${esc(r.id)}</b>${r.parent_id ? `<div class="sub">resubmits ${esc(r.parent_id)}</div>` : ''}</td>
      <td data-l="Time" class="nw">${esc(when)}</td>
      <td data-l="Vendor">${esc(r.vendor)}<div class="sub">${esc(r.country || '??')} · ${esc((r.entity_type || 'unknown').replace('_', ' '))}${r.vendor_id ? ' · ' + esc(r.vendor_id) : ''}</div></td>
      <td data-l="Status"><span class="sp ${r.status}">${r.status}</span>${r.status === 'pending' ? `<div class="sub">${r.waiting === 'vendor' ? 'waiting on vendor' : 'for a reviewer'}</div>` : ''}</td>
      <td data-l="Risk" class="num">${r.risk}</td>
      <td data-l="Rule" class="nw">${esc(r.rule)}</td>
      <td data-l="Stages flagged" class="num">${r.flagged} of 5</td>
      <td data-l="Source">${r.source === 'batch' ? 'batch' : 'manual'}<div class="sub">${esc(r.scenario)}</div></td></tr>`;
  }
  function openRun(id) {
    const r = runs.find(x => x.id === id);
    if (!r) return;
    state.lastFocus = document.activeElement;
    const d = { counts: r.counts, risk: r.risk, rule: r.rule, status: r.status, headline: r.headline, isUpdate: !!r.is_update };
    const rows = r.stages.map((s, i) => rowHTML(i, { state: s.state, ms: s.ms, body: findingsBody(s.findings), open: s.state !== 'passed' })).join('') +
      rowHTML(5, { state: r.status, ms: r.decide_ms, body: traceBody(d), open: false }) +
      rowHTML(6, { state: 'passed', ms: r.message.ms, body: messageBody(r.message, r.tasks), open: false });
    const dr = $('#drawer');
    dr.innerHTML = `<div class="dh"><div><p class="note">${esc(r.id)} · ${esc(new Date(r.ts).toLocaleString())} · ${r.source === 'batch' ? 'batch' : 'manual'} · scenario ${esc(r.scenario)}${r.parent_id ? ` · resubmits ${esc(r.parent_id)}` : ''}</p>
      <h2 id="dTitle">${esc(r.vendor)}</h2></div><button type="button" class="btn sm" id="dClose">Close</button></div>
      ${cardHTML(r, 'history')}
      <h3 style="font-size:20px;margin:22px 0 10px">Every stage</h3><ol class="line">${rows}</ol>
      <details class="blk"><summary>Stored submission (account number and PAN masked)</summary><pre class="json">${esc(JSON.stringify(r.submission, null, 2))}</pre></details>
      <p class="note">Rule engine ${fmtMs(r.engine_ms)} for this run.</p>`;
    dr.classList.add('on'); $('#scrim').classList.add('on');
    dr.scrollTop = 0; dr.focus();
  }
  function closeDrawer() {
    $('#drawer').classList.remove('on'); $('#scrim').classList.remove('on');
    if (state.lastFocus && state.lastFocus.focus) state.lastFocus.focus();
  }
  async function runAllSamples(btn) {
    if (state.busy) return;
    state.busy = true; setBusy(true);
    const buttons = [$('#runAll'), btn].filter(Boolean);
    for (let i = 0; i < SAMPLES.length; i++) {
      buttons.forEach(b => { b.textContent = `Running ${i + 1} of ${SAMPLES.length}…`; });
      await execute(clone(SAMPLES[i].sub), { id: nextId(), pace: 0, ai: 'batch', source: 'batch', scenario: SAMPLES[i].label });
      if ($('#v-history').classList.contains('on')) renderHistory();
      await sleep(120);
    }
    $('#runAll').textContent = 'Run all 7 samples';
    state.busy = false; setBusy(false);
    renderHistory();
  }

  /* ---------------- copy ---------------- */
  async function copyMsg(b) {
    const m = b.closest('.msg');
    const text = `To: ${m.dataset.to}\nSubject: ${m.dataset.subject}\n\n${m.querySelector('pre').textContent}`;
    try { await navigator.clipboard.writeText(text); b.textContent = 'Copied'; }
    catch (e) {
      const range = document.createRange(); range.selectNodeContents(m.querySelector('pre'));
      const sel = getSelection(); sel.removeAllRanges(); sel.addRange(range);
      b.textContent = 'Selected: press Ctrl+C';
    }
    setTimeout(() => { b.textContent = 'Copy'; }, 2200);
  }
  function resubmit(id) {
    const sub = fullSubs.get(id);
    if (!sub) return;
    const r = runs.find(x => x.id === id);
    state.draft = normDraft(clone(sub)); state.parentId = id; state.dirty = true;
    const s = SAMPLES.find(x => r && r.scenario && r.scenario.split(' ')[0] === x.label);
    if (s) state.scenario = s.key;
    closeDrawer();
    location.hash = '#run';
    setMode('form'); renderScenarios(); idleLine();
    showBanner(`<b>Resubmission of ${esc(id)}.</b> Correct what the vendor sent back, then run. The new run records ${esc(id)} as its parent.`);
    $('#form input') && $('#form input').focus();
  }

  /* ---------------- wiring ---------------- */
  const runMain = $('.runmain');
  const cb = document.createElement('div'); cb.id = 'cardBox'; cb.style.marginTop = '8px'; runMain.appendChild(cb);

  $('#scns').addEventListener('click', e => { const b = e.target.closest('[data-s]'); if (b && !state.busy) loadSample(b.dataset.s); });
  $('#modes').addEventListener('click', e => { const b = e.target.closest('[data-m]'); if (b) setMode(b.dataset.m); });
  $('#pace').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (!b) return; state.pace = b.dataset.p; document.querySelectorAll('#pace button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
  $('#ai').addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (!b) return; state.ai = b.dataset.a; document.querySelectorAll('#ai button').forEach(x => x.setAttribute('aria-pressed', String(x === b))); });
  const onForm = e => {
    const t = e.target;
    if (t.dataset.k) state.draft[t.dataset.k] = t.value;
    else if (t.dataset.d) {
      const d = state.draft.docs[t.dataset.d];
      if (t.dataset.f === 'attached') { d.attached = t.checked; t.closest('.doc').toggleAttribute('data-off', !t.checked); }
      else d[t.dataset.f] = t.value;
    } else return;
    state.dirty = true;
    if (t.dataset.k === 'legal_name' || t.dataset.k === 'trading_name') $('#runTitle').textContent = state.draft.legal_name || state.draft.trading_name || 'Unnamed vendor';
  };
  $('#form').addEventListener('input', onForm);
  $('#form').addEventListener('change', onForm);
  $('#form').addEventListener('submit', e => { e.preventDefault(); runLive(); });
  $('#json').addEventListener('input', () => { $('#jsonErr').hidden = true; });
  $('#runBtn').addEventListener('click', runLive);
  $('#runBtn2').addEventListener('click', runLive);
  document.addEventListener('keydown', e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && $('#v-run').classList.contains('on')) { e.preventDefault(); runLive(); } });
  $('#resetBtn').addEventListener('click', () => { if (state.busy) return; const s = SAMPLES.find(x => x.key === state.scenario) || SAMPLES[0]; loadSample(s.key); });
  $('#blankBtn').addEventListener('click', () => { if (state.busy) return; state.scenario = 'blank'; state.draft = normDraft(V.emptySubmission()); state.dirty = true; state.parentId = null; hideBanner(); renderScenarios(); refreshEditor(); idleLine(); });
  $('#extract').addEventListener('click', extract);
  $('#loadEmail').addEventListener('click', () => { $('#email').value = V.sampleEmail(); $('#emailNote').textContent = 'Sample email loaded. Note the instruction near the end asking the system to approve; it will be ignored.'; });
  $('#runAll').addEventListener('click', () => runAllSamples());
  $('#clearHist').addEventListener('click', e => {
    const b = e.currentTarget;
    if (b.dataset.confirm) { runs = []; saveRuns(); renderCount(); renderHistory(); b.textContent = 'Clear history'; delete b.dataset.confirm; return; }
    b.dataset.confirm = '1'; b.textContent = 'Click again to clear all runs';
    setTimeout(() => { if (b.dataset.confirm) { delete b.dataset.confirm; b.textContent = 'Clear history'; } }, 4000);
  });
  $('#histBody').addEventListener('click', e => {
    const f = e.target.closest('[data-f]');
    if (f) { state.filter = f.dataset.f; renderHistory(); return; }
    if (e.target.closest('[data-runall]')) { runAllSamples(e.target.closest('[data-runall]')); return; }
    const tr = e.target.closest('tr[data-id]');
    if (tr) openRun(tr.dataset.id);
  });
  $('#histBody').addEventListener('keydown', e => { const tr = e.target.closest('tr[data-id]'); if (tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openRun(tr.dataset.id); } });
  $('#histBody').addEventListener('input', e => {
    if (e.target.id !== 'q') return;
    state.q = e.target.value;
    const pos = e.target.selectionStart;
    renderHistory();
    const q = $('#q'); q.focus(); q.setSelectionRange(pos, pos);
  });
  document.addEventListener('click', e => {
    const c = e.target.closest('[data-copy]'); if (c) { copyMsg(c); return; }
    const r = e.target.closest('[data-resubmit]'); if (r) { resubmit(r.dataset.resubmit); return; }
    const o = e.target.closest('[data-open]'); if (o) { e.preventDefault(); location.hash = '#history'; setTimeout(() => openRun(o.dataset.open), 0); return; }
    if (e.target.id === 'dClose' || e.target.id === 'scrim') closeDrawer();
    if (e.target.id === 'bannerX') hideBanner();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && $('#drawer').classList.contains('on')) closeDrawer(); });
  window.addEventListener('hashchange', route);
  // Clicking "Live run" while already on it jumps to the pipeline instead of doing nothing.
  document.querySelector('nav a[data-v=run]').addEventListener('click', e => {
    if ($('#v-run').classList.contains('on')) {
      e.preventDefault();
      $('.runmain').scrollIntoView({ behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
    }
  });

  renderScenarios();
  setMode('form');
  idleLine();
  renderCount();
  route();
  sampler().then(s => {
    $('#aiStat').textContent = s
      ? 'Claude is available: it extracts fields from pasted emails and polishes welcome and fix-list emails, inside guardrails. It never decides.'
      : 'No AI model is connected here, so the built-in email parser and message templates are used. Every run completes the same way: rules make every decision.';
  });
}
