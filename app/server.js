// CRM de Prospecção — servidor local (Node puro, sem dependências externas)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('./vendor/xlsx.full.min.js');

const PORT = Number(process.env.PORT) || 3535;
const ROOT = path.resolve(__dirname, '..');          // pasta CRM (onde ficam as planilhas)
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'crm.json');
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json'); // chaves de API (fora do Git)
const searchLib = require('./search.js');

// ---------------------------------------------------------------- banco (JSON)

function emptyDb() {
  return { version: 1, leads: [], niches: [], files: {}, imports: [] };
}

function loadDb() {
  let data;
  try { data = Object.assign(emptyDb(), JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); }
  catch { return emptyDb(); }
  // versões antigas guardavam o andamento como 3 marcações; agora é um valor só
  for (const l of data.leads) {
    if (l.stage !== undefined) continue;
    const f = l.flags || {};
    l.stage = f.replied ? 'replied' : f.called ? 'called' : f.msg ? 'msg' : '';
    l.stageAt = l.stage ? f[l.stage] : null;
  }
  return data;
}

let db = loadDb();
let rev = Date.now();

function saveDb() {
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const tmp = DB_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(db));
  fs.renameSync(tmp, DB_FILE);
  // um backup por dia
  const day = new Date().toISOString().slice(0, 10);
  const bk = path.join(BACKUP_DIR, `crm-${day}.json`);
  if (!fs.existsSync(bk)) fs.copyFileSync(DB_FILE, bk);
  rev = Date.now();
}

const uid = () => crypto.randomBytes(6).toString('hex');
const now = () => new Date().toISOString();

// ---------------------------------------------------------------- normalização

const strip = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim();

// Identifica cada coluna pelo texto do cabeçalho, para aceitar variações entre planilhas.
const COLUMN_RULES = [
  ['name', (h) => /^nome|empresa|estudio|estabelecimento|negocio/.test(h)],
  ['city', (h) => /cidade|municipio/.test(h)],
  ['state', (h) => /^estado$|^uf$/.test(h)],
  ['phone', (h) => /telefone|whats|celular|contato|fone/.test(h)],
  ['instagram', (h) => /insta/.test(h)],
  ['maps', (h) => /maps|google maps|link/.test(h) && !/avalia|nota/.test(h)],
  ['reviews', (h) => /avalia/.test(h)],
  ['rating', (h) => /nota|rating|estrela/.test(h)],
  ['potential', (h) => /potencial/.test(h)],
  ['date', (h) => /data/.test(h)],
  ['address', (h) => /endereco/.test(h)],
  ['site', (h) => /^site|website/.test(h)],
];

function mapHeader(row) {
  const map = {};
  row.forEach((cell, i) => {
    const h = strip(cell);
    if (!h) return;
    for (const [key, test] of COLUMN_RULES) {
      if (map[key] === undefined && test(h)) { map[key] = i; break; }
    }
  });
  return map;
}

function extractPhones(raw) {
  const s = String(raw ?? '');
  const found = s.match(/\(?\d{2}\)?[\s.-]*9?\d{4}[\s.-]?\d{4}/g) || [];
  const phones = [...new Set(found.map((p) => p.replace(/\D/g, '')).filter((d) => d.length >= 10 && d.length <= 11))];
  const wa = s.match(/(?:https?:\/\/)?wa\.me\/[^\s]+/i);
  return { phones, waLink: wa ? (wa[0].startsWith('http') ? wa[0] : 'https://' + wa[0]) : '' };
}

function pickWhatsapp(phones) {
  const mobile = phones.find((d) => d.length === 11 && d[2] === '9');
  return mobile || phones[0] || '';
}

function placeIdOf(url) {
  const m = String(url ?? '').match(/place_id[:=]([A-Za-z0-9_-]+)/);
  return m ? m[1] : '';
}

function excelDate(v) {
  if (v === '' || v == null) return '';
  if (typeof v === 'number') {
    const d = XLSX.SSF.parse_date_code(v);
    if (d) return `${d.y}-${String(d.m).padStart(2, '0')}-${String(d.d).padStart(2, '0')}`;
  }
  const m = String(v).match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return String(v);
}

