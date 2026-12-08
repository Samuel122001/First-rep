'use strict';
(() => {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];

  // Builds DOM nodes. Text is always set with textContent, never as HTML.
  function h(tag, attrs = {}, ...kids) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v === false || v == null) continue;
      if (k === 'class') el.className = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    return el;
  }

  const SVG_NS = 'http://www.w3.org/2000/svg';
  function bubble(text, color = '#DE5D83', size = 84) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 40 40'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    svg.setAttribute('aria-hidden', 'true');
    const p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', 'M20 3C10.6 3 3 10.2 3 19c0 3.9 1.5 7.5 4 10.3L4.5 36.5l8.2-3.1c2.2 1 4.7 1.6 7.3 1.6 9.4 0 17-7.2 17-16S29.4 3 20 3z');
    p.setAttribute('fill', color);
    svg.append(p);
    const wrap = h('span', { class: 'bubble' }, svg);
    if (text) wrap.append(h('b', {}, text));
    return wrap;
  }

  const state = { me: null, editions: [], year: 'all', type: 'all', q: '' };

  // ---- API ------------------------------------------------------------------
  async function api(path, opts = {}) {
    const headers = { Accept: 'application/json', ...(opts.headers || {}) };
    if (opts.method && opts.method !== 'GET' && state.me?.csrf) headers['X-CSRF-Token'] = state.me.csrf;
    if (opts.json) { headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(opts.json); }
    const res = await fetch(path, { credentials: 'same-origin', ...opts, headers });
    let data = {};
    try { data = await res.json(); } catch { /* empty */ }
    if (!res.ok) { const e = new Error(data.error || `Error (${res.status})`); e.status = res.status; e.data = data; throw e; }
    return data;
  }

  function toast(msg) {
    const t = $('#toast');
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true; }, 3200);
  }

  const fmtSize = (b) => (b > 1e6 ? `${(b / 1e6).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1e3))} kB`);
  const key = (e) => `${e.year}-${String(e.month).padStart(2, '0')}`;

  // ---- Boot / gate ------------------------------------------------------------
  async function boot() {
    state.me = await api('/api/me');
    const params = new URLSearchParams(location.search);
    if (params.get('error')) {
      showGateError(params.get('error') === 'domain'
        ? `You must sign in with an ${state.me.allowedDomains.map((d) => '@' + d).join(' or ')} address.`
        : 'Sign-in failed. Please try again.');
      history.replaceState(null, '', location.pathname + location.hash);
    }
    if (!state.me.user && !state.me.guest) return showGate();
    await showApp();
  }

  function showGate() {
    $('#app').hidden = true;
    $('#gate').hidden = false;
    const me = state.me;
    $('#gate-sso').hidden = me.authMode !== 'entra';
    $('#gate-dev').hidden = me.authMode !== 'dev';
    $('#gate-email').hidden = me.authMode !== 'email';
    $('#gate-none').hidden = me.authMode !== 'none';
    $$('.gate-domains').forEach((el) => { el.textContent = me.allowedDomains.map((d) => `@${d}`).join(' / '); });
    $('#gate-guest').hidden = !me.allowGuest;
    $('#gate-guest').textContent = me.authMode === 'none' ? 'Open the archive →' : 'Skip sign-in →';
    $('#gate-guest').className = me.authMode === 'none' ? 'btn btn--pink btn--lg' : 'btn btn--ghost-dark';
    if (me.authMode === 'email') setTimeout(() => $('#email-addr').focus(), 50);
  }
  function showGateError(msg) { const el = $('#gate-error'); el.textContent = msg; el.hidden = false; el.className = 'gate-error'; }
  function showGateInfo(msg) { const el = $('#gate-error'); el.textContent = msg; el.hidden = false; el.className = 'gate-info'; }
  function clearGateMsg() { $('#gate-error').hidden = true; }

  // --- Sign-in with a one-time code sent by e-mail ---
  let codeEmail = '';
  async function requestCode(btn) {
    clearGateMsg();
    if (btn) btn.disabled = true;
    try {
      const r = await api('/auth/email/start', { method: 'POST', json: { email: codeEmail } });
      $('#code-sent-to').textContent = codeEmail;
      $('#code-minutes').textContent = r.minutes;
      $('#email-step').hidden = true;
      $('#code-step').hidden = false;
      $('#email-code').value = '';
      $('#email-code').focus();
      showGateInfo('Code sent – check your inbox.');
    } catch (e) { showGateError(e.message); } finally { if (btn) btn.disabled = false; }
  }
  $('#gate-email').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = ev.submitter;
    if (!$('#email-step').hidden) {
      codeEmail = $('#email-addr').value.trim().toLowerCase();
      if (!codeEmail) return showGateError('Enter your work e-mail address.');
      return requestCode(btn);
    }
    const code = $('#email-code').value.replace(/\D/g, '');
    if (code.length !== 6) return showGateError('Enter the 6-digit code from the e-mail.');
    btn.disabled = true;
    try {
      await api('/auth/email/verify', { method: 'POST', json: { email: codeEmail, code } });
      location.reload();
    } catch (e) {
      showGateError(e.message);
      $('#email-code').select();
    } finally { btn.disabled = false; }
  });
  $('#email-code').addEventListener('input', (ev) => {
    ev.target.value = ev.target.value.replace(/\D/g, '').slice(0, 6);
    if (ev.target.value.length === 6) $('#gate-email').requestSubmit($('#code-step button[type=submit]'));
  });
  $('#code-resend').addEventListener('click', (ev) => requestCode(ev.currentTarget));
  $('#code-change').addEventListener('click', () => {
    clearGateMsg();
    $('#code-step').hidden = true;
    $('#email-step').hidden = false;
    $('#email-addr').focus();
  });

  $('#gate-dev').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    try {
      await api('/auth/dev-login', { method: 'POST', json: { email: $('#dev-email').value } });
      location.reload();
    } catch (e) { showGateError(e.message); }
  });
  $('#gate-guest').addEventListener('click', async () => {
    try { await api('/auth/guest', { method: 'POST' }); location.reload(); } catch (e) { showGateError(e.message); }
  });
  $('#logout-btn').addEventListener('click', async () => { await api('/auth/logout', { method: 'POST' }).catch(() => {}); location.href = '/'; });
  $('#login-btn').addEventListener('click', async () => {
    if (state.me.authMode === 'entra') { location.href = '/auth/login'; return; }
    await api('/auth/logout', { method: 'POST' }).catch(() => {});
    location.reload();
  });

  async function showApp() {
    $('#gate').hidden = true;
    $('#app').hidden = false;
    const { user, guest } = state.me;
    const chip = $('#user-chip');
    chip.replaceChildren();
    if (user) chip.append(h('span', { class: 'avatar', title: user.email }, (user.name || user.email).slice(0, 1)), h('span', {}, user.name || user.email));
    else if (guest) chip.append(h('span', { class: 'guest-tag' }, 'Guest'));
    $('#add-btn').hidden = !user || user.role === 'viewer';
    $('#logout-btn').hidden = !user;
    $('#login-btn').hidden = !guest || state.me.authMode === 'none';
    await load();
    route();
  }

  async function load() {
    const { editions } = await api('/api/editions');
    state.editions = editions;
    render();
  }

  // ---- Rendering ------------------------------------------------------------
  function matchesFilters(e) {
    if (state.year !== 'all' && String(e.year) !== state.year) return false;
    if (state.type === 'decks' && !e.decks.length) return false;
    if (state.type === 'recordings' && !e.recordings.length) return false;
    if (state.q) {
      const q = state.q.toLowerCase();
      const hay = [e.label, String(e.year), MONTHS[e.month - 1], ...e.decks.map((d) => d.title), ...e.recordings.map((r) => r.title)].join(' ').toLowerCase();
      if (!hay.includes(q) && !state.searchEditionKeys?.has(key(e))) return false;
    }
    return true;
  }

  function thumbFor(e, cls) {
    const d = e.decks.find((x) => x.has_thumb);
    if (d) return h('img', { src: `/files/${d.id}/thumb`, alt: '', loading: 'lazy', class: cls || '' });
    return bubble(String(e.month).padStart(2, '0'));
  }

  function card(e, isNewest) {
    const tags = [];
    tags.push(e.decks.length
      ? h('span', { class: 'tag' }, '▤ ', e.decks.length > 1 ? `${e.decks.length} presentations` : 'Presentation')
      : h('span', { class: 'tag tag--missing' }, 'No presentation'));
    tags.push(e.recordings.length
      ? h('span', { class: 'tag tag--rec' }, '▶ ', e.recordings.length > 1 ? `${e.recordings.length} recordings` : 'Recording')
      : h('span', { class: 'tag tag--missing' }, 'No recording'));
    return h('button', { class: 'card', type: 'button', onclick: () => openMonth(key(e)), 'aria-label': `Open All Hands ${e.label}` },
      h('div', { class: 'card-media' }, thumbFor(e), isNewest && h('span', { class: 'newest' }, 'Latest')),
      h('div', { class: 'card-body' },
        h('div', { class: 'card-title' }, e.label),
        h('div', { class: 'card-tags' }, tags)));
  }

  function renderHero() {
    const hero = $('#hero');
    const e = state.editions[0];
    if (!e || state.q || state.year !== 'all' || state.type !== 'all') { hero.hidden = true; return; }
    hero.hidden = false;
    const actions = [];
    if (e.decks[0]) actions.push(h('button', { class: 'btn btn--pink btn--lg', type: 'button', onclick: () => openMonth(key(e)) }, '▤  View presentation'));
    if (e.recordings[0]) actions.push(h('a', { class: 'btn btn--outline btn--lg', href: e.recordings[0].url, target: '_blank', rel: 'noopener noreferrer' }, '▶  Watch recording'));
    const media = thumbFor(e);
    media.addEventListener('click', () => openMonth(key(e)));
    hero.replaceChildren(
      h('div', { class: 'hero-text' },
        h('p', { class: 'eyebrow eyebrow--dark' }, h('span', { class: 'dot' }), 'Latest All Hands'),
        h('h1', {}, e.label),
        h('p', { class: 'lead' }, `${state.editions.length} ${state.editions.length === 1 ? 'month' : 'months'} in the archive. Click a month to see its presentation and recording.`),
        h('div', { class: 'hero-actions' }, actions)),
      h('div', { class: 'hero-media' }, media.tagName === 'IMG' ? media : h('div', { class: 'bubble-xl' }, media)));
  }

  function renderYears() {
    const years = [...new Set(state.editions.map((e) => e.year))];
    const box = $('#year-filter');
    box.replaceChildren(
      h('button', { class: `pill ${state.year === 'all' ? 'is-active' : ''}`, type: 'button', onclick: () => { state.year = 'all'; render(); } }, 'All years'),
      ...years.map((y) => h('button', { class: `pill ${state.year === String(y) ? 'is-active' : ''}`, type: 'button', onclick: () => { state.year = String(y); render(); } }, String(y))));
  }

  function render() {
    renderHero();
    renderYears();
    const list = state.editions.filter(matchesFilters);
    const archive = $('#archive');
    archive.replaceChildren();
    const byYear = new Map();
    for (const e of list) { if (!byYear.has(e.year)) byYear.set(e.year, []); byYear.get(e.year).push(e); }
    const newest = state.editions[0] && key(state.editions[0]);
    for (const [year, eds] of byYear) {
      archive.append(h('section', { class: 'year' },
        h('div', { class: 'year-head' }, h('h2', {}, String(year)), h('span', {}, `${eds.length} ${eds.length === 1 ? 'month' : 'months'}`)),
        h('div', { class: 'grid' }, eds.map((e) => card(e, key(e) === newest)))));
    }
    const empty = $('#empty');
    empty.hidden = list.length > 0;
    if (!list.length) {
      const nothing = !state.editions.length;
      empty.replaceChildren(bubble('?', '#231F20'),
        h('h3', {}, nothing ? 'The archive is empty so far' : 'No results'),
        h('p', {}, nothing
          ? (state.me.user ? 'Click “Add” to upload the first presentation.' : 'Nothing has been uploaded yet.')
          : 'Try another search term or clear the filters.'));
    }
  }

  $$('.toolbar [data-type]').forEach((b) => b.addEventListener('click', () => {
    state.type = b.dataset.type;
    $$('.toolbar [data-type]').forEach((x) => x.classList.toggle('is-active', x === b));
    render();
  }));

  // ---- Search ---------------------------------------------------------------
  let searchTimer;
  $('#search').addEventListener('input', (ev) => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => doSearch(ev.target.value.trim()), 220);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement.tagName) && !$('#app').hidden) {
      ev.preventDefault(); $('#search').focus();
    }
  });

  function highlight(text, q) {
    const frag = document.createDocumentFragment();
    const lower = text.toLowerCase(), ql = q.toLowerCase();
    let i = 0, j;
    while (ql && (j = lower.indexOf(ql, i)) >= 0) {
      frag.append(text.slice(i, j), h('mark', {}, text.slice(j, j + q.length)));
      i = j + q.length;
    }
    frag.append(text.slice(i));
    return frag;
  }

  async function doSearch(q) {
    state.q = q;
    state.searchEditionKeys = null;
    const box = $('#search-results');
    if (q.length < 2) { box.hidden = true; render(); return; }
    try {
      const { hits } = await api(`/api/search?q=${encodeURIComponent(q)}`);
      if (state.q !== q) return;
      state.searchEditionKeys = new Set(hits.map((x) => `${x.year}-${String(x.month).padStart(2, '0')}`));
      box.hidden = !hits.length;
      box.replaceChildren(h('h3', {}, `Found in presentations (${hits.length})`),
        ...hits.map((x) => h('button', { class: 'hit', type: 'button', onclick: () => openMonth(`${x.year}-${String(x.month).padStart(2, '0')}`, x.deckId) },
          h('span', { class: 'hit-month' }, `${MONTHS[x.month - 1]} ${x.year}`),
          h('span', { class: 'hit-title' }, x.title),
          x.snippet && h('span', { class: 'hit-snippet' }, highlight(x.snippet, q)))));
    } catch { box.hidden = true; }
    render();
  }

  // ---- Month dialog -----------------------------------------------------------
  const monthDialog = $('#month-dialog');

  function openMonth(k, deckId) {
    if (location.hash !== `#/${k}`) history.pushState(null, '', `#/${k}`);
    showMonth(k, deckId);
  }

  function showMonth(k, deckId) {
    const e = state.editions.find((x) => key(x) === k);
    if (!e) { toast('That month is not in the archive.'); return; }
    $('#month-title').textContent = e.label;
    const body = $('#month-body');
    body.replaceChildren();

    // Recordings first – they are what most people look for.
    body.append(h('div', { class: 'section-title' }, h('span', { class: 'dot' }), e.recordings.length > 1 ? 'Recordings' : 'Recording'));
    if (!e.recordings.length) body.append(h('div', { class: 'none' }, 'No recording has been added for this month.'));
    for (const r of e.recordings) {
      body.append(h('div', { class: 'item' },
        h('div', { class: 'item-main' }, h('span', { class: 'item-icon item-icon--rec', 'aria-hidden': 'true' }, '▶'),
          h('div', { class: 'item-text' }, h('div', { class: 'item-title' }, r.title), h('div', { class: 'item-meta' }, 'Opens in SharePoint'))),
        h('div', { class: 'item-actions' },
          h('a', { class: 'btn btn--pink', href: r.url, target: '_blank', rel: 'noopener noreferrer' }, 'Watch recording ↗'),
          r.canEdit && h('button', { class: 'btn btn--text danger', type: 'button', onclick: () => removeItem('recordings', r.id, r.title) }, 'Delete'))));
    }

    body.append(h('div', { class: 'section-title' }, h('span', { class: 'dot' }), e.decks.length > 1 ? 'Presentations' : 'Presentation'));
    if (!e.decks.length) body.append(h('div', { class: 'none' }, 'No presentation has been uploaded for this month.'));
    const viewer = h('iframe', { class: 'viewer', title: 'Presentation', hidden: true });
    const items = [];
    const select = (d, el) => {
      items.forEach((x) => x.classList.toggle('is-selected', x === el));
      if (d.has_preview) { viewer.hidden = false; viewer.src = `/files/${d.id}/view#view=FitH`; } else viewer.hidden = true;
    };
    for (const d of e.decks) {
      const el = h('div', { class: 'item' },
        h('div', { class: 'item-main' }, h('span', { class: 'item-icon', 'aria-hidden': 'true' }, d.kind.toUpperCase()),
          h('div', { class: 'item-text' }, h('div', { class: 'item-title' }, d.title),
            h('div', { class: 'item-meta' }, [d.slide_count && `${d.slide_count} slides`, fmtSize(d.size), d.original_name].filter(Boolean).join(' · ')))),
        h('div', { class: 'item-actions' },
          d.has_preview && e.decks.length > 1 && h('button', { class: 'btn btn--outline', type: 'button', onclick: () => select(d, el) }, 'Show'),
          d.has_preview && h('a', { class: 'btn btn--outline', href: `/files/${d.id}/view`, target: '_blank', rel: 'noopener' }, 'Full screen ↗'),
          h('a', { class: 'btn btn--ink', href: `/files/${d.id}/download` }, 'Download'),
          d.canEdit && h('button', { class: 'btn btn--text', type: 'button', onclick: () => editDeck(d, e) }, 'Edit'),
          d.canEdit && h('button', { class: 'btn btn--text danger', type: 'button', onclick: () => removeItem('decks', d.id, d.title) }, 'Delete')));
      items.push(el);
      body.append(el);
    }
    body.append(viewer);
    const first = e.decks.find((d) => d.id === deckId) || e.decks.find((d) => d.has_preview);
    if (first) select(first, items[e.decks.indexOf(first)]);
    if (!monthDialog.open) monthDialog.showModal();
  }

  monthDialog.addEventListener('close', () => {
    const f = $('iframe', monthDialog); if (f) f.src = 'about:blank';
    if (location.hash.length > 2) history.pushState(null, '', '#/');
  });

  function route() {
    const m = /^#\/(\d{4}-\d{2})$/.exec(location.hash);
    if (m) showMonth(m[1]); else if (monthDialog.open) monthDialog.close();
  }
  window.addEventListener('popstate', route);

  async function removeItem(kind, id, title) {
    if (!confirm(`Delete “${title}” from the archive?`)) return;
    try {
      await api(`/api/${kind}/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Deleted.');
      monthDialog.close();
      await load();
    } catch (e) { toast(e.message); }
  }

  function editDeck(d, e) {
    const title = prompt('Presentation title:', d.title);
    if (title === null) return;
    const ym = prompt('Which month is it from? (YYYY-MM)', key(e));
    if (ym === null) return;
    const m = /^(\d{4})-(\d{1,2})$/.exec(ym.trim());
    if (!m) { toast('Enter the month as YYYY-MM, e.g. 2026-11.'); return; }
    api(`/api/decks/${encodeURIComponent(d.id)}`, { method: 'PATCH', json: { title, year: +m[1], month: +m[2] } })
      .then(async () => { toast('Saved.'); monthDialog.close(); await load(); })
      .catch((err) => toast(err.message));
  }

  $$('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
  $$('dialog').forEach((d) => d.addEventListener('click', (ev) => { if (ev.target === d) d.close(); }));

  // ---- Add material -----------------------------------------------------------
  const addDialog = $('#add-dialog');
  function fillSelects() {
    const now = new Date();
    $$('.month-select').forEach((s) => {
      const keepAuto = s.options[0] && s.options[0].value === '';
      s.replaceChildren(...(keepAuto ? [h('option', { value: '' }, 'Detect from the presentation')] : []),
        ...MONTHS.map((m, i) => h('option', { value: i + 1 }, m)));
      if (!keepAuto) s.value = String(now.getMonth() + 1);
    });
    $$('.year-select').forEach((s) => {
      s.replaceChildren(...Array.from({ length: now.getFullYear() - 2017 }, (_, i) => now.getFullYear() + 1 - i).map((y) => h('option', { value: y }, String(y))));
      s.value = String(now.getFullYear());
    });
    $$('.max-mb').forEach((x) => { x.textContent = state.me.maxUploadMb; });
  }
  $('#add-btn').addEventListener('click', () => { fillSelects(); addDialog.showModal(); });
  $$('.tab').forEach((t) => t.addEventListener('click', () => {
    $$('.tab').forEach((x) => x.classList.toggle('is-active', x === t));
    $$('[data-pane]').forEach((p) => { p.hidden = p.dataset.pane !== t.dataset.tab; });
  }));

  const drop = $('#drop'), fileInput = $('#deck-file');
  ['dragenter', 'dragover'].forEach((n) => drop.addEventListener(n, () => drop.classList.add('is-over')));
  ['dragleave', 'drop'].forEach((n) => drop.addEventListener(n, () => drop.classList.remove('is-over')));
  fileInput.addEventListener('change', () => {
    const f = fileInput.files[0];
    $('#drop-label').textContent = f ? `${f.name} (${fmtSize(f.size)})` : 'Drop a file here or click to choose';
  });

  function setMsg(form, msg, ok) {
    const el = $('.form-msg', form);
    el.textContent = msg; el.className = `form-msg ${ok ? 'is-ok' : 'is-error'}`;
  }

  $('#deck-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget, btn = $('button[type=submit]', form);
    const f = fileInput.files[0];
    if (!f) return setMsg(form, 'Choose a file first.');
    if (f.size > state.me.maxUploadMb * 1024 * 1024) return setMsg(form, `The file is larger than ${state.me.maxUploadMb} MB.`);
    const fd = new FormData();
    const month = form.month.value;
    if (month) { fd.append('month', month); fd.append('year', form.year.value); }
    fd.append('title', form.title.value);
    fd.append('file', f);
    btn.disabled = true; setMsg(form, 'Uploading and preparing the preview… (can take a minute for PowerPoint)', true);
    try {
      const r = await api('/api/decks', { method: 'POST', body: fd });
      setMsg(form, `Saved under ${MONTHS[r.month - 1]} ${r.year}${r.detected ? ' (month detected automatically)' : ''}.`, true);
      form.reset(); fileInput.dispatchEvent(new Event('change')); fillSelects();
      await load();
    } catch (e) {
      setMsg(form, e.message);
      if (e.data?.needMonth) form.month.focus();
    } finally { btn.disabled = false; }
  });

  $('#rec-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const form = ev.currentTarget, btn = $('button[type=submit]', form);
    btn.disabled = true;
    try {
      await api('/api/recordings', { method: 'POST', json: { url: form.url.value, year: +form.year.value, month: +form.month.value, title: form.title.value } });
      setMsg(form, `Link saved under ${MONTHS[form.month.value - 1]} ${form.year.value}.`, true);
      form.url.value = ''; form.title.value = '';
      await load();
    } catch (e) { setMsg(form, e.message); } finally { btn.disabled = false; }
  });

  boot().catch((e) => { document.body.textContent = `Could not load the archive: ${e.message}`; });
})();
