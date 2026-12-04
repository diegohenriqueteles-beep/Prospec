// Gerenciador de Leads — servidor local (Node puro, sem dependências externas)
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const XLSX = require('./vendor/xlsx.full.min.js');
let DatabaseSync;
try { ({ DatabaseSync } = require('node:sqlite')); } catch {
  console.error('\n  Este programa precisa do Node.js 22.13 ou mais novo (recomendado: versão LTS atual em nodejs.org).');
  console.error('  Versão instalada: ' + process.version + '\n');
  process.exit(1);
}

const PORT = Number(process.env.PORT) || 3535;
const ROOT = path.resolve(__dirname, '..');
const PUBLIC = path.join(__dirname, 'public');
const DATA_DIR = path.join(ROOT, 'data');
const DB_FILE = path.join(DATA_DIR, 'crm.sqlite');
const LEGACY_JSON = path.join(DATA_DIR, 'crm.json');   // formato antigo, migrado automaticamente
const BACKUP_DIR = path.join(DATA_DIR, 'backups');
const CONFIG_FILE = path.join(DATA_DIR, 'config.json'); // chaves de API (fora do Git)
const searchLib = require('./search.js');

// ---------------------------------------------------------------- banco (SQLite)

fs.mkdirSync(DATA_DIR, { recursive: true });
const sql = new DatabaseSync(DB_FILE);
sql.exec(`
  CREATE TABLE IF NOT EXISTS leads (
    id TEXT PRIMARY KEY, niche TEXT NOT NULL, name TEXT, city TEXT, state TEXT,
    stage TEXT, result TEXT, place_id TEXT, updated_at TEXT, data TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_leads_niche ON leads(niche);
  CREATE INDEX IF NOT EXISTS idx_leads_place ON leads(place_id);
  CREATE TABLE IF NOT EXISTS niches (name TEXT PRIMARY KEY, pos INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS imports (id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, data TEXT NOT NULL);
`);

const savedJson = new Map(); // id -> JSON gravado, para gravar só o que mudou

function loadDb() {
  const data = { leads: [], niches: [], imports: [] };
  for (const r of sql.prepare('SELECT id, data FROM leads ORDER BY rowid').all()) {
    savedJson.set(r.id, r.data);
    data.leads.push(JSON.parse(r.data));
  }
  data.niches = sql.prepare('SELECT name FROM niches ORDER BY pos').all().map((r) => r.name);
  data.imports = sql.prepare('SELECT data FROM imports ORDER BY id DESC LIMIT 200').all().map((r) => JSON.parse(r.data));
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
  const upsert = sql.prepare(`
    INSERT INTO leads (id, niche, name, city, state, stage, result, place_id, updated_at, data)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET niche=excluded.niche, name=excluded.name, city=excluded.city, state=excluded.state,
      stage=excluded.stage, result=excluded.result, place_id=excluded.place_id, updated_at=excluded.updated_at, data=excluded.data`);
  sql.exec('BEGIN');
  try {
    const alive = new Set();
    for (const l of db.leads) {
      alive.add(l.id);
      const json = JSON.stringify(l);
      if (savedJson.get(l.id) === json) continue;
      upsert.run(l.id, l.niche || '', l.name || '', l.city || '', l.state || '', l.stage || '', l.result || '', l.placeId || '', l.updatedAt || '', json);
      savedJson.set(l.id, json);
    }
    const del = sql.prepare('DELETE FROM leads WHERE id = ?');
    for (const id of [...savedJson.keys()]) if (!alive.has(id)) { del.run(id); savedJson.delete(id); }
    sql.exec('DELETE FROM niches');
    const insNiche = sql.prepare('INSERT INTO niches (name, pos) VALUES (?, ?)');
    db.niches.forEach((n, i) => insNiche.run(n, i));
    sql.exec('DELETE FROM imports');
    const insImport = sql.prepare('INSERT INTO imports (at, data) VALUES (?, ?)');
    [...db.imports].reverse().forEach((i) => insImport.run(i.at, JSON.stringify(i)));
    sql.exec('COMMIT');
  } catch (e) { sql.exec('ROLLBACK'); throw e; }
  dailyBackup();
  rev = Date.now();
}