const num = (v) => {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};

function nicheFromFileName(fileName) {
  const base = path.basename(fileName).replace(/\.xlsx?$/i, '');
  const m = base.match(/prospec[cç][aã]o\s+(.+?)\s*[—–-]+\s*base de leads/i);
  return (m ? m[1] : base).trim();
}

// Lê a planilha e devolve linhas normalizadas + status vindos da aba de acompanhamento.
function parseWorkbook(buffer) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetName = wb.SheetNames.find((n) => /prospec/i.test(n)) || wb.SheetNames[0];
  const rows = XLSX.utils.sheet_to_json(wb.Sheets[sheetName], { header: 1, defval: '' });
  const headerIdx = rows.findIndex((r) => {
    const m = mapHeader(r);
    return m.name !== undefined && (m.phone !== undefined || m.maps !== undefined);
  });
  if (headerIdx < 0) throw new Error('Não encontrei o cabeçalho (preciso de colunas de Nome e Telefone ou Google Maps).');
  const col = mapHeader(rows[headerIdx]);
  const get = (r, k) => (col[k] === undefined ? '' : r[col[k]]);

  // Status de negociação da aba "Acompanhamento de Vendas", se existir
  const negotiation = {};
  const accName = wb.SheetNames.find((n) => /acompanhamento|vendas/i.test(n));
  if (accName) {
    const acc = XLSX.utils.sheet_to_json(wb.Sheets[accName], { header: 1, defval: '' });
    const h = acc[0] || [];
    const iNeg = h.findIndex((c) => /negocia/i.test(c));
    const iMaps = h.findIndex((c) => /maps/i.test(c));
    const iName = h.findIndex((c) => /^nome/i.test(c));
    const iBuy = h.findIndex((c) => /comprou/i.test(c));
    const iVal = h.findIndex((c) => /valor/i.test(c));
    acc.slice(1).forEach((r) => {
      const key = placeIdOf(r[iMaps]) || strip(r[iName]);
      if (!key) return;
      negotiation[key] = { status: String(r[iNeg] ?? ''), bought: String(r[iBuy] ?? ''), value: num(r[iVal]) };
    });
  }

  const leads = [];
  let skipped = 0;
  for (const r of rows.slice(headerIdx + 1)) {
    const name = String(get(r, 'name')).trim();
    if (!name) { if (r.some((c) => c !== '')) skipped++; continue; }
    const phoneRaw = String(get(r, 'phone')).trim();
    const { phones, waLink } = extractPhones(phoneRaw);
    const maps = String(get(r, 'maps')).trim();
    const placeId = placeIdOf(maps);
    leads.push({
      name,
      city: String(get(r, 'city')).trim(),
      state: String(get(r, 'state')).trim().toUpperCase(),
      phoneRaw,
      phones,
      whatsapp: pickWhatsapp(phones),
      waLink,
      instagram: String(get(r, 'instagram')).trim(),
      maps,
      placeId,
      address: String(get(r, 'address')).trim(),
      site: String(get(r, 'site')).trim(),
      reviews: num(get(r, 'reviews')),
      rating: num(get(r, 'rating')),
      potential: num(get(r, 'potential')),
      prospectDate: excelDate(get(r, 'date')),
      _neg: negotiation[placeId] || negotiation[strip(name)] || null,
    });
  }
  return { leads, skipped, sheetName };
}

// ---------------------------------------------------------------- deduplicação

function nameKey(l) { return strip(l.name).replace(/[^a-z0-9]/g, '') + '|' + strip(l.city); }

function buildIndex(leads) {
  const idx = new Map();
  for (const l of leads) {
    if (l.placeId) idx.set('p:' + l.placeId, l);
    for (const p of l.phones || []) idx.set('t:' + p, l);
    if (l.waLink) idx.set('w:' + l.waLink.toLowerCase(), l);
    idx.set('n:' + nameKey(l), l);
  }
  return idx;
}

