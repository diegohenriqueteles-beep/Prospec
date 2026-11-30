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

module.exports = { loadConfig, saveConfig, searchPlaces, placeToRow, scorePotential, DEFAULT_AI_MODEL };
