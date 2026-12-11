(() => {
  'use strict';
  const script = document.currentScript;
  const home = new URL('./', script.src);
  const back = new URL(script.dataset.centerReturn || './', home);
  const app = script.dataset.centerApp;
  const insideFrame = window.top !== window;
  const settings = {
    news:{},
    safety:{forms:['familyplanform'],keys:['gyuszi-family-emergency-plan-v1']},
    business:{forms:['manual'],keys:['gyuszi-uzleti-figyelo-mentett-v1']},
    work:{forms:['job-form','customer-form','entry-form'],keys:['gyuszi-ugyvitel-v1']},
    quote:{forms:['quote-form'],keys:['gyuszi-ajanlat-es-munkalap-v1']},
    ideas:{forms:['edit-form'],keys:['gyuszi-uzleti-otlettar-v1']},
    marketing:{forms:['campaign-form','post-form'],keys:['gyuszi-ugyvitel-marketing-v1']},
    jobs:{},
    reminders:{forms:['edit-form','snooze-form','payday-form'],keys:['gyuszi-app-center.emlekezteto.v1']},
    documents:{forms:['edit-form','person-form']},
    austria:{forms:['case-form','contact-form']},
    car:{forms:['editor-form'],keys:['gyuszi-app-center.autom.v1']},
    contacts:{forms:['contact-form'],keys:['gyuszi-app-center.telefonkozpont.v1']},
    family:{forms:['editform','albumForm','portraitForm','storyForm','eventForm','relationNoteForm','memoryForm'],flush:'saveFamily',feedback:'saveState'},
    budget:{forms:['settings-form','expense-form','goal-form','move-form'],keys:['gyuszi-app-center.kassza.v1']},
    album:{forms:['album-form','photo-form']},
    medicine:{forms:['medicine-form','record-form'],keys:['gyuszi-app-center.gyogyszer.v1']},
    fitness:{forms:['plan-form','log-form'],keys:['gyuszi-app-center.edzesterv.v1']},
    aid:{},
    kit:{forms:['family-form'],keys:['gyuszi-veszkeszlet-csaladi-terv-v1']},
    info:{}
  }[app];
  if (!settings || window.gyusziCenterActions) return;

  const viewKey = 'gyuszi-center-open-view-' + app;
  const dirty = new Set();
  const saving = new WeakMap();
  const byId = id => document.getElementById(id);
  const roots = () => [...document.querySelectorAll('iframe')].flatMap(frame => {
    try {
      const actions = frame.contentWindow?.gyusziCenterActions;
      return actions ? [{frame, actions}] : [];
    }
    catch { return []; }
  });
  let navigationAllowed = false;
  let targetURL;

  function visible(element) {
    return Boolean(element?.getClientRects().length && !element.closest('[hidden]'));
  }
  function localSnapshot() {
    return (settings.keys || []).map(key => localStorage.getItem(key));
  }
  function waitFor(check, milliseconds = 5500) {
    return new Promise(resolve => {
      const end = Date.now() + milliseconds;
      const timer = setInterval(() => {
        let success;
        try { success = check(); }
        catch { clearInterval(timer); resolve(false); return; }
        if (success || Date.now() >= end) {
          clearInterval(timer);
          resolve(success);
        }
      }, 65);
    });
  }
  const successful = /elmentve|mentve|mentés sikerült|mentés kész|hozzáadva|rögzítve|frissítve/i;
  const unsuccessful = /nem sikerült|nem menthető|mentési hiba|nem menthető|sikertelen|megtelt/i;
  function trackSubmit(form) {
    if (!dirty.has(form) || saving.has(form)) return;
    const snapshot = localSnapshot();
    const activeDialog = form.closest('dialog[open]');
    const statuses = [...document.querySelectorAll('[role=status], .status, .result')];
    const originalStatuses = new Map(statuses.map(node => [node,node.textContent]));
    const commit = waitFor(() => {
      if (!form.isConnected || (activeDialog && !activeDialog.open)) return true;
      if (snapshot.some((value,i) => localStorage.getItem(settings.keys[i]) !== value)) return true;
      const changed = statuses.filter(node => originalStatuses.get(node) !== node.textContent).map(node => node.textContent);
      if (changed.some(text => successful.test(text) && !unsuccessful.test(text))) return true;
      return false;
    }).then(ok => {
      if (ok) dirty.delete(form);
      saving.delete(form);
      return ok;
    });
    saving.set(form, commit);
  }
  function watched(form) {
    return form instanceof HTMLFormElement && settings.forms?.includes(form.id);
  }
  function markEdited(event) {
    const form = event.target.closest?.('form');
    if (watched(form)) dirty.add(form);
  }
  document.addEventListener('input', markEdited, true);
  document.addEventListener('change', markEdited, true);
  document.addEventListener('submit', event => {
    if (!watched(event.target)) return;
    try { trackSubmit(event.target); } catch {}
  }, true);
  document.addEventListener('close', event => {
    if (!(event.target instanceof HTMLDialogElement)) return;
    for (const form of event.target.querySelectorAll('form')) dirty.delete(form);
  }, true);
  function pending() {
    for (const form of dirty) if (!form.isConnected) dirty.delete(form);
    return dirty.size > 0 || roots().some(({actions}) => actions.pending());
  }
  function restoreView() {
    if (insideFrame || location.hash) return;
    try {
      const saved = JSON.parse(localStorage.getItem(viewKey) || 'null');
      if (saved?.page === location.pathname && Number.isFinite(saved.y) && saved.y > 0) {
        window.addEventListener('pageshow', () => {
          if (scrollY === 0 && !location.hash && document.visibilityState !== 'hidden') window.scrollTo(0, saved.y);
        }, {once:true});
      }
    } catch {}
  }
  async function save() {
    for (const {frame,actions} of roots()) {
      if (visible(frame)) await actions.save();
      else if (actions.pending()) throw new Error('Az alkalmazás másik fülén még van szerkesztés. Nyisd meg azt a fület és mentsd el.');
    }
    for (const form of [...dirty]) {
      if (!form.isConnected) { dirty.delete(form); continue; }
      if (!visible(form) || !form.checkValidity()) {
        throw new Error('Van egy félbehagyott űrlap. Nyisd meg, töltsd ki a szükséges mezőket, és mentsd el.');
      }
      if (!saving.has(form)) form.requestSubmit();
      if (!await saving.get(form)) throw new Error('A szerkesztést az alkalmazás nem igazolta vissza. Ellenőrizd az űrlapot a kilépés előtt.');
    }
    if (settings.flush && visible(byId(settings.flush))) {
      const status = byId(settings.feedback);
      byId(settings.flush).click();
      if (!await waitFor(() => successful.test(status.textContent) && !unsuccessful.test(status.textContent))) {
        throw new Error('A családfa mentése nem igazolható. Ellenőrizd a mentési állapotot.');
      }
    }
    localStorage.setItem(viewKey, JSON.stringify({page:location.pathname, y:Math.max(0, Math.floor(scrollY))}));
  }
  window.gyusziCenterActions = {pending,save};
  restoreView();
  if (insideFrame) return;

  function element(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  }
  const css = element('style', [
    '#center-page-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:8px max(12px,env(safe-area-inset-left));background:#263c35;color:#fff;font:600 16px/1.35 system-ui,sans-serif}',
    '#center-page-actions button,#center-exit-dialog button{font:inherit;min-height:44px;padding:7px 12px;border:1px solid #aebdb0;border-radius:8px;background:#fff;color:#203d31;cursor:pointer}',
    '#center-page-actions button:focus-visible,#center-exit-dialog button:focus-visible{outline:3px solid #d79a48;outline-offset:2px}',
    '#center-page-actions .center-status{margin:0;font-size:15px}',
    '#center-exit-dialog{box-sizing:border-box;width:min(94vw,490px);margin:auto;padding:18px;background:#fafff8;color:#203d31;border:1px solid #aebdb0;border-radius:14px;font:16px/1.45 system-ui,sans-serif}',
    '#center-exit-dialog::backdrop{background:#13231dc4}',
    '#center-exit-dialog h2{margin:0 0 8px;color:#203d31;font:700 1.25rem/1.3 system-ui,sans-serif}',
    '#center-exit-dialog p{margin:0 0 10px;color:#203d31}',
    '#center-exit-dialog .center-buttons{display:flex;flex-wrap:wrap;gap:8px}',
    '#center-exit-dialog .center-primary{color:white;background:#285140}',
    '@media print{#center-page-actions,#center-exit-dialog{display:none!important}}'
  ].join('\n'));
  document.head.append(css);
  const bar = element('div', '', {id:'center-page-actions',role:'navigation','aria-label':'Visszalépés és mentés'});
  const leave = element('button', '← Vissza', {type:'button'});
  const saveButton = element('button', 'Mentés', {type:'button'});
  const barStatus = element('p', '', {class:'center-status',role:'status'});
  bar.append(leave, saveButton, barStatus);
  document.body.prepend(bar);
  const dialog = element('dialog','',{id:'center-exit-dialog','aria-labelledby':'center-exit-title'});
  const title = element('h2','Kilépés az alkalmazásból',{id:'center-exit-title'});
  const prompt = element('p','Mented a módosításokat kilépés előtt?');
  const guardStatus = element('p','',{role:'status'});
  const buttons = element('div','',{class:'center-buttons'});
  const saveAndLeave = element('button','Mentés és kilépés',{type:'button',class:'center-primary'});
  const leaveWithout = element('button','Kilépés mentés nélkül',{type:'button'});
  const cancel = element('button','Mégse',{type:'button'});
  buttons.append(saveAndLeave,leaveWithout,cancel);
  dialog.append(title,prompt,guardStatus,buttons);
  document.body.append(dialog);

  function ask(url) {
    targetURL = url;
    guardStatus.textContent = '';
    if (!dialog.open) dialog.showModal();
    cancel.focus();
  }
  function navigate() {
    navigationAllowed = true;
    location.assign(targetURL.href);
  }
  async function runSave(exit) {
    if (exit) dialog.close();
    saveButton.disabled = true;
    leave.disabled = true;
    barStatus.textContent = 'Mentés folyamatban…';
    try {
      await save();
      barStatus.textContent = 'Mentve ebben a böngészőben.';
      if (exit) navigate();
    } catch (error) {
      const message = error.name === 'QuotaExceededError' ? 'Megtelt a böngésző tárhelye.' : error.message;
      barStatus.textContent = message;
      if (exit) { ask(targetURL); guardStatus.textContent = message; }
    } finally {
      saveButton.disabled = false;
      leave.disabled = false;
    }
  }
  leave.addEventListener('click', () => ask(back));
  saveButton.addEventListener('click', () => runSave(false));
  saveAndLeave.addEventListener('click', () => runSave(true));
  leaveWithout.addEventListener('click', navigate);
  cancel.addEventListener('click', () => dialog.close());
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest?.('a[href]');
    if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    const url = new URL(anchor.href);
    const label = anchor.textContent.trim();
    if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname) || url.pathname === location.pathname) return;
    if (url.pathname !== home.pathname && !/^(?:←\s*)?(?:Vissza|Üzleti Segéd|Magán és család)/i.test(label)) return;
    event.preventDefault();
    ask(url);
  });
  window.addEventListener('beforeunload', event => {
    if (navigationAllowed || !pending()) return;
    event.preventDefault();
    event.returnValue = '';
  });
})();