function findMatch(idx, l) {
  const keys = [];
  if (l.placeId) keys.push('p:' + l.placeId);
  for (const p of l.phones) keys.push('t:' + p);
  if (l.waLink) keys.push('w:' + l.waLink.toLowerCase());
  keys.push('n:' + nameKey(l));
  for (const k of keys) if (idx.has(k)) return idx.get(k);
  return null;
}

const DATA_FIELDS = ['name', 'city', 'state', 'phoneRaw', 'phones', 'whatsapp', 'waLink', 'instagram', 'maps', 'placeId', 'address', 'site', 'reviews', 'rating', 'potential', 'prospectDate'];

function newLead(row, niche, source) {
  const lead = {
    id: uid(), niche, source, createdAt: now(), updatedAt: now(),
    stage: '', stageAt: null, followups: [],
    result: '', resultAt: null, saleValue: null, notes: [], history: [],
  };
  for (const f of DATA_FIELDS) lead[f] = row[f];
  // aproveita o status que já estava na planilha
  const neg = row._neg;
  if (neg) {
    const s = strip(neg.status);
    if (/mensagem|enviad/.test(s)) lead.stage = 'msg';
    if (/previa/.test(s)) lead.stage = 'preview';
    if (/liga/.test(s)) lead.stage = 'called';
    if (/respond/.test(s) && !/nao respond/.test(s)) lead.stage = 'replied';
    if (lead.stage) lead.stageAt = now();
    if (/nao respond/.test(s)) lead.result = 'nao_respondeu';
    if (/sim/.test(strip(neg.bought)) || /fechad|convert|vend/.test(s)) lead.result = 'convertido';
    else if (/sem interesse|nao quer|recus/.test(s)) lead.result = 'sem_interesse';
    else if (/interess|negocia|proposta/.test(s)) lead.result = 'interessado';
    if (neg.value) lead.saleValue = neg.value;
    if (neg.status && !/nao contatado/.test(s)) lead.history.push({ at: now(), text: `Status importado da planilha: ${neg.status}` });
  }
  return lead;
}

// Importa (ou simula, com dryRun) as linhas de uma planilha em um nicho.
function importRows(parsed, niche, source, dryRun) {
  const idx = buildIndex(db.leads);
  const seenInFile = buildIndex([]);
  const res = { niche, source, read: parsed.leads.length, added: 0, updated: 0, unchanged: 0, dupInFile: 0, otherNiche: 0, skipped: parsed.skipped, samples: { added: [], dupInFile: [], otherNiche: [] } };
  const toAdd = [];

  for (const row of parsed.leads) {
    if (findMatch(seenInFile, row)) {
      res.dupInFile++;
      if (res.samples.dupInFile.length < 8) res.samples.dupInFile.push(row.name);
      continue;
    }
    for (const [k, v] of buildIndex([row])) seenInFile.set(k, v);

    const existing = findMatch(idx, row);
    if (existing) {
      if (existing.niche !== niche) {
        res.otherNiche++;
        if (res.samples.otherNiche.length < 8) res.samples.otherNiche.push(`${row.name} (já está em ${existing.niche})`);
        continue;
      }
      const changed = DATA_FIELDS.filter((f) => JSON.stringify(existing[f]) !== JSON.stringify(row[f]) && row[f] !== '' && row[f] != null);
      if (changed.length) {
        res.updated++;
        if (!dryRun) { for (const f of changed) existing[f] = row[f]; existing.updatedAt = now(); }
      } else res.unchanged++;
    } else {
      res.added++;
      if (res.samples.added.length < 8) res.samples.added.push(row.name);
      toAdd.push(row);
    }
  }

  if (!dryRun) {
    for (const row of toAdd) db.leads.push(newLead(row, niche, source));
    if (!db.niches.includes(niche)) db.niches.push(niche);
    const { samples, ...log } = res;
    db.imports.unshift({ at: now(), ...log });
    db.imports = db.imports.slice(0, 200);
    saveDb();
  }
  return res;
}

// ---------------------------------------------------------------- sincronização da pasta

