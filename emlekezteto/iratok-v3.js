'use strict';

const byId = id => document.getElementById(id);
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const order = new Intl.Collator('hu', { numeric: true, sensitivity: 'base' });
const initialPeople = [
  { id: 'kriszti', name: 'Kriszti' },
  { id: 'gyuszi', name: 'Gyuszi' },
  { id: 'mama', name: 'Mama' },
];
const types = { 'image/jpeg': 'JPG', 'image/png': 'PNG', 'image/webp': 'WebP', 'application/pdf': 'PDF' };
const maxFile = 24 * 1024 * 1024;
const maxImport = 100 * 1024 * 1024;
const maxBackup = 300 * 1024 * 1024;
const idleLimit = 5 * 60 * 1000;
const noticeDays = [7, 14, 30, 60];
const selected = new Set();
const dateFormat = new Intl.DateTimeFormat('hu-HU', { dateStyle: 'medium', timeZone: 'UTC' });
let db, config, session, busy, timer, editing, previewUrl;
let activePerson = null;

function element(tag, text = '') {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function option(value, label) {
  const node = element('option', label);
  node.value = value;
  return node;
}

function report(message = '', error = false) {
  const status = byId('status');
  status.textContent = message;
  status.toggleAttribute('data-error', error);
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('gyuszi-szemelyes-irattar', 1);
    request.onupgradeneeded = () => {
      for (const name of ['settings', 'documents', 'contents']) request.result.createObjectStore(name);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function read(store, key) {
  return new Promise((resolve, reject) => {
    const source = db.transaction(store).objectStore(store);
    const request = key === undefined ? source.getAll() : source.get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function save(expected, next, { records = [], contents = [], removed = [] } = {}) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings', 'documents', 'contents'], 'readwrite');
    const settings = tx.objectStore('settings');
    const docs = tx.objectStore('documents');
    const files = tx.objectStore('contents');
    let conflict = false;
    tx.oncomplete = resolve;
    tx.onabort = () => reject(conflict
      ? new Error('Egy másik lap módosította az irattárat. Zárd le, majd nyisd meg újra.')
      : tx.error || new Error('A mentés nem sikerült.'));
    const current = settings.get('vault');
    current.onsuccess = () => {
      if ((current.result?.revision ?? 0) !== expected) {
        conflict = true;
        tx.abort();
        return;
      }
      settings.put(next, 'vault');
      for (const record of records) docs.put(record, record.id);
      for (const [id, bytes] of contents) files.put(bytes, id);
      for (const id of removed) {
        docs.delete(id);
        files.delete(id);
      }
    };
  });
}

async function deriveKey(password, salt) {
  const material = await crypto.subtle.importKey('raw', encoder.encode(password), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
    material, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'],
  );
}

async function encrypt(key, raw, label) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const bytes = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: encoder.encode(label) }, key, raw);
  return { iv, bytes };
}

function decrypt(key, data, label) {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: data.iv, additionalData: encoder.encode(label) }, key, data.bytes);
}

function encryptJson(key, data, label) {
  return encrypt(key, encoder.encode(JSON.stringify(data)), label);
}

async function decryptJson(key, data, label) {
  return JSON.parse(decoder.decode(await decrypt(key, data, label)));
}

function resetTimer() {
  clearTimeout(timer);
  if (session && !busy) timer = setTimeout(() => lock('Az irattár inaktivitás miatt lezárult.'), idleLimit);
}

function renderAccess() {
  byId('access').hidden = Boolean(session);
  byId('vault').hidden = !session;
  const create = !config;
  byId('access-title').textContent = create ? 'Irattár létrehozása' : 'Irattár megnyitása';
  byId('open-vault').textContent = create ? 'Irattár létrehozása' : 'Megnyitás';
  byId('password').autocomplete = create ? 'new-password' : 'current-password';
  byId('confirm-field').hidden = !create;
  byId('password-note').hidden = !create;
  byId('first-files-field').hidden = !create;
  byId('restore-new').hidden = !create;
}

function personName(id) {
  return session.people.find(person => person.id === id)?.name ?? 'Besorolatlan';
}