// um backup por dia (cópia consistente do banco); mantém os 14 mais recentes
function dailyBackup() {
  try {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const day = new Date().toISOString().slice(0, 10);
    const bk = path.join(BACKUP_DIR, `crm-${day}.sqlite`);
    if (!fs.existsSync(bk)) sql.exec(`VACUUM INTO '${bk.replace(/'/g, "''")}'`);
    const old = fs.readdirSync(BACKUP_DIR).filter((f) => /^crm-.*\.sqlite$/.test(f)).sort().slice(0, -14);
    old.forEach((f) => fs.unlinkSync(path.join(BACKUP_DIR, f)));
  } catch (e) { console.log('Não consegui criar o backup do dia:', e.message); }
}

// migração única: se existir um crm.json antigo e o banco estiver vazio, traz os dados para o SQLite
if (!db.leads.length && fs.existsSync(LEGACY_JSON)) {
  try {
    const old = JSON.parse(fs.readFileSync(LEGACY_JSON, 'utf8'));
    if ((old.leads || []).length) {
      db.leads = old.leads;
      db.niches = old.niches || [];
      db.imports = old.imports || [];
      for (const l of db.leads) {
        if (l.stage !== undefined) continue;
        const f = l.flags || {};
        l.stage = f.replied ? 'replied' : f.called ? 'called' : f.msg ? 'msg' : '';
        l.stageAt = l.stage ? f[l.stage] : null;
      }
      saveDb();
      console.log(`[migração] ${db.leads.length} leads trazidos de crm.json para o SQLite.`);
    }
    fs.renameSync(LEGACY_JSON, LEGACY_JSON + '.migrado');
  } catch (e) { console.log('Não consegui migrar o crm.json antigo:', e.message); }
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

// ---------------------------------------------------------------- leitura de planilhas (qualquer formato)

const FIELD_KEYS = ['name', 'city', 'state', 'phone', 'instagram', 'maps', 'site', 'address', 'reviews', 'rating', 'potential', 'date'];

const sheetRows = (wb, name) => XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, defval: '' });

// Primeira linha (entre as 20 primeiras) que parece um cabeçalho: tem coluna de nome e mais algo reconhecível.
function guessHeader(rows) {
  for (let i = 0; i < Math.min(rows.length, 20); i++) {
    const m = mapHeader(rows[i]);
    if (m.name !== undefined && Object.keys(m).length >= 2) return i;
  }
  return -1;
}

// Sem cabeçalho: deduz o conteúdo das colunas pelos valores.
function guessByContent(rows, headerRow) {
  const body = rows.slice(headerRow, headerRow + 30);
  const ncols = Math.max(0, ...body.map((r) => r.length));
  const map = {};
  for (let c = 0; c < ncols; c++) {
    const vals = body.map((r) => String(r[c] ?? '').trim()).filter(Boolean);
    if (!vals.length) continue;
    const share = (re) => vals.filter((v) => re.test(v)).length / vals.length;
    let key;
    if (share(/instagram\.com|^@[\w.]+$/i) > 0.5) key = 'instagram';
    else if (share(/google\.[a-z.]+\/maps|maps\.app\.goo\.gl|goo\.gl\/maps/i) > 0.5) key = 'maps';
    else if (share(/^(https?:\/\/|www\.)/i) > 0.5) key = 'site';
    else if (share(/\(?\d{2}\)?[\s.-]*9?\d{4}[\s.-]?\d{4}/) > 0.6) key = 'phone';
    else if (share(/^[A-Za-z]{2}$/) > 0.8) key = 'state';
    if (key && map[key] === undefined) map[key] = c;
  }
  // o nome costuma ser a primeira coluna de texto livre ainda sem uso
  if (map.name === undefined) {
    const used = new Set(Object.values(map));
    for (let c = 0; c < ncols; c++) {
      if (used.has(c)) continue;
      const vals = body.map((r) => String(r[c] ?? '').trim()).filter(Boolean);
      if (vals.length && vals.filter((v) => /[A-Za-zÀ-ú]{3}/.test(v) && !/^\d+([.,]\d+)?$/.test(v)).length / vals.length > 0.7) { map.name = c; break; }
    }
  }
  return map;
}