const isSheet = (f) => /\.xlsx$/i.test(f) && !f.startsWith('~$');

function syncFolder(force = false) {
  const results = [];
  for (const f of fs.readdirSync(ROOT).filter(isSheet)) {
    const full = path.join(ROOT, f);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    const known = db.files[f];
    if (!force && known && known.mtime === stat.mtimeMs) continue;
    try {
      const parsed = parseWorkbook(fs.readFileSync(full));
      const niche = (known && known.niche) || nicheFromFileName(f);
      const r = importRows(parsed, niche, f, false);
      db.files[f] = { niche, mtime: stat.mtimeMs, at: now() };
      saveDb();
      results.push(r);
      console.log(`[sync] ${f} → ${niche}: +${r.added} novos, ${r.updated} atualizados, ${r.dupInFile + r.otherNiche} duplicados`);
    } catch (e) {
      // arquivo pode estar aberto/sendo salvo pelo Excel; tenta de novo no próximo ciclo
      console.log(`[sync] não consegui ler ${f}: ${e.message}`);
      results.push({ source: f, error: e.message });
    }
  }
  return results;
}

let syncTimer = null;
function scheduleSync() {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => syncFolder(), 2000);
}

// ---------------------------------------------------------------- exportação

const RESULT_LABEL = { '': 'Em aberto', nao_respondeu: 'Não respondeu', convertido: 'Convertido', sem_interesse: 'Sem interesse', interessado: 'Interessado (não fechou)', numero_inexistente: 'Número inexistente' };
const STAGE_LABEL = { '': 'Não contatado', msg: 'Mandei msg', preview: 'Mandei prévia', replied: 'Respondeu', called: 'Liguei' };
const fmtDate = (iso) => (iso ? new Date(iso).toLocaleString('pt-BR') : '');

function exportXlsx(niche) {
  const leads = db.leads.filter((l) => !niche || l.niche === niche);
  const rows = leads.map((l) => ({
    Nicho: l.niche, Nome: l.name, Cidade: l.city, Estado: l.state, 'Telefone/WhatsApp': l.phoneRaw,
    Instagram: l.instagram, 'Google Maps': l.maps, 'Avaliações Google': l.reviews, 'Nota Google': l.rating,
    'Potencial 1-5': l.potential, 'Data de Prospecção': l.prospectDate,
    Andamento: STAGE_LABEL[l.stage] || l.stage, 'Data do andamento': fmtDate(l.stageAt),
    'Follow-up 1': fmtDate((l.followups || [])[0]), 'Follow-up 2': fmtDate((l.followups || [])[1]),
    Resultado: RESULT_LABEL[l.result] || l.result, 'Valor da venda': l.saleValue,
    Observações: l.notes.map((n) => `[${fmtDate(n.at)}] ${n.text}`).join('\n'),
  }));
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Leads');
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

// ---------------------------------------------------------------- HTTP

function send(res, code, body, type = 'application/json; charset=utf-8') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => { size += c.length; if (size > 40e6) { reject(new Error('Arquivo grande demais')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : {}); } catch (e) { reject(e); } });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };


function applyPatch(lead, body) {
  if ('stage' in body && (body.stage || '') !== lead.stage && body.stage in STAGE_LABEL) {
    lead.stage = body.stage || '';
    lead.stageAt = lead.stage ? now() : null;
    if (lead.stage === 'preview') lead.followups = []; // prévia enviada inicia o ciclo de follow-ups
    lead.history.push({ at: now(), text: `Andamento: ${STAGE_LABEL[lead.stage]}` });
  }
  // follow-ups: 'add' registra o próximo (máx. 2), 'undo' desfaz o último
  if (body.followup === 'add' && (lead.followups || []).length < 2) {
    lead.followups = [...(lead.followups || []), now()];
    lead.history.push({ at: now(), text: `Follow-up ${lead.followups.length} enviado` });
  }
  if (body.followup === 'undo' && (lead.followups || []).length) {
    lead.followups = lead.followups.slice(0, -1);
    lead.history.push({ at: now(), text: `Follow-up ${lead.followups.length + 1} desfeito` });
  }
  if ('result' in body && body.result !== lead.result) {
    lead.result = body.result || '';
    lead.resultAt = lead.result ? now() : null;
    lead.history.push({ at: now(), text: `Resultado: ${RESULT_LABEL[lead.result] || lead.result}` });
  }
  if ('saleValue' in body) lead.saleValue = num(body.saleValue);
  if (String(body.note || '').trim()) lead.notes.unshift({ id: uid(), text: String(body.note).trim(), at: now() });
  lead.updatedAt = now();
}

