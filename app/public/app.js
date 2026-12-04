// CRM de Prospecção — interface
const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

const STAGES = [
  { key: '', label: '— Não contatado' },
  { key: 'msg', label: '💬 Mandei msg' },
  { key: 'preview', label: '🖼 Mandei prévia' },
  { key: 'replied', label: '↩ Respondeu' },
  { key: 'called', label: '📞 Liguei' },
];
const RESULTS = [
  { key: '', label: '— Em aberto' },
  { key: 'nao_respondeu', label: '⚪ Não respondeu' },
  { key: 'interessado', label: '🟡 Interessado, não fechou' },
  { key: 'convertido', label: '🟢 Converteu' },
  { key: 'sem_interesse', label: '🔴 Sem interesse' },
  { key: 'numero_inexistente', label: '⚫ Número não existe' },
];
const contacted = (l) => !!l.stage;
// última vez que o lead foi movimentado (andamento, resultado ou observação)
const lastActivity = (l) => [l.stageAt, l.resultAt, l.notes[0]?.at, l.history[l.history.length - 1]?.at].filter(Boolean).sort().pop() || '';
// main: aparece sempre; os demais só com "Mostrar mais"
const STAT_DEFS = [
  { key: 'all', main: true, label: 'Total de leads', color: 'var(--ink)', test: () => true },
  { key: 'contacted', main: true, label: 'Contatados', color: 'var(--blue)', test: contacted },
  { key: 'interessado', main: true, label: 'Interessados', color: '#f59e0b', test: (l) => l.result === 'interessado' },
  { key: 'convertido', main: true, label: 'Conversões', color: '#16a34a', test: (l) => l.result === 'convertido' },
  { key: 'untouched', label: 'Sem contato ainda', color: '#9ca3af', test: (l) => !contacted(l) && !l.result },
  { key: 'replied', label: 'Responderam', color: 'var(--green)', test: (l) => l.stage === 'replied' },
  { key: 'called', label: 'Liguei', color: 'var(--amber)', test: (l) => l.stage === 'called' },
  { key: 'nao_respondeu', label: 'Não responderam', color: '#94a3b8', test: (l) => l.result === 'nao_respondeu' },
  { key: 'sem_interesse', label: 'Sem interesse', color: 'var(--red)', test: (l) => l.result === 'sem_interesse' },
  { key: 'numero_inexistente', label: 'Nº inexistente', color: '#4b5563', test: (l) => l.result === 'numero_inexistente' },
];
const PAGE_SIZE = 50;

const state = { leads: [], niches: [], imports: [], files: {}, rev: 0, niche: '', stat: 'all', page: 1, openLead: null, moreStats: false, selected: new Set(), lastList: [] };

// ---------------------------------------------------------------- preferências (por navegador)
const PREF_KEY = 'crm-prefs';
function loadPrefs() {
  try { return JSON.parse(localStorage.getItem(PREF_KEY)) || {}; } catch { return {}; }
}
function savePrefs() {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify({ niche: state.niche, sort: $('#fSort').value, moreStats: state.moreStats, view: state.view }));
  } catch { /* sem armazenamento: tudo bem */ }
}

// ---------------------------------------------------------------- API
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { 'Content-Type': 'application/json' }, ...opts, body: opts.body ? JSON.stringify(opts.body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

async function loadState() {
  const s = await api('/api/state');
  Object.assign(state, { leads: s.leads, niches: s.niches, imports: s.imports, rev: s.rev });
  if (state.niche && !state.niches.includes(state.niche)) state.niche = '';
  const ids = new Set(s.leads.map((l) => l.id));
  state.selected.forEach((id) => { if (!ids.has(id)) state.selected.delete(id); });
  $('#syncInfo').textContent = `${state.leads.length} lead${state.leads.length === 1 ? '' : 's'} em ${state.niches.length} tabela${state.niches.length === 1 ? '' : 's'}`;
  render();
}

function replaceLead(updated) {
  const i = state.leads.findIndex((l) => l.id === updated.id);
  if (i >= 0) state.leads[i] = updated;
}

function toast(msg, actionLabel, onAction) {
  const t = $('#toast');
  t.textContent = msg;
  if (actionLabel) {
    const b = document.createElement('button');
    b.className = 'toast-action';
    b.textContent = actionLabel;
    b.onclick = () => { t.hidden = true; onAction(); };
    t.append(b);
  }
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, actionLabel ? 6000 : 3500);
}

// ---------------------------------------------------------------- filtros

function nicheLeads() {
  return state.niche ? state.leads.filter((l) => l.niche === state.niche) : state.leads;
}

function filtered() {
  const q = norm($('#fSearch').value.trim());
  const uf = $('#fState').value;
  const city = $('#fCity').value;
  const pot = Number($('#fPotential').value || 0);
  const statTest = STAT_DEFS.find((s) => s.key === state.stat).test;
  const qDigits = q.replace(/\D/g, '');

  const list = nicheLeads().filter((l) => {
    if (uf && l.state !== uf) return false;
    if (city && l.city !== city) return false;
    if (pot && (l.potential || 0) < pot) return false;
    if (!statTest(l)) return false;
    if (q) {
      const hay = norm([l.name, l.city, l.state, l.phoneRaw, l.instagram, l.niche, ...l.notes.map((n) => n.text)].join(' '));
      if (!hay.includes(q) && !(qDigits.length >= 4 && l.phones.some((p) => p.includes(qDigits)))) return false;
    }
    return true;
  });

  const sort = $('#fSort').value;
  const by = {
    potential: (a, b) => (b.potential || 0) - (a.potential || 0) || (b.rating || 0) - (a.rating || 0),
    rating: (a, b) => (b.rating || 0) - (a.rating || 0) || (b.reviews || 0) - (a.reviews || 0),
    reviews: (a, b) => (b.reviews || 0) - (a.reviews || 0),
    name: (a, b) => a.name.localeCompare(b.name, 'pt-BR'),
    date: (a, b) => String(b.prospectDate).localeCompare(String(a.prospectDate)) || b.createdAt.localeCompare(a.createdAt),
    updated: (a, b) => lastActivity(b).localeCompare(lastActivity(a)),
  }[sort];
  return list.sort(by);
}

// ---------------------------------------------------------------- envios de hoje (dias úteis)