function setPeopleOptions(select) {
  const previous = select.value;
  const people = session.people.map(person => option(person.id, person.name));
  select.replaceChildren(option('', 'Besorolatlan'), ...people);
  if ([...select.options].some(item => item.value === previous)) select.value = previous;
}

function action(label, callback, className = '') {
  const button = element('button', label);
  button.type = 'button';
  button.className = className;
  button.addEventListener('click', callback);
  return button;
}

function openPerson(id) {
  activePerson = id;
  selected.clear();
  byId('search').value = '';
  renderDocuments();
}

function renderGroups() {
  const counts = new Map();
  for (const doc of session.documents) counts.set(doc.person, (counts.get(doc.person) ?? 0) + 1);
  const people = [...session.people, { id: '', name: 'Besorolatlan' }];
  const groups = people.map(person => {
    const li = element('li');
    const button = action(person.name, () => {
      openPerson(person.id);
      byId('back-to-people').focus();
    });
    const count = element('span', (counts.get(person.id) ?? 0) + ' irat');
    count.className = 'muted';
    button.append(count);
    li.append(button);
    return li;
  });
  byId('person-groups').replaceChildren(...groups);
}

function renderDocuments() {
  const showingPeople = activePerson === null;
  byId('vault-heading').textContent = showingPeople ? 'Személyek' : personName(activePerson) + ' iratai';
  byId('person-groups').hidden = !showingPeople;
  byId('person-documents').hidden = showingPeople;
  if (showingPeople) {
    byId('documents').replaceChildren();
    renderGroups();
    return;
  }
  byId('person-groups').replaceChildren();
  const query = byId('search').value.trim().toLocaleLowerCase('hu');
  const docs = session.documents.filter(doc => doc.person === activePerson
    && doc.name.toLocaleLowerCase('hu').includes(query))
    .sort((a, b) => order.compare(a.name, b.name));
  const visible = new Set(docs.map(doc => doc.id));
  for (const id of selected) if (!visible.has(id)) selected.delete(id);
  byId('bulk-form').hidden = !selected.size;
  byId('count').textContent = docs.length + ' irat' + (selected.size ? ' · ' + selected.size + ' kijelölve' : '');
  const entries = docs.map(doc => {
    const item = element('li');
    item.className = 'row';
    const title = element('div');
    title.className = 'identity';
    const detail = element('p', personName(doc.person) + ' · ' + types[doc.type]);
    detail.className = 'muted';
    const choose = element('input');
    choose.type = 'checkbox';
    choose.checked = selected.has(doc.id);
    choose.setAttribute('aria-label', 'Kijelölés: ' + doc.name);
    choose.addEventListener('change', () => {
      if (choose.checked) selected.add(doc.id);
      else selected.delete(doc.id);
      byId('bulk-form').hidden = !selected.size;
      byId('count').textContent = docs.length + ' irat' + (selected.size ? ' · ' + selected.size + ' kijelölve' : '');
    });
    title.append(choose, element('strong', doc.name), detail);
    if (validExpiry(doc.expiry)) {
      const date = element('p', 'Lejárat: ' + dateFormat.format(expiryDate(doc.expiry)));
      date.className = 'muted';
      title.append(date);
    }
    const buttons = element('div');
    buttons.className = 'actions';
    if (doc.type.startsWith('image/')) buttons.append(action('Megnézem', () => run(() => openDocument(doc, true))));
    buttons.append(action('Letöltés', () => run(() => openDocument(doc, false))),
      action('Szerkesztés', () => startEdit(doc)), action('Törlés', () => run(() => removeDocument(doc)), 'remove'));
    if (validExpiry(doc.expiry)) buttons.prepend(action('Naptárba mentés', () => run(() => saveExpiryReminder(doc))));
    item.append(title, buttons);
    return item;
  });
  if (!entries.length) entries.push(element('li', 'Nincs megjeleníthető irat.'));
  byId('documents').replaceChildren(...entries);
}

