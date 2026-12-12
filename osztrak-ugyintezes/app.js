'use strict';

const profiles = { gyuszi: 'Gyuszi', kriszti: 'Kriszti' };
const caseCategories = [
  'AMS és álláskeresés', 'Orvosi ügyek', 'Rendőrség és felszólítások', 'Önkormányzat',
  'Lakhatás és bérlet', 'Munkahelyi iratok', 'Adó és könyvelés', 'Biztosítás és társadalombiztosítás',
  'Jármű és közlekedés', 'Bank és számlák', 'Bíróság és végrehajtás', 'Egyéb',
];
const contactCategories = [
  'Hivatal', 'Könyvelő', 'Tolmács és fordító', 'Orvos és rendelő', 'Szerelő és szakember',
  'Munkahely', 'Lakás és bérbeadó', 'Ügyvéd', 'Biztosító', 'Barát', 'Rokon', 'Egyéb',
];
const statuses = ['Új ügy', 'Folyamatban', 'Válaszra várok', 'Lezárva'];
const views = { cases: 'Ügyek', deadlines: 'Határidők', contacts: 'Telefonlista' };
const accepted = /\.(pdf|jpe?g|png|webp|eml|txt)$/i;
const maxFile = 20 * 1024 * 1024;
const maxFiles = 60 * 1024 * 1024;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const collator = new Intl.Collator('hu', { sensitivity: 'base', numeric: true });
const dateFormat = new Intl.DateTimeFormat('hu-HU', { dateStyle: 'medium', timeZone: 'UTC' });
const $ = id => document.getElementById(id);
let db, activeProfile, session, idleTimer, busy;
let view = 'cases';
let editedCase, editedContact, keptFiles;
let editedMail, draftMail;
const mailFields = ['sender', 'subject', 'mail', 'summary'];

function node(tag, text = '', className = '') {
  const element = document.createElement(tag);
  element.textContent = text;
  element.className = className;
  return element;
}

function button(label, handler, className = '') {
  const control = node('button', label, className);
  control.type = 'button';
  control.addEventListener('click', handler);
  return control;
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('gyuszi-osztrak-ugyintezes', 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('profiles');
      request.result.createObjectStore('files');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read(store, id) {
  return new Promise((resolve, reject) => {
    const request = db.transaction(store).objectStore(store).get(id);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function persist(id, expected, record, writes = [], removals = []) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['profiles', 'files'], 'readwrite');
    const model = tx.objectStore('profiles');
    const files = tx.objectStore('files');
    let conflict = false;
    tx.oncomplete = resolve;
    tx.onabort = () => reject(conflict
      ? new Error('Egy másik lap módosította a mappát. Zárd le, majd nyisd meg újra.')
      : tx.error ?? new Error('A mentés nem sikerült.'));
    const current = model.get(id);
    current.onsuccess = () => {
      if ((current.result?.revision ?? 0) !== expected) {
        conflict = true;
        tx.abort();
        return;
      }
      for (const [key, file] of writes) files.put(file, id + ':' + key);
      for (const key of removals) files.delete(id + ':' + key);
      model.put(record, id);
    };
  });
}

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' }, material,
    { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

async function encrypt(key, bytes, label) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(label) }, key, bytes);
  return { iv, data };
}

function decrypt(key, packet, label) {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: packet.iv, additionalData: encoder.encode(label) }, key, packet.data);
}

function sealModel(key, id, data) {
  return encrypt(key, encoder.encode(JSON.stringify(data)), 'profil:' + id);
}

function message(text = '', error = false, target = 'status') {
  $(target).textContent = text;
  $(target).toggleAttribute('data-error', error);
}

