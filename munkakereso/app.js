'use strict';

const $ = id => document.getElementById(id);
const views = {allasok:'Állások', alvallalkozok:'Alvállalkozói munkák', cegek:'Cégtár', kozvetitok:'Állásközpontok és közvetítők'};
const regions = {'AT-1':'Burgenland', 'AT-3':'Alsó-Ausztria', 'AT-6':'Stájerország', 'AT-9':'Bécs', 'AT-4':'Felső-Ausztria', 'AT-5':'Salzburg', 'AT-2':'Karintia', 'AT-7':'Tirol', 'AT-8':'Vorarlberg'};
const sectors = {
  epites:'Építőipar és szerelés', gyartas:'Gyártás és szalagmunka', takaritas:'Takarítás',
  mezogazdasag:'Mezőgazdaság', kozvetites:'Munkaközvetítés', logisztika:'Raktár és logisztika', egyeb:'Egyéb'
};
const countryNames = new Intl.DisplayNames(['hu'], {type:'region'});
const dateFormat = new Intl.DateTimeFormat('hu-HU', {dateStyle:'short', timeStyle:'short', timeZone:'Europe/Budapest'});
const dateOnly = new Intl.DateTimeFormat('hu-HU', {dateStyle:'medium', timeZone:'UTC'});
const maxAge = 72 * 60 * 60 * 1000;
const pageSize = 24;
const order = ['AT-1', 'AT-3', 'AT-6', 'AT-9'];
let datasets = null;
let current = 'allasok';
let limit = pageSize;