function lock(message = '') {
  if (busy || !session) return;
  session = null;
  activePerson = null;
  selected.clear();
  editing = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  revokePreview();
  for (const id of ['documents', 'people', 'person-groups', 'edit-person', 'bulk-person']) byId(id).replaceChildren();
  for (const id of ['search', 'edit-name', 'person-name', 'preview-title', 'count']) {
    const node = byId(id);
    if ('value' in node) node.value = '';
    else node.textContent = '';
  }
  renderAccess();
  report(message);
  byId('password').focus();
  resetTimer();
}

async function run(task) {
  if (busy) return;
  busy = true;
  const controls = [...document.querySelectorAll('button:not(:disabled), input:not(:disabled), select:not(:disabled)')];
  for (const control of controls) control.disabled = true;
  clearTimeout(timer);
  try {
    await task();
  } catch (error) {
    report(error?.name === 'QuotaExceededError' ? 'Megtelt a böngésző tárhelye.' : error?.message || 'A művelet sikertelen.', true);
  } finally {
    for (const control of controls) control.disabled = false;
    busy = false;
    resetTimer();
  }
}

async function unlock(password, repeated) {
  config = await read('settings', 'vault');
  if (!config && (password.length < 12 || password !== repeated)) {
    renderAccess();
    throw new Error('Adj meg legalább 12 karaktert, és írd be kétszer ugyanazt a jelszót.');
  }
  report('Az irattár megnyitása folyamatban van…');
  const salt = config?.salt ?? crypto.getRandomValues(new Uint8Array(16));
  const key = await deriveKey(password, salt);
  if (!config) {
    const people = await encryptJson(key, initialPeople, 'people');
    const next = { salt, people, revision: 1 };
    await save(0, next);
    config = next;
  }
  let people;
  try {
    people = await decryptJson(key, config.people, 'people');
  } catch {
    throw new Error('A megadott jelszóval nem sikerült megnyitni az irattárat.');
  }
  const records = await read('documents');
  const documents = await Promise.all(records.map(record => decryptJson(key, record.data, 'meta:' + record.id)));
  session = { key, people, documents };
  renderAccess();
  setPeopleOptions(byId('bulk-person'));
  openPerson(null);
  report();
}

async function update(changes, configChanges = {}) {
  const next = { ...config, ...configChanges, revision: config.revision + 1 };
  await save(config.revision, next, changes);
  config = next;
}

function editPeople() {
  const fields = session.people.map(person => {
    const li = element('li');
    const label = element('label', 'Személy neve');
    const field = element('input');
    field.value = person.name;
    field.required = true;
    field.maxLength = 80;
    field.dataset.id = person.id;
    label.append(field);
    li.append(label);
    return li;
  });
  byId('people').replaceChildren(...fields);
  byId('person-name').value = '';
  byId('people-dialog').showModal();
}

async function savePeople() {
  const people = [...byId('people').querySelectorAll('input')]
    .map(input => ({ id: input.dataset.id, name: input.value.trim() }));
  const name = byId('person-name').value.trim();
  if (name) people.push({ id: crypto.randomUUID(), name });
  const names = new Set(people.map(person => person.name.toLocaleLowerCase('hu')));
  if (names.has('') || names.has('besorolatlan') || names.size !== people.length)
    throw new Error('Minden személynek adj külön nevet.');
  const packet = await encryptJson(session.key, people, 'people');
  await update({}, { people: packet });
  session.people = people;
  byId('people-dialog').close();
  setPeopleOptions(byId('bulk-person'));
  renderDocuments();
  report('A személyek neveit elmentettem.');
}

function cleanName(name) {
  return name.split(/[\\/]/).at(-1).replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, 160);
}

function recognizedType(bytes) {
  const prefix = String.fromCharCode(...bytes.subarray(0, 12));
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return 'image/jpeg';
  if (bytes[0] === 137 && prefix.slice(1, 8) === 'PNG\r\n\x1a\n') return 'image/png';
  if (prefix.startsWith('RIFF') && prefix.slice(8) === 'WEBP') return 'image/webp';
  if (prefix.startsWith('%PDF-')) return 'application/pdf';
  return '';
}

