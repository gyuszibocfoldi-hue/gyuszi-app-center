'use strict';

const $ = id => document.getElementById(id);
const storageKey = 'gyuszi-ugyvitel-v1';
const quoteKey = 'gyuszi-ajanlat-es-munkalap-v1';
const ideaKey = 'gyuszi-uzleti-otlettar-v1';
const stages = {
  draft:'Tervezet', sent:'Ajánlat elküldve', accepted:'Elfogadva', inProgress:'Folyamatban',
  done:'Elkészült', declined:'Elutasítva', archived:'Lezárva'
};
const kinds = {work:'Munkaidő', material:'Anyag', travel:'Utazás', sub:'Alvállalkozó', other:'Egyéb költség', payment:'Befizetés'};
const titles = {
  jobs:'Munkák', customers:'Ügyfelek', quoteTool:'Ajánlat és Munkalap', quotes:'Ajánlatok',
  payments:'Fizetési tételek', ideas:'Üzleti Ötlettár', marketing:'Marketing és reklám'
};
const tools = {quoteTool:'./ajanlat.html', ideas:'./otlettar.html', marketing:'./marketing.html'};
const views = {
  jobs:'munkak', customers:'ugyfelek', quoteTool:'ajanlat', quotes:'mentett-ajanlatok',
  payments:'penzugyek', tools:'eszkozok', ideas:'otlettar', marketing:'marketing', backup:'adatmentes'
};
const sections = {quoteTool:'quotes', ideas:'tools', marketing:'tools', backup:'tools'};
const currencies = ['HUF', 'EUR'];
const moneyFormats = Object.fromEntries(currencies.map(currency => [currency, new Intl.NumberFormat('hu-HU', {
  style:'currency', currency, minimumFractionDigits:currency === 'HUF' ? 0 : 2, maximumFractionDigits:currency === 'HUF' ? 0 : 2
})]));
const dateFormat = new Intl.DateTimeFormat('hu-HU', {dateStyle:'medium', timeZone:'UTC'});
const numberFormat = new Intl.NumberFormat('hu-HU', {maximumFractionDigits:2});
const maxRows = 10000;
const customerForm = $('customer-form');
const jobForm = $('job-form');
const entryForm = $('entry-form');
let state = emptyState();
let view = 'jobs';
let customerEdit, jobEdit, ledgerId, entryEdit;