async function run(operation, target = 'status') {
  if (busy) return;
  busy = true;
  clearTimeout(idleTimer);
  const controls = [...document.querySelectorAll('button:not(:disabled)')];
  for (const control of controls) control.disabled = true;
  try {
    await operation();
  } catch (error) {
    message(error?.name === 'QuotaExceededError' ? 'Megtelt a böngésző helyi tárhelye.'
      : error?.message || 'A művelet nem sikerült.', true, target);
  } finally {
    for (const control of controls) control.disabled = false;
    busy = false;
    restartIdle();
  }
}

function restartIdle() {
  clearTimeout(idleTimer);
  if (session && !busy) idleTimer = setTimeout(() => lock('A személyes mappa inaktivitás miatt lezárult.'), 300000);
}

function clearDialogs() {
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  $('case-form').reset();
  $('contact-form').reset();
  $('attachments').replaceChildren();
}

function lock(text = '') {
  if (busy) return;
  session = activeProfile = editedCase = editedContact = null;
  keptFiles = [];
  draftMail = [];
  editedMail = null;
  clearDialogs();
  $('results').replaceChildren();
  $('case-contact').replaceChildren();
  $('mail-list').replaceChildren();
  $('search').value = '';
  $('profile-title').textContent = '';
  $('count').textContent = '';
  $('access-form').reset();
  $('access-form').hidden = true;
  $('workspace').hidden = true;
  $('access').hidden = false;
  for (const control of $('profile-buttons').querySelectorAll('button')) control.setAttribute('aria-pressed', 'false');
  clearTimeout(idleTimer);
  renderAustriaCalendar();
  message(text);
}

async function chooseProfile(id) {
  activeProfile = id;
  $('access-form').reset();
  const hasKey = Boolean(await read('profiles', id));
  for (const item of $('profile-buttons').querySelectorAll('button'))
    item.setAttribute('aria-pressed', String(item.dataset.profile === id));
  $('confirm-field').hidden = hasKey;
  $('confirm-password').required = !hasKey;
  $('password-note').hidden = hasKey;
  $('password').autocomplete = hasKey ? 'current-password' : 'new-password';
  $('unlock').textContent = hasKey ? profiles[id] + ' mappájának megnyitása' : profiles[id] + ' mappájának létrehozása';
  $('access-form').hidden = false;
  message();
}

async function unlock(id, password, repeated) {
  let record = await read('profiles', id);
  if (!record && (password.length < 12 || password !== repeated))
    throw new Error('Írj be kétszer ugyanazt a legalább 12 karakteres jelszót.');
  const salt = record?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  let data = { cases: [], contacts: [] };
  if (record) {
    try { data = JSON.parse(decoder.decode(await decrypt(key, record.box, 'profil:' + id))); }
    catch { throw new Error('A megadott jelszóval nem sikerült megnyitni ezt a mappát.'); }
  } else {
    record = { salt, revision: 1, box: await sealModel(key, id, data) };
    await persist(id, 0, record);
  }
  session = { id, key, salt, revision: record.revision, data };
  $('access').hidden = true;
  $('workspace').hidden = false;
  $('profile-title').textContent = profiles[id] + ' ügyei';
  chooseView('cases');
  message();
}

async function update(data, writes = [], removals = []) {
  const { id, key, salt, revision } = session;
  const next = { salt, revision: revision + 1, box: await sealModel(key, id, data) };
  await persist(id, revision, next, writes, removals);
  session.revision = next.revision;
  session.data = data;
}

function options(select, values, prompt = '') {
  select.replaceChildren(...(prompt ? [new Option(prompt, '')] : []),
    ...values.map(value => new Option(value, value)));
}

function chooseView(next) {
  view = next;
  $('section-title').textContent = views[view];
  $('add').textContent = view === 'contacts' ? 'Új kapcsolat' : 'Új ügy';
  $('search').value = '';
  options($('filter'), view === 'contacts' ? contactCategories : caseCategories, 'Minden kategória');
  for (const control of document.querySelectorAll('[data-view]'))
    control.setAttribute('aria-pressed', String(control.dataset.view === view));
  render();
}

