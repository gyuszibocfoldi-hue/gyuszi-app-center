(() => {
  'use strict';

  const byId = id => document.getElementById(id);
  const localFormat = 'gyuszi-local-v1';
  const archiveFormat = 'gyuszi-archive-export-v1';
  const lastExportKey = 'gyuszi-center-last-export';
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
  const localLimit = 15_000_000;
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

  function applyText(entries) {
    const previous = [];
    try {
      for (const [key, value] of entries) {
        const old = localStorage.getItem(key);
        if (value === old) continue;
        localStorage.setItem(key, value);
        previous.push([key, old]);
      }
    } catch (error) {
      for (const [key, value] of previous.reverse()) {
        if (value === null) localStorage.removeItem(key);
        else localStorage.setItem(key, value);
      }
      throw error;
    }
  }

  const textStatus = byId('datastatus');
  const archiveStatus = byId('archivestatus');
  let busy = false;
  try {
    textStatus.textContent = 'Utolsó export indítása: ' + (localStorage.getItem(lastExportKey) || 'még nem történt');
  } catch {}

  byId('dataexport').onclick = () => {
    try {
      const entries = localEntries();
      const date = new Date().toISOString();
      download('gyuszi-adatmentes-' + date.slice(0,10) + '.json', {format:localFormat,date,entries});
      textStatus.textContent = 'Letöltés elindítva. Adatkulcsok száma: ' + entries.length + '.';
      try { localStorage.setItem(lastExportKey, date); } catch {}
    } catch (error) {
      textStatus.textContent = 'Exportálási hiba: ' + error.message;
    }
  };

  byId('dataimport').onclick = () => byId('datafile').click();
  byId('datafile').onchange = async ({target:input}) => {
    const file = input.files[0];
    input.value = '';
    if (!file || busy) return;
    busy = true;
    try {
      const data = await readFile(file, archiveLimit);
      if (data?.format !== localFormat && data?.format !== archiveFormat) throw new Error('Ismeretlen mentési formátum.');
      if (data.format === localFormat && file.size > localLimit) throw new Error('A szöveges mentés túl nagy.');
      const entries = readEntries(data);
      if (!confirm(entries.length + ' szöveges adatkulcs visszaállítása? Az azonos kulcsok felülíródnak. Előbb mentsd a jelenlegi adatokat, és zárd be a többi alkalmazáslapot.')) return;
      applyText(entries);
      alert('A szöveges adatok visszaállítása kész. Az oldal újratöltődik.');
      location.reload();
    } catch (error) {
      textStatus.textContent = 'Visszaállítási hiba: ' + error.message;
    } finally {
      busy = false;
    }
  };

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

  byId('archiveexport').onclick = async ({currentTarget:button}) => {
    if (busy) return;
    busy = button.disabled = true;
    try {
      const databases = [];
      for (const {name} of await existingDatabases()) {
        archiveStatus.textContent = 'Exportálás: ' + name;
        databases.push(await exportDatabase(name));
      }
      const date = new Date().toISOString();
      download('gyuszi-archivum-' + date.slice(0,10) + '.json', {format:archiveFormat,date,entries:localEntries(),databases});
      archiveStatus.textContent = 'Letöltés elindítva. Adatbázisok száma: ' + databases.length + '.';
    } catch (error) {
      archiveStatus.textContent = 'Exportálási hiba: ' + error.message;
    } finally {
      busy = button.disabled = false;
    }
  };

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

  function restoreDatabase(db, stores) {
    if (!stores.length) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const transaction = db.transaction(stores.map(store => store.name), 'readwrite');
      transaction.oncomplete = resolve;
      transaction.onabort = () => reject(transaction.error || new Error('A visszaállítás megszakadt.'));
      try {
        for (const {name,keyPath,records} of stores) {
          const target = transaction.objectStore(name);
          for (const [key,value] of records) {
            if (keyPath === null) target.put(value,key);
            else target.put(value);
          }
        }
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  }

  byId('archivecheck').onclick = () => byId('archivefile').click();
  byId('archivefile').onchange = async ({target:input}) => {
    const file = input.files[0];
    input.value = '';
    if (!file || busy) return;
    const button = byId('archivecheck');
    busy = button.disabled = true;
    const connections = [];
    const restored = [];
    try {
      const databases = readArchive(await readFile(file,archiveLimit));
      if (!databases.length) {
        archiveStatus.textContent = 'Az archívumban nincs adatbázis.';
        return;
      }
      const existing = new Map((await existingDatabases()).map(db => [db.name,db.version]));
      const plans = [];
      for (const {name,version,stores} of databases) {
        if (existing.get(name) !== version) throw new Error('Hiányzó vagy eltérő adatbázis: ' + name + '. Nyisd meg előbb a megfelelő alkalmazást.');
        const db = await openExisting(name);
        connections.push(db);
        if (db.version !== version) throw new Error('Megváltozott az adatbázis verziója: ' + name);
        plans.push({db,stores:await Promise.all(stores.map(store => planStore(db,store)))});
      }
      const count = plans.reduce((sum,plan) => sum + plan.stores.reduce((total,store) => total + store.records.length,0),0);
      archiveStatus.textContent = 'Ellenőrizve: ' + count + ' adatbázisrekord.';
      if (!confirm(count + ' adatbázisrekord visszaállítása? Az azonos kulcsok felülíródnak. Előbb mentsd a jelenlegi adatokat, és zárd be a többi alkalmazáslapot.')) return;
      for (const {db,stores} of plans) {
        await restoreDatabase(db,stores);
        restored.push(db.name);
      }
      archiveStatus.textContent = 'Az adatbázisok visszaállítása kész. Nyisd meg újra az érintett alkalmazásokat.';
    } catch (error) {
      archiveStatus.textContent = 'Visszaállítási hiba: ' + error.message +
        (restored.length ? ' Már visszaállítva: ' + restored.join(', ') + '.' : '');
    } finally {
      for (const db of connections) db.close();
      busy = button.disabled = false;
    }
  };

  byId('inspectbackup').onclick = () => byId('inspectfile').click();
  byId('inspectfile').onchange = async ({target:input}) => {
    const file = input.files[0];
    input.value = '';
    if (!file) return;
    const result = byId('inspectresult');
    try {
      const data = await readFile(file,archiveLimit);
      const lines = ['Fájl: ' + file.name];
      if (data?.format === localFormat) {
        const keys = readEntries(data).map(([key]) => key);
        lines.push('Szöveges mentés: ' + keys.length + ' adatkulcs');
        for (const [label,pattern] of [
          ['Családi Kassza',/kassza/i], ['Családfa',/csaladfa|family/i], ['Fotóalbum beállításai',/foto/i],
          ['Üzleti Figyelő',/business|uzleti/i], ['Naptár',/calendar/i], ['Teendők',/tasks/i]
        ]) {
          lines.push(label + ': ' + (keys.some(key => pattern.test(key)) ? 'van kapcsolódó adatkulcs' : 'nem található'));
        }
      } else if (data?.format === archiveFormat) {
        const databases = readArchive(data);
        lines.push('Adatbázis-archívum: ' + databases.length + ' adatbázis');
        for (const db of databases) lines.push(db.name + ': ' + db.stores.length + ' adattábla');
        for (const name of supportedDatabases) {
          if (!databases.some(db => db.name === name)) lines.push(name + ': nem szerepel');
        }
      } else if (data?.version === 2 && ['dark','light'].includes(data.theme)) {
        lines.push('A központ témabeállítása.');
      } else {
        throw new Error('Ismeretlen mentési formátum.');
      }
      result.textContent = lines.join('\n');
    } catch (error) {
      result.textContent = 'Ellenőrzési hiba: ' + error.message;
    }
  };
})();
