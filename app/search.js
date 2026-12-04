// Busca de leads: Google Places API (New) + pontuação opcional por IA (Anthropic).
// Sem dependências: usa o fetch nativo do Node 18+.
const fs = require('fs');

const PLACES_URL = 'https://places.googleapis.com/v1/places:searchText';
const FIELD_MASK = [
  'places.id', 'places.displayName', 'places.formattedAddress', 'places.addressComponents',
  'places.nationalPhoneNumber', 'places.websiteUri', 'places.rating', 'places.userRatingCount',
  'places.businessStatus', 'nextPageToken',
].join(',');

const DEFAULT_AI_MODEL = 'claude-haiku-4-5';

// ---------------------------------------------------------------- configuração (chaves ficam só em data/config.json)

function loadConfig(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return {}; }
}

function saveConfig(file, cfg) {
  fs.writeFileSync(file, JSON.stringify(cfg, null, 2));
}

// ---------------------------------------------------------------- Google Places

async function errorMessage(res) {
  const data = await res.json().catch(() => ({}));
  return (data.error && data.error.message) || `Erro ${res.status}`;
}

// Devolve até `max` lugares (a API entrega 20 por página, no máximo 60 no total).
async function searchPlaces({ key, query, max }) {
  const places = [];
  let pageToken;
  const limit = Math.min(Math.max(Number(max) || 20, 1), 60);
  while (places.length < limit) {
    const body = { textQuery: query, languageCode: 'pt-BR', regionCode: 'BR', pageSize: Math.min(20, limit - places.length) };
    if (pageToken) body.pageToken = pageToken;
    const res = await fetch(PLACES_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Goog-Api-Key': key, 'X-Goog-FieldMask': FIELD_MASK },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!res.ok) throw new Error('Google Places: ' + (await errorMessage(res)));
    const data = await res.json();
    places.push(...(data.places || []));
    pageToken = data.nextPageToken;
    if (!pageToken) break;
  }
  return places.slice(0, limit);
}

function component(place, type, short) {
  const c = (place.addressComponents || []).find((x) => (x.types || []).includes(type));
  return c ? (short ? c.shortText : c.longText) || '' : '';
}

// Converte um lugar do Google no mesmo formato de linha que a importação de planilhas usa.
function placeToRow(place, extract) {
  const phoneRaw = place.nationalPhoneNumber || '';
  const { phones, waLink } = extract(phoneRaw);
  return {
    name: (place.displayName && place.displayName.text) || '',
    city: component(place, 'administrative_area_level_2') || component(place, 'locality'),
    state: component(place, 'administrative_area_level_1', true).toUpperCase(),
    phoneRaw, phones, waLink,
    instagram: '',
    maps: `https://www.google.com/maps/place/?q=place_id:${place.id}`,
    placeId: place.id,
    address: place.formattedAddress || '',
    site: place.websiteUri || '',
    reviews: place.userRatingCount ?? null,
    rating: place.rating ?? null,
    potential: null,
    prospectDate: new Date().toISOString().slice(0, 10),
    _neg: null,
    _closed: place.businessStatus && place.businessStatus !== 'OPERATIONAL',
  };
}

// ---------------------------------------------------------------- IA opcional: nota de potencial (1 a 5)

async function scorePotential({ key, model, niche, rows }) {
  const items = rows.map((r, i) => ({ i, nome: r.name, cidade: r.city, avaliacoes: r.reviews, nota: r.rating, tem_site: !!r.site, tem_telefone: r.phones.length > 0 }));
  const prompt = `Você ajuda a priorizar leads de prospecção no nicho "${niche}". ` +
    'Dê a cada lead uma nota de potencial de 1 a 5, usando apenas os dados fornecidos (mais avaliações e nota alta indicam negócio ativo; ' +
    'ter telefone facilita o contato). Não invente informações. Responda somente com JSON no formato [{"i":0,"p":3}, ...].\n' +
    JSON.stringify(items);
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': key, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: model || DEFAULT_AI_MODEL, max_tokens: 2000, messages: [{ role: 'user', content: prompt }] }),
    signal: AbortSignal.timeout(60000),
  });
  if (!res.ok) throw new Error('IA: ' + (await errorMessage(res)));
  const data = await res.json();
  const text = (data.content || []).map((c) => c.text || '').join('');
  const json = text.match(/\[[\s\S]*\]/);
  if (!json) throw new Error('IA: resposta sem JSON');
  let scored = 0;
  for (const s of JSON.parse(json[0])) {
    const p = Math.round(Number(s.p));
    if (rows[s.i] && p >= 1 && p <= 5) { rows[s.i].potential = p; scored++; }
  }
  return scored;
}