async function zipEntries(file) {
  if (file.size < 22 || file.size > maxImport) throw new Error('A ZIP üres vagy meghaladja a 100 MB-ot.');
  const tailOffset = Math.max(0, file.size - 65557);
  const tail = new DataView(await file.slice(tailOffset).arrayBuffer());
  let end = tail.byteLength - 22;
  while (end >= 0 && (tail.getUint32(end, true) !== 0x06054b50 || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
  if (end < 0 || tail.getUint16(end + 4, true) || tail.getUint16(end + 6, true))
    throw new Error('A ZIP tartalomjegyzéke nem olvasható.');
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const offset = tail.getUint32(end + 16, true);
  if (count > 1000 || length > 1024 * 1024 || offset + length > tailOffset + end)
    throw new Error('A ZIP tartalomjegyzéke hibás vagy túl nagy.');
  const table = new DataView(await file.slice(offset, offset + length).arrayBuffer());
  const dos = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
    '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌' +
    '█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
  const result = [];
  let position = 0;
  let total = 0;
  for (let entry = 0; entry < count; entry++) {
    if (position + 46 > table.byteLength || table.getUint32(position, true) !== 0x02014b50)
      throw new Error('A ZIP tartalomjegyzéke sérült.');
    const flags = table.getUint16(position + 8, true);
    const method = table.getUint16(position + 10, true);
    const compressed = table.getUint32(position + 20, true);
    const size = table.getUint32(position + 24, true);
    const nameEnd = position + 46 + table.getUint16(position + 28, true);
    const next = nameEnd + table.getUint16(position + 30, true) + table.getUint16(position + 32, true);
    if (next > table.byteLength) throw new Error('A ZIP tartalomjegyzéke sérült.');
    const encoded = new Uint8Array(table.buffer, position + 46, nameEnd - position - 46);
    const path = flags & 2048 ? decoder.decode(encoded) :
      Array.from(encoded, byte => byte < 128 ? String.fromCharCode(byte) : dos[byte - 128]).join('');
    const name = cleanName(path);
    const start = table.getUint32(position + 42, true);
    position = next;
    if (!name || !size || /(^|[\\/])__MACOSX([\\/]|$)/.test(path)) continue;
    total += size;
    if (total > maxImport) throw new Error('A kicsomagolt iratok együtt meghaladják a 100 MB-ot.');
    result.push({ file, name, flags, method, size, compressed, start, end: offset });
  }
  return result;
}

async function fileContents(entry) {
  if (entry.size > maxFile) throw new Error('A fájl nagyobb 24 MB-nál.');
  if (entry.start === undefined) return new Uint8Array(await entry.file.arrayBuffer());
  if ((entry.flags & 1) || ![0, 8].includes(entry.method)) throw new Error('A ZIP-bejegyzés jelszavas vagy nem támogatott.');
  const header = new DataView(await entry.file.slice(entry.start, entry.start + 30).arrayBuffer());
  if (header.byteLength !== 30 || header.getUint32(0, true) !== 0x04034b50) throw new Error('Hibás ZIP-bejegyzés.');
  const offset = entry.start + 30 + header.getUint16(26, true) + header.getUint16(28, true);
  if (offset + entry.compressed > entry.end) throw new Error('Hibás ZIP-bejegyzés.');
  const packed = entry.file.slice(offset, offset + entry.compressed);
  const stream = entry.method === 0 ? packed.stream() : packed.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader();
  const bytes = new Uint8Array(entry.size);
  let cursor = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (cursor + value.length > bytes.length) throw new Error('A kicsomagolt fájl mérete hibás.');
      bytes.set(value, cursor);
      cursor += value.length;
    }
    if (cursor !== bytes.length) throw new Error('A kicsomagolt fájl hiányos.');
    return bytes;
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function fingerprint(bytes) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

async function importFiles(files, person) {
  const sources = [];
  let failed = 0;
  for (const file of files) {
    if (!/\.zip$/i.test(file.name)) {
      sources.push({ file, name: cleanName(file.name), size: file.size });
      continue;
    }
    try {
      sources.push(...await zipEntries(file));
    } catch (error) {
      if (files.length === 1) throw error;
      failed++;
    }
  }
  if (sources.reduce((total, entry) => total + entry.size, 0) > maxImport)
    throw new Error('Egyszerre legfeljebb 100 MB irat tölthető be.');
  const hashes = new Set(session.documents.map(doc => doc.digest));
  const records = [], contents = [], added = [];
  let duplicates = 0;
  for (const [index, source] of sources.entries()) {
    report('Iratok ellenőrzése és titkosítása · ' + (index + 1) + ' / ' + sources.length);
    let bytes, type;
    try {
      bytes = await fileContents(source);
      type = recognizedType(bytes);
    } catch {
      failed++;
      continue;
    }
    if (!type) { failed++; continue; }
    const digest = await fingerprint(bytes);
    if (hashes.has(digest)) { duplicates++; continue; }
    const id = crypto.randomUUID();
    const filename = source.name || 'Irat.' + types[type].toLowerCase();
    const name = filename.replace(/\.[^.]+$/, '') || filename;
    const doc = { id, name, filename, person, type, digest };
    records.push({ id, data: await encryptJson(session.key, doc, 'meta:' + id) });
    contents.push([id, await encrypt(session.key, bytes, 'file:' + id)]);
    hashes.add(digest);
    added.push(doc);
  }
  if (added.length) {
    await update({ records, contents });
    session.documents.push(...added);
    byId('search').value = '';
    renderDocuments();
  }
  report(added.length + ' irat elmentve. ' + duplicates + ' ismétlődő kimaradt.' +
    (failed ? ' ' + failed + ' fájl nem volt betölthető.' : ''), Boolean(failed));
}

function startEdit(doc) {
  if (busy) return;
  editing = doc.id;
  byId('edit-name').value = doc.name;
  setPeopleOptions(byId('edit-person'));
  byId('edit-person').value = doc.person;
  byId('edit-expiry').value = validExpiry(doc.expiry) ? doc.expiry : '';
  byId('edit-notice').value = noticeDays.includes(doc.notice) ? String(doc.notice) : '30';
  byId('edit-dialog').showModal();
}

async function saveEdit(name, person, expiry, notice) {
  const doc = session.documents.find(value => value.id === editing);
  if (!doc || !name) throw new Error('Add meg az irat címét.');
  if (expiry && !validExpiry(expiry)) throw new Error('Ellenőrizd a lejárati dátumot.');
  const edited = { ...doc, name, person, expiry, notice: noticeDays.includes(notice) ? notice : 30 };
  await update({ records: [{ id: doc.id, data: await encryptJson(session.key, edited, 'meta:' + doc.id) }] });
  Object.assign(doc, edited);
  byId('edit-dialog').close();
  renderDocuments();
  report('Az irat adatait elmentettem.');
}

async function moveSelected(person) {
  const docs = session.documents.filter(doc => selected.has(doc.id) && doc.person !== person);
  if (!docs.length) return;
  const records = await Promise.all(docs.map(async doc => ({
    id: doc.id, data: await encryptDocument({ ...doc, person }),
  })));
  await update({ records });
  for (const doc of docs) doc.person = person;
  selected.clear();
  renderDocuments();
  report(docs.length + ' irat áthelyezve.');
}

function encryptDocument(doc) {
  return encryptJson(session.key, doc, 'meta:' + doc.id);
}

function expiryDate(value) {
  return new Date(value + 'T00:00:00Z');
}

function validExpiry(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return false;
  const date = expiryDate(value);
  return Number.isFinite(+date) && date.toISOString().slice(0, 10) === value;
}

function icsText(value) {
  return value.replace(/\\/g, '\\\\').replace(/\r?\n/g, '\\n').replace(/([,;])/g, '\\$1');
}

function foldIcs(value) {
  let line = '', length = 0;
  for (const character of value) {
    const bytes = encoder.encode(character).length;
    if (length + bytes > 75) {
      line += '\r\n ';
      length = 1;
    }
    line += character;
    length += bytes;
  }
  return line;
}

function saveExpiryReminder(doc) {
  const date = doc.expiry.replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
  const title = icsText('Irat lejárata – ' + doc.name);
  const notice = noticeDays.includes(doc.notice) ? doc.notice : 30;
  const contents = [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Gyuszi App Center//Személyes iratok//HU',
    'BEGIN:VEVENT', 'UID:' + doc.id + '@gyuszi-app-center', 'DTSTAMP:' + stamp,
    'DTSTART;VALUE=DATE:' + date, 'SUMMARY:' + title,
    'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:' + title, 'TRIGGER:-P' + notice + 'D',
    'END:VALARM', 'END:VEVENT', 'END:VCALENDAR', '',
  ].map(foldIcs).join('\r\n');
  download(new Blob([contents], { type: 'text/calendar;charset=utf-8' }), 'irat-lejarata.ics');
  report('A naptárfájl elkészült. Nyisd meg a naptáradban az emlékeztető hozzáadásához.');
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = element('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function readSnapshot() {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(['settings', 'documents', 'contents']);
    const settings = tx.objectStore('settings').get('vault');
    const documents = tx.objectStore('documents').getAll();
    const files = tx.objectStore('contents');
    const ids = files.getAllKeys();
    const payloads = files.getAll();
    tx.onabort = () => reject(tx.error ?? new Error('A mentés nem olvasható.'));
    tx.oncomplete = () => resolve({
      settings: settings.result, documents: documents.result,
      payloads: new Map(ids.result.map((id, i) => [id, payloads.result[i]])),
    });
  });
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes.toBase64) return bytes.toBase64();
  let text = '';
  for (let offset = 0; offset < bytes.length; offset += 24576) {
    text += btoa(String.fromCharCode(...bytes.subarray(offset, offset + 24576)));
  }
  return text;
}

