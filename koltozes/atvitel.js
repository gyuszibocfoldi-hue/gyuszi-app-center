'use strict';
(() => {
  const byId = id => document.getElementById(id);
  const archiveFormat = 'gyuszi-archive-export-v1';
  const supportedDatabases = new Set([
    'gyuszi-family-archive-v1',
    'gyuszi-app-center.csaladfa',
    'gyuszi-app-center.fotoalbum',
    'gyuszi-emlekezteto-csatolmanyok',
    'gyuszi-szemelyes-irattar',
    'gyuszi-osztrak-ugyintezes'
  ]);
  const binaryTypes = {
    DataView, Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array
  };
  const allowedKey = key => /^gyuszi[-.]/i.test(key);
  const localEntries = () => Object.keys(localStorage).filter(allowedKey).map(key => [key, localStorage.getItem(key)]);
  const archiveLimit = 150_000_000;

  function readEntries(data) {
    const entries = data?.entries;
    if (!Array.isArray(entries) || !entries.every(entry =>
      Array.isArray(entry) && entry.length === 2 &&
      typeof entry[0] === 'string' && allowedKey(entry[0]) && typeof entry[1] === 'string'
    ) || new Set(entries.map(([key]) => key)).size !== entries.length) {
      throw new Error('Érvénytelen vagy ismétlődő adatkulcs a mentésben.');
    }
    return entries;
  }

  async function readFile(file, limit) {
    if (file.size > limit) throw new Error('A fájl túl nagy.');
    return JSON.parse(await file.text());
  }

  function download(name, data) {
    const url = URL.createObjectURL(new Blob([JSON.stringify(data)], {type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function existingDatabases() {
    if (!indexedDB.databases) throw new Error('Ez a böngésző nem tudja felsorolni a helyi adatbázisokat.');
    return (await indexedDB.databases()).filter(db => supportedDatabases.has(db.name));
  }

  function openExisting(name) {
    const request = indexedDB.open(name);
    request.onupgradeneeded = () => request.transaction.abort();
    return requestResult(request);
  }

  async function encode(value) {
    if (value === undefined) return {type:'undefined'};
    if (value === null || ['string','boolean'].includes(typeof value) || Number.isFinite(value)) return {type:'scalar',value};
    if (value instanceof Date) return {type:'date',value:value.toISOString()};
    if (value instanceof Blob || value instanceof ArrayBuffer || ArrayBuffer.isView(value)) {
      const blob = value instanceof Blob ? value : new Blob([value]);
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      const type = value instanceof File ? 'file' : value instanceof Blob ? 'blob' : value.constructor.name;
      return {type,mime:blob.type,name:value instanceof File ? value.name : null,lastModified:value instanceof File ? value.lastModified : null,data};
    }
    if (Array.isArray(value)) return {type:'array',value:await Promise.all(value.map(encode))};
    if (value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
      return {type:'object',value:await Promise.all(Object.entries(value).map(async ([key,item]) => [key, await encode(item)]))};
    }
    throw new Error('Nem támogatott adattípus: ' + Object.prototype.toString.call(value));
  }

  async function exportDatabase(name) {
    const db = await openExisting(name);
    try {
      const storeNames = [...db.objectStoreNames];
      if (!storeNames.length) return {name,version:db.version,stores:[]};
      const transaction = db.transaction(storeNames, 'readonly');
      const stores = await Promise.all(storeNames.map(async storeName => {
        const store = transaction.objectStore(storeName);
        const [keys, values] = await Promise.all([requestResult(store.getAllKeys()), requestResult(store.getAll())]);
        const records = await Promise.all(keys.map(async (key, index) => [await encode(key), await encode(values[index])]));
        return {name:storeName,keyPath:store.keyPath,autoIncrement:store.autoIncrement,records};
      }));
      return {name,version:db.version,stores};
    } finally {
      db.close();
    }
  }

  async function decode(node) {
    if (!node || typeof node !== 'object') throw new Error('Hibás adattípus az archívumban.');
    const {type,value} = node;
    if (type === 'undefined') return undefined;
    if (type === 'scalar' && (value === null || ['string','boolean'].includes(typeof value) || Number.isFinite(value))) return value;
    if (type === 'date' && typeof value === 'string') {
      const date = new Date(value);
      if (Number.isFinite(date.getTime())) return date;
    }
    if (type === 'array' && Array.isArray(value)) return Promise.all(value.map(decode));
    if (type === 'object' && Array.isArray(value)) {
      return Object.fromEntries(await Promise.all(value.map(async pair => {
        if (!Array.isArray(pair) || pair.length !== 2 || typeof pair[0] !== 'string') throw new Error('Hibás mező az archívumban.');
        return [pair[0],await decode(pair[1])];
      })));
    }
    if (['blob','file','ArrayBuffer'].includes(type) || Object.hasOwn(binaryTypes,type)) {
      if (typeof node.data !== 'string' || !/^data:[^,]*;base64,/i.test(node.data)) throw new Error('Hibás bináris adat.');
      const buffer = await (await fetch(node.data)).arrayBuffer();
      if (type === 'blob') return new Blob([buffer], {type:node.mime});
      if (type === 'file') return new File([buffer], node.name, {type:node.mime,lastModified:node.lastModified});
      if (type === 'ArrayBuffer') return buffer;
      return new binaryTypes[type](buffer);
    }
    throw new Error('Ismeretlen adattípus az archívumban.');
  }

  function readArchive(data) {
    if (data?.format !== archiveFormat || !Array.isArray(data.databases)) throw new Error('Érvénytelen adatbázis-archívum.');
    readEntries(data);
    const names = new Set();
    for (const db of data.databases) {
      if (!db || !supportedDatabases.has(db.name) || names.has(db.name) ||
          !Number.isSafeInteger(db.version) || db.version < 1 || !Array.isArray(db.stores)) {
        throw new Error('Hibás vagy ismétlődő adatbázis az archívumban.');
      }
      names.add(db.name);
      const stores = new Set();
      for (const store of db.stores) {
        if (!store || typeof store.name !== 'string' || stores.has(store.name) || !Array.isArray(store.records)) {
          throw new Error('Hibás vagy ismétlődő adattábla az archívumban.');
        }
        stores.add(store.name);
      }
    }
    return data.databases;
  }

  function inlineKey(record, keyPath) {
    const get = path => path ? path.split('.').reduce((value, property) => value?.[property], record) : record;
    return Array.isArray(keyPath) ? keyPath.map(get) : get(keyPath);
  }

  async function planStore(db, source) {
    const target = db.transaction(source.name,'readonly').objectStore(source.name);
    if (JSON.stringify(target.keyPath) !== JSON.stringify(source.keyPath) || target.autoIncrement !== source.autoIncrement) {
      throw new Error('Eltérő tárolószerkezet: ' + db.name + ' / ' + source.name);
    }
    const records = await Promise.all(source.records.map(async pair => {
      if (!Array.isArray(pair) || pair.length !== 2) throw new Error('Hibás rekord az archívumban.');
      const [key,value] = await Promise.all(pair.map(decode));
      indexedDB.cmp(key,key);
      if (source.keyPath !== null && indexedDB.cmp(key,inlineKey(value,source.keyPath)) !== 0) {
        throw new Error('A rekord és a tárolt kulcs eltér: ' + source.name);
      }
      return [key,value];
    }));
    return {name:source.name,keyPath:source.keyPath,records};
  }

const oldOrigin = 'https://gyuszibocfoldi-hue.github.io';
const privateOrigin = 'https://gyuszi-app-center-sajat.gyuszibocfoldi.chatgpt.site';
const oldPage = oldOrigin + '/gyuszi-app-center/koltozes/';
const newPage = privateOrigin + '/koltozes/';
const channel = 'gyuszi-app-center-migration-v1';
const status = byId('status');
let inProgress = false;

async function snapshot() {
  const entries = localEntries();
  const databases = [];
  for (const {name} of await existingDatabases()) databases.push(await exportDatabase(name));
  return {format:archiveFormat,date:new Date().toISOString(),entries,databases};
}

function prepareDatabase(source) {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(source.name, source.version);
    request.onupgradeneeded = event => {
      if (event.oldVersion !== 0) {
        request.transaction.abort();
        return;
      }
      for (const store of source.stores) {
        request.result.createObjectStore(store.name, {keyPath:store.keyPath,autoIncrement:store.autoIncrement});
      }
    };
    request.onblocked = () => reject(new Error('Az egyik adatbázis másik lapon nyitva van. Zárd be a többi App Center lapot.'));
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

function importDatabase(db, stores) {
  const counts = {added:0,existing:0};
  if (!stores.length) return Promise.resolve(counts);
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores.map(store => store.name), 'readwrite');
    tx.oncomplete = () => resolve(counts);
    tx.onabort = () => reject(tx.error ?? new Error('Az adatbázis átvitele megszakadt.'));
    for (const {name,keyPath,records} of stores) {
      const store = tx.objectStore(name);
      for (const [key,value] of records) {
        const request = store.count(key);
        request.onsuccess = () => {
          if (request.result) counts.existing++;
          else {
            if (keyPath === null) store.add(value,key);
            else store.add(value);
            counts.added++;
          }
        };
      }
    }
  });
}

async function importSnapshot(data) {
  const text = readEntries(data);
  const databases = readArchive(data);
  const connections = [];
  const plans = [];
  const totals = {added:0,existing:0};
  try {
    for (const source of databases) {
      const db = await prepareDatabase(source);
      connections.push(db);
      const stores = await Promise.all(source.stores.map(store => planStore(db,store)));
      plans.push({db,stores});
    }
    for (const [key,value] of text) {
      const present = localStorage.getItem(key);
      if (present !== null) {
        if (present !== value) totals.existing++;
        continue;
      }
      localStorage.setItem(key,value);
      totals.added++;
    }
    for (const {db,stores} of plans) {
      const counts = await importDatabase(db,stores);
      totals.added += counts.added;
      totals.existing += counts.existing;
    }
  } finally {
    for (const db of connections) db.close();
  }
  return totals;
}

async function run(action) {
  if (inProgress) return;
  inProgress = true;
  for (const item of document.querySelectorAll('button,input')) item.disabled = true;
  try { await action(); }
  catch (error) { status.textContent = 'A költözés nem fejeződött be. ' + (error?.message || 'Próbáld újra.'); }
  finally {
    inProgress = false;
    for (const item of document.querySelectorAll('button,input')) item.disabled = false;
  }
}

if (location.origin === oldOrigin) {
  const opener = window.opener;
  if (opener) {
    addEventListener('message', event => {
      if (event.origin !== privateOrigin || event.source !== opener || event.data?.channel !== channel || event.data?.type !== 'read') return;
      if (typeof event.data.nonce !== 'string') return;
      run(async () => {
        status.textContent = 'Mentett adatok olvasása…';
        const backup = await snapshot();
        opener.postMessage({channel,type:'backup',nonce:event.data.nonce,backup},privateOrigin);
        status.textContent = 'Az adatok átadva a privát oldalnak.';
      });
    });
    opener.postMessage({channel,type:'ready'},privateOrigin);
  }
  byId('export').onclick = () => run(async () => {
    status.textContent = 'Mentett adatok olvasása…';
    const backup = await snapshot();
    download('gyuszi-koltozesi-mentes-' + backup.date.slice(0,10) + '.json',backup);
    status.textContent = 'A mentés letöltése elindult.';
  });
}

if (location.origin === privateOrigin) {
  let sourceWindow;
  let nonce;
  let timeout;
  const finish = async backup => {
    status.textContent = 'Adatok átvitele…';
    const counts = await importSnapshot(backup);
    status.textContent = counts.added + ' tétel átvitele kész.' +
      (counts.existing ? ' ' + counts.existing + ' meglévő tételhez nem nyúlt a költözés.' : '');
    byId('done').hidden = false;
  };
  addEventListener('message', event => {
    if (event.origin !== oldOrigin || event.source !== sourceWindow || event.data?.channel !== channel) return;
    if (event.data.type === 'ready') {
      clearTimeout(timeout);
      status.textContent = 'Adatok olvasása a régi címről…';
      sourceWindow.postMessage({channel,type:'read',nonce},oldOrigin);
      return;
    }
    if (event.data.type !== 'backup' || event.data.nonce !== nonce) return;
    sourceWindow.close();
    sourceWindow = null;
    run(() => finish(event.data.backup));
  });
  byId('transfer').onclick = () => {
    if (inProgress) return;
    clearTimeout(timeout);
    sourceWindow?.close();
    nonce = crypto.randomUUID();
    sourceWindow = window.open(oldPage, 'gyuszi-source-migration');
    status.textContent = sourceWindow ? 'Kapcsolódás a régi App Centerhez…' : 'Az új lap nem nyílt meg. Az alábbi mentésből is átviheted az adatokat.';
    if (sourceWindow) timeout = setTimeout(() => {
      status.textContent = 'Használd az alábbi mentést, ha az automatikus átvitel nem indul el.';
    },12000);
  };
  byId('import').onchange = event => run(async () => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) await finish(await readFile(file,archiveLimit));
  });
}

})();