const dayStart = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const isWeekday = (d) => d.getDay() !== 0 && d.getDay() !== 6;
function addBusinessDays(d, n) {
  const x = dayStart(d);
  while (n > 0) { x.setDate(x.getDate() + 1); if (isWeekday(x)) n--; }
  return x;
}
const fmtDay = (d) => d.toLocaleDateString('pt-BR', { weekday: 'short', day: '2-digit', month: '2-digit' });
const CLOSED_RESULTS = ['convertido', 'sem_interesse', 'numero_inexistente', 'interessado'];
const hasNumber = (l) => !!(l.whatsapp || l.waLink);

// Próximo follow-up do lead (só quem recebeu prévia): o 1º vence 3 dias úteis após a prévia, o 2º 3 dias úteis após o 1º.
// O 4º dia útil é o limite; depois disso fica "atrasado".
function nextFollowup(l) {
  if (l.stage !== 'preview' || CLOSED_RESULTS.includes(l.result) || !hasNumber(l)) return null;
  const done = l.followups || [];
  if (done.length >= 2) return null;
  const base = done.length ? done[done.length - 1] : l.stageAt;
  if (!base) return null;
  return { n: done.length + 1, base: new Date(base), due: addBusinessDays(base, 3), limit: addBusinessDays(base, 4) };
}

function todayGroups() {
  const today = dayStart(new Date());
  const base = nicheLeads();
  const follow = base.map((l) => ({ l, f: nextFollowup(l) })).filter((x) => x.f && x.f.due <= today)
    .sort((a, b) => a.f.due - b.f.due || (b.l.potential || 0) - (a.l.potential || 0));
  const fresh = base.filter((l) => !l.stage && !l.result && hasNumber(l))
    .sort((a, b) => (b.potential || 0) - (a.potential || 0) || (b.rating || 0) - (a.rating || 0));
  return { today, follow, fresh, base };
}

function todayRow(l, extra, action) {
  const wa = waUrl(l);
  return `<div class="trow" data-id="${l.id}">
    <div class="tmain">
      <button class="lead-name" data-info>${esc(l.name)}</button>
      <div class="lead-meta">${esc([l.city, l.state].filter(Boolean).join(' / '))}${state.niche ? '' : ` <span class="niche-tag">${esc(l.niche)}</span>`}</div>
    </div>
    <div class="phone">${esc(phoneText(l))}</div>
    <div class="tinfo">${extra}</div>
    <button class="qbtn notes-btn" data-notes>📝 Obs.${l.notes.length ? ` <span class="badge">${l.notes.length}</span>` : ''}</button>
    ${wa ? `<a class="wa-icon" href="${esc(wa)}" target="_blank" rel="noopener" title="Abrir conversa no WhatsApp">${WA_ICON}</a>` : '<span></span>'}
    ${action}
  </div>`;
}

function groupHtml(key, title, desc, items) {
  return `<div class="group-head">
      <div><h3>${title} <span class="count">${items.length}</span></h3><p class="sub">${desc}</p></div>
      ${items.length ? `<div class="group-actions">
        <button class="btn ghost" data-copy="${key}">📋 Copiar números</button>
        <button class="btn ghost" data-all="${key}">✔ Marcar todos como enviados</button>
      </div>` : ''}
    </div>`;
}

function renderToday() {
  const { today, follow, fresh, base } = todayGroups();
  $('#todayCount').textContent = follow.length + fresh.length;
  if (state.view !== 'today') return;

  $('#todayTitle').textContent = `Envios de hoje · ${today.toLocaleDateString('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' })}`;
  $('#weekendNote').hidden = isWeekday(today);

  // prévia dos próximos 5 dias úteis
  const next = [];
  let d = today;
  for (let i = 0; i < 5; i++) {
    d = addBusinessDays(d, 1);
    const n = base.filter((l) => { const f = nextFollowup(l); return f && f.due.getTime() === d.getTime(); }).length;
    next.push(`<div><b>${n}</b><span>${fmtDay(d)}</span></div>`);
  }
  $('#upcoming').innerHTML = `<small>Follow-ups nos próximos dias</small><div class="upc">${next.join('')}</div>`;

  $('#groupFollow').innerHTML = groupHtml('follow', '🔁 Follow-ups', 'Receberam a prévia e ainda não responderam.', follow) +
    (follow.length ? follow.map(({ l, f }) => {
      const late = today > f.limit;
      const info = `<span class="fu-tag fu${f.n}">Follow-up ${f.n}</span>
        <span class="fu-when ${late ? 'late' : ''}">${f.n === 1 ? 'Prévia' : 'Follow-up 1'} em ${f.base.toLocaleDateString('pt-BR')}${late ? ' · atrasado' : ''}</span>`;
      return todayRow(l, info, `<button class="btn primary sm" data-fu>✔ Enviado</button>`);
    }).join('') : '<p class="group-empty">Nenhum follow-up para hoje. 🎉</p>');

  $('#groupNew').innerHTML = groupHtml('fresh', '✉️ Primeira mensagem', 'Leads que ainda não receberam nenhuma mensagem.', fresh) +
    (fresh.length ? fresh.map((l) => todayRow(l, `<span class="pot p${l.potential || 0}" title="Potencial">${l.potential ?? '–'}</span>`, `<button class="btn primary sm" data-sent>✔ Enviada</button>`)).join('')
      : '<p class="group-empty">Todos os leads já receberam a primeira mensagem.</p>');
}