function fromBase64(text) {
  if (typeof text !== 'string') throw new Error('A mentés formátuma hibás.');
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(text);
  return Uint8Array.from(atob(text), character => character.charCodeAt(0));
}

function encodePacket(packet) {
  return { iv: toBase64(packet.iv), bytes: toBase64(packet.bytes) };
}

function decodePacket(packet, limit) {
  if (!packet || typeof packet.bytes !== 'string' || packet.bytes.length > Math.ceil(limit / 3) * 4)
    throw new Error('A mentés hibás vagy túl nagy.');
  const iv = fromBase64(packet.iv);
  const bytes = fromBase64(packet.bytes);
  if (iv.length !== 12 || bytes.length < 16 || bytes.length > limit) throw new Error('A mentés formátuma hibás.');
  return { iv, bytes };
}

async function saveBackup() {
  const snapshot = await readSnapshot();
  if (!snapshot.settings || snapshot.settings.revision !== config.revision)
    throw new Error('Egy másik lap módosította az irattárat. Zárd le, majd nyisd meg újra.');
  const { documents, payloads } = snapshot;
  const encryptedSize = [...payloads.values()].reduce((size, payload) => size + payload.bytes.byteLength, 0);
  if (encryptedSize > maxBackup * 0.7) throw new Error('Az irattár meghaladja az egyetlen mentésfájl mérethatárát.');
  const items = documents.map(record => {
    const payload = payloads.get(record.id);
    if (!payload) throw new Error('Egy irat hiányzik. A mentés nem készült el.');
    return { id: record.id, metadata: encodePacket(record.data), content: encodePacket(payload) };
  });
  const json = JSON.stringify({
    format: 'gyuszi-irattar-v1', salt: toBase64(snapshot.settings.salt),
    people: encodePacket(snapshot.settings.people), items,
  });
  const blob = new Blob([json], { type: 'application/json' });
  if (blob.size > maxBackup) throw new Error('Az irattár meghaladja az egyetlen mentésfájl mérethatárát.');
  download(blob, 'szemelyes-iratok-' + new Date().toISOString().slice(0, 10) + '.gyuszi-irattar');
  report('Titkosított mentés készült. Megnyitásához a mostani jelszó kell.');
}