// ---------------------------------------------------------------- cidades (IBGE, gratuito e sem chave)

let municipiosCache = null;

// Municípios do Brasil ordenados do mais para o menos populoso (estimativa do IBGE).
async function loadMunicipios() {
  if (municipiosCache) return municipiosCache;
  const url = 'https://servicodados.ibge.gov.br/api/v3/agregados/6579/periodos/-1/variaveis/9324?localidades=N6';
  const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!res.ok) throw new Error(`IBGE respondeu ${res.status}`);
  const data = await res.json();
  const series = (((data[0] || {}).resultados || [])[0] || {}).series || [];
  const list = series.map((s) => {
    const full = s.localidade.nome;                 // "Angra dos Reis - RJ"
    const i = full.lastIndexOf(' - ');
    const pop = Number(Object.values(s.serie || {})[0]);
    return { name: full.slice(0, i), uf: full.slice(i + 3).toUpperCase(), pop: Number.isFinite(pop) ? pop : 0 };
  }).filter((m) => m.name && m.uf.length === 2);
  if (!list.length) throw new Error('lista de municípios vazia');
  list.sort((a, b) => b.pop - a.pop);
  municipiosCache = list;
  return list;
}

// As `n` maiores cidades de um estado (uf) ou do país inteiro (uf vazio).
async function topCities(uf, n) {
  const all = await loadMunicipios();
  const pool = uf ? all.filter((m) => m.uf === uf) : all;
  return pool.slice(0, n);
}