function setView(view) {
  state.view = view;
  document.querySelectorAll('.view-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  $('#todayView').hidden = view !== 'today';
  $('#leadsView').hidden = view !== 'leads';
  savePrefs();
  renderToday();
}

document.querySelector('.views').addEventListener('click', (e) => {
  const b = e.target.closest('[data-view]');
  if (b) setView(b.dataset.view);
});

$('#todayView').addEventListener('click', async (e) => {
  const groupBtn = e.target.closest('[data-copy],[data-all]');
  if (groupBtn) {
    const { follow, fresh } = todayGroups();
    const key = groupBtn.dataset.copy || groupBtn.dataset.all;
    const leads = key === 'follow' ? follow.map((x) => x.l) : fresh;
    if (groupBtn.dataset.copy) return showNumbers(leads);
    if (!confirm(`Marcar ${leads.length} lead(s) como ${key === 'follow' ? 'follow-up enviado' : 'primeira mensagem enviada'}?`)) return;
    return bulk(key === 'follow' ? { followup: 'add' } : { stage: 'msg' }, key === 'follow' ? 'Follow-ups registrados' : 'Mensagens registradas', leads.map((l) => l.id));
  }
  const row = e.target.closest('.trow');
  if (!row) return;
  const id = row.dataset.id;
  if (e.target.closest('[data-info]')) return openInfo(id);
  if (e.target.closest('[data-notes]')) return openLead(id);
  const isFu = e.target.closest('[data-fu]');
  if (isFu || e.target.closest('[data-sent]')) {
    const lead = state.leads.find((l) => l.id === id);
    const before = { stage: lead.stage, result: lead.result };
    replaceLead(await api(`/api/leads/${id}`, { method: 'PATCH', body: isFu ? { followup: 'add' } : { stage: 'msg' } }));
    render();
    toast(isFu ? 'Follow-up registrado.' : 'Primeira mensagem registrada.', 'Desfazer', async () => {
      replaceLead(await api(`/api/leads/${id}`, { method: 'PATCH', body: isFu ? { followup: 'undo' } : before }));
      render();
    });
  }
});

// ---------------------------------------------------------------- render

function render() {
  renderTabs();
  renderLocationFilters();
  renderStats();
  renderRows();
}

function renderTabs() {
  const counts = {};
  state.leads.forEach((l) => { counts[l.niche] = (counts[l.niche] || 0) + 1; });
  const tabs = [{ key: '', label: 'Todos os nichos', n: state.leads.length }, ...state.niches.map((n) => ({ key: n, label: n, n: counts[n] || 0 }))];
  $('#nicheTabs').innerHTML = tabs.map((t) =>
    `<button class="tab ${t.key === state.niche ? 'active' : ''}" data-niche="${esc(t.key)}" ${t.key ? 'title="Clique duas vezes para renomear"' : ''}>${esc(t.label)} <span class="count">${t.n}</span></button>`
  ).join('');
}

function renderLocationFilters() {
  const base = nicheLeads();
  const fill = (sel, values, allLabel) => {
    const cur = sel.value;
    sel.innerHTML = `<option value="">${allLabel}</option>` + values.map((v) => `<option ${v === cur ? 'selected' : ''}>${esc(v)}</option>`).join('');
    if (!values.includes(cur)) sel.value = '';
  };
  const ufs = [...new Set(base.map((l) => l.state).filter(Boolean))].sort();
  fill($('#fState'), ufs, 'Todos os estados');
  const uf = $('#fState').value;
  const cities = [...new Set(base.filter((l) => !uf || l.state === uf).map((l) => l.city).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'pt-BR'));
  fill($('#fCity'), cities, 'Todas as cidades');
}

function renderStats() {
  const base = nicheLeads();
  const visible = STAT_DEFS.filter((s) => s.main || state.moreStats || state.stat === s.key);
  $('#stats').innerHTML = visible.map((s) =>
    `<button class="stat ${state.stat === s.key ? 'active' : ''}" style="--c:${s.color}" data-stat="${s.key}"><b>${base.filter(s.test).length}</b><span>${s.label}</span></button>`
  ).join('');
  $('#btnMoreStats').textContent = state.moreStats ? 'Mostrar menos' : 'Mostrar mais';
}

$('#btnMoreStats').addEventListener('click', () => {
  state.moreStats = !state.moreStats;
  savePrefs();
  renderStats();
});

const WA_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2Zm0 18.2a8.2 8.2 0 0 1-4.2-1.2l-.3-.2-3 .8.8-2.9-.2-.3A8.2 8.2 0 1 1 12 20.2Zm4.5-6.1c-.2-.1-1.5-.7-1.7-.8-.2-.1-.4-.1-.6.1l-.8 1c-.1.2-.3.2-.5.1a6.7 6.7 0 0 1-3.3-2.9c-.3-.4.2-.4.7-1.3.1-.2 0-.3 0-.4l-.8-1.8c-.2-.5-.4-.4-.6-.4h-.5c-.2 0-.4.1-.6.3a2.6 2.6 0 0 0-.8 1.9 4.5 4.5 0 0 0 1 2.4 10.3 10.3 0 0 0 4 3.5c1.5.6 2 .7 2.8.6.4-.1 1.5-.6 1.7-1.2.2-.6.2-1.1.1-1.2l-.4-.2Z"/></svg>';

function waUrl(l) {
  if (l.whatsapp) return `https://wa.me/55${l.whatsapp}`;
  return l.waLink || '';
}

function fmtPhone(d) {
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}`;
}

function contactButtons(l) {
  const wa = waUrl(l);
  const btns = [];
  if (wa) btns.push(`<a class="qbtn wa" href="${esc(wa)}" target="_blank" rel="noopener" title="Abrir conversa no WhatsApp">${WA_ICON} WhatsApp</a>`);
  if (l.instagram) btns.push(`<a class="qbtn ig" href="${esc(l.instagram)}" target="_blank" rel="noopener">📷 Instagram</a>`);
  if (l.maps) btns.push(`<a class="qbtn" href="${esc(l.maps)}" target="_blank" rel="noopener">📍 Google Maps</a>`);
  if (l.site) btns.push(`<a class="qbtn" href="${esc(/^https?:/.test(l.site) ? l.site : 'https://' + l.site)}" target="_blank" rel="noopener">🌐 Site</a>`);
  return btns.join('');
}

function phoneText(l) {
  if (l.phones.length) return l.phones.map(fmtPhone).join(' · ');
  return l.waLink ? 'Link do WhatsApp' : '';
}

function fmtLastActivity(l) {
  const iso = lastActivity(l);
  if (!iso) return '<span class="muted">—</span>';
  const d = new Date(iso);
  return `${d.toLocaleDateString('pt-BR')}<small>${d.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small>`;
}

const options = (list, current) => list.map((o) => `<option value="${o.key}" ${o.key === (current || '') ? 'selected' : ''}>${o.label}</option>`).join('');

function renderRows() {
  const list = filtered();
  const pages = Math.max(1, Math.ceil(list.length / PAGE_SIZE));
  state.page = Math.min(state.page, pages);
  const slice = list.slice((state.page - 1) * PAGE_SIZE, state.page * PAGE_SIZE);
  state.lastList = list;
  state.pageIds = slice.map((l) => l.id);

  $('#rows').innerHTML = slice.map((l) => {
    const phoneTxt = phoneText(l);
    const lastNote = l.notes[0];
    const wa = waUrl(l);
    return `<tr data-id="${l.id}" class="${state.selected.has(l.id) ? 'selected' : ''}">
      <td class="sel"><input type="checkbox" data-sel ${state.selected.has(l.id) ? 'checked' : ''}></td>
      <td>
        <button class="lead-name" data-info title="Ver Instagram, Maps e WhatsApp">${esc(l.name)}</button>
        <div class="lead-meta">${esc([l.city, l.state].filter(Boolean).join(' / '))}${state.niche ? '' : ` <span class="niche-tag">${esc(l.niche)}</span>`}</div>
      </td>
      <td><div class="phone ${phoneTxt ? '' : 'none'}">${phoneTxt ? esc(phoneTxt) : 'Sem número'}</div></td>
      <td><span class="pot p${l.potential || 0}" title="Potencial">${l.potential ?? '–'}</span></td>
      <td class="updated">${fmtLastActivity(l)}</td>
      <td><select class="result stage s-${l.stage || 'none'}" data-stage>${options(STAGES, l.stage)}</select></td>
      <td><select class="result r-${l.result || 'aberto'}" data-result>${options(RESULTS, l.result)}</select></td>
      <td>
        <button class="qbtn notes-btn" data-notes>📝 Obs.${l.notes.length ? ` <span class="badge">${l.notes.length}</span>` : ''}</button>
        ${lastNote ? `<div class="note-preview" title="${esc(lastNote.text)}">${esc(lastNote.text)}</div>` : ''}
      </td>
      <td>${wa ? `<a class="wa-icon" href="${esc(wa)}" target="_blank" rel="noopener" title="Enviar mensagem no WhatsApp">${WA_ICON}</a>` : ''}</td>
    </tr>`;
  }).join('');
  renderBulkbar();
  renderToday();

  const empty = $('#empty');
  empty.hidden = list.length > 0;
  if (!list.length) {
    empty.innerHTML = state.leads.length
      ? 'Nenhum lead com esses filtros. <button class="btn link" onclick="clearFilters()">Limpar filtros</button>'
      : 'Nenhum lead ainda. Coloque planilhas .xlsx na pasta CRM ou clique em <b>Subir planilha</b>.';
  }

  const from = list.length ? (state.page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(state.page * PAGE_SIZE, list.length);
  let pagesHtml = '';
  if (pages > 1) {
    for (let i = 1; i <= pages; i++) pagesHtml += `<button class="btn ${i === state.page ? 'primary' : 'ghost'}" data-page="${i}">${i}</button>`;
  }
  $('#pager').innerHTML = `<span>Mostrando ${from}–${to} de ${list.length} leads</span><div class="pages">${pagesHtml}</div>`;
}

// ---------------------------------------------------------------- ações na tabela

$('#rows').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (!tr) return;
  const id = tr.dataset.id;
  if (e.target.matches('td.sel')) { // a célula inteira marca/desmarca, não só a caixinha
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    return renderRows();
  }
  if (e.target.closest('[data-info]')) return openInfo(id);
  if (e.target.closest('[data-notes]')) openLead(id);
});

$('#rows').addEventListener('change', async (e) => {
  const tr = e.target.closest('tr[data-id]');
  if (e.target.matches('[data-sel]')) {
    if (e.target.checked) state.selected.add(tr.dataset.id); else state.selected.delete(tr.dataset.id);
    return renderRows();
  }
  if (e.target.matches('[data-stage]')) {
    replaceLead(await api(`/api/leads/${tr.dataset.id}`, { method: 'PATCH', body: { stage: e.target.value } }));
    return render();
  }
  if (!e.target.matches('[data-result]')) return;
  const id = tr.dataset.id;
  const updated = await api(`/api/leads/${id}`, { method: 'PATCH', body: { result: e.target.value } });
  replaceLead(updated);
  render();
  if (updated.result === 'convertido') { toast('🎉 Lead convertido! Registre o valor da venda nas observações.'); openLead(id); }
});

$('#nicheTabs').addEventListener('click', (e) => {
  const t = e.target.closest('[data-niche]');
  if (!t) return;
  state.niche = t.dataset.niche;
  state.page = 1;
  savePrefs();
  render();
});

$('#nicheTabs').addEventListener('dblclick', async (e) => {
  const t = e.target.closest('[data-niche]');
  if (!t || !t.dataset.niche) return;
  const from = t.dataset.niche;
  const to = prompt('Novo nome para este nicho:', from);
  if (!to || to.trim() === from) return;
  await api('/api/niches', { method: 'PATCH', body: { from, to } });
  state.niche = to.trim();
  await loadState();
});

$('#stats').addEventListener('click', (e) => {
  const s = e.target.closest('[data-stat]');
  if (!s) return;
  state.stat = state.stat === s.dataset.stat ? 'all' : s.dataset.stat;
  state.page = 1;
  render();
});

$('#pager').addEventListener('click', (e) => {
  const b = e.target.closest('[data-page]');
  if (!b) return;
  state.page = Number(b.dataset.page);
  renderRows();
  window.scrollTo({ top: 0, behavior: 'smooth' });
});

['#fSearch', '#fCity', '#fPotential', '#fSort'].forEach((s) => $(s).addEventListener('input', () => { state.page = 1; savePrefs(); renderRows(); }));
$('#fState').addEventListener('input', () => { state.page = 1; renderLocationFilters(); renderRows(); });

function clearFilters() {
  $('#fSearch').value = '';
  $('#fState').value = '';
  $('#fCity').value = '';
  $('#fPotential').value = '';
  state.stat = 'all';
  state.page = 1;
  render();
}
$('#btnClear').addEventListener('click', clearFilters);

$('#btnExport').addEventListener('click', () => {
  location.href = '/api/export' + (state.niche ? `?niche=${encodeURIComponent(state.niche)}` : '');
});

// ---------------------------------------------------------------- modal com os dados do lead

const dlgInfo = $('#dlgInfo');

function openInfo(id) {
  const l = state.leads.find((x) => x.id === id);
  state.openLead = id;
  $('#infoTitle').textContent = l.name;
  $('#infoSub').textContent = [l.niche, [l.city, l.state].filter(Boolean).join(' / ')].filter(Boolean).join(' · ');
  $('#infoLinks').innerHTML = contactButtons(l) || '<p class="sub">Nenhum link cadastrado.</p>';
  const igUser = (l.instagram.match(/instagram\.com\/([^/?#]+)/i) || [])[1];
  const rows = [
    ['WhatsApp', phoneText(l)],
    ['Instagram', igUser ? '@' + igUser : l.instagram],
    ['Nota Google', l.rating != null ? `★ ${String(l.rating).replace('.', ',')} (${l.reviews ?? 0} avaliações)` : ''],
    ['Potencial', l.potential],
    ['Follow-ups', (l.followups || []).map((f, i) => `${i + 1}º em ${new Date(f).toLocaleDateString('pt-BR')}`).join(' · ')],
    ['Endereço', l.address],
    ['Prospectado em', l.prospectDate ? l.prospectDate.split('-').reverse().join('/') : ''],
    ['Planilha de origem', l.source],
  ].filter(([, v]) => v !== '' && v != null);
  $('#infoGrid').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  dlgInfo.showModal();
}

$('#infoNotes').addEventListener('click', () => { dlgInfo.close(); openLead(state.openLead); });

// ---------------------------------------------------------------- ações em massa

$('#bulkResult').innerHTML = '<option value="">Resultado…</option>' + RESULTS.map((r) => `<option value="${r.key || '__open'}">${r.label}</option>`).join('');

function renderBulkbar() {
  const n = state.selected.size;
  $('#bulkbar').hidden = n === 0;
  $('#bulkCount').textContent = `${n} selecionado${n === 1 ? '' : 's'}`;
  const total = state.lastList.length;
  const allSelected = total > 0 && state.lastList.every((l) => state.selected.has(l.id));
  $('#bulkAll').hidden = allSelected || total <= n;
  $('#bulkAll').textContent = `Selecionar todos os ${total} da lista`;
  const page = state.pageIds || [];
  const pageSel = page.filter((id) => state.selected.has(id)).length;
  $('#selPage').checked = page.length > 0 && pageSel === page.length;
  $('#selPage').indeterminate = pageSel > 0 && pageSel < page.length;
}

$('#selPage').addEventListener('change', (e) => {
  (state.pageIds || []).forEach((id) => (e.target.checked ? state.selected.add(id) : state.selected.delete(id)));
  renderRows();
});
$('#bulkAll').addEventListener('click', () => { state.lastList.forEach((l) => state.selected.add(l.id)); renderRows(); });
$('#bulkClear').addEventListener('click', () => { state.selected.clear(); renderRows(); });

async function bulk(body, doneMsg, ids = [...state.selected]) {
  const { count } = await api('/api/leads/bulk', { method: 'POST', body: { ids, ...body } });
  await loadState();
  toast(`${doneMsg} (${count} lead${count === 1 ? '' : 's'})`);
}

$('#bulkFlag').innerHTML = '<option value="">Andamento…</option>' + STAGES.map((s) => `<option value="${s.key || '__none'}">${s.label}</option>`).join('');

$('#bulkFlag').addEventListener('change', async (e) => {
  const v = e.target.value;
  e.target.value = '';
  if (!v) return;
  await bulk({ stage: v === '__none' ? '' : v }, 'Andamento atualizado');
});

$('#bulkResult').addEventListener('change', async (e) => {
  const v = e.target.value;
  e.target.value = '';
  if (!v) return;
  await bulk({ result: v === '__open' ? '' : v }, 'Resultado atualizado');
});

// um número de WhatsApp por lead, no formato +55DDDNUMERO, separados por vírgula
$('#bulkNumbers').addEventListener('click', () => showNumbers(state.leads.filter((l) => state.selected.has(l.id))));

function showNumbers(leads) {
  const numbers = [...new Set(leads.filter((l) => l.whatsapp).map((l) => '+55' + l.whatsapp))];
  const missing = leads.filter((l) => !l.whatsapp);
  $('#numbersText').value = numbers.join(',');
  $('#numbersSub').textContent = `${numbers.length} número${numbers.length === 1 ? '' : 's'} de ${leads.length} lead${leads.length === 1 ? '' : 's'} selecionado${leads.length === 1 ? '' : 's'}`;
  $('#numbersSkipped').hidden = !missing.length;
  $('#numbersSkipped').textContent = `Sem número: ${missing.map((l) => l.name).join(', ')}`;
  $('#dlgNumbers').showModal();
  $('#numbersText').select();
}

$('#btnCopyNumbers').addEventListener('click', async () => {
  const ta = $('#numbersText');
  try { await navigator.clipboard.writeText(ta.value); } catch { ta.select(); document.execCommand('copy'); }
  toast('Números copiados!');
});

$('#bulkNote').addEventListener('click', async () => {
  const note = prompt(`Observação para adicionar em ${state.selected.size} lead(s):`);
  if (note && note.trim()) await bulk({ note }, 'Observação adicionada');
});

$('#bulkDelete').addEventListener('click', async () => {
  if (!confirm(`Excluir ${state.selected.size} lead(s) do CRM? As observações deles serão perdidas.\n(Leads que continuarem nas planilhas da pasta voltam na próxima sincronização.)`)) return;
  await bulk({ remove: true }, 'Leads excluídos');
  state.selected.clear();
  renderRows();
});

// ---------------------------------------------------------------- modal do lead (observações)

const dlgLead = $('#dlgLead');

function openLead(id) {
  state.openLead = id;
  renderLeadModal();
  if (!dlgLead.open) dlgLead.showModal();
  $('#noteText').focus();
}

function renderLeadModal() {
  const l = state.leads.find((x) => x.id === state.openLead);
  if (!l) return;
  $('#leadTitle').textContent = l.name;
  $('#leadSub').textContent = [l.niche, [l.city, l.state].filter(Boolean).join(' / '), l.phoneRaw].filter(Boolean).join(' · ');
  $('#leadLinks').innerHTML = contactButtons(l);
  $('#saleRow').hidden = l.result !== 'convertido' && !l.saleValue;
  $('#saleValue').value = l.saleValue ?? '';
  $('#notesList').innerHTML = l.notes.length
    ? l.notes.map((n) => `<li><time>${new Date(n.at).toLocaleString('pt-BR')}</time>${esc(n.text)}<button class="icon-btn del" data-del="${n.id}" title="Apagar observação">🗑</button></li>`).join('')
    : '<li class="none">Nenhuma observação ainda.</li>';
  $('#historyList').innerHTML = l.history.length
    ? [...l.history].reverse().map((h) => `<li>${new Date(h.at).toLocaleString('pt-BR')} — ${esc(h.text)}</li>`).join('')
    : '<li>Sem movimentações.</li>';
}

async function addNote() {
  const text = $('#noteText').value.trim();
  if (!text) return;
  replaceLead(await api(`/api/leads/${state.openLead}/notes`, { method: 'POST', body: { text } }));
  $('#noteText').value = '';
  renderLeadModal();
  renderRows();
}
$('#btnAddNote').addEventListener('click', addNote);
$('#noteText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) addNote(); });

$('#notesList').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-del]');
  if (!b || !confirm('Apagar esta observação?')) return;
  replaceLead(await api(`/api/leads/${state.openLead}/notes/${b.dataset.del}`, { method: 'DELETE' }));
  renderLeadModal();
  renderRows();
});

$('#saleValue').addEventListener('change', async (e) => {
  replaceLead(await api(`/api/leads/${state.openLead}`, { method: 'PATCH', body: { saleValue: e.target.value } }));
  toast('Valor da venda salvo.');
});

$('#btnDeleteLead').addEventListener('click', async () => {
  const l = state.leads.find((x) => x.id === state.openLead);
  if (!confirm(`Excluir "${l.name}" do CRM? As observações dele serão perdidas.\n(Se o lead continuar na planilha, ele volta na próxima sincronização.)`)) return;
  await api(`/api/leads/${l.id}`, { method: 'DELETE' });
  dlgLead.close();
  await loadState();
});

// ---------------------------------------------------------------- modal de upload

const dlgUpload = $('#dlgUpload');
const upload = { file: null, data: null };

$('#btnUpload').addEventListener('click', () => {
  $('#nicheList').innerHTML = state.niches.map((n) => `<option value="${esc(n)}">`).join('');
  $('#importsList').innerHTML = state.imports.length
    ? state.imports.map((i) => `<li>${new Date(i.at).toLocaleString('pt-BR')} — <b>${esc(i.source)}</b> → ${esc(i.niche)}: +${i.added} novos, ${i.updated} atualizados, ${i.dupInFile + i.otherNiche} repetidos ignorados</li>`).join('')
    : '<li>Nenhuma importação ainda.</li>';
  dlgUpload.showModal();
});

function nicheFromFileName(name) {
  const base = name.replace(/\.xlsx?$/i, '');
  const m = base.match(/prospec[cç][aã]o\s+(.+?)\s*[—–-]+\s*base de leads/i);
  return (m ? m[1] : base).trim();
}

function pickFile(file) {
  if (!file) return;
  if (!/\.xlsx?$/i.test(file.name)) return toast('Escolha um arquivo .xlsx do Excel.');
  upload.file = file;
  upload.data = null;
  $('#fileName').textContent = file.name;
  const guess = nicheFromFileName(file.name);
  const existing = state.niches.find((n) => norm(n) === norm(guess));
  $('#uploadNiche').value = existing || guess;
  $('#preview').hidden = true;
  $('#mapBox').hidden = true;
  $('#btnConfirm').disabled = true;
  $('#btnPreview').disabled = true;
  const reader = new FileReader();
  reader.onload = async () => {
    upload.data = reader.result.split(',')[1];
    await inspectUpload();
  };
  reader.readAsDataURL(file);
}

// ---- mapeamento de colunas (aceita planilhas fora do padrão)
const MAP_FIELDS = [
  ['name', 'Nome *'], ['city', 'Cidade'], ['state', 'Estado (UF)'], ['phone', 'Telefone / WhatsApp'],
  ['instagram', 'Instagram'], ['maps', 'Link do Google Maps'], ['site', 'Site'], ['address', 'Endereço'],
  ['reviews', 'Nº de avaliações'], ['rating', 'Nota'], ['potential', 'Potencial (1 a 5)'], ['date', 'Data de prospecção'],
];

async function inspectUpload(sheet, headerRow) {
  try {
    const info = await api('/api/import/inspect', { method: 'POST', body: { data: upload.data, sheet, headerRow } });
    upload.info = info;
    $('#mapSheet').innerHTML = info.sheets.map((s) => `<option ${s === info.sheet ? 'selected' : ''}>${esc(s)}</option>`).join('');
    $('#mapHeaderRow').value = info.headerRow;
    $('#mapRows').innerHTML = MAP_FIELDS.map(([key, label]) => {
      const opts = info.columns.map((c) => `<option value="${c.index}" ${info.mapping[key] === c.index ? 'selected' : ''}>${esc(c.header)}${c.samples.length ? ' — ex.: ' + esc(c.samples[0]) : ''}</option>`).join('');
      return `<tr><td>${label}</td><td><select data-field="${key}"><option value="">(não importar)</option>${opts}</select></td></tr>`;
    }).join('');
    $('#mapInfo').textContent = `${info.rowCount} linha(s) de dados na aba "${info.sheet}".`;
    $('#mapBox').hidden = false;
    $('#btnPreview').disabled = false;
  } catch (e) {
    toast(e.message);
  }
}

function currentMapping() {
  const mapping = {};
  $$('#mapRows select').forEach((s) => { if (s.value !== '') mapping[s.dataset.field] = Number(s.value); });
  return mapping;
}

$('#mapSheet').addEventListener('change', (e) => inspectUpload(e.target.value));
$('#mapHeaderRow').addEventListener('change', (e) => inspectUpload($('#mapSheet').value, Math.max(0, parseInt(e.target.value, 10) || 0)));
$('#mapRows').addEventListener('change', () => { $('#btnConfirm').disabled = true; $('#preview').hidden = true; });

$('#fileInput').addEventListener('change', (e) => pickFile(e.target.files[0]));
const drop = $('#drop');
drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); pickFile(e.dataTransfer.files[0]); });
$('#uploadNiche').addEventListener('input', () => { $('#btnConfirm').disabled = true; $('#preview').hidden = true; });

async function runImport(dryRun) {
  if (!upload.data) return toast('Aguarde o arquivo carregar…');
  const niche = $('#uploadNiche').value.trim();
  if (!niche) return toast('Informe o nicho da planilha.');
  try {
    const mapping = currentMapping();
    if (mapping.name === undefined) return toast('Indique qual coluna é o nome do lead.');
    return await api('/api/import', { method: 'POST', body: { fileName: upload.file.name, niche, data: upload.data, dryRun, sheet: $('#mapSheet').value, headerRow: parseInt($('#mapHeaderRow').value, 10) || 0, mapping } });
  } catch (e) {
    toast('Erro ao ler a planilha: ' + e.message);
  }
}

$('#btnPreview').addEventListener('click', async () => {
  const r = await runImport(true);
  if (!r) return;
  const isNew = !state.niches.includes(r.niche);
  const list = (arr) => arr.map(esc).join(', ');
  $('#preview').innerHTML = `
    <div class="grid">
      <div><b>${r.read}</b><span>linhas lidas</span></div>
      <div><b style="color:var(--green)">${r.added}</b><span>leads novos</span></div>
      <div><b style="color:var(--blue)">${r.updated}</b><span>atualizados</span></div>
      <div><b>${r.unchanged}</b><span>já estavam iguais</span></div>
      <div><b style="color:var(--red)">${r.dupInFile + r.otherNiche}</b><span>repetidos ignorados</span></div>
    </div>
    <p>${isNew ? `Vai criar o nicho novo <b>${esc(r.niche)}</b>.` : `Vai atualizar o nicho <b>${esc(r.niche)}</b>. Status e observações já registrados são mantidos.`}</p>
    ${r.samples.added.length ? `<p>Novos: ${list(r.samples.added)}${r.added > r.samples.added.length ? '…' : ''}</p>` : ''}
    ${r.samples.dupInFile.length ? `<p>Repetidos dentro da planilha: ${list(r.samples.dupInFile)}</p>` : ''}
    ${r.samples.otherNiche.length ? `<p>Já cadastrados em outro nicho: ${list(r.samples.otherNiche)}</p>` : ''}
    ${r.skipped ? `<p>${r.skipped} linha(s) sem nome foram ignoradas.</p>` : ''}`;
  $('#preview').hidden = false;
  $('#btnConfirm').disabled = r.added + r.updated === 0;
  if (r.added + r.updated === 0) toast('Nada novo nessa planilha — todos os leads já estão no CRM.');
});

$('#btnConfirm').addEventListener('click', async () => {
  const r = await runImport(false);
  if (!r) return;
  dlgUpload.close();
  upload.file = upload.data = null;
  $('#fileName').textContent = '';
  $('#mapBox').hidden = true;
  $('#fileInput').value = '';
  $('#preview').hidden = true;
  $('#btnPreview').disabled = $('#btnConfirm').disabled = true;
  state.niche = r.niche;
  await loadState();
  toast(`Importado: ${r.added} novos, ${r.updated} atualizados, ${r.dupInFile + r.otherNiche} repetidos ignorados.`);
});

// ---------------------------------------------------------------- modal de busca de leads

const dlgSearch = $('#dlgSearch');

async function loadSearchConfig() {
  const c = await api('/api/search/config');
  $('#kModel').value = c.aiModel;
  $('#keysSummary').textContent = `Chaves de API · Google: ${c.hasPlacesKey ? 'cadastrada' : 'faltando'} · IA: ${c.hasAiKey ? 'cadastrada' : 'não usada'}`;
  hasPlacesKey = c.hasPlacesKey;
  syncScope();
  return c;
}

$('#btnSearch').addEventListener('click', async () => {
  $('#searchNicheList').innerHTML = state.niches.map((n) => `<option value="${esc(n)}">`).join('');
  $('#searchResult').hidden = true;
  syncScope();
  dlgSearch.showModal();
  try { await loadSearchConfig(); } catch (e) { toast('Erro: ' + e.message); }
});

$('#btnSaveKeys').addEventListener('click', async (e) => {
  e.preventDefault();
  try {
    await api('/api/search/config', { method: 'PUT', body: { placesKey: $('#kPlaces').value, aiKey: $('#kAi').value, aiModel: $('#kModel').value } });
    $('#kPlaces').value = $('#kAi').value = '';
    await loadSearchConfig();
    toast('Chaves salvas neste computador.');
  } catch (err) { toast('Erro: ' + err.message); }
});

const cityCache = {};
let cityNames = [];
let cityActive = -1;
const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

// lista de cidades com filtro que ignora acentos e maiúsculas
function renderCityList(showAll) {
  const ul = $('#cityList');
  const q = showAll ? '' : plain($('#sCity').value.trim());
  const found = cityNames.filter((n) => !q || plain(n).includes(q));
  const starts = found.filter((n) => plain(n).startsWith(q));
  const shown = [...starts, ...found.filter((n) => !starts.includes(n))].slice(0, 200);
  cityActive = shown.length && q ? 0 : -1;
  ul.innerHTML = shown.length
    ? shown.map((n, i) => `<li data-v="${esc(n)}" class="${i === cityActive ? 'active' : ''}">${esc(n)}</li>`).join('')
    : '<li class="none">Nenhuma cidade encontrada</li>';
  ul.hidden = false;
}
function closeCityList() { $('#cityList').hidden = true; }
function pickCity(name) { $('#sCity').value = name; closeCityList(); }

$('#cityToggle').addEventListener('click', () => {
  if ($('#cityList').hidden) { renderCityList(true); $('#sCity').focus(); } else closeCityList();
});
$('#sCity').addEventListener('input', () => renderCityList(false));
$('#sCity').addEventListener('focus', () => { if (cityNames.length && !$('#sCity').value) renderCityList(true); });
$('#cityList').addEventListener('mousedown', (e) => {
  const li = e.target.closest('li[data-v]');
  if (li) { e.preventDefault(); pickCity(li.dataset.v); }
});
$('#sCity').addEventListener('keydown', (e) => {
  const items = [...$('#cityList').querySelectorAll('li[data-v]')];
  if (e.key === 'Escape') return closeCityList();
  if (!items.length && e.key !== 'ArrowDown') return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if ($('#cityList').hidden) return renderCityList(true);
    cityActive = (cityActive + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((li, i) => li.classList.toggle('active', i === cityActive));
    items[cityActive].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && !$('#cityList').hidden && cityActive >= 0) {
    e.preventDefault();
    pickCity(items[cityActive].dataset.v);
  }
});
document.addEventListener('click', (e) => { if (!e.target.closest('#cityCombo')) closeCityList(); });

const setShown = (el, on) => { el.hidden = !on; el.style.display = on ? '' : 'none'; };
let hasPlacesKey = false;

function syncScope() {
  const s = $('#sScope').value;
  const osm = $('#sSource').value === 'osm';
  setShown($('#fState'), s !== 'country');            // Brasil inteiro: sem estado
  setShown($('#fCity'), s === 'city');                // estado inteiro: sem cidade
  setShown($('#fCities'), !osm && s !== 'city');
  setShown($('#fMax'), !osm);
  setShown($('#fMaxOsm'), osm);
  setShown($('#fOnlyPhone'), osm);
  setShown($('#osmNote'), osm);
  $('#keysBox').open = !osm && !hasPlacesKey;
}
$('#sSource').addEventListener('change', syncScope);

// ao escolher o estado, carrega só as cidades dele (IBGE) na lista do campo Cidade
async function loadCities() {
  const uf = $('#sState').value;
  const input = $('#sCity');
  input.value = '';
  cityNames = [];
  closeCityList();
  if (!uf) { input.disabled = $('#cityToggle').disabled = true; input.placeholder = 'Escolha o estado primeiro'; return; }
  input.disabled = $('#cityToggle').disabled = false;
  input.placeholder = 'Carregando cidades…';
  try {
    if (!cityCache[uf]) cityCache[uf] = (await api('/api/cities?uf=' + uf)).cities;
    if ($('#sState').value !== uf) return; // trocou de estado enquanto carregava
    cityNames = cityCache[uf];
    input.placeholder = `Digite ou escolha (${cityNames.length} cidades)`;
  } catch (e) {
    input.placeholder = 'Digite a cidade (lista indisponível)';
    toast(e.message);
  }
}
$('#sState').addEventListener('change', loadCities);
$('#sScope').addEventListener('change', syncScope);

let searchJobId = null;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

function showSearchResult(job, useAi) {
  const lines = [];
  if (!job.error && !job.cancelled && job.found === 0) {
    lines.push(job.source === 'osm'
      ? '<p><b>Nenhum resultado.</b> No OpenStreetMap isso é comum. Tente: desmarcar "Só empresas com telefone", buscar no estado em vez da cidade, ou trocar o termo (ex.: "pedreiro" e "pedreira" são coisas diferentes). Se a empresa for conhecida, a fonte Google Places costuma ter mais dados.</p>'
      : '<p><b>Nenhum resultado.</b> Tente outro termo ou outra cidade.</p>');
  } else if (!job.error && !job.cancelled && job.added === 0) {
    lines.push('<p>Os resultados encontrados já estavam todos no CRM (repetidos).</p>');
  }
  if (job.cancelled) lines.push('<p>Busca cancelada. O que já foi encontrado ficou salvo.</p>');
  if (job.error) lines.push(`<p style="color:var(--red)">Parou por erro: ${esc(job.error)}. O que já foi encontrado ficou salvo.</p>`);
  if (useAi) lines.push(`<p>${job.aiError ? 'IA: ' + esc(job.aiError) : `Nota de potencial dada a ${job.aiScored} lead(s).`}</p>`);
  if (job.samples.length) lines.push(`<p>Novos: ${job.samples.map(esc).join(', ')}${job.added > job.samples.length ? '…' : ''}</p>`);
  $('#searchResult').innerHTML = `
    <div class="grid">
      ${job.source === 'osm' ? '' : `<div><b>${job.done}/${job.total}</b><span>cidades pesquisadas</span></div>`}
      <div><b>${job.found}</b><span>encontrados ${job.source === 'osm' ? 'no OpenStreetMap' : 'no Google'}</span></div>
      <div><b style="color:var(--green)">${job.added}</b><span>leads novos</span></div>
      <div><b style="color:var(--blue)">${job.updated}</b><span>atualizados</span></div>
      <div><b style="color:var(--red)">${job.dup}</b><span>repetidos ignorados</span></div>
    </div>${lines.join('')}`;
  $('#searchResult').hidden = false;
}

$('#btnCancelSearch').addEventListener('click', async (e) => {
  e.preventDefault();
  if (searchJobId) await api('/api/search/cancel', { method: 'POST', body: { id: searchJobId } });
  $('#btnCancelSearch').disabled = true;
});

$('#btnRunSearch').addEventListener('click', async (e) => {
  e.preventDefault();
  const scope = $('#sScope').value;
  const body = {
    term: $('#sTerm').value.trim(), scope, city: $('#sCity').value.trim(), state: $('#sState').value.trim(),
    cities: Number($('#sCities').value), useAi: $('#sAi').checked, source: $('#sSource').value,
    requirePhone: $('#sOnlyPhone').checked,
  };
  body.max = Number(body.source === 'osm' ? $('#sMaxOsm').value : $('#sMax').value);
  if (!body.term) return toast('Preencha o que buscar.');
  if (scope !== 'country' && body.state.length !== 2) return toast('Escolha o estado.');
  if (scope === 'city' && !body.city) return toast('Preencha a cidade.');
  const btn = $('#btnRunSearch');
  btn.disabled = true;
  btn.textContent = 'Preparando…';
  try {
    if (body.source === 'google' && scope !== 'city') {
      const est = await api('/api/search', { method: 'POST', body: { ...body, estimateOnly: true } });
      const where = scope === 'state' ? `de ${body.state.toUpperCase()}` : 'do Brasil';
      const ok = confirm(`Vai pesquisar as ${est.cities} maiores cidades ${where} (${est.first.join(', ')}…).\n\nSerão até ${est.requests} consultas ao Google Places, que consomem a cota da sua chave. Continuar?`);
      if (!ok) return;
    }
    const { job: id, total } = await api('/api/search', { method: 'POST', body });
    searchJobId = id;
    $('#btnCancelSearch').hidden = false;
    $('#btnCancelSearch').disabled = false;
    $('#searchResult').hidden = true;
    for (;;) {
      const job = await api('/api/search/job?id=' + id);
      btn.textContent = job.source === 'osm' ? 'Consultando o OpenStreetMap… pode levar alguns minutos' : `Buscando… ${job.done}/${total} cidades · ${job.added} novos`;
      if (job.finished) {
        state.niche = job.niche;
        await loadState();
        showSearchResult(job, body.useAi);
        break;
      }
      await wait(1500);
    }
  } catch (err) {
    toast('Erro na busca: ' + err.message);
  } finally {
    searchJobId = null;
    $('#btnCancelSearch').hidden = true;
    btn.disabled = false;
    btn.textContent = 'Buscar e adicionar ao CRM';
  }
});

syncScope();

// ---------------------------------------------------------------- inicialização

const prefs = loadPrefs();
state.niche = prefs.niche || '';
if (prefs.sort) $('#fSort').value = prefs.sort;
state.moreStats = !!prefs.moreStats;
setView(prefs.view === 'today' ? 'today' : 'leads');
loadState().catch((e) => toast('Não consegui falar com o servidor: ' + e.message));

// atualiza sozinho quando a pasta for sincronizada em segundo plano
setInterval(async () => {
  if (document.hidden || dlgLead.open || dlgUpload.open || dlgInfo.open || dlgSearch.open) return;
  try {
    const { rev } = await api('/api/rev');
    if (rev !== state.rev) await loadState();
  } catch { /* servidor desligado */ }
}, 5000);