async function openBackup(file, password) {
  if (!file || file.size > maxBackup) throw new Error('Válassz legfeljebb 300 MB-os irattári mentést.');
  let backup;
  try { backup = JSON.parse(await file.text()); }
  catch { throw new Error('A mentésfájl nem olvasható.'); }
  if (backup?.format !== 'gyuszi-irattar-v1' || !Array.isArray(backup.items) || backup.items.length > 3000)
    throw new Error('Válassz a Személyes iratok appból készült mentést.');
  const salt = fromBase64(backup.salt);
  if (salt.length !== 16) throw new Error('A mentés formátuma hibás.');
  const key = await deriveKey(password, salt);
  const peoplePacket = decodePacket(backup.people, 800000);
  let people;
  try { people = await decryptJson(key, peoplePacket, 'people'); }
  catch { throw new Error('A mentés jelszava helytelen, vagy a fájl sérült.'); }
  if (!Array.isArray(people) || people.some(person => typeof person?.id !== 'string' ||
    typeof person.name !== 'string' || !person.name.trim() || person.name.length > 80) ||
    new Set(people.map(person => person.id)).size !== people.length)
    throw new Error('A mentésben hibásak a személyek adatai.');
  return { salt, key, people, peoplePacket, items: backup.items };
}

function mapBackupPeople(existing, incoming) {
  const people = [...existing];
  const mapping = new Map([['', '']]);
  for (const person of incoming) {
    const same = people.find(value => value.id === person.id || order.compare(value.name, person.name) === 0);
    if (!same) people.push(person);
    mapping.set(person.id, same?.id ?? person.id);
  }
  return { people, mapping };
}