// Nomes de todas as cidades de um estado, em ordem alfabética.
async function citiesOf(uf) {
  const all = await loadMunicipios();
  return all.filter((m) => m.uf === uf).map((m) => m.name).sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

// ---------------------------------------------------------------- OpenStreetMap (grátis, sem chave)
// Dados © colaboradores do OpenStreetMap (licença ODbL). Cobertura irregular: muitas empresas não têm telefone.

const OSM_UA = { 'User-Agent': 'GerenciadorDeLeads/1.0 (uso pessoal)' };
const OVERPASS_HOSTS = ['https://overpass-api.de/api/interpreter', 'https://overpass.private.coffee/api/interpreter', 'https://overpass.kumi.systems/api/interpreter'];
const BRAZIL_RELATION = 59470;

const UF_NAMES = {
  AC: 'Acre', AL: 'Alagoas', AP: 'Amapá', AM: 'Amazonas', BA: 'Bahia', CE: 'Ceará', DF: 'Distrito Federal', ES: 'Espírito Santo',
  GO: 'Goiás', MA: 'Maranhão', MT: 'Mato Grosso', MS: 'Mato Grosso do Sul', MG: 'Minas Gerais', PA: 'Pará', PB: 'Paraíba',
  PR: 'Paraná', PE: 'Pernambuco', PI: 'Piauí', RJ: 'Rio de Janeiro', RN: 'Rio Grande do Norte', RS: 'Rio Grande do Sul',
  RO: 'Rondônia', RR: 'Roraima', SC: 'Santa Catarina', SP: 'São Paulo', SE: 'Sergipe', TO: 'Tocantins',
};

const plain = (s) => String(s ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();

// Tipos de negócio comuns -> etiquetas do OpenStreetMap. Termo fora desta lista é procurado pelo nome.
const OSM_TYPES = [
  [/barbea|barbeir/, ['shop=hairdresser']],
  [/salao|cabeleirei|cabelo/, ['shop=hairdresser', 'shop=beauty']],
  [/manicure|unha|estetic|beleza|depila/, ['shop=beauty']],
  [/tatuag|tattoo|piercing/, ['shop=tattoo']],
  [/academia|musculacao|crossfit|pilates|fitness/, ['leisure=fitness_centre', 'leisure=sports_centre']],
  [/restaurante/, ['amenity=restaurant']],
  [/lanchonete|hamburguer|fast food/, ['amenity=fast_food']],
  [/pizzaria/, ['amenity=restaurant']],
  [/padaria|confeitaria|doceria/, ['shop=bakery', 'shop=pastry']],
  [/^cafe|cafeteria/, ['amenity=cafe']],
  [/^bar$|^bares$|boteco|^pub$/, ['amenity=bar', 'amenity=pub']],
  [/farmacia|drogaria/, ['amenity=pharmacy']],
  [/dentista|odontolog/, ['amenity=dentist', 'healthcare=dentist']],
  [/clinica|medico|consultorio/, ['amenity=clinic', 'amenity=doctors', 'healthcare=doctor']],
  [/veterinari/, ['amenity=veterinary']],
  [/pet ?shop|petshop|racao|banho e tosa/, ['shop=pet']],
  [/oficina|mecanica/, ['shop=car_repair']],
  [/auto ?pecas/, ['shop=car_parts']],
  [/concessionaria|veiculos|seminovos/, ['shop=car']],
  [/lava ?jato|lavagem/, ['amenity=car_wash']],
  [/^moveis?$|loja de moveis|moveis planejados|planejados/, ['shop=furniture', 'craft=carpenter']],
  [/marcenaria|carpintaria|marceneiro/, ['craft=carpenter']],
  [/decoracao|cortina|tapecaria/, ['shop=interior_decoration', 'shop=curtain']],
  [/roupa|boutique|moda|vestuario/, ['shop=clothes']],
  [/calcado|sapato|sapataria/, ['shop=shoes']],
  [/otica/, ['shop=optician']],
  [/joalheria|joias|relojoaria/, ['shop=jewelry']],
  [/floricultura|flores/, ['shop=florist']],
  [/material de construcao|construcao|ferragem/, ['shop=doityourself', 'shop=hardware']],
  [/supermercado/, ['shop=supermarket']],
  [/mercearia|conveniencia/, ['shop=convenience']],
  [/papelaria/, ['shop=stationery']],
  [/livraria/, ['shop=books']],
  [/celular|eletronic|informatica|assistencia tecnica/, ['shop=mobile_phone', 'shop=electronics', 'shop=computer']],
  [/imobiliaria|corretor de imoveis/, ['office=estate_agent']],
  [/advogad|advocacia/, ['office=lawyer']],
  [/contabil|contador/, ['office=accountant']],
  [/escola|curso|idiomas/, ['amenity=school', 'amenity=language_school']],
  [/hotel|pousada|hostel/, ['tourism=hotel', 'tourism=guest_house', 'tourism=hostel']],
  [/fotograf/, ['shop=photo', 'craft=photographer']],
  [/grafica|copiadora/, ['shop=copyshop', 'craft=printer']],
  [/lavanderia/, ['shop=laundry']],
];
const NAME_KEYS = ['shop', 'amenity', 'craft', 'office', 'leisure', 'healthcare', 'tourism'];

const accentRe = (term) => term.replace(/[^\p{L}\p{N} ]/gu, '')
  .replace(/[aáàâãä]/gi, '[aáàâãäAÁÀÂÃÄ]').replace(/[eéèêë]/gi, '[eéèêëEÉÈÊË]').replace(/[iíìîï]/gi, '[iíìîïIÍÌÎÏ]')
  .replace(/[oóòôõö]/gi, '[oóòôõöOÓÒÔÕÖ]').replace(/[uúùûü]/gi, '[uúùûüUÚÙÛÜ]').replace(/[cç]/gi, '[cçCÇ]');

function osmFilters(term) {
  const t = plain(term);
  const hit = OSM_TYPES.find(([re]) => re.test(t));
  if (hit) return hit[1].map((kv) => { const [k, v] = kv.split('='); return `["${k}"="${v}"]`; });
  const re = accentRe(term.trim());
  return [`["name"~"${re}",i]`];
}

async function osmFetchJson(url, opts) {
  const res = await fetch(url, { ...opts, headers: { ...OSM_UA, ...(opts && opts.headers) }, signal: AbortSignal.timeout(100000) });
  const text = await res.text();
  if (!res.ok || text.trimStart().startsWith('<')) throw new Error(`HTTP ${res.status}`);
  const json = JSON.parse(text);
  // o Overpass responde 200 com lista vazia e um "remark" quando a consulta estoura tempo ou memória
  if (json.remark && /runtime error|timed out|out of memory|too many/i.test(json.remark)) throw new Error('consulta recusada pelo servidor: ' + String(json.remark).slice(0, 80));
  return json;
}

// Descobre a área (relação do OpenStreetMap) do estado ou da cidade escolhida.
async function osmArea({ scope, city, uf }) {
  if (scope === 'country') return { area: 3600000000 + BRAZIL_RELATION };
  const q = new URLSearchParams({ format: 'json', limit: '1', country: 'Brasil', state: UF_NAMES[uf] || uf });
  if (scope === 'city') q.set('city', city);
  let data;
  try { data = await osmFetchJson('https://nominatim.openstreetmap.org/search?' + q); }
  catch (e) { throw new Error('OpenStreetMap (busca do local): ' + e.message); }
  const hit = data[0];
  if (!hit) throw new Error(`Não encontrei "${scope === 'city' ? city + ', ' : ''}${UF_NAMES[uf] || uf}" no OpenStreetMap.`);
  if (hit.osm_type === 'relation') return { area: 3600000000 + Number(hit.osm_id) };
  const [s, n, w, e] = hit.boundingbox.map(Number);
  return { bbox: `${s},${w},${n},${e}` };
}

async function overpass(query) {
  const errors = [];
  for (let round = 0; round < 2; round++) {
    for (const host of OVERPASS_HOSTS) {
      try { return await osmFetchJson(host, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'data=' + encodeURIComponent(query) }); }
      catch (e) { errors.push(e.message); }
    }
    if (round === 0) await new Promise((r) => setTimeout(r, 12000)); // servidor público ocupado: espera e tenta de novo
  }
  throw new Error('Os servidores do OpenStreetMap estão ocupados (' + [...new Set(errors)].join('; ') + '). Tente de novo em alguns minutos ou escolha uma área menor.');
}

// Devolve até `max` elementos do OpenStreetMap que combinam com o termo na área escolhida.
async function searchOsm({ term, scope, city, uf, max, requirePhone }) {
  const where = await osmArea({ scope, city, uf });
  const phoneKey = requirePhone ? '[~"^(phone|contact:phone|contact:mobile|contact:whatsapp)$"~"."]' : '';
  const scopeSel = where.area ? `(area.a)` : `(${where.bbox})`;
  const lines = osmFilters(term).map((f) => `  nwr${scopeSel}${f}["name"]${phoneKey};`).join('\n');
  const q = `[out:json][timeout:120];\n${where.area ? `area(${where.area})->.a;\n` : ''}(\n${lines}\n);\nout center tags ${Math.min(Math.max(Number(max) || 500, 1), 5000)};`;
  const data = await overpass(q);
  const els = data.elements || [];
  const isBusiness = (e) => NAME_KEYS.some((k) => e.tags && e.tags[k]);
  return osmFilters(term).length === 1 && osmFilters(term)[0].startsWith('["name"') ? els.filter(isBusiness) : els;
}

function formatBR(raw) {
  let d = String(raw).replace(/\D/g, '');
  if (d.startsWith('55') && d.length >= 12) d = d.slice(2);
  if (d.startsWith('0')) d = d.slice(1);
  if (d.length !== 10 && d.length !== 11) return '';
  return `(${d.slice(0, 2)}) ${d.slice(2, d.length - 4)}-${d.slice(-4)}`;
}

function osmToRow(el, ctx, extract) {
  const t = el.tags || {};
  const name = (t.name || '').trim();
  if (!name) return null;
  const rawPhone = [t.phone, t['contact:phone'], t['contact:mobile'], t['contact:whatsapp']].filter(Boolean).join(';');
  const phoneRaw = [...new Set(rawPhone.split(/[;,/]/).map(formatBR).filter(Boolean))].join(' / ');
  const { phones, waLink } = extract(phoneRaw);
  let ig = (t['contact:instagram'] || t.instagram || '').trim();
  if (ig && !/^https?:/i.test(ig)) ig = 'https://www.instagram.com/' + ig.replace(/^@/, '').replace(/^.*instagram\.com\//i, '');
  const site = (t.website || t['contact:website'] || t.url || '').trim();
  const street = [t['addr:street'], t['addr:housenumber']].filter(Boolean).join(', ');
  const address = [street, t['addr:suburb']].filter(Boolean).join(' - ');
  const st = String(t['addr:state'] || '').trim();
  return {
    name,
    city: t['addr:city'] || (ctx.scope === 'city' ? ctx.city : ''),
    state: /^[A-Za-z]{2}$/.test(st) ? st.toUpperCase() : (ctx.uf || ''),
    phoneRaw, phones, waLink,
    instagram: ig, maps: `https://www.openstreetmap.org/${el.type}/${el.id}`, placeId: `osm:${el.type}${el.id}`,
    address, site, reviews: null, rating: null, potential: null,
    prospectDate: new Date().toISOString().slice(0, 10), _neg: null,
  };
}

module.exports = { loadConfig, saveConfig, searchPlaces, placeToRow, scorePotential, topCities, citiesOf, searchOsm, osmToRow, DEFAULT_AI_MODEL };