function emptyState() { return {revision:0, customers:[], jobs:[], desktopQuotes:[]}; }
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }
function txt(value, limit = 4000) { return typeof value === 'string' ? value.trim().slice(0, limit) : ''; }
function normalized(value) { return txt(value).toLocaleLowerCase('hu').normalize('NFD').replace(/\p{M}/gu, '').replace(/\s+/g, ' '); }
function find(list, id) { return list.find(item => item.id === id); }
function day(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value < '1900-01-01') return '';
  const parsed = new Date(value + 'T00:00:00Z');
  return Number.isFinite(+parsed) && parsed.toISOString().slice(0, 10) === value ? value : '';
}
function today() {
  const date = new Date();
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(part => String(part).padStart(2, '0')).join('-');
}
function dateText(value) { return day(value) ? dateFormat.format(new Date(value + 'T00:00:00Z')) : '—'; }
function scale(currency) { return currency === 'EUR' ? 100 : 1; }
function displayMoney(value, currency) { return value === null ? '—' : moneyFormats[currency].format(value / scale(currency)); }
function suggestMoney(input, value, currency) { input.value = value === null ? '' : String(value / scale(currency)); }
function parseMoney(input, currency, positive = false) {
  if (!input.value && !positive) return null;
  const amount = input.valueAsNumber;
  const units = amount * scale(currency);
  if (!Number.isFinite(amount) || amount < 0 || (positive && amount <= 0) || amount > 1e9 || Math.abs(units - Math.round(units)) > 0.00002) {
    throw new Error(currency === 'HUF' ? 'Adj meg érvényes összeget egész forintban.' : 'Adj meg érvényes euróösszeget, legfeljebb két tizedesjeggyel.');
  }
  return Math.round(units);
}
function moneyValue(value, currency) {
  return value === null || (Number.isSafeInteger(value) && value >= 0 && value <= 1e9 * scale(currency));
}
function uniqueRows(rows, validate) {
  return Array.isArray(rows) && rows.length <= maxRows
    && rows.every(item => isObject(item) && typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 200 && validate(item))
    && new Set(rows.map(item => item.id)).size === rows.length;
}
function validateState(value) {
  if (!isObject(value) || !Number.isSafeInteger(value.revision) || value.revision < 0
      || !uniqueRows(value.customers, item => !!txt(item.name, 140))
      || !uniqueRows(value.jobs, job => !!txt(job.title, 140) && currencies.includes(job.currency)
        && Object.hasOwn(stages, job.stage) && (job.customer === '' || !!find(value.customers, job.customer))
        && moneyValue(job.net, job.currency) && moneyValue(job.billed, job.currency)
        && uniqueRows(job.entries, entry => Object.hasOwn(kinds, entry.kind) && !!day(entry.date)
          && Number.isFinite(entry.hours) && entry.hours >= 0 && entry.hours <= 100000
          && moneyValue(entry.amount, job.currency) && (entry.kind === 'work' || entry.amount > 0)))
      || !uniqueRows(value.desktopQuotes, quote => !!txt(quote.title, 140) && currencies.includes(quote.currency)
        && Object.hasOwn(stages, quote.stage) && moneyValue(quote.net, quote.currency) && moneyValue(quote.gross, quote.currency))) {
    throw new Error('Az Üzleti Segéd adatait nem sikerült beolvasni.');
  }
  const quoteIds = value.jobs.map(job => job.quoteId).filter(Boolean);
  if (new Set(quoteIds).size !== quoteIds.length) throw new Error('A mentés egy ajánlathoz több munkát tartalmaz.');
  return value;
}
function readState() {
  const raw = localStorage.getItem(storageKey);
  return raw === null ? emptyState() : validateState(JSON.parse(raw));
}
function readList(key) {
  const raw = localStorage.getItem(key);
  if (raw === null) return [];
  const rows = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.length > maxRows) throw new Error('A mentett adatok nem olvashatók.');
  return rows;
}
function notice(id, value = '', error = false) {
  $(id).textContent = value;
  $(id).toggleAttribute('data-error', error);
}
function locked(work) { return navigator.locks ? navigator.locks.request(storageKey, work) : Promise.resolve().then(work); }
async function mutate(work, messageTarget, message) {
  try {
    await locked(() => {
      const current = readState();
      work(current);
      current.revision += 1;
      validateState(current);
      localStorage.setItem(storageKey, JSON.stringify(current));
      state = current;
    });
    notice('status', message);
    render();
    return true;
  } catch (error) {
    notice(messageTarget, error.name === 'QuotaExceededError' ? 'Megtelt a böngésző tárhelye.' : error.message, true);
    return false;
  }
}
function editMatches(context, current) {
  if (context.revision !== current.revision) throw new Error('A nyilvántartás közben változott. Nyisd meg újra ezt az adatlapot.');
}
function node(tag, content, className = '') {
  const element = document.createElement(tag);
  if (content != null) element.textContent = content;
  if (className) element.className = className;
  return element;
}
function action(label, callback, className = '') {
  const button = node('button', label, className);
  button.type = 'button';
  button.addEventListener('click', callback);
  return button;
}
function row(parent, title, details, buttons, tags = []) {
  const item = node('li', null, 'row');
  const identity = node('div', null, 'identity');
  identity.append(node('h3', title));
  if (details) identity.append(node('p', details, 'muted'));
  for (const [tag, late] of tags) identity.append(node('span', tag, late ? 'pill late' : 'pill'));
  const actions = node('div', null, 'actions');
  actions.append(...buttons);
  item.append(identity, actions);
  parent.append(item);
}
function selectOptions(element, options) {
  element.replaceChildren(...options.map(([value, label]) => new Option(label, value)));
}
function formValues(form, keys) {
  return Object.fromEntries(keys.map(key => [key, form.elements[key].value.trim().slice(0, form.elements[key].maxLength > 0 ? form.elements[key].maxLength : 4000)]));
}
function totals(job, month = '') {
  let cost = 0, paid = 0, hours = 0;
  for (const entry of job.entries) {
    if (month && !entry.date.startsWith(month + '-')) continue;
    if (entry.kind === 'payment') paid += entry.amount;
    else {
      cost += entry.amount ?? 0;
      hours += entry.hours;
    }
  }
  return {cost, paid, hours, balance:job.billed === null ? null : job.billed - paid};
}
function isOpen(job) { return !['done', 'declined', 'archived'].includes(job.stage); }
function deadlineTag(value, prefix, active) {
  return value ? [[prefix + ' ' + dateText(value), active && value < today()]] : [];
}
function renderDashboard() {
  const jobs = state.jobs.filter(isOpen);
  $('open-total').textContent = jobs.length;
  const outstanding = currencies.map(currency => [currency, state.jobs.filter(job => job.currency === currency)
    .reduce((sum, job) => sum + Math.max(0, totals(job).balance ?? 0), 0)]);
  $('balance-total').textContent = outstanding.filter(([, amount]) => amount > 0).map(([currency, amount]) => displayMoney(amount, currency)).join(' · ') || '—';
  const dates = jobs.map(job => job.due).concat(state.jobs.filter(job => totals(job).balance > 0).map(job => job.paymentDue));
  const next = dates.filter(value => day(value) && value >= today()).sort()[0];
  $('next-due').textContent = dateText(next);
}
function renderMonthly() {
  const month = $('finance-month').value;
  const output = $('monthly-totals');
  output.replaceChildren();
  for (const currency of currencies) {
    const matching = state.jobs.filter(job => job.currency === currency);
    const period = matching.map(job => totals(job, month));
    const sum = key => period.reduce((result, item) => result + item[key], 0);
    const remaining = matching.reduce((result, job) => result + Math.max(0, totals(job).balance ?? 0), 0);
    output.append(node('p', [currency, 'Befizetés ' + displayMoney(sum('paid'), currency), 'Rögzített költség ' + displayMoney(sum('cost'), currency),
      'Teljes hátralék ' + displayMoney(remaining, currency)].join(' · ')));
  }
}
function quoteList() {
  const center = readList(quoteKey).flatMap(record => {
    if (!isObject(record) || typeof record.id !== 'string' || !record.id || !Array.isArray(record.rows)) return [];
    const sum = record.rows.reduce((total, line) => total + Math.round(Number(line?.qty) * Number(line?.rate)), 0);
    const net = sum + Math.round(sum * Number(record.markup) / 100);
    const gross = net + Math.round(net * Number(record.vat) / 100);
    return [{
      id:'center:' + record.id, recordId:record.id, title:txt(record.title, 140) || 'Névtelen ajánlat', customer:txt(record.customer, 140), address:txt(record.address, 240),
      stage:Object.hasOwn(stages, record.stage) ? record.stage : 'draft', currency:'HUF', net:moneyValue(net, 'HUF') ? net : null,
      gross:moneyValue(gross, 'HUF') ? gross : null, due:day(record.workDate) || day(record.validUntil), note:txt(record.scope), source:'Center'
    }];
  });
  return [...center, ...state.desktopQuotes];
}
function jobRow(job) {
  const customer = find(state.customers, job.customer);
  const total = totals(job);
  const paymentView = view === 'payments';
  const tags = paymentView
    ? deadlineTag(job.paymentDue, 'Fizetési határidő', total.balance > 0)
    : [[stages[job.stage]], ...deadlineTag(job.due, 'Munka határideje', isOpen(job))];
  const finance = total.balance !== null
    ? (total.balance < 0 ? 'Túlfizetés ' : 'Hátralék ') + displayMoney(Math.abs(total.balance), job.currency)
    : total.paid ? 'Befizetés ' + displayMoney(total.paid, job.currency) + ' · Fizetendő összeg megadása' : '';
  row($('results'), job.title, [customer?.name, paymentView ? job.reference : job.next, finance].filter(Boolean).join(' · '),
    [action('Adatlap', () => openJob(job)), action(paymentView ? 'Pénzügyi tételek' : 'Tételek', () => openLedger(job.id))], tags);
}
function render() {
  const tool = tools[view];
  $('tool-panel').hidden = !tool;
  $('tools-panel').hidden = view !== 'tools';
  $('backup-panel').hidden = view !== 'backup';
  $('records-panel').hidden = Boolean(tool) || ['backup','tools'].includes(view);
  $('dashboard').hidden = view !== 'jobs' || !state.jobs.length;
  if (!$('dashboard').hidden) renderDashboard();
  for (const link of $('main-nav').querySelectorAll('[data-section]')) {
    if (link.dataset.section === (sections[view] || view)) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  for (const key of Object.keys(tools)) $(key + '-frame').hidden = view !== key;
  if (tool) {
    $('tool-title').textContent = titles[view];
    const back = $('tool-back');
    back.href = view === 'quoteTool' ? '#mentett-ajanlatok' : '#eszkozok';
    back.textContent = view === 'quoteTool' ? '← Ajánlatok' : '← Eszközök';
    const frame = $(view + '-frame');
    if (!frame.hasAttribute('src')) frame.src = tool;
    return;
  }
  if ($('records-panel').hidden) return;
  $('view-title').textContent = titles[view];
  $('finance-summary').hidden = view !== 'payments';
  if (view === 'payments') renderMonthly();
  $('stage-filter-label').hidden = !['jobs', 'quotes'].includes(view);
  $('add').hidden = !['jobs', 'customers'].includes(view);
  $('add-quote').hidden = view !== 'quotes';
  $('add').textContent = view === 'customers' ? 'Új ügyfél' : 'Új munka';
  const result = $('results');
  result.replaceChildren();
  const query = normalized($('search').value);
  const matches = (...values) => !query || normalized(values.join(' ')).includes(query);
  const stage = $('stage-filter').value;
  if (view === 'customers') {
    const sorted = [...state.customers].sort((a, b) => a.name.localeCompare(b.name, 'hu'));
    for (const customer of sorted) if (matches(customer.name, customer.email, customer.phone, customer.address)) {
      const count = state.jobs.filter(job => job.customer === customer.id).length;
      row(result, customer.name, [customer.phone, customer.email, customer.address, count + ' munka'].filter(Boolean).join(' · '),
        [action('Adatlap', () => openCustomer(customer)), action('Új munka', () => openJob(null, null, customer.id))]);
    }
  } else if (view === 'quotes') {
    try {
      for (const quote of quoteList().reverse()) if ((!stage || stage === quote.stage) && matches(quote.title, quote.customer)) {
        const job = state.jobs.find(item => item.quoteId === quote.id);
        const buttons = [];
        if (quote.recordId) {
          buttons.push(action('Szerkesztés', () => {
            location.hash = views.quoteTool + '?' + new URLSearchParams({szerkesztes:quote.recordId});
          }));
        }
        buttons.push(action(job ? 'Munka adatlapja' : 'Átvétel munkába', () => job ? openJob(job) : openJob(null, quote)));
        row(result, quote.title, [quote.customer, quote.source, 'Nettó ' + displayMoney(quote.net, quote.currency), 'Bruttó ' + displayMoney(quote.gross, quote.currency)].filter(Boolean).join(' · '),
          buttons, [[stages[quote.stage]]]);
      }
    } catch {
      result.append(node('li', 'A Centerben mentett ajánlatokat nem sikerült megnyitni.'));
    }
  } else {
    const list = [...state.jobs].sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999'));
    for (const job of list) {
      const customer = find(state.customers, job.customer);
      const finance = totals(job);
      if (view === 'payments' && finance.balance === 0) continue;
      if (view === 'payments' && finance.balance === null && finance.paid === 0) continue;
      if (view === 'jobs' && stage && stage !== job.stage) continue;
      if (matches(job.title, customer?.name, job.reference, job.next, job.note)) jobRow(job);
    }
  }
  const count = result.children.length;
  $('record-fields').hidden = !(count || query || stage);
  $('count').textContent = count ? count + ' találat' : (query || stage ? 'Nincs találat.' : {
    jobs:'Még nincs rögzített munka.', customers:'Még nincs ügyfél.', quotes:'Még nincs mentett ajánlat.', payments:'Jelenleg nincs nyitott fizetési tétel.'
  }[view]);
}

function openCustomer(customer = null) {
  customerEdit = {id:customer?.id, revision:state.revision};
  customerForm.reset();
  for (const key of ['name', 'phone', 'email', 'address', 'note']) customerForm.elements[key].value = customer?.[key] ?? '';
  $('customer-title').textContent = customer ? 'Ügyfél adatai' : 'Új ügyfél';
  $('delete-customer').hidden = !customer;
  notice('customer-message');
  $('customer-dialog').showModal();
}
customerForm.addEventListener('submit', async event => {
  event.preventDefault();
  const values = formValues(customerForm, ['name', 'phone', 'email', 'address', 'note']);
  const context = customerEdit;
  const success = await mutate(current => {
    editMatches(context, current);
    if (!values.name) throw new Error('Add meg az ügyfél nevét.');
    const existing = find(current.customers, context.id);
    if (existing) Object.assign(existing, values);
    else current.customers.push({id:crypto.randomUUID(), ...values});
  }, 'customer-message', 'Ügyfél mentve.');
  if (success) $('customer-dialog').close();
});
$('delete-customer').addEventListener('click', async () => {
  const context = customerEdit;
  if (!confirm('Törlöd ezt az ügyfelet?')) return;
  const success = await mutate(current => {
    editMatches(context, current);
    if (current.jobs.some(job => job.customer === context.id)) throw new Error('Ehhez az ügyfélhez munka tartozik. Előbb módosítsd a munka ügyfelét.');
    current.customers = current.customers.filter(customer => customer.id !== context.id);
  }, 'customer-message', 'Ügyfél törölve.');
  if (success) $('customer-dialog').close();
});

function setJobCurrency() {
  const step = 1 / scale(jobForm.elements.currency.value);
  jobForm.elements.net.step = step;
  jobForm.elements.billed.step = step;
}
jobForm.elements.currency.addEventListener('change', setJobCurrency);
function openJob(job = null, quote = null, customerId = '') {
  jobEdit = {id:job?.id, quote, revision:state.revision};
  jobForm.reset();
  const options = [...state.customers].sort((a, b) => a.name.localeCompare(b.name, 'hu')).map(customer => [customer.id, customer.name]);
  const sameCustomer = quote?.customer && state.customers.find(customer => normalized(customer.name) === normalized(quote.customer));
  if (quote?.customer && !sameCustomer) options.unshift(['@new', 'Új ügyfél · ' + quote.customer]);
  selectOptions($('job-customer'), [['', 'Nincs kiválasztva'], ...options]);
  for (const key of ['title', 'due', 'paymentDue', 'reference', 'next', 'note']) jobForm.elements[key].value = job?.[key] ?? quote?.[key] ?? '';
  jobForm.elements.customer.value = job?.customer ?? (quote?.customer ? sameCustomer?.id || '@new' : customerId);
  jobForm.elements.stage.value = job?.stage ?? quote?.stage ?? 'draft';
  const currency = job?.currency ?? quote?.currency ?? 'HUF';
  jobForm.elements.currency.value = currency;
  jobForm.elements.currency.disabled = Boolean(job?.entries.length || job?.quoteId || quote || (job && (job.net !== null || job.billed !== null)));
  setJobCurrency();
  suggestMoney(jobForm.elements.net, job?.net ?? quote?.net ?? null, currency);
  suggestMoney(jobForm.elements.billed, job?.billed ?? null, currency);
  $('job-title').textContent = job ? 'Munka adatlapja' : quote ? 'Ajánlat átvétele munkába' : 'Új munka';
  $('quote-reference').textContent = quote ? 'Az ajánlat bruttó összege ' + displayMoney(quote.gross, currency) + '. A fizetendő összeget a fizetés követéséhez külön adhatod meg.'
    : job?.quoteId ? 'Mentett ajánlatból átvéve.' : '';
  $('delete-job').hidden = !job;
  notice('job-message');
  $('job-dialog').showModal();
}
jobForm.addEventListener('submit', async event => {
  event.preventDefault();
  const values = formValues(jobForm, ['title', 'customer', 'stage', 'due', 'paymentDue', 'currency', 'reference', 'next', 'note']);
  const context = jobEdit;
  const success = await mutate(current => {
    if (context.quote && current.jobs.some(job => job.quoteId === context.quote.id)) throw new Error('Ehhez az ajánlathoz már van munka.');
    editMatches(context, current);
    if (!values.title) throw new Error('Add meg a munka nevét.');
    values.net = parseMoney(jobForm.elements.net, values.currency);
    values.billed = parseMoney(jobForm.elements.billed, values.currency);
    if (values.customer === '@new' && context.quote?.customer) {
      const existing = current.customers.find(customer => normalized(customer.name) === normalized(context.quote.customer));
      const customer = existing ?? {id:crypto.randomUUID(), name:context.quote.customer, address:context.quote.address, phone:'', email:'', note:''};
      if (!existing) current.customers.push(customer);
      values.customer = customer.id;
    }
    const job = find(current.jobs, context.id);
    if (job) Object.assign(job, values);
    else current.jobs.push({id:crypto.randomUUID(), quoteId:context.quote?.id ?? '', entries:[], ...values});
  }, 'job-message', 'Munka mentve.');
  if (success) $('job-dialog').close();
});
$('delete-job').addEventListener('click', async () => {
  const context = jobEdit;
  if (!confirm('Törlöd a munkát és a hozzá tartozó tételeket?')) return;
  const success = await mutate(current => {
    editMatches(context, current);
    current.jobs = current.jobs.filter(job => job.id !== context.id);
  }, 'job-message', 'Munka törölve.');
  if (success) $('job-dialog').close();
});

function updateEntryFields() {
  const isWork = entryForm.elements.kind.value === 'work';
  $('entry-hours-label').hidden = !isWork;
  $('entry-amount-label').firstChild.textContent = isWork ? 'Munka költsége (ha van)' : 'Összeg';
  entryForm.elements.amount.required = !isWork;
}
function openEntry(entry = null) {
  const job = find(state.jobs, ledgerId);
  if (!job) return;
  entryEdit = {id:entry?.id, revision:state.revision};
  entryForm.hidden = false;
  entryForm.reset();
  entryForm.elements.kind.value = entry?.kind ?? 'work';
  entryForm.elements.date.value = entry?.date ?? today();
  entryForm.elements.hours.value = entry?.hours || '';
  entryForm.elements.note.value = entry?.note ?? '';
  entryForm.elements.amount.step = 1 / scale(job.currency);
  suggestMoney(entryForm.elements.amount, entry?.amount ?? null, job.currency);
  updateEntryFields();
  notice('entry-message');
}
function renderLedger() {
  const job = find(state.jobs, ledgerId);
  if (!job) return;
  const total = totals(job);
  const currency = job.currency;
  const output = $('ledger-summary');
  output.replaceChildren();
  if (job.net !== null) output.append(node('p', 'Megállapodott nettó: ' + displayMoney(job.net, currency)));
  output.append(node('p', 'Munkaidő: ' + numberFormat.format(total.hours) + ' óra · Rögzített költség: ' + displayMoney(total.cost, currency)));
  if (job.net !== null) output.append(node('p', 'Megállapodott nettó mínusz rögzített költség: ' + displayMoney(job.net - total.cost, currency)));
  output.append(node('p', 'Fizetendő: ' + displayMoney(job.billed, currency) + ' · Befizetve: ' + displayMoney(total.paid, currency)));
  if (total.balance !== null) output.append(node('p', (total.balance < 0 ? 'Túlfizetés: ' : 'Hátralék: ') + displayMoney(Math.abs(total.balance), currency)));
  const list = $('entries');
  list.replaceChildren();
  const sorted = [...job.entries].sort((a, b) => b.date.localeCompare(a.date));
  if (!sorted.length) list.append(node('li', 'Még nincs mentett tétel.'));
  for (const item of sorted) {
    const details = [dateText(item.date), item.hours ? numberFormat.format(item.hours) + ' óra' : '', item.amount !== null ? displayMoney(item.amount, currency) : '', item.note];
    row(list, kinds[item.kind], details.filter(Boolean).join(' · '),
      [action('Szerkesztés', () => openEntry(item)), action('Törlés', () => deleteEntry(item.id), 'danger')]);
  }
}
function openLedger(id) {
  ledgerId = id;
  $('ledger-title').textContent = find(state.jobs, id).title + ' · tételek';
  entryForm.hidden = true;
  notice('entry-message');
  renderLedger();
  $('ledger-dialog').showModal();
}
async function deleteEntry(id) {
  if (!confirm('Törlöd ezt a tételt?')) return;
  const revision = state.revision;
  const success = await mutate(current => {
    editMatches({revision}, current);
    const job = find(current.jobs, ledgerId);
    if (!job) throw new Error('A munka már nem érhető el.');
    job.entries = job.entries.filter(item => item.id !== id);
  }, 'status', 'Tétel törölve.');
  if (success) {
    entryForm.hidden = true;
    renderLedger();
  }
}
$('new-entry').addEventListener('click', () => openEntry());
entryForm.elements.kind.addEventListener('change', updateEntryFields);
entryForm.addEventListener('submit', async event => {
  event.preventDefault();
  const context = entryEdit;
  const values = formValues(entryForm, ['kind', 'date', 'note']);
  const success = await mutate(current => {
    editMatches(context, current);
    const job = find(current.jobs, ledgerId);
    if (!job) throw new Error('A munka már nem érhető el.');
    const work = values.kind === 'work';
    values.hours = work ? entryForm.elements.hours.valueAsNumber || 0 : 0;
    values.amount = parseMoney(entryForm.elements.amount, job.currency, !work);
    if (work && !values.hours && !values.amount) throw new Error('Adj meg munkaórát vagy költséget.');
    const target = find(job.entries, context.id);
    if (target) Object.assign(target, values);
    else job.entries.push({id:crypto.randomUUID(), ...values});
  }, 'entry-message', 'Tétel mentve.');
  if (success) {
    entryForm.hidden = true;
    renderLedger();
  }
});

const backupFormat = 'gyuszi-uzleti-seged-1';
function mergeRows(existing, imported, keyOf = item => item.id) {
  const combined = new Map(existing.map(item => [keyOf(item), item]));
  for (const item of imported) if (!combined.has(keyOf(item))) combined.set(keyOf(item), item);
  return [...combined.values()];
}
function downloadBackup() {
  const file = {format:backupFormat, business:readState(), quotes:readList(quoteKey), ideas:readList(ideaKey)};
  const link = node('a');
  link.download = 'uzleti-seged-' + today() + '.json';
  link.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], {type:'application/json'}));
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}
async function readFile(input) {
  const file = input.files?.[0];
  if (!file) return null;
  if (file.size > 12 * 1024 * 1024) throw new Error('A mentés legfeljebb 12 MB lehet.');
  try {
    return JSON.parse(await file.text());
  } catch {
    throw new Error('A fájl JSON-mentésként nem olvasható.');
  }
}
function mergeBackup(file) {
  if (file.format !== backupFormat
      || !uniqueRows(file.quotes, quote => !!txt(quote.title) && Array.isArray(quote.rows)
        && quote.rows.length <= maxRows && quote.rows.every(isObject))
      || !uniqueRows(file.ideas, idea => !!txt(idea.name))) throw new Error('Ez a fájl nem érvényes Üzleti Segéd-mentés.');
  const restored = validateState(file.business);
  return locked(() => {
    const current = readState();
    const sources = new Set(current.jobs.map(job => job.quoteId).filter(Boolean));
    current.customers = mergeRows(current.customers, restored.customers);
    current.jobs = mergeRows(current.jobs, restored.jobs.filter(job => !job.quoteId || !sources.has(job.quoteId)));
    current.desktopQuotes = mergeRows(current.desktopQuotes, restored.desktopQuotes);
    current.revision += 1;
    validateState(current);
    const copies = [
      [quoteKey, mergeRows(readList(quoteKey), file.quotes)],
      [ideaKey, mergeRows(readList(ideaKey), file.ideas)],
      [storageKey, current]
    ];
    if (copies.some(([, value]) => Array.isArray(value) && value.length > maxRows)) throw new Error('A mentés túl sok tételt tartalmaz.');
    const before = new Map(copies.map(([key]) => [key, localStorage.getItem(key)]));
    const written = [];
    try {
      for (const [key, contents] of copies) {
        const encoded = JSON.stringify(contents);
        if (encoded === before.get(key)) continue;
        localStorage.setItem(key, encoded);
        written.push(key);
      }
    } catch (error) {
      for (const key of written.reverse()) {
        const previous = before.get(key);
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      }
      throw error;
    }
    // Offer and idea editors keep working copies. Refresh them after restoring their saved data.
    for (const key of Object.keys(tools)) $(key + '-frame').removeAttribute('src');
    state = current;
  });
}
function desktopQuotes(file) {
  const data = file.data;
  if (file.format !== 'AI_AjanlatMester_offline' || !isObject(data) || !isObject(data.company)
      || !Array.isArray(data.clients) || !Array.isArray(data.quotes) || data.quotes.length > maxRows) {
    throw new Error('Válaszd ki az AjánlatMesterben letöltött JSON-mentést.');
  }
  const currency = txt(data.company.currency) || 'HUF';
  if (!currencies.includes(currency)) throw new Error('HUF vagy EUR pénznemű ajánlatok vehetők át.');
  const clients = new Map(data.clients.filter(isObject).map(client => [Number(client.id), client]));
  const company = normalized(data.company.name).slice(0, 120);
  return data.quotes.map(quote => {
    if (!isObject(quote) || !Number.isSafeInteger(Number(quote.id)) || Number(quote.id) < 1
        || !Array.isArray(quote.lines) || quote.lines.length > maxRows) throw new Error('Az AjánlatMester mentésében hibás ajánlat szerepel.');
    const client = clients.get(Number(quote.clientId));
    const net = quote.lines.reduce((total, line) => total + Number(line?.qty) * Number(line?.price), 0);
    const vat = Number(quote.vat ?? 0);
    const toUnits = amount => Math.round(amount * scale(currency));
    const staged = {'vázlat':'draft', 'tervezet':'draft', 'elküldve':'sent', 'elfogadva':'accepted', 'elutasítva':'declined'};
    return {
      id:'desktop:' + company + ':' + quote.id, title:'AM-' + quote.id + (client?.name ? ' · ' + txt(client.name, 110) : ''),
      customer:txt(client?.name, 140), address:txt(client?.address, 240), due:day(quote.validUntil), note:txt(quote.notes),
      stage:Object.hasOwn(staged, quote.status) ? staged[quote.status] : 'draft', currency,
      net:toUnits(net), gross:toUnits(net * (1 + vat / 100)), source:'AjánlatMester'
    };
  });
}
$('export').addEventListener('click', () => {
  try {
    downloadBackup();
    notice('backup-message', 'A mentés letöltése elindult.');
  } catch (error) { notice('backup-message', error.message, true); }
});
for (const inputId of ['import', 'desktop-import']) $(inputId).addEventListener('change', async event => {
  const input = event.currentTarget;
  try {
    const file = await readFile(input);
    if (!isObject(file)) throw new Error('A fájl nem tartalmaz érvényes mentést.');
    if (inputId === 'import') {
      const editorsOpen = Object.keys(tools).some(key => $(key + '-frame').hasAttribute('src'));
      if (editorsOpen && !confirm('A mentés betöltése újratölti az ajánlatkészítőt és az ötlettárat. Minden módosítást elmentettél?')) return;
      await mergeBackup(file);
      notice('backup-message', 'A mentésből hiányzó adatok hozzáadva.');
    } else {
      const quotes = desktopQuotes(file);
      let added = 0;
      const success = await mutate(current => {
        const previousSize = current.desktopQuotes.length;
        current.desktopQuotes = mergeRows(current.desktopQuotes, quotes);
        added = current.desktopQuotes.length - previousSize;
      }, 'backup-message', 'AjánlatMester-mentés beolvasva.');
      if (success) notice('backup-message', added + ' új AjánlatMester-ajánlat hozzáadva.');
    }
  } catch (error) {
    notice('backup-message', error.name === 'QuotaExceededError' ? 'A mentéshez kevés a szabad böngészőtárhely.' : error.message, true);
  } finally { input.value = ''; }
});

function route() {
  const [name, payload] = location.hash.slice(1).split('?', 2);
  view = Object.keys(views).find(key => views[key] === name) || 'jobs';
  if (view === 'quoteTool' && payload) {
    const frame = $('quoteTool-frame');
    const openQuote = frame.contentWindow?.openCenterQuote;
    if (openQuote) openQuote(payload);
    else frame.src = tools.quoteTool + '#' + payload;
  }
  $('search').value = '';
  $('stage-filter').value = '';
  refresh();
}
function refresh() {
  try {
    state = readState();
  } catch (error) {
    notice('status', error.message, true);
  }
  render();
}
$('add').addEventListener('click', () => view === 'customers' ? openCustomer() : openJob());
$('search').addEventListener('input', render);
$('stage-filter').addEventListener('change', render);
$('finance-month').addEventListener('change', renderMonthly);
window.addEventListener('hashchange', route);
window.addEventListener('storage', event => {
  if (event.key === null || [storageKey, quoteKey, ideaKey].includes(event.key)) refresh();
});

selectOptions($('job-stage'), Object.entries(stages));
selectOptions($('stage-filter'), [['', 'Minden állapot'], ...Object.entries(stages)]);
$('finance-month').value = today().slice(0, 7);
route();