async function restoreBackup(file, password) {
  const opening = !session;
  const backup = await openBackup(file, password);
  const key = session?.key ?? backup.key;
  const { people, mapping } = mapBackupPeople(session?.people ?? [], backup.people);
  const hashes = new Set(session?.documents.map(doc => doc.digest));
  const usedIds = new Set(session?.documents.map(doc => doc.id));
  const importedIds = new Set();
  const added = [], records = [], contents = [];
  let duplicates = 0;
  try {
    for (const item of backup.items) {
      if (typeof item?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(item.id) || importedIds.has(item.id))
        throw new Error('Hibás iratazonosító.');
      importedIds.add(item.id);
      const doc = await decryptJson(backup.key, decodePacket(item.metadata, 16000), 'meta:' + item.id);
      if (doc?.id !== item.id || typeof doc.name !== 'string' || !doc.name.trim() || doc.name.length > 160 ||
        !Object.hasOwn(types, doc.type) || typeof doc.filename !== 'string' || !mapping.has(doc.person))
        throw new Error('Hibás iratadat.');
      const packet = decodePacket(item.content, maxFile + 16);
      const raw = new Uint8Array(await decrypt(backup.key, packet, 'file:' + item.id));
      const digest = await fingerprint(raw);
      if (digest !== doc.digest || recognizedType(raw) !== doc.type) throw new Error('Hibás iratfájl.');
      if (hashes.has(digest)) { duplicates++; continue; }
      const id = usedIds.has(doc.id) ? crypto.randomUUID() : doc.id;
      const saved = { ...doc, id, person: mapping.get(doc.person), filename: cleanName(doc.filename) || 'Irat' };
      added.push(saved);
      records.push({ id, data: await encryptJson(key, saved, 'meta:' + id) });
      contents.push([id, opening ? packet : await encrypt(key, raw, 'file:' + id)]);
      hashes.add(digest);
      usedIds.add(id);
    }
  } catch {
    throw new Error('A mentésben sérült vagy nem támogatott irat van.');
  }
  const peoplePacket = await encryptJson(key, people, 'people');
  if (opening) {
    const next = { salt: backup.salt, people: peoplePacket, revision: 1 };
    await save(0, next, { records, contents });
    config = next;
    session = { key, people, documents: added };
  } else {
    await update({ records, contents }, { people: peoplePacket });
    session.people = people;
    session.documents.push(...added);
  }
  byId('restore-dialog').close();
  renderAccess();
  setPeopleOptions(byId('bulk-person'));
  openPerson(null);
  report(added.length + ' irat visszaállítva. ' + duplicates + ' ismétlődő kimaradt.');
}

function showRestore() {
  byId('restore-form').reset();
  byId('restore-message').textContent = '';
  byId('restore-note').textContent = session
    ? 'A mentés hiányzó iratai a meglévők mellé kerülnek.'
    : 'A visszaállított irattár a mentés jelszavával nyílik majd.';
  byId('restore-dialog').showModal();
}