// Abre a planilha e descreve uma aba: colunas, amostras e sugestão de mapeamento.
function inspectWorkbook(buffer, sheet, headerRowReq) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const name = wb.SheetNames.includes(sheet) ? sheet : (wb.SheetNames.find((n) => /prospec/i.test(n)) || wb.SheetNames[0]);
  const rows = sheetRows(wb, name);
  let headerRow;   // 1-based; 0 = planilha sem cabeçalho
  if (Number.isInteger(headerRowReq) && headerRowReq >= 0) headerRow = Math.min(headerRowReq, rows.length);
  else { const g = guessHeader(rows); const firstLooksLikeData = (rows[0] || []).some((c) => /\d{4}[\s.-]?\d{4}|^https?:\/\//i.test(String(c))); headerRow = g >= 0 ? g + 1 : (rows.length && !firstLooksLikeData ? 1 : 0); }
  const mapping = headerRow > 0 ? mapHeader(rows[headerRow - 1]) : {};
  if (mapping.name === undefined) Object.assign(mapping, guessByContent(rows, headerRow), mapping);
  const body = rows.slice(headerRow);
  const ncols = Math.max(0, ...rows.slice(0, 50).map((r) => r.length));
  const letter = (i) => (i >= 26 ? String.fromCharCode(64 + Math.floor(i / 26)) : '') + String.fromCharCode(65 + (i % 26));
  const columns = [];
  for (let i = 0; i < ncols; i++) {
    const head = headerRow > 0 ? String(rows[headerRow - 1][i] ?? '').trim() : '';
    columns.push({
      index: i,
      header: head || `Coluna ${letter(i)}`,
      samples: body.map((r) => String(r[i] ?? '').trim()).filter(Boolean).slice(0, 3).map((s) => s.slice(0, 50)),
    });
  }
  return { sheets: wb.SheetNames, sheet: name, headerRow, rowCount: body.length, columns, mapping };
}

// Lê as linhas da aba usando o mapeamento escolhido pelo usuário (campo -> índice da coluna).
function parseSheet(buffer, sheet, headerRow, mapping) {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const name = wb.SheetNames.includes(sheet) ? sheet : wb.SheetNames[0];
  const rows = sheetRows(wb, name);
  const col = {};
  for (const k of FIELD_KEYS) { const v = mapping && mapping[k]; if (Number.isInteger(v) && v >= 0) col[k] = v; }
  if (col.name === undefined) throw new Error('Indique qual coluna é o nome do lead.');
  const get = (r, k) => (col[k] === undefined ? '' : r[col[k]] ?? '');

  const leads = [];
  let skipped = 0;
  for (const r of rows.slice(Math.max(0, Number(headerRow) || 0))) {
    const nm = String(get(r, 'name')).trim();
    if (!nm) { if (r.some((c) => c !== '')) skipped++; continue; }
    const phoneRaw = String(get(r, 'phone')).trim();
    const { phones, waLink } = extractPhones(phoneRaw);
    const maps = String(get(r, 'maps')).trim();
    leads.push({
      name: nm,
      city: String(get(r, 'city')).trim(),
      state: String(get(r, 'state')).trim().toUpperCase(),
      phoneRaw,
      phones,
      whatsapp: pickWhatsapp(phones),
      waLink,
      instagram: String(get(r, 'instagram')).trim(),
      maps,
      placeId: placeIdOf(maps),
      address: String(get(r, 'address')).trim(),
      site: String(get(r, 'site')).trim(),
      reviews: num(get(r, 'reviews')),
      rating: num(get(r, 'rating')),
      potential: num(get(r, 'potential')),
      prospectDate: excelDate(get(r, 'date')),
      _neg: null,
    });
  }
  return { leads, skipped, sheetName: name };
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
function importRows(parsed, niche, source, dryRun, quiet = false) {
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
    if (!db.niches.includes(niche) && toAdd.length) db.niches.push(niche); // não cria tabela vazia
    if (!quiet) {
      const { samples, ...log } = res;
      db.imports.unshift({ at: now(), ...log });
      db.imports = db.imports.slice(0, 200);
    }
    saveDb();
  }
  return res;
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

// ---------------------------------------------------------------- busca de leads em segundo plano

const searchJobs = new Map();

function nicheFor(term) {
  const typed = term.charAt(0).toUpperCase() + term.slice(1);
  return db.niches.find((n) => strip(n) === strip(typed)) || typed;
}

function newJob(niche, total, source) {
  return { id: uid(), source, niche, total, done: 0, current: '', found: 0, added: 0, updated: 0, dup: 0, aiScored: 0, aiError: '', error: '', samples: [], finished: false, cancel: false, cancelled: false };
}

// busca no OpenStreetMap: uma consulta só para a área inteira (cidade, estado ou Brasil)
async function runOsmJob(job, cfg, o) {
  try {
    job.current = 'OpenStreetMap';
    const els = await searchLib.searchOsm(o);
    const rows = els.map((el) => searchLib.osmToRow(el, o, extractPhones)).filter(Boolean);
    rows.forEach((r) => { r.whatsapp = pickWhatsapp(r.phones); });
    if (o.useAi && rows.length) {
      if (!cfg.aiKey) job.aiError = 'Chave da IA não cadastrada; leads salvos sem nota de potencial.';
      else {
        try {
          for (let i = 0; i < rows.length; i += 60) job.aiScored += await searchLib.scorePotential({ key: cfg.aiKey, model: cfg.aiModel, niche: o.niche, rows: rows.slice(i, i + 60) });
        } catch (e) { job.aiError = e.message; }
      }
    }
    const r = importRows({ leads: rows, skipped: 0 }, o.niche, `OpenStreetMap: ${o.term} (${o.where})`, false, true);
    job.found = els.length; job.added = r.added; job.updated = r.updated; job.dup = r.dupInFile + r.otherNiche;
    job.samples = r.samples.added.slice(0, 8);
    job.done = 1;
  } catch (e) { job.error = e.message; }
  job.finished = true;
  db.imports.unshift({ at: now(), niche: o.niche, source: `OpenStreetMap: ${o.term} (${o.where})${job.error ? ' - erro' : ''}`, read: job.found, added: job.added, updated: job.updated, unchanged: 0, dupInFile: job.dup, otherNiche: 0, skipped: 0 });
  db.imports = db.imports.slice(0, 200);
  saveDb();
  setTimeout(() => searchJobs.delete(job.id), 30 * 60 * 1000).unref();
}

async function runSearchJob(job, cfg, o) {
  try {
    for (const t of o.targets) {
      if (job.cancel) break;
      job.current = t.name;
      const query = `${o.term} em ${t.name}${t.uf ? ' ' + t.uf : ''}`;
      let places;
      for (let attempt = 0; ; attempt++) {
        try { places = await searchLib.searchPlaces({ key: cfg.placesKey, query, max: o.max }); break; }
        catch (e) { if (attempt >= 1) throw e; await new Promise((r) => setTimeout(r, 1500)); }
      }
      const rows = places.map((pl) => searchLib.placeToRow(pl, extractPhones)).filter((r) => r.name && !r._closed);
      rows.forEach((r) => { r.whatsapp = pickWhatsapp(r.phones); });
      if (o.useAi && rows.length && !job.aiError) {
        if (!cfg.aiKey) job.aiError = 'Chave da IA não cadastrada; leads salvos sem nota de potencial.';
        else {
          try { job.aiScored += await searchLib.scorePotential({ key: cfg.aiKey, model: cfg.aiModel, niche: o.niche, rows }); }
          catch (e) { job.aiError = e.message; }
        }
      }
      const r = importRows({ leads: rows, skipped: 0 }, o.niche, `Google Places: ${query}`, false, true);
      job.found += places.length; job.added += r.added; job.updated += r.updated; job.dup += r.dupInFile + r.otherNiche;
      if (job.samples.length < 8) job.samples.push(...r.samples.added.slice(0, 8 - job.samples.length));
      job.done++;
    }
  } catch (e) { job.error = e.message; }
  job.cancelled = job.cancel;
  job.finished = true;
  // um único registro no histórico de importações para a busca inteira
  db.imports.unshift({ at: now(), niche: o.niche, source: `Google Places: ${o.term} (${job.done} de ${job.total} cidades)`, read: job.found, added: job.added, updated: job.updated, unchanged: 0, dupInFile: job.dup, otherNiche: 0, skipped: 0 });
  db.imports = db.imports.slice(0, 200);
  saveDb();
  setTimeout(() => searchJobs.delete(job.id), 30 * 60 * 1000).unref();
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
    return send(res, 200, { rev, niches: db.niches, leads: db.leads, imports: db.imports.slice(0, 30) });
  }

  // descreve uma aba da planilha (colunas, amostras, sugestão de mapeamento)
  if (p === '/api/import/inspect' && req.method === 'POST') {
    const body = await readBody(req);
    try { return send(res, 200, inspectWorkbook(Buffer.from(body.data, 'base64'), body.sheet, Number.isInteger(body.headerRow) ? body.headerRow : undefined)); }
    catch (e) { return send(res, 400, { error: 'Não consegui abrir a planilha: ' + e.message }); }
  }
  if (p === '/api/rev') return send(res, 200, { rev });

  if (p === '/api/import' && req.method === 'POST') {
    const body = await readBody(req);
    const niche = String(body.niche || '').trim() || nicheFromFileName(body.fileName || 'Planilha');
    let parsed;
    try { parsed = parseSheet(Buffer.from(body.data, 'base64'), body.sheet, body.headerRow, body.mapping); }
    catch (e) { return send(res, 400, { error: e.message }); }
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
    const source = body.source === 'osm' ? 'osm' : 'google';
    if (source === 'google' && !cfg.placesKey) return send(res, 400, { error: 'Cadastre a chave do Google Places primeiro.' });
    const term = String(body.term || '').trim();
    const scope = ['city', 'state', 'country'].includes(body.scope) ? body.scope : 'city';
    const city = String(body.city || '').trim();
    const uf = String(body.state || '').trim().toUpperCase();
    if (!term) return send(res, 400, { error: 'Informe o que buscar.' });
    if (scope === 'city' && !city) return send(res, 400, { error: 'Informe a cidade.' });
    if (scope === 'state' && !/^[A-Z]{2}$/.test(uf)) return send(res, 400, { error: 'Informe a sigla do estado (ex.: SP).' });
    if (source === 'osm') {
      if (scope === 'city' && !/^[A-Z]{2}$/.test(uf)) return send(res, 400, { error: 'Escolha o estado da cidade.' });
      const osmMax = [100, 500, 1000, 3000].includes(Number(body.max)) ? Number(body.max) : 500;
      const niche = nicheFor(term);
      const job = newJob(niche, 1, 'osm');
      searchJobs.set(job.id, job);
      runOsmJob(job, cfg, { term, scope, city, uf, where: scope === 'city' ? `${city}/${uf}` : scope === 'state' ? uf : 'Brasil', max: osmMax, requirePhone: !!body.requirePhone, useAi: !!body.useAi, niche });
      return send(res, 200, { job: job.id, total: 1 });
    }
    const perCity = [20, 40, 60].includes(Number(body.max)) ? Number(body.max) : 20;
    let targets;
    if (scope === 'city') targets = [{ name: city, uf }];
    else {
      const n = Math.min(Math.max(parseInt(body.cities, 10) || 10, 1), 100);
      try { targets = await searchLib.topCities(scope === 'state' ? uf : '', n); }
      catch (e) { return send(res, 400, { error: 'Não consegui obter a lista de cidades do IBGE: ' + e.message }); }
      if (!targets.length) return send(res, 400, { error: 'Estado não encontrado.' });
    }
    const requests = targets.length * Math.ceil(perCity / 20);
    if (body.estimateOnly) return send(res, 200, { cities: targets.length, requests, first: targets.slice(0, 5).map((x) => x.name) });

    // a tabela leva o nome do que foi buscado; reaproveita uma tabela existente com o mesmo nome
    const typed = term.charAt(0).toUpperCase() + term.slice(1);
    const niche = db.niches.find((n) => strip(n) === strip(typed)) || typed;
    const job = newJob(niche, targets.length, 'google');
    searchJobs.set(job.id, job);
    runSearchJob(job, cfg, { term, targets, max: perCity, useAi: !!body.useAi, niche });
    return send(res, 200, { job: job.id, total: job.total });
  }
  if (p === '/api/cities' && req.method === 'GET') {
    const uf = String(url.searchParams.get('uf') || '').toUpperCase();
    if (!/^[A-Z]{2}$/.test(uf)) return send(res, 400, { error: 'Estado inválido.' });
    try { return send(res, 200, { cities: await searchLib.citiesOf(uf) }); }
    catch (e) { return send(res, 502, { error: 'Não consegui obter as cidades do IBGE: ' + e.message }); }
  }
  if (p === '/api/search/job' && req.method === 'GET') {
    const job = searchJobs.get(url.searchParams.get('id'));
    return job ? send(res, 200, job) : send(res, 404, { error: 'Busca não encontrada.' });
  }
  if (p === '/api/search/cancel' && req.method === 'POST') {
    const job = searchJobs.get((await readBody(req)).id);
    if (job) job.cancel = true;
    return send(res, 200, { ok: true });
  }

  if (p === '/api/niches' && req.method === 'PATCH') {
    const { from, to } = await readBody(req);
    const name = String(to || '').trim();
    if (!name || !db.niches.includes(from)) return send(res, 400, { error: 'Nicho inválido' });
    db.niches = db.niches.map((n) => (n === from ? name : n)).filter((n, i, a) => a.indexOf(n) === i);
    db.leads.forEach((l) => { if (l.niche === from) l.niche = name; });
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

server.listen(PORT, '127.0.0.1', () => {
  console.log(`\n  Gerenciador de Leads rodando em http://localhost:${PORT}`);
  console.log(`  Banco de dados: ${DB_FILE}`);
  console.log('  Feche esta janela para desligar o CRM.\n');
});
