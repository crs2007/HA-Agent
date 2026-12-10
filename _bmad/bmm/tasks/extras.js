/* extras.js — due dates, checklists, upcoming, templates, search, archive,
 * saved views, history, agent cost and analytics for the task board.
 * Loaded after the board script; uses its globals and decorates its renderers. */
(() => {
  'use strict';

  let due = new Map();   // task_id → 'YYYY-MM-DD'
  const ACTIVE = new Set(['open', 'in-progress', 'planned']);
  const AGENTS = ['unassigned', 'ha-developer', 'ha-reviewer', 'ha-reviver', 'ha-dashboard-designer', 'ha-task-manager'];
  const CATEGORIES = ['automation', 'script', 'fix', 'dashboard', 'config', 'feature'];

  const $ = id => document.getElementById(id);
  const day = (offset = 0) => {
    const d = new Date(); d.setDate(d.getDate() + offset);
    return d.toLocaleDateString('en-CA');   // local YYYY-MM-DD
  };

  async function call(method, url, body) {
    const r = await fetch(url, body === undefined ? { method }
      : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    if (r.status === 204) return null;
    const data = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(data.error || `HTTP ${r.status}`);
    return data;
  }
  const guard = fn => async (...a) => {
    try { await fn(...a); } catch (e) { showToast('Error: ' + e.message, 'error'); }
  };

  // ── Styles ────────────────────────────────────────────────────────────────
  document.head.insertAdjacentHTML('beforeend', `<style>
    .x-chip { display:inline-block; margin:4px 4px 0 0; padding:1px 7px; border-radius:10px; font-size:11px;
              border:1px solid var(--border); color:var(--text-muted); }
    .x-chip.overdue { color:#fca5a5; border-color:rgba(239,68,68,.5); }
    .x-chip.today   { color:#fcd34d; border-color:rgba(245,158,11,.5); }
    .x-section { margin-top:12px; }
    .x-section label { display:block; margin:2px 0; cursor:pointer; }
    .x-section input[type=date], #x-body input, #x-body select, #x-body textarea, #x-view {
      background:var(--surface2); color:var(--text); border:1px solid var(--border); border-radius:6px; padding:5px 8px; font:inherit; font-size:13px; }
    #x-body table { width:100%; border-collapse:collapse; font-size:13px; margin-bottom:16px; }
    #x-body th, #x-body td { text-align:left; padding:5px 8px; border-bottom:1px solid var(--border); vertical-align:top; }
    #x-body h3 { font-size:13px; margin:14px 0 6px; }
    #x-body .row { display:flex; flex-wrap:wrap; gap:8px; margin-bottom:8px; }
    #x-body .row > .grow { flex:1 1 220px; }
    #x-body textarea { width:100%; min-height:70px; margin-bottom:8px; }
    #x-body .muted { color:var(--text-muted); }
    .x-bar { display:inline-block; height:9px; border-radius:3px; background:var(--accent); vertical-align:middle; margin-right:6px; }
    .x-tools { display:flex; flex-wrap:wrap; gap:8px; padding:0 24px 12px; }
  </style>`);

  // ── Modal ─────────────────────────────────────────────────────────────────
  document.body.insertAdjacentHTML('beforeend', `
    <div class="modal-overlay hidden" id="x-overlay">
      <div class="modal modal-review">
        <h2 id="x-title"></h2><div id="x-body"></div>
        <div class="modal-actions"><button class="btn btn-ghost" id="x-close">Close</button></div>
      </div>
    </div>`);
  const close = () => $('x-overlay').classList.add('hidden');
  const open = (title, html) => {
    $('x-title').textContent = title;
    $('x-body').innerHTML = html;
    $('x-overlay').classList.remove('hidden');
  };
  $('x-close').onclick = close;
  $('x-overlay').addEventListener('click', e => { if (e.target.id === 'x-overlay') close(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  const usd = v => (v == null ? '—' : `$${Number(v).toFixed(2)}`);
  const table = (head, body) => body.length
    ? `<table><tr>${head.map(h => `<th>${h}</th>`).join('')}</tr>${body.map(r => `<tr>${r.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</table>`
    : '<p class="muted">Nothing here.</p>';

  // ── Checklists: "- [ ] item" lines in plan, description or notes ──────────
  const CHECK = /^(\s*[-*] \[)([ xX])(\] .*)$/gm;
  const checklist = t => ['plan', 'description', 'notes'].flatMap(field =>
    [...String(t[field] || '').matchAll(CHECK)].map((m, n) =>
      ({ field, n, done: m[2] !== ' ', text: m[3].slice(2).trim() })));

  const toggleCheck = guard(async (id, field, n, done) => {
    const t = tasks.find(t => t.id === id);
    let i = 0;
    const text = String(t[field]).replace(CHECK, (all, a, mark, b) => (i++ === n ? a + (done ? 'x' : ' ') + b : all));
    await patch(id, { [field]: text });
    render();
  });

  // ── Chips on rows and cards ───────────────────────────────────────────────
  function chips(t) {
    let out = '';
    const d = due.get(t.id);
    if (d) {
      const cls = !ACTIVE.has(t.status) ? '' : d < day() ? 'overdue' : d === day() ? 'today' : '';
      out += `<span class="x-chip ${cls}">📅 ${d}${cls === 'overdue' ? ' overdue' : ''}</span>`;
    }
    const c = checklist(t);
    if (c.length) out += `<span class="x-chip">☑ ${c.filter(i => i.done).length}/${c.length}</span>`;
    return out;
  }

  function decorate() {
    document.querySelectorAll('#task-body tr[data-id], #card-list .task-card[data-id]').forEach(el => {
      const t = tasks.find(t => t.id === el.dataset.id);
      const html = t && chips(t);
      if (!html || el.querySelector('.x-chips')) return;
      el.querySelector('.td-title, .card-title')
        .insertAdjacentHTML(el.tagName === 'TR' ? 'beforeend' : 'afterend', `<div class="x-chips">${html}</div>`);
    });
  }

  // ── Detail panel: due date, checklist, history, cost ─────────────────────
  function detailSection(t) {
    const el = document.createElement('div');
    el.className = 'x-section';
    el.addEventListener('click', e => e.stopPropagation());
    el.innerHTML = `
      <strong>Due:</strong> <input type="date" value="${due.get(t.id) || ''}">
      ${checklist(t).map(i => `<label><input type="checkbox" data-field="${i.field}" data-n="${i.n}"${i.done ? ' checked' : ''}> ${esc(i.text)}</label>`).join('')}
      <div style="margin-top:8px"><button class="detail-link" data-act="history">History and agent runs</button></div>`;
    el.querySelector('input[type=date]').onchange = guard(async e => {
      await call('PUT', `api/x/due/${t.id}`, { due_date: e.target.value || null });
      await loadDue(); render();
    });
    el.querySelectorAll('input[type=checkbox]').forEach(box => {
      box.onchange = () => toggleCheck(t.id, box.dataset.field, Number(box.dataset.n), box.checked);
    });
    el.querySelector('[data-act=history]').onclick = () => showHistory(t.id);
    return el;
  }

  const showHistory = guard(async id => {
    const [rows, cost] = await Promise.all([call('GET', `api/x/history/${id}`), call('GET', `api/x/cost/${id}`)]);
    const clip = v => { const s = String(v ?? ''); return esc(s.length > 120 ? s.slice(0, 120) + '…' : s); };
    open(`History: ${id}`, `
      <p>${cost.runs} agent run(s) on this task · ${(cost.duration_ms / 60000).toFixed(1)} min ·
         ${Number(cost.input_tokens).toLocaleString()} tokens in · ${Number(cost.output_tokens).toLocaleString()} out ·
         ${Number(cost.cache_read_tokens || 0).toLocaleString()} cache read · <b>${usd(cost.cost_usd)}</b>
         ${cost.runs_with_cost < cost.runs ? `<span class="muted">(${cost.runs - cost.runs_with_cost} run(s) without a cost)</span>` : ''}</p>
      <p class="muted">The change history is kept for 31 days.</p>
      ${table(['When', 'Change', 'From', 'To'], rows.reverse().map(r => [
        esc(new Date(r.changed_at + 'Z').toLocaleString()), esc(r.field_name || r.action.toLowerCase()),
        clip(r.old_value), clip(r.new_value)]))}`);
  });

  // ── Upcoming ──────────────────────────────────────────────────────────────
  function showUpcoming() {
    const dated = tasks.filter(t => ACTIVE.has(t.status) && due.has(t.id))
      .sort((a, b) => due.get(a.id).localeCompare(due.get(b.id)));
    const today = day(), week = day(7);
    const groups = [
      ['Overdue',      d => d < today],
      ['Today',        d => d === today],
      ['Next 7 days',  d => d > today && d <= week],
      ['Later',        d => d > week],
    ];
    const done = tasks.filter(t => t.status === 'done')
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at))).slice(0, 8);
    open('Upcoming', groups.map(([name, test]) => {
      const list = dated.filter(t => test(due.get(t.id)));
      return `<h3>${name} (${list.length})</h3>` + table(['Due', 'ID', 'Title', 'Agent'],
        list.map(t => [due.get(t.id), t.id, esc(t.title), esc(AGENT_LABELS[t.agent] || t.agent)]));
    }).join('') + '<h3>Recently done</h3>' + table(['ID', 'Title'], done.map(t => [t.id, esc(t.title)])));
  }

  // ── Search ────────────────────────────────────────────────────────────────
  function showSearch() {
    open('Search all tasks', `
      <div class="row"><input class="grow" id="x-q" type="search" placeholder="Title, plan, notes, solution, keyword…">
        <button class="btn btn-primary" id="x-go">Search</button></div><div id="x-results"></div>`);
    const run = guard(async () => {
      const hits = await call('GET', `api/x/search?q=${encodeURIComponent($('x-q').value)}`);
      $('x-results').innerHTML = table(['ID', 'Title', 'Status', 'Matched in', ''], hits.map(h => [
        h.id, esc(h.title), esc(h.status), esc(h.matched),
        h.archived ? `<button class="detail-link" data-restore="${h.id}">Restore</button>`
                   : `<button class="detail-link" data-edit="${h.id}">Open</button>`]));
      bindRowActions(run);
    });
    $('x-go').onclick = run;
    $('x-q').onkeydown = e => { if (e.key === 'Enter') run(); };
    $('x-q').value = $('search').value;
    $('x-q').focus();
    if ($('x-q').value.trim().length > 1) run();
  }

  function bindRowActions(refresh) {
    $('x-body').querySelectorAll('[data-edit]').forEach(b => { b.onclick = () => { close(); openEdit(b.dataset.edit); }; });
    $('x-body').querySelectorAll('[data-restore]').forEach(b => {
      b.onclick = guard(async () => {
        await call('POST', `api/backups/${b.dataset.restore}/restore`);
        showToast(`${b.dataset.restore} restored`, 'success');
        await load();
        await refresh();
      });
    });
  }

  // ── Archive and deleted tasks ─────────────────────────────────────────────
  const showArchive = guard(async () => {
    const rows = await call('GET', 'api/backups');
    open('Archived and deleted tasks', `
      <div class="row"><select id="x-reason"><option value="">All</option><option value="deleted">Deleted only</option></select></div>
      <div id="x-list"></div>`);
    const draw = () => {
      const only = $('x-reason').value;
      $('x-list').innerHTML = table(['ID', 'Title', 'Status', 'Reason', 'When', ''], rows
        .filter(r => !only || r.archived_reason === only)
        .map(r => [r.id, esc(r.title), esc(r.status), esc(r.archived_reason || ''), esc(String(r.archived_at).slice(0, 10)),
          `<button class="detail-link" data-restore="${r.id}">Restore</button>`]));
      bindRowActions(showArchive);
    };
    $('x-reason').onchange = draw;
    draw();
  });

  // ── Templates and recurring tasks ─────────────────────────────────────────
  const options = (list, selected) => list.map(([v, l]) =>
    `<option value="${v}"${v === selected ? ' selected' : ''}>${l}</option>`).join('');

  const showTemplates = guard(async (editing) => {
    const list = await call('GET', 'api/x/templates');
    const t = list.find(x => x.template_id === editing) || {};
    open('Templates and recurring tasks', `
      ${table(['Title', 'Severity', 'Agent', 'Repeats', 'Next run', ''], list.map(x => [
        esc(x.title), x.severity, esc(x.agent), x.repeat_every || '—', x.next_run || '—',
        `<button class="detail-link" data-use="${x.template_id}">Use</button>
         <button class="detail-link" data-change="${x.template_id}">Edit</button>
         <button class="detail-link" data-del="${x.template_id}">Delete</button>`]))}
      <h3>${t.template_id ? 'Edit template' : 'New template'}</h3>
      <div class="row"><input class="grow" id="x-t-title" placeholder="Task title" value="${esc(t.title)}"></div>
      <div class="row">
        <select id="x-t-severity">${options(['low','medium','high','critical'].map(v => [v, v]), t.severity || 'medium')}</select>
        <select id="x-t-category">${options(CATEGORIES.map(v => [v, v]), t.category || 'automation')}</select>
        <select id="x-t-agent">${options(AGENTS.map(v => [v, v]), t.agent || 'unassigned')}</select>
        <select id="x-t-every">${options([['', 'No repeat'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly']], t.repeat_every || '')}</select>
        <input type="date" id="x-t-next" title="First / next run" value="${t.next_run || ''}">
      </div>
      <textarea id="x-t-description" placeholder="Description">${esc(t.description)}</textarea>
      <textarea id="x-t-plan" placeholder="Plan. Lines like '- [ ] step' become a checklist.">${esc(t.plan)}</textarea>
      <button class="btn btn-primary" id="x-t-save">Save template</button>
      <p class="muted">A repeating template files a task on its run date. With no date it starts today.</p>`);
    $('x-t-save').onclick = guard(async () => {
      const val = k => $('x-t-' + k).value.trim();
      await call(t.template_id ? 'PUT' : 'POST', 'api/x/templates' + (t.template_id ? '/' + t.template_id : ''), {
        title: val('title'), severity: val('severity'), category: val('category'), agent: val('agent'),
        repeat_every: val('every') || null, next_run: val('next') || null,
        description: val('description'), plan: val('plan') });
      showToast('Template saved', 'success');
      await load();
      showTemplates();
    });
    const by = id => list.find(x => x.template_id === Number(id));
    $('x-body').querySelectorAll('[data-change]').forEach(b => { b.onclick = () => showTemplates(Number(b.dataset.change)); });
    $('x-body').querySelectorAll('[data-del]').forEach(b => {
      b.onclick = guard(async () => {
        if (!confirm(`Delete the template "${by(b.dataset.del).title}"?`)) return;
        await call('DELETE', `api/x/templates/${b.dataset.del}`);
        showTemplates();
      });
    });
    $('x-body').querySelectorAll('[data-use]').forEach(b => {
      b.onclick = () => {
        const x = by(b.dataset.use);
        close(); openAdd();
        ['title', 'description', 'plan', 'severity', 'category', 'agent']
          .forEach(f => { $('m-' + f).value = x[f] || ''; });
      };
    });
  });

  // ── Saved views ───────────────────────────────────────────────────────────
  const FILTERS = ['f-severity', 'f-status', 'f-agent', 'search'];
  let views = [];
  const loadViews = guard(async () => {
    views = await call('GET', 'api/x/views');
    $('x-view').innerHTML = '<option value="">⭐ Saved views…</option>'
      + views.map(v => `<option>${esc(v.name)}</option>`).join('');
  });
  function applyView() {
    const v = views.find(v => v.name === $('x-view').value);
    if (!v) return;
    FILTERS.forEach(id => { $(id).value = v.filters[id] || ''; });
    if (v.filters.tab) switchTab(v.filters.tab); else render();
  }
  const saveView = guard(async () => {
    const name = prompt('Save the current filters as:', $('x-view').value);
    if (!name?.trim()) return;
    const filters = Object.fromEntries(FILTERS.map(id => [id, $(id).value]));
    filters.tab = activeTab;
    await call('PUT', `api/x/views/${encodeURIComponent(name.trim())}`, { filters });
    await loadViews();
    $('x-view').value = name.trim();
    showToast('View saved', 'success');
  });
  const deleteView = guard(async () => {
    const name = $('x-view').value;
    if (!name || !confirm(`Delete the saved view "${name}"?`)) return;
    await call('PUT', `api/x/views/${encodeURIComponent(name)}`, { filters: null });
    await loadViews();
  });

  // ── Analytics ─────────────────────────────────────────────────────────────
  const showAnalytics = guard(async () => {
    const a = await call('GET', 'api/x/analytics');
    const max = Math.max(1, ...a.weeks.flatMap(w => [w.created, w.done]));
    const bar = n => `<span class="x-bar" style="width:${Math.round(n / max * 140)}px"></span>${n}`;
    open('Analytics', `
      <h3>Tasks per week</h3>${table(['Week of', 'Created', 'Done'], a.weeks.map(w => [w.week, bar(w.created), bar(w.done)]))}
      <h3>By agent</h3>${table(['Agent', 'Active', 'Done', 'Avg days to done'],
        a.agents.map(x => [esc(x.agent), x.active, x.done, x.avg_days_to_done ?? '—']))}
      <h3>Agent runs</h3>${table(['Agent', 'Runs', 'Tokens', 'Avg seconds', '👎', 'Cost'],
        a.runs.map(x => [esc(x.agent), x.runs, Number(x.tokens).toLocaleString(), x.avg_seconds ?? '—', x.thumbs_down, usd(x.cost_usd)]))}
      <h3>Cost per finished task</h3>
      <p>${a.cost_per_finished_task.finished_tasks} done task(s) with costed runs ·
         <b>${usd(a.cost_per_finished_task.cost_usd_per_task)}</b> per task · ${usd(a.cost_per_finished_task.cost_usd)} total</p>
      ${table(['Agent', 'Done tasks', 'Runs', 'Cost', 'Per task'],
        a.cost_per_finished_task.by_agent.map(x => [esc(x.agent), x.finished_tasks, x.runs, usd(x.cost_usd), usd(x.cost_usd_per_task)]))}
      <p>Reviewer sent work back to Developer: <b>${a.reviewer_send_backs}</b> time(s).</p>
      <p class="muted">“Done” dates use the task's last update.</p>`);
  });

  // ── Toolbar ───────────────────────────────────────────────────────────────
  document.querySelector('.toolbar').insertAdjacentHTML('afterend', `
    <div class="x-tools">
      <button class="btn btn-ghost" id="x-b-upcoming">📅 Upcoming</button>
      <button class="btn btn-ghost" id="x-b-templates">🧩 Templates</button>
      <button class="btn btn-ghost" id="x-b-search">🔎 Search all</button>
      <button class="btn btn-ghost" id="x-b-archive">🗄 Archived / deleted</button>
      <button class="btn btn-ghost" id="x-b-analytics">📊 Analytics</button>
      <select id="x-view"></select>
      <button class="btn btn-ghost" id="x-b-save">Save view</button>
      <button class="btn btn-ghost" id="x-b-unsave">Delete view</button>
    </div>`);
  $('x-b-upcoming').onclick  = showUpcoming;
  $('x-b-templates').onclick = () => showTemplates();
  $('x-b-search').onclick    = showSearch;
  $('x-b-archive').onclick   = showArchive;
  $('x-b-analytics').onclick = showAnalytics;
  $('x-b-save').onclick      = saveView;
  $('x-b-unsave').onclick    = deleteView;
  $('x-view').onchange       = applyView;

  // ── Hook into the board ───────────────────────────────────────────────────
  async function loadDue() {
    due = new Map((await call('GET', 'api/x/due')).map(r => [r.task_id, r.due_date]));
  }
  const baseRender = render, baseCards = renderCards, baseDetail = insertDetail;
  window.render      = () => { baseRender(); decorate(); };
  window.renderCards = () => { baseCards(); decorate(); };
  window.insertDetail = id => {
    baseDetail(id);
    const t = tasks.find(t => t.id === id);
    const box = document.querySelector(`tr[data-id="${id}"] + .detail-row .detail-inner`);
    if (t && box) box.appendChild(detailSection(t));
    const card = $('cd-' + id);
    if (t && card && !card.querySelector('.x-section')) card.appendChild(detailSection(t));
  };
  window.toggleCardDetail = (base => id => {
    base(id);
    const t = tasks.find(t => t.id === id), card = $('cd-' + id);
    if (t && card && !card.querySelector('.x-section')) card.appendChild(detailSection(t));
  })(toggleCardDetail);

  loadViews();
  loadDue().then(() => render()).catch(e => showToast('Error: ' + e.message, 'error'));
})();