function revokePreview() {
  if (previewUrl) URL.revokeObjectURL(previewUrl);
  previewUrl = null;
  byId('preview').removeAttribute('src');
}

async function openDocument(doc, preview) {
  const sealed = await read('contents', doc.id);
  if (!sealed) throw new Error('Ez az irat már nem érhető el.');
  const bytes = await decrypt(session.key, sealed, 'file:' + doc.id);
  const blob = new Blob([bytes], { type: doc.type });
  if (!preview) {
    download(blob, doc.filename);
    return;
  }
  revokePreview();
  previewUrl = URL.createObjectURL(blob);
  byId('preview').src = previewUrl;
  byId('preview-title').textContent = doc.name;
  byId('preview-dialog').showModal();
}

async function removeDocument(doc) {
  if (!confirm('Törlöd ezt az iratot az irattárból?')) return;
  await update({ removed: [doc.id] });
  session.documents = session.documents.filter(value => value.id !== doc.id);
  renderDocuments();
  report('Az iratot töröltem az irattárból.');
}

byId('access-form').addEventListener('submit', event => {
  event.preventDefault();
  const first = byId('password'), second = byId('confirm-password');
  const password = first.value, repeated = second.value;
  const input = byId('first-files');
  const files = config ? [] : [...input.files];
  first.value = second.value = '';
  run(async () => {
    await unlock(password, repeated);
    input.value = '';
    if (files.length) await importFiles(files, '');
  });
});
byId('add-files').addEventListener('click', () => byId('files').click());
byId('files').addEventListener('change', event => {
  const files = [...event.target.files];
  event.target.value = '';
  if (files.length && session) run(() => importFiles(files, activePerson ?? ''));
});
byId('back-to-people').addEventListener('click', () => {
  openPerson(null);
  byId('person-groups').querySelector('button')?.focus();
});
byId('search').addEventListener('input', renderDocuments);
byId('manage-people').addEventListener('click', editPeople);
byId('person-form').addEventListener('submit', event => {
  event.preventDefault();
  run(savePeople);
});
byId('edit-form').addEventListener('submit', event => {
  event.preventDefault();
  run(() => saveEdit(byId('edit-name').value.trim(), byId('edit-person').value,
    byId('edit-expiry').value, Number(byId('edit-notice').value)));
});
byId('clear-selection').addEventListener('click', () => { selected.clear(); renderDocuments(); });
byId('bulk-form').addEventListener('submit', event => {
  event.preventDefault();
  run(() => moveSelected(byId('bulk-person').value));
});
byId('preview-dialog').addEventListener('close', revokePreview);
byId('lock-vault').addEventListener('click', () => lock('Az irattár lezárult.'));
byId('save-backup').addEventListener('click', () => run(saveBackup));
byId('restore-new').addEventListener('click', showRestore);
byId('restore-existing').addEventListener('click', showRestore);
byId('restore-dialog').addEventListener('close', () => byId('restore-form').reset());
byId('restore-form').addEventListener('submit', event => {
  event.preventDefault();
  const file = byId('backup-file').files[0];
  const field = byId('backup-password');
  const password = field.value;
  field.value = '';
  byId('restore-message').textContent = 'A mentés ellenőrzése folyamatban van…';
  run(async () => {
    try { await restoreBackup(file, password); }
    catch (error) { byId('restore-message').textContent = error.message; }
  });
});
document.addEventListener('pointerdown', resetTimer);
document.addEventListener('keydown', resetTimer);
window.addEventListener('pageshow', event => {
  if (event.persisted) location.reload();
});

async function start() {
  if (!globalThis.crypto?.subtle || !globalThis.indexedDB) {
    report('Az irattárhoz biztonságos kapcsolat és helyi böngészőtárhely szükséges.', true);
    return;
  }
  try {
    db = await openDatabase();
    config = await read('settings', 'vault');
    renderAccess();
  } catch {
    report('A böngésző helyi tárhelye nem érhető el.', true);
  }
}

start();