async function handle(req, res) {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  const m = p.match(/^\/api\/leads\/([a-f0-9]+)(?:\/notes(?:\/([a-f0-9]+))?)?$/);

  // ações em massa: { ids, stage?, result?, note?, remove? }
  if (p === '/api/leads/bulk' && req.method === 'POST') {
    const body = await readBody(req);
    const ids = new Set(body.ids || []);
    const targets = db.leads.filter((l) => ids.has(l.id));
    if (body.remove) db.leads = db.leads.filter((l) => !ids.has(l.id));
    else targets.forEach((l) => applyPatch(l, body));
    saveDb();
    return send(res, 200, { count: targets.length });
  }

  if (p === '/api/state' && req.method === 'GET') {
    return send(res, 200, { rev, niches: db.niches, leads: db.leads, imports: db.imports.slice(0, 30), files: db.files, folder: ROOT });
  }
  if (p === '/api/rev') return send(res, 200, { rev });

  if (p === '/api/import' && req.method === 'POST') {
    const body = await readBody(req);
    const niche = String(body.niche || '').trim() || nicheFromFileName(body.fileName || 'Planilha');
    const parsed = parseWorkbook(Buffer.from(body.data, 'base64'));
    const r = importRows(parsed, niche, body.fileName || 'upload', !!body.dryRun);
    return send(res, 200, r);
  }

  // ---- busca de leads (Google Places + IA opcional). As chaves nunca voltam para o navegador.
  if (p === '/api/search/config' && req.method === 'GET') {
    const cfg = searchLib.loadConfig(CONFIG_FILE);
    return send(res, 200, { hasPlacesKey: !!cfg.placesKey, hasAiKey: !!cfg.aiKey, aiModel: cfg.aiModel || searchLib.DEFAULT_AI_MODEL });
  }
  if (p === '/api/search/config' && req.method === 'PUT') {
    const body = await readBody(req);
    const cfg = searchLib.loadConfig(CONFIG_FILE);
    for (const k of ['placesKey', 'aiKey']) {
      if (typeof body[k] === 'string' && body[k].trim()) cfg[k] = body[k].trim();
    }
    if (body.clear === 'placesKey' || body.clear === 'aiKey') delete cfg[body.clear];
    if (typeof body.aiModel === 'string' && body.aiModel.trim()) cfg.aiModel = body.aiModel.trim();
    fs.mkdirSync(DATA_DIR, { recursive: true });
    searchLib.saveConfig(CONFIG_FILE, cfg);
    return send(res, 200, { hasPlacesKey: !!cfg.placesKey, hasAiKey: !!cfg.aiKey, aiModel: cfg.aiModel || searchLib.DEFAULT_AI_MODEL });
  }
  if (p === '/api/search' && req.method === 'POST') {
    const body = await readBody(req);
    const cfg = searchLib.loadConfig(CONFIG_FILE);
    if (!cfg.placesKey) return send(res, 400, { error: 'Cadastre a chave do Google Places primeiro.' });
    const term = String(body.term || '').trim();
    // a tabela leva o nome do que foi buscado; reaproveita uma tabela existente com o mesmo nome
    const typed = term.charAt(0).toUpperCase() + term.slice(1);
    const niche = db.niches.find((n) => strip(n) === strip(typed)) || typed;
    const city = String(body.city || '').trim();
    const state = String(body.state || '').trim();
    if (!term || !city) return send(res, 400, { error: 'Informe o que buscar e a cidade.' });
    const query = `${term} em ${city}${state ? ' ' + state : ''}`;
    const places = await searchLib.searchPlaces({ key: cfg.placesKey, query, max: body.max });
    const rows = places.map((pl) => searchLib.placeToRow(pl, extractPhones)).filter((r) => r.name && !r._closed);
    rows.forEach((r) => { r.whatsapp = pickWhatsapp(r.phones); });
    let aiScored = 0, aiError = '';
    if (body.useAi && rows.length) {
      if (!cfg.aiKey) aiError = 'Chave da IA não cadastrada; leads salvos sem nota de potencial.';
      else {
        try { aiScored = await searchLib.scorePotential({ key: cfg.aiKey, model: cfg.aiModel, niche, rows }); }
        catch (e) { aiError = e.message; }
      }
    }
    const r = importRows({ leads: rows, skipped: 0 }, niche, `Google Places: ${query}`, false);
    return send(res, 200, { ...r, found: places.length, aiScored, aiError });
  }

  if (p === '/api/sync' && req.method === 'POST') return send(res, 200, { results: syncFolder(true) });

  if (p === '/api/niches' && req.method === 'PATCH') {
    const { from, to } = await readBody(req);
    const name = String(to || '').trim();
    if (!name || !db.niches.includes(from)) return send(res, 400, { error: 'Nicho inválido' });
    db.niches = db.niches.map((n) => (n === from ? name : n)).filter((n, i, a) => a.indexOf(n) === i);
    db.leads.forEach((l) => { if (l.niche === from) l.niche = name; });
    Object.values(db.files).forEach((f) => { if (f.niche === from) f.niche = name; });
    saveDb();
    return send(res, 200, { ok: true });
  }

  if (p === '/api/export') {
    const niche = url.searchParams.get('niche') || '';
    const buf = exportXlsx(niche);
    const name = `CRM ${niche || 'Todos os nichos'} ${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.writeHead(200, { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}` });
    return res.end(buf);
  }

  if (m) {
    const lead = db.leads.find((l) => l.id === m[1]);
    if (!lead) return send(res, 404, { error: 'Lead não encontrado' });
    const isNotes = p.includes('/notes');

    if (!isNotes && req.method === 'PATCH') {
      applyPatch(lead, await readBody(req));
      saveDb();
      return send(res, 200, lead);
    }
    if (!isNotes && req.method === 'DELETE') {
      db.leads = db.leads.filter((l) => l !== lead);
      saveDb();
      return send(res, 200, { ok: true });
    }
    if (isNotes && req.method === 'POST') {
      const { text } = await readBody(req);
      if (!String(text || '').trim()) return send(res, 400, { error: 'Observação vazia' });
      lead.notes.unshift({ id: uid(), text: String(text).trim(), at: now() });
      lead.updatedAt = now();
      saveDb();
      return send(res, 200, lead);
    }
    if (isNotes && m[2] && req.method === 'DELETE') {
      lead.notes = lead.notes.filter((n) => n.id !== m[2]);
      saveDb();
      return send(res, 200, lead);
    }
  }

  // arquivos estáticos
  const file = path.join(PUBLIC, p === '/' ? 'index.html' : p);
  if (!file.startsWith(PUBLIC)) return send(res, 403, 'Proibido', 'text/plain');
  fs.readFile(file, (err, data) => {
    if (err) return send(res, 404, 'Não encontrado', 'text/plain');
    send(res, 200, data, MIME[path.extname(file)] || 'application/octet-stream');
  });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((e) => { console.error(e); send(res, 500, { error: e.message }); });
});

syncFolder();
try { fs.watch(ROOT, (ev, f) => { if (f && isSheet(f)) scheduleSync(); }); } catch (e) { console.log('Monitoramento da pasta indisponível:', e.message); }
setInterval(() => syncFolder(), 60_000); // garantia caso o watch perca algum evento

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  CRM rodando em http://localhost:${PORT}`);
  console.log(`  Pasta monitorada: ${ROOT}`);
  console.log('  Feche esta janela para desligar o CRM.\n');
});
