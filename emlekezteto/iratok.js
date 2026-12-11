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
const idleLimit = 5 * 60 * 1000;
let db, config, session, busy, timer, editing, previewUrl;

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
}

function personName(id) {
  return session.people.find(person => person.id === id)?.name ?? 'Besorolatlan';
}

function setPeopleOptions(select, all = false) {
  const previous = select.options.length ? select.value : all ? 'all' : '';
  const people = session.people.map(person => option(person.id, person.name));
  select.replaceChildren(...(all ? [option('all', 'Minden személy')] : []), option('', 'Besorolatlan'), ...people);
  if ([...select.options].some(item => item.value === previous)) select.value = previous;
}

function action(label, callback, className = '') {
  const button = element('button', label);
  button.type = 'button';
  button.className = className;
  button.addEventListener('click', callback);
  return button;
}

function renderDocuments() {
  const query = byId('search').value.trim().toLocaleLowerCase('hu');
  const filter = byId('people-filter').value;
  const docs = session.documents.filter(doc => (filter === 'all' || doc.person === filter)
    && doc.name.toLocaleLowerCase('hu').includes(query))
    .sort((a, b) => order.compare(a.name, b.name));
  byId('count').textContent = docs.length + ' irat';
  const entries = docs.map(doc => {
    const item = element('li');
    item.className = 'row';
    const title = element('div');
    title.className = 'identity';
    const detail = element('p', personName(doc.person) + ' · ' + types[doc.type]);
    detail.className = 'muted';
    title.append(element('strong', doc.name), detail);
    const buttons = element('div');
    buttons.className = 'actions';
    if (doc.type.startsWith('image/')) buttons.append(action('Megnézem', () => run(() => openDocument(doc, true))));
    buttons.append(action('Letöltés', () => run(() => openDocument(doc, false))),
      action('Szerkesztés', () => startEdit(doc)), action('Törlés', () => run(() => removeDocument(doc)), 'remove'));
    item.append(title, buttons);
    return item;
  });
  if (!entries.length) entries.push(element('li', 'Nincs megjeleníthető irat.'));
  byId('documents').replaceChildren(...entries);
}

function lock(message = '') {
  if (busy || !session) return;
  session = null;
  editing = null;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close();
  revokePreview();
  for (const id of ['documents', 'people', 'people-filter', 'import-person', 'edit-person']) byId(id).replaceChildren();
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
  setPeopleOptions(byId('people-filter'), true);
  setPeopleOptions(byId('import-person'));
  renderDocuments();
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
  setPeopleOptions(byId('people-filter'), true);
  setPeopleOptions(byId('import-person'));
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
    byId('people-filter').value = 'all';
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
  byId('edit-dialog').showModal();
}

async function saveEdit(name, person) {
  const doc = session.documents.find(value => value.id === editing);
  if (!doc || !name) throw new Error('Add meg az irat címét.');
  const edited = { ...doc, name, person };
  await update({ records: [{ id: doc.id, data: await encryptJson(session.key, edited, 'meta:' + doc.id) }] });
  Object.assign(doc, edited);
  byId('edit-dialog').close();
  renderDocuments();
  report('Az irat adatait elmentettem.');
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
  const url = URL.createObjectURL(new Blob([bytes], { type: doc.type }));
  if (!preview) {
    const link = element('a');
    link.href = url;
    link.download = doc.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return;
  }
  revokePreview();
  previewUrl = url;
  byId('preview').src = url;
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
  if (files.length && session) run(() => importFiles(files, byId('import-person').value));
});
byId('people-filter').addEventListener('change', renderDocuments);
byId('search').addEventListener('input', renderDocuments);
byId('manage-people').addEventListener('click', editPeople);
byId('person-form').addEventListener('submit', event => {
  event.preventDefault();
  run(savePeople);
});
byId('edit-form').addEventListener('submit', event => {
  event.preventDefault();
  run(() => saveEdit(byId('edit-name').value.trim(), byId('edit-person').value));
});
byId('preview-dialog').addEventListener('close', revokePreview);
byId('lock-vault').addEventListener('click', () => lock('Az irattár lezárult.'));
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