function el(tag, value, cls) {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (cls) element.className = cls;
  return element;
}
function pathLink(label, href) {
  try {
    const url = new URL(href);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    const link = el('a', label);
    link.href = url.href;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    return link;
  } catch { return null; }
}
function fold(value) {
  return String(value ?? '').normalize('NFD').replace(/\p{M}/gu, '').trim().toLowerCase();
}
function nameOf(country) { return /^[A-Z]{2}$/.test(country ?? '') ? countryNames.of(country) : ''; }
function asDate(value, style) {
  if (!value) return '';
  const date = new Date(value.length === 10 ? value + 'T00:00:00Z' : value);
  return Number.isFinite(+date) ? style.format(date) : '';
}
function latest(entries) {
  return entries.map(entry => entry.updated).filter(Boolean).sort().at(-1);
}
function sourceRows(data, directory) {
  const entries = Object.values(data?.[directory ? 'regions' : 'sources'] ?? {});
  const candidates = entries.flatMap(entry => {
    if (!Array.isArray(entry.items) || (!directory && !entry.ok && (!entry.updated || Date.now() - Date.parse(entry.updated) > maxAge))) return [];
    return entry.items.map(row => ({...row, lastVerified:entry.updated, stale:!entry.ok}));
  });
  const unique = new Map();
  for (const row of candidates) {
    if (!row.id || !row.url || !row.country || row.country === 'HU') continue;
    const key = directory ? [fold(row.name), row.country, row.region, fold(row.city)].join('|')
      : row.company && row.city ? [row.type, fold(row.company), fold(row.title), row.country, fold(row.city)].join('|') : row.id;
    const previous = unique.get(key);
    if (!previous || (previous.stale && !row.stale) || (!previous.titleHu && row.titleHu)
        || (directory && !previous.website && row.website)) unique.set(key, row);
  }
  return [...unique.values()];
}
function setFilters(rows, directory, reset) {
  const location = $('region');
  const previous = location.value;
  const ordered = [...new Set(rows.map(row => row.country))].sort((a, b) => nameOf(a).localeCompare(nameOf(b), 'hu'));
  const curated = current === 'kozvetitok';
  const options = [['', curated ? 'Minden szolgáltató' : directory ? 'Minden tartomány' : 'Ausztria és EU'], ['AT-1', 'Burgenland']];
  if (curated) options.push(['hu-support', 'Magyar vagy magyar nyelvű szolgáltató']);
  else options.push(['near', 'Ausztria keleti része'], ['AT', 'Egész Ausztria']);
  for (const [id, name] of Object.entries(regions)) if (id !== 'AT-1' && (!curated || rows.some(row => row.region === id))) options.push([id, name]);
  if (!directory) options.push(['other', 'EU · Ausztrián kívül'], ...ordered.filter(code => code !== 'AT').map(code => [code, nameOf(code)]));
  location.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  location.value = !reset && options.some(([value]) => value === previous) ? previous : '';
  const sort = $('sort');
  sort.querySelector('option[value="fresh"]').hidden = directory;
  if (directory && sort.value === 'fresh') sort.value = 'near';
}
function includesRegion(row, region) {
  if (!region) return true;
  if (region === 'hu-support') return Boolean(row.hungarian);
  if (region === 'near') return order.includes(row.region);
  if (region === 'other') return row.country !== 'AT';
  return region.includes('-') ? row.region === region : row.country === region;
}
function distanceRank(row) {
  const index = order.indexOf(row.region);
  return index >= 0 ? index : row.country === 'AT' ? order.length : order.length + 1;
}
function labelFor(row) { return row.name || row.titleHu || row.title || ''; }
function ordered(rows) {
  const orderBy = $('sort').value;
  const compareNames = (a, b) => labelFor(a).localeCompare(labelFor(b), 'hu');
  const compareDates = (a, b) => (b.published || '').localeCompare(a.published || '');
  if (orderBy === 'name') return rows.sort(compareNames);
  if (orderBy === 'fresh') return rows.sort((a, b) => compareDates(a, b) || distanceRank(a) - distanceRank(b) || compareNames(a, b));
  return rows.sort((a, b) => distanceRank(a) - distanceRank(b) || compareDates(a, b) || compareNames(a, b));
}
function translations(row) {
  const part = el('div', '', 'buttons foot');
  const link = pathLink('Eredeti hirdetés', row.url);
  if (link) part.append(link);
  if (row.country !== 'HU' && row.lang !== 'hu') {
    const url = new URL('https://translate.google.com/translate');
    url.search = new URLSearchParams({sl:'auto', tl:'hu', u:row.url}).toString();
    part.append(pathLink('Teljes oldal magyarul', url.href));
  }
  return part;
}
function card(row, directory) {
  const card = el('li', '', 'card');
  const heading = el('h3', labelFor(row));
  const tags = el('div', '', 'pills');
  if (row.region === 'AT-1') tags.append(el('span', 'Burgenland', 'pill near'));
  tags.append(el('span', row.service || sectors[row.sector] || 'Egyéb', 'pill'));
  if (row.hungarian) tags.append(el('span', 'Magyarul is', 'pill'));
  if (row.standing) tags.append(el('span', 'Folyamatos partnerjelentkezés', 'pill'));
  if (!directory && row.stale) tags.append(el('span', 'Utolsó elérhető adat', 'pill'));
  const place = [row.city, regions[row.region] || row.regionText, row.market || nameOf(row.country)].filter(Boolean).filter((x, i, list) => list.indexOf(x) === i).join(' · ');
  card.append(tags, heading);
  if (place) card.append(el('p', place, 'muted'));
  if (directory) {
    if (row.address) card.append(el('p', row.address, 'muted'));
    if (row.description) card.append(el('p', row.description));
    const links = el('div', '', 'buttons foot');
    const website = pathLink('Cég weboldala', row.website);
    const map = pathLink(row.service ? 'Megnyitás' : 'Adatlap a térképen', row.url);
    if (website) links.append(website);
    if (map) links.append(map);
    card.append(links);
  } else {
    const publishing = row.published ? 'Közzétéve ' + asDate(row.published, dateOnly) : '';
    const metadata = [row.company, row.workingTime, row.source, publishing].filter(Boolean).join(' · ');
    if (metadata) card.append(el('p', metadata, 'muted'));
    if (row.summaryHu) card.append(el('p', row.summaryHu));
    if (row.lang !== 'hu' && row.titleHu && row.titleHu !== row.title) {
      const original = el('details');
      original.append(el('summary', 'Eredeti cím', 'muted'), el('p', row.title, 'muted original'));
      card.append(original);
    } else if (row.lang !== 'hu' && !row.titleHu) {
      card.append(el('p', 'A magyar cím fordítása még nem érhető el.', 'muted'));
    }
    card.append(translations(row));
  }
  return card;
}
function activeRows() {
  if (!datasets) return [];
  if (current === 'kozvetitok') return datasets.intermediaries;
  return current === 'cegek' ? datasets.companies : datasets.opportunities.filter(row => row.type === (current === 'alvallalkozok' ? 'partner' : 'job'));
}
function render() {
  const companies = current === 'cegek';
  const curated = current === 'kozvetitok';
  const directory = companies || curated;
  $('results-title').textContent = views[current];
  $('osm-attribution').hidden = !companies;
  $('industry-filter').hidden = curated;
  for (const button of $('views').querySelectorAll('button')) button.setAttribute('aria-pressed', button.dataset.view === current);
  if (!datasets) return;
  const all = activeRows();
  const area = $('region').value;
  const industry = $('sector').value;
  const queries = fold($('query').value).split(/\s+/).filter(Boolean);
  const rows = ordered(all.filter(row => {
    const text = fold([row.name, row.title, row.titleHu, row.company, row.city, row.address, regions[row.region], row.regionText,
      nameOf(row.country), sectors[row.sector], row.summaryHu, row.workingTime, row.service, row.market, row.description].filter(Boolean).join(' '));
    return includesRegion(row, area) && (!industry || row.sector === industry) && queries.every(word => text.includes(word));
  }));
  $('results').replaceChildren(...rows.slice(0, limit).map(row => card(row, directory)));
  $('more').hidden = limit >= rows.length;
  const meta = datasets[companies ? 'companyEntries' : 'jobEntries'];
  const count = meta.filter(entry => entry.ok).length;
  const last = asDate(latest(meta), dateFormat);
  $('notice').textContent = curated ? 'Hivatalos állásközpontok és külföldi munkákat kínáló szolgáltatók.' : [
    last && (directory ? 'Cégtár frissítve ' : 'Hirdetések frissítve ') + last,
    meta.length > count ? 'Egyes adatforrások átmenetileg nem elérhetők.' : '',
    !last ? 'A kereső első adatgyűjtése még nem fejeződött be. Addig használd a forrásoldalakat.' : ''
  ].filter(Boolean).join(' · ');
  $('count').textContent = rows.length ? rows.length.toLocaleString('hu') + ' találat' : 'Ezekkel a feltételekkel nincs találat.';
  $('source-status').textContent = [
    datasets.companies.length.toLocaleString('hu') + ' cég a cégtárban',
    datasets.opportunities.filter(row => row.type === 'job').length.toLocaleString('hu') + ' állás',
    datasets.opportunities.filter(row => row.type === 'partner').length.toLocaleString('hu') + ' partnerfelhívás'
  ].join(' · ');
}
function route() {
  const target = location.hash.slice(1);
  current = Object.hasOwn(views, target) ? target : 'allasok';
  limit = pageSize;
  if (current === 'kozvetitok') $('sector').value = '';
  setFilters(activeRows(), current === 'cegek' || current === 'kozvetitok', true);
  render();
}
async function readData(url) {
  try {
    const response = await fetch(url, {cache:'no-cache'});
    if (!response.ok) throw new Error(String(response.status));
    const data = await response.json();
    return data.schema === 1 ? data : {};
  } catch { return {}; }
}
for (const button of $('views').querySelectorAll('button')) button.addEventListener('click', () => {
  if (button.dataset.view !== current) location.hash = button.dataset.view;
});
$('sector').replaceChildren(new Option('Minden ágazat', ''), ...Object.entries(sectors).map(([key, label]) => new Option(label, key)));
for (const id of ['query', 'region', 'sector', 'sort']) $(id).addEventListener(id === 'query' ? 'input' : 'change', () => { limit = pageSize; render(); });
$('more').addEventListener('click', () => {
  const first = limit;
  limit += pageSize;
  render();
  const heading = $('results').children[first]?.querySelector('h3');
  if (heading) { heading.tabIndex = -1; heading.focus(); }
});
window.addEventListener('hashchange', route);
route();
$('notice').textContent = 'Adatok betöltése…';
Promise.all([readData('./companies.json'), readData('./opportunities.json'), readData('./intermediaries.json')]).then(([companies, jobs, services]) => {
  datasets = {companies:sourceRows(companies, true), opportunities:sourceRows(jobs, false),
              intermediaries:Array.isArray(services.items) ? services.items : [],
              companyEntries:Object.values(companies.regions ?? {}), jobEntries:Object.values(jobs.sources ?? {})};
  setFilters(activeRows(), current === 'cegek' || current === 'kozvetitok', false);
  render();
});