function normalized(value) {
  return value.toLocaleLowerCase('hu').normalize('NFD').replace(/\p{Diacritic}/gu, '');
}

function dateAtUtc(value) {
  return new Date(value + 'T00:00:00Z');
}

function validDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return false;
  const date = dateAtUtc(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function urgency(value) {
  const now = new Date();
  const elapsed = (+dateAtUtc(value) - Date.UTC(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000;
  return elapsed < 0 ? 'late' : elapsed <= 7 ? 'soon' : '';
}

function badge(label, style = '') {
  return node('span', label, 'badge ' + style);
}

function render() {
  const category = $('filter').value;
  const query = normalized($('search').value.trim());
  const { cases, contacts } = session.data;
  let items = view === 'contacts' ? [...contacts] : [...cases];
  if (view === 'deadlines') items = items.filter(item => item.due && item.status !== 'Lezárva');
  items = items.filter(item => !category || item.category === category).filter(item =>
    normalized([item.title, item.name, item.office, item.reference, item.category, item.notes,
      item.phone, item.email, item.next, ...(item.letters ?? []).flatMap(letter => [letter.sender, letter.subject, letter.summary])]
      .filter(Boolean).join(' ')).includes(query));
  items.sort(view === 'contacts' ? (a, b) => collator.compare(a.name, b.name)
    : (a, b) => Number(a.status === 'Lezárva') - Number(b.status === 'Lezárva')
      || (a.due || '9999-12-31').localeCompare(b.due || '9999-12-31') || collator.compare(a.title, b.title));
  $('count').textContent = items.length + (view === 'contacts' ? ' kapcsolat' : ' ügy');
  $('results').replaceChildren(...(items.length
    ? items.map(view === 'contacts' ? contactRow : caseRow)
    : [node('li', view === 'deadlines' ? 'Nincs megjeleníthető nyitott határidő.' : 'Nincs megjeleníthető tétel.', 'muted')]));
  renderAustriaCalendar();
}

function caseRow(item) {
  const row = node('li', '', 'row');
  const info = node('div', '', 'identity');
  info.append(node('h3', item.title), badge(item.category), badge(item.status));
  if (item.due) info.append(badge(dateFormat.format(dateAtUtc(item.due)), item.status === 'Lezárva' ? '' : urgency(item.due)));
  if (item.office || item.next) info.append(node('p', [item.office, item.next].filter(Boolean).join(' · '), 'muted'));
  if (item.files.length) info.append(node('p', item.files.length + ' csatolt fájl', 'muted'));
  if (item.letters?.length) info.append(node('p', item.letters.length + ' e-mail', 'muted'));
  const edit = button('Megnyitás', () => editCase(item));
  edit.setAttribute('aria-label', 'Ügy megnyitása: ' + item.title);
  row.append(info, edit);
  return row;
}

function contactRow(item) {
  const row = node('li', '', 'row');
  const info = node('div', '', 'identity');
  info.append(node('h3', item.name), badge(item.category));
  if (item.office || item.phone || item.email) info.append(node('p', [item.office, item.phone, item.email].filter(Boolean).join(' · '), 'muted'));
  const tools = node('div', '', 'actions');
  const phone = item.phone.replace(/[^\d+]/g, '');
  if (/^\+?\d{3,}$/.test(phone)) {
    const link = node('a', 'Hívás', 'link-button');
    link.href = 'tel:' + phone;
    tools.append(link);
  }
  if (item.email) {
    const link = node('a', 'E-mail', 'link-button');
    link.href = 'mailto:' + encodeURIComponent(item.email).replace(/%40/g, '@');
    tools.append(link);
  }
  const edit = button('Szerkesztés', () => editContact(item));
  edit.setAttribute('aria-label', 'Kapcsolat szerkesztése: ' + item.name);
  tools.append(edit);
  row.append(info, tools);
  return row;
}

function editCase(item, due = '') {
  if (busy) return;
  editedCase = item?.id ?? null;
  keptFiles = [...(item?.files ?? [])];
  draftMail = [...(item?.letters ?? [])];
  $('case-heading').textContent = item ? 'Ügy szerkesztése' : 'Új ügy';
  const form = $('case-form');
  form.reset();
  $('case-contact').replaceChildren(new Option('Nincs kiválasztva', ''),
    ...session.data.contacts.map(contact => new Option(contact.name, contact.id)));
  if (item) {
    for (const field of ['title', 'category', 'country', 'office', 'reference', 'status', 'due', 'contact', 'next', 'notes'])
      form.elements.namedItem(field).value = item[field] ?? '';
  } else form.elements.namedItem('due').value = due;
  selectMail(draftMail[0]?.id ?? null);
  const details = $('case-details');
  if (details) details.open = Boolean(item && (item.office || item.reference || item.contact || item.notes || (item.country && item.country !== 'AT')));
  $('mail-details').open = draftMail.length > 0;
  $('file-details').open = keptFiles.length > 0;
  $('remove-case').hidden = !item;
  renderAttachments();
  message('', false, 'case-message');
  $('case-dialog').showModal();
}

function rememberMail() {
  const form = $('case-form');
  const letter = Object.fromEntries(mailFields.map(field => [field, form.elements.namedItem(field).value.trim()]));
  if (mailFields.every(field => !letter[field])) {
    draftMail = draftMail.filter(item => item.id !== editedMail);
    return;
  }
  editedMail ??= crypto.randomUUID();
  draftMail = replace(draftMail, { ...letter, id: editedMail });
}

function selectMail(id) {
  editedMail = id;
  const item = draftMail.find(letter => letter.id === id);
  for (const field of mailFields) $('case-form').elements.namedItem(field).value = item?.[field] ?? '';
  $('mail-list').replaceChildren(...draftMail.map((letter, index) => {
    const row = node('li', '', 'row');
    const edit = button(letter.subject || letter.sender || 'E-mail ' + (index + 1), () => {
      rememberMail();
      selectMail(letter.id);
    });
    edit.setAttribute('aria-pressed', String(letter.id === editedMail));
    row.append(edit, button('Levétel', () => {
      if (letter.id !== editedMail) rememberMail();
      draftMail = draftMail.filter(value => value.id !== letter.id);
      selectMail(null);
    }, 'danger'));
    return row;
  }));
}

function renderAttachments() {
  $('attachments').replaceChildren(...keptFiles.map(file => {
    const row = node('li', '', 'row');
    const name = node('span', file.name, 'identity');
    row.append(name, button('Letöltés', () => run(() => downloadFile(file), 'case-message')),
      button('Levétel', () => {
        keptFiles = keptFiles.filter(value => value.id !== file.id);
        renderAttachments();
      }, 'danger'));
    return row;
  }));
}

function fields(form) {
  return Object.fromEntries(Array.from(new FormData(form), ([name, value]) => [name, String(value).trim()]));
}

function replace(items, item) {
  return items.some(value => value.id === item.id)
    ? items.map(value => value.id === item.id ? item : value)
    : [...items, item];
}

async function saveCase() {
  const value = fields($('case-form'));
  if (!value.title) throw new Error('Adj nevet az ügynek.');
  if (value.due && !validDate(value.due)) throw new Error('Ellenőrizd a dátumot.');
  const incoming = [...$('case-files').files];
  rememberMail();
  const letters = [...draftMail];
  for (const field of mailFields) delete value[field];
  if (incoming.reduce((sum, file) => sum + file.size, 0) > maxFiles) throw new Error('Egyszerre legfeljebb 60 MB csatolható.');
  const files = [...keptFiles];
  const writes = [];
  for (const file of incoming) {
    if (!file.size || file.size > maxFile || !accepted.test(file.name))
      throw new Error('Az egyik fájl üres, túl nagy vagy nem támogatott.');
    const id = crypto.randomUUID();
    const name = file.name.slice(0, 200);
    const raw = await file.arrayBuffer();
    files.push({ id, name, type: 'application/octet-stream' });
    writes.push([id, await encrypt(session.key, raw, 'fájl:' + session.id + ':' + id)]);
  }
  const item = { ...value, id: editedCase ?? crypto.randomUUID(), files, letters };
  const old = session.data.cases.find(item => item.id === editedCase);
  const removals = (old?.files ?? []).filter(file => !files.some(value => value.id === file.id)).map(file => file.id);
  await update({ ...session.data, cases: replace(session.data.cases, item) }, writes, removals);
  $('case-dialog').close();
  render();
  message('Az ügy elmentve.');
}

async function downloadFile(file) {
  const id = session.id + ':' + file.id;
  const encrypted = await read('files', id);
  if (!encrypted) throw new Error('A csatolt fájl nem érhető el.');
  const raw = await decrypt(session.key, encrypted, 'fájl:' + id);
  const url = URL.createObjectURL(new Blob([raw], { type: file.type }));
  const link = node('a');
  link.href = url;
  link.download = file.name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function removeCase() {
  const item = session.data.cases.find(value => value.id === editedCase);
  if (!item || !confirm('Törlöd ezt az ügyet és a csatolt fájljait?')) return;
  await update({ ...session.data, cases: session.data.cases.filter(value => value.id !== item.id) },
    [], item.files.map(file => file.id));
  $('case-dialog').close();
  render();
  message('Az ügy törölve.');
}

function editContact(item) {
  if (busy) return;
  editedContact = item?.id ?? null;
  $('contact-heading').textContent = item ? 'Kapcsolat szerkesztése' : 'Új kapcsolat';
  const form = $('contact-form');
  form.reset();
  if (item) {
    for (const field of ['name', 'category', 'office', 'phone', 'email', 'notes'])
      form.elements.namedItem(field).value = item[field] ?? '';
  }
  $('remove-contact').hidden = !item;
  message('', false, 'contact-message');
  $('contact-dialog').showModal();
}

async function saveContact() {
  const value = fields($('contact-form'));
  if (!value.name) throw new Error('Adj nevet a kapcsolatnak.');
  const item = { ...value, id: editedContact ?? crypto.randomUUID() };
  await update({ ...session.data, contacts: replace(session.data.contacts, item) });
  $('contact-dialog').close();
  render();
  message('A kapcsolat elmentve.');
}

async function removeContact() {
  if (!editedContact || !confirm('Törlöd a kapcsolatot a telefonlistából?')) return;
  const { cases, contacts } = session.data;
  await update({ cases: cases.map(item => item.contact === editedContact ? { ...item, contact: '' } : item),
    contacts: contacts.filter(item => item.id !== editedContact) });
  $('contact-dialog').close();
  render();
  message('A kapcsolat törölve.');
}

$('access-form').addEventListener('submit', event => {
  event.preventDefault();
  const password = $('password').value, repeated = $('confirm-password').value;
  $('password').value = $('confirm-password').value = '';
  run(() => unlock(activeProfile, password, repeated));
});
$('lock').addEventListener('click', () => lock('A személyes mappa lezárult.'));
$('add').addEventListener('click', () => view === 'contacts' ? editContact() : editCase());
for (const control of document.querySelectorAll('[data-view]'))
  control.addEventListener('click', () => chooseView(control.dataset.view));
$('filter').addEventListener('change', render);
$('search').addEventListener('input', render);
$('case-form').addEventListener('submit', event => { event.preventDefault(); run(saveCase, 'case-message'); });
$('another-mail').addEventListener('click', () => {
  rememberMail();
  selectMail(null);
  $('case-form').elements.namedItem('subject').focus();
});
$('contact-form').addEventListener('submit', event => { event.preventDefault(); run(saveContact, 'contact-message'); });
$('remove-case').addEventListener('click', () => run(removeCase, 'case-message'));
$('remove-contact').addEventListener('click', () => run(removeContact, 'contact-message'));
for (const id of ['case-dialog', 'contact-dialog']) {
  $(id).addEventListener('cancel', event => { if (busy) event.preventDefault(); });
  $(id).addEventListener('close', () => {
    $(id === 'case-dialog' ? 'case-form' : 'contact-form').reset();
    if (id === 'case-dialog') {
      $('attachments').replaceChildren();
      $('mail-list').replaceChildren();
    }
  });
}
document.addEventListener('pointerdown', restartIdle);
document.addEventListener('keydown', restartIdle);
window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });

const calendarRegions = {
  B: 'Burgenland', K: 'Karintia', N: 'Alsó-Ausztria', O: 'Felső-Ausztria', S: 'Salzburg',
  ST: 'Stájerország', T: 'Tirol', V: 'Vorarlberg', W: 'Bécs',
};
const schoolCalendarSource = 'https://www.bmb.gv.at/Themen/schule/schulpraxis/termine/';
const schoolCalendars = {
  2025: [
    ['Őszi szünet', '2025-10-27', '2025-10-31'],
    ['Karácsonyi szünet', '2025-12-24', '2026-01-06'],
    ['Téli félévi szünet', '2026-02-02', '2026-02-07', 'N W'],
    ['Téli félévi szünet', '2026-02-09', '2026-02-14', 'B K S T V'],
    ['Téli félévi szünet', '2026-02-16', '2026-02-21', 'O ST'],
    ['Húsvéti szünet', '2026-03-28', '2026-04-06'],
    ['Pünkösdi szünet', '2026-05-23', '2026-05-25'],
    ['Nyári szünet', '2026-07-04', '2026-09-06', 'B N W'],
    ['Nyári szünet', '2026-07-11', '2026-09-13', 'K O S ST T V'],
  ],
  2026: [
    ['Őszi szünet', '2026-10-27', '2026-10-31'],
    ['Halottak napja · tanítási szünet', '2026-11-02', '2026-11-02'],
    ['Karácsonyi szünet', '2026-12-24', '2027-01-06'],
    ['Téli félévi szünet', '2027-02-01', '2027-02-06', 'N W'],
    ['Téli félévi szünet', '2027-02-08', '2027-02-13', 'B K'],
    ['Téli félévi szünet', '2027-02-15', '2027-02-20', 'O S ST T V'],
    ['Húsvéti szünet', '2027-03-20', '2027-03-29'],
    ['Pünkösdi szünet', '2027-05-15', '2027-05-17'],
    ['Nyári szünet', '2027-07-03', '2027-09-05', 'B N W'],
    ['Nyári szünet', '2027-07-10', '2027-09-12', 'K O S ST T V'],
  ],
};
const calendarMonthFormat = new Intl.DateTimeFormat('hu-HU', { year: 'numeric', month: 'long', timeZone: 'UTC' });
const calendarDateFormat = new Intl.DateTimeFormat('hu-HU', { dateStyle: 'full', timeZone: 'UTC' });
const viennaDate = new Intl.DateTimeFormat('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'Europe/Vienna' });
let calendarSelected = viennaDate.format(new Date());

function austrianHolidays(year) {
  const fixed = [
    ['01-01', 'Újév'], ['01-06', 'Vízkereszt'], ['05-01', 'A munka ünnepe'], ['08-15', 'Nagyboldogasszony'],
    ['10-26', 'Osztrák nemzeti ünnep'], ['11-01', 'Mindenszentek'], ['12-08', 'Szeplőtelen fogantatás'],
    ['12-25', 'Karácsony'], ['12-26', 'Karácsony másnapja'],
  ];
  const holidays = new Map(fixed.map(([date, name]) => [year + '-' + date, name]));
  // Gregorian Easter calculation, Meeus/Jones/Butcher.
  const floor = Math.floor;
  const cycle = year % 19, century = floor(year / 100), part = year % 100;
  const moon = (19 * cycle + century - floor(century / 4) - floor((century - floor((century + 8) / 25) + 1) / 3) + 15) % 30;
  const weekday = (32 + 2 * (century % 4) + 2 * floor(part / 4) - moon - part % 4) % 7;
  const correction = floor((cycle + 11 * moon + 22 * weekday) / 451);
  const easter = moon + weekday - 7 * correction + 114;
  const movable = [[1, 'Húsvéthétfő'], [39, 'Mennybemenetel'], [50, 'Pünkösdhétfő'], [60, 'Úrnapja']];
  for (const [offset, name] of movable) {
    const date = new Date(Date.UTC(year, floor(easter / 31) - 1, easter % 31 + 1 + offset));
    holidays.set(date.toISOString().slice(0, 10), name);
  }
  return holidays;
}

function schoolBreaks(schoolYear, region) {
  return (schoolCalendars[schoolYear] ?? []).filter(([, , , regions]) => !regions || regions.split(' ').includes(region));
}

function rangeLabel([name, from, to]) {
  const start = dateFormat.format(dateAtUtc(from));
  return name + ' · ' + (from === to ? start : start + ' – ' + dateFormat.format(dateAtUtc(to)));
}

function moveAustriaCalendar(offset) {
  const date = dateAtUtc(calendarSelected);
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + offset);
  calendarSelected = date.toISOString().slice(0, 10);
  renderAustriaCalendar();
}

function renderAustriaCalendar(focusDay = false) {
  if (!$('austria-calendar')) return;
  const date = dateAtUtc(calendarSelected);
  const year = date.getUTCFullYear(), month = date.getUTCMonth();
  const today = viennaDate.format(new Date());
  const region = $('calendar-region').value;
  const schoolYear = year - Number(month < 8);
  const breaks = schoolBreaks(schoolYear, region);
  const priorBreaks = schoolBreaks(schoolYear - 1, region).filter(([, , to]) => to >= calendarSelected.slice(0, 7) + '-01');
  const ranges = [...priorBreaks, ...breaks];
  const holidays = austrianHolidays(year);
  const cases = (session?.data.cases ?? []).filter(item => item.due && item.status !== 'Lezárva');
  const dueDates = new Set(cases.map(item => item.due));
  $('calendar-month').textContent = calendarMonthFormat.format(date);
  $('calendar-prev').disabled = year === 1900 && month === 0;
  $('calendar-next').disabled = year === 9999 && month === 11;

  const grid = $('calendar-grid');
  const first = new Date(Date.UTC(year, month, 1));
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  grid.replaceChildren(...['H', 'K', 'Sze', 'Cs', 'P', 'Szo', 'V'].map(name => node('span', name)));
  for (let blank = 0; blank < (first.getUTCDay() + 6) % 7; blank++) grid.append(node('span'));
  for (let day = 1; day <= last; day++) {
    const current = new Date(Date.UTC(year, month, day));
    const iso = current.toISOString().slice(0, 10);
    const weekday = current.getUTCDay();
    const holiday = holidays.get(iso);
    const school = ranges.find(([, from, to]) => from <= iso && iso <= to);
    const due = dueDates.has(iso);
    const dayButton = button(String(day), () => {
      calendarSelected = iso;
      renderAustriaCalendar(true);
    }, 'calendar-day');
    dayButton.id = 'calendar-date-' + iso;
    dayButton.setAttribute('aria-label', [calendarDateFormat.format(current), holiday, school?.[0], due ? 'Ügy határideje' : ''].filter(Boolean).join(' · '));
    dayButton.setAttribute('aria-pressed', String(iso === calendarSelected));
    if (iso === today) dayButton.setAttribute('aria-current', 'date');
    if (weekday === 6) dayButton.classList.add('calendar-saturday');
    if (weekday === 0) dayButton.classList.add('calendar-sunday');
    if (school) dayButton.classList.add('calendar-school');
    if (due) dayButton.classList.add('calendar-due');
    if (holiday) {
      dayButton.classList.add('calendar-holiday');
      dayButton.append(node('span', holiday, 'calendar-holiday-name'));
    }
    const coloredDate = holiday || weekday === 6 || weekday === 0;
    const dots = node('span', '', 'calendar-dots');
    if (school && (coloredDate || due)) dots.append(node('span', '', 'calendar-dot calendar-school'));
    if (due && coloredDate) dots.append(node('span', '', 'calendar-dot calendar-due'));
    if (dots.childElementCount) {
      dots.setAttribute('aria-hidden', 'true');
      dayButton.append(dots);
    }
    grid.append(dayButton);
  }

  $('calendar-due-key').hidden = !session;
  $('calendar-add-case').hidden = !session;
  $('calendar-date-title').textContent = calendarDateFormat.format(date);
  const dateEvents = $('calendar-date-events');
  const holiday = holidays.get(calendarSelected);
  const school = ranges.find(([, from, to]) => from <= calendarSelected && calendarSelected <= to);
  dateEvents.replaceChildren();
  if (holiday) dateEvents.append(badge(holiday + ' · Munkaszüneti nap', 'calendar-holiday'));
  if (school) dateEvents.append(badge(rangeLabel(school), 'calendar-school'));
  for (const item of cases.filter(item => item.due === calendarSelected))
    dateEvents.append(button(item.title, () => editCase(item), 'calendar-case'));

  const schoolList = $('calendar-school-ranges');
  $('calendar-school-title').textContent = `Iskolai szünetek · ${calendarRegions[region]} · ${schoolYear}/${schoolYear + 1}`;
  schoolList.replaceChildren(...(breaks.length ? breaks : priorBreaks).map(range => node('li', rangeLabel(range))));
  if (!breaks.length) schoolList.append(node('li', 'Ehhez a tanévhez még nincs rögzített hivatalos naptár.', 'muted'));
  const shortYear = schoolYear % 100;
  $('calendar-school-source').href = breaks.length ? schoolCalendarSource + `ferientermine_${shortYear}_${shortYear + 1}.html` : schoolCalendarSource;
  if (focusDay) $('calendar-date-' + calendarSelected).focus();
}

function startAustriaCalendar() {
  const region = $('calendar-region');
  if (!region) return;
  region.replaceChildren(...Object.entries(calendarRegions).map(([id, name]) => new Option(name, id)));
  try { region.value = localStorage.getItem('gyuszi-austria-school-region') || 'B'; } catch { region.value = 'B'; }
  if (!region.value) region.value = 'B';
  region.addEventListener('change', () => {
    try { localStorage.setItem('gyuszi-austria-school-region', region.value); } catch {}
    renderAustriaCalendar();
  });
  $('calendar-prev').addEventListener('click', () => moveAustriaCalendar(-1));
  $('calendar-next').addEventListener('click', () => moveAustriaCalendar(1));
  $('calendar-today').addEventListener('click', () => {
    calendarSelected = viennaDate.format(new Date());
    renderAustriaCalendar();
  });
  $('calendar-add-case').addEventListener('click', () => {
    if (session) editCase(null, calendarSelected);
  });
  renderAustriaCalendar();
}

async function start() {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    message('A személyes mappához biztonságos kapcsolat és helyi tárhely szükséges.', true);
    return;
  }
  try {
    db = await openDatabase();
    options($('case-category'), caseCategories);
    options($('case-status'), statuses);
    options($('contact-category'), contactCategories);
    for (const [id, name] of Object.entries(profiles)) {
      const control = button(name, () => run(() => chooseProfile(id)));
      control.dataset.profile = id;
      control.setAttribute('aria-pressed', 'false');
      $('profile-buttons').append(control);
    }
    $('access').hidden = false;
  } catch {
    message('A böngésző helyi tárhelye nem érhető el.', true);
  }
}

startAustriaCalendar();
start();
