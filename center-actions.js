(() => {
  'use strict';
  const script = document.currentScript;
  const home = new URL('./', script.src);
  const back = new URL(script.dataset.centerReturn || './', home);
  const app = script.dataset.centerApp;
  const insideFrame = window.top !== window;
  const settings = {
    center:{forms:['calform','taskform'],keys:['gyuszi-center-calendar-v1','gyuszi-center-tasks-v1']},
    news:{},
    safety:{forms:['familyplanform'],keys:['gyuszi-family-emergency-plan-v1']},
    business:{forms:['manual'],keys:['gyuszi-uzleti-figyelo-mentett-v1']},
    work:{forms:['job-form','customer-form','entry-form'],keys:['gyuszi-ugyvitel-v1']},
    quote:{forms:['quote-form'],keys:['gyuszi-ajanlat-es-munkalap-v1']},
    ideas:{forms:['edit-form'],keys:['gyuszi-uzleti-otlettar-v1']},
    marketing:{forms:['campaign-form','post-form','creative-form'],keys:['gyuszi-ugyvitel-marketing-v1']},
    jobs:{},
    reminders:{forms:['edit-form','snooze-form','payday-form'],keys:['gyuszi-app-center.emlekezteto.v1']},
    documents:{forms:['edit-form','person-form']},
    austria:{forms:['case-form','contact-form']},
    car:{forms:['editor-form'],keys:['gyuszi-app-center.autom.v1']},
    contacts:{forms:['contact-form'],keys:['gyuszi-app-center.telefonkozpont.v1']},
    family:{forms:['editform','albumForm','portraitForm','storyForm','eventForm','relationNoteForm','memoryForm'],flush:'saveFamily',feedback:'saveState'},
    budget:{forms:['settings-form','expense-form','goal-form','move-form','loan-form','repayment-form'],keys:['gyuszi-app-center.kassza.v1']},
    album:{forms:['album-form','photo-form']},
    medicine:{forms:['medicine-form','record-form'],keys:['gyuszi-app-center.gyogyszer.v1']},
    fitness:{forms:['plan-form','log-form'],keys:['gyuszi-app-center.edzesterv.v1']},
    aid:{},
    kit:{forms:['family-form'],keys:['gyuszi-veszkeszlet-csaladi-terv-v1']},
    info:{},
    fishing:{forms:['entry-form','gear-form'],keys:['gyuszi-horgasznaplo-v1']},
    garden:{forms:['form'],keys:['gyuszi-app-center.kert.v1']},
    kitchen:{forms:['inventory-form','shared-form','shopping-form','sms-settings-form','meal-form'],keys:['gyuszi-app-center.konyha.v1','gyuszi-app-center.konyha.kozos-lista','gyuszi-app-center.konyha.sms-cimzettek']},
    grandma:{forms:['contact-form','settings-form'],keys:['gyuszi-app-center.nagymama.v1']}
  }[app];
  if (!settings || window.gyusziCenterActions) return;

  const viewKey = 'gyuszi-center-open-view-' + app;
  const dirty = new Map();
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
  const unsuccessful = /nem sikerült|nem menthető|nem engedte|nem igazolható|mentési hiba|sikertelen|megtelt/i;
  function trackSubmit(form) {
    if (!dirty.has(form) || saving.has(form)) return;
    const revision = dirty.get(form);
    const snapshot = localSnapshot();
    const activeDialog = form.closest('dialog[open]');
    const statuses = [...document.querySelectorAll('[role=status], .status, .result')]
      .filter(node => !node.closest('#center-page-actions, #center-exit-dialog'));
    const originalStatuses = new Map(statuses.map(node => [node,node.textContent]));
    const commit = waitFor(() => {
      if (snapshot.some((value,i) => localStorage.getItem(settings.keys[i]) !== value)) return true;
      const changed = statuses.filter(node => originalStatuses.get(node) !== node.textContent).map(node => node.textContent);
      if (changed.some(text => successful.test(text) && !unsuccessful.test(text))) return true;
      return !snapshot.length && Boolean(activeDialog && !activeDialog.open);
    }).then(ok => {
      if (ok && dirty.get(form) === revision) dirty.delete(form);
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
    if (watched(form)) dirty.set(form, Symbol());
  }
  document.addEventListener('input', markEdited, true);
  document.addEventListener('change', markEdited, true);
  document.addEventListener('submit', event => {
    if (!watched(event.target)) return;
    try { trackSubmit(event.target); } catch {}
  }, true);
  document.addEventListener('close', event => {
    if (!(event.target instanceof HTMLDialogElement)) return;
    for (const form of event.target.querySelectorAll('form')) {
      if (!saving.has(form)) dirty.delete(form);
    }
  }, true);
  function canDiscard(dialog) {
    if (!dialog || (app === 'family' && dialog.id === 'editor')) return true;
    const forms = [...dialog.querySelectorAll('form')];
    if (forms.some(form => saving.has(form))) return false;
    return !forms.some(form => dirty.has(form)) || confirm('Eldobod az űrlap még nem mentett módosításait?');
  }
  document.addEventListener('cancel', event => {
    if (!canDiscard(event.target)) event.preventDefault();
  }, true);
  document.addEventListener('click', event => {
    const button = event.target.closest?.('button');
    const dialog = button?.closest('dialog[open]');
    if (!dialog) return;
    const closes = button.matches('[data-close], [id$="-cancel"], [id^="cancel-"], #cancel') ||
      (button.type === 'submit' && (button.getAttribute('formmethod') || button.form?.method) === 'dialog');
    if (closes && !canDiscard(dialog)) {
      event.preventDefault();
      event.stopImmediatePropagation();
    }
  }, true);
  function pending() {
    for (const form of dirty.keys()) if (!form.isConnected) dirty.delete(form);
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
    let updated = false;
    for (const {frame,actions} of roots()) {
      if (visible(frame)) updated = await actions.save() || updated;
      else if (actions.pending()) throw new Error('Az alkalmazás másik fülén még van szerkesztés. Nyisd meg azt a fület és mentsd el.');
    }
    for (const form of [...dirty.keys()]) {
      if (!form.isConnected) { dirty.delete(form); continue; }
      if (saving.has(form)) {
        if (await saving.get(form) && !dirty.has(form)) { updated = true; continue; }
        throw new Error('Ellenőrizd az űrlap módosításait, majd mentsd el újra.');
      }
      if (!visible(form) || !form.checkValidity()) {
        throw new Error('Van egy félbehagyott űrlap. Nyisd meg, töltsd ki a szükséges mezőket, és mentsd el.');
      }
      form.requestSubmit();
      if (!await saving.get(form) || dirty.has(form)) throw new Error('A szerkesztést az alkalmazás nem igazolta vissza. Ellenőrizd az űrlapot a kilépés előtt.');
      updated = true;
    }
    if (settings.flush && visible(byId(settings.flush))) {
      const status = byId(settings.feedback);
      byId(settings.flush).click();
      if (!await waitFor(() => successful.test(status.textContent) && !unsuccessful.test(status.textContent))) {
        throw new Error('A családfa mentése nem igazolható. Ellenőrizd a mentési állapotot.');
      }
      updated = true;
    }
    try { localStorage.setItem(viewKey, JSON.stringify({page:location.pathname, y:Math.max(0, Math.floor(scrollY))})); } catch {}
    return updated;
  }
  function clearDraft(form) {
    if (watched(form) && !saving.has(form)) dirty.delete(form);
  }
  window.gyusziCenterActions = {pending,save,clearDraft};
  if (!insideFrame) {
    window.addEventListener('pageshow', () => { navigationAllowed = false; });
    window.addEventListener('beforeunload', event => {
      if (navigationAllowed || !pending()) return;
      event.preventDefault();
      event.returnValue = '';
    });
  }
  if (app === 'center') {
    const button = byId('action-save');
    button.addEventListener('click', async event => {
      if (!pending()) return;
      event.stopImmediatePropagation();
      button.disabled = true;
      const status = byId('status');
      try {
        await save();
        status.textContent = 'Mentve ebben a böngészőben.';
      } catch (error) {
        status.textContent = error.message;
      } finally {
        button.disabled = false;
      }
    }, true);
    return;
  }
  restoreView();
  if (insideFrame) return;

  function element(tag, text, attrs = {}) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    for (const [name,value] of Object.entries(attrs)) node.setAttribute(name,value);
    return node;
  }
  const css = element('style', [
    '#center-page-actions{box-sizing:border-box;position:sticky;bottom:0;z-index:10;display:flex;flex-wrap:wrap;justify-content:center;gap:8px;margin:0;padding:8px max(8px,env(safe-area-inset-right)) max(8px,env(safe-area-inset-bottom)) max(8px,env(safe-area-inset-left));background:#17140f;color:#f5d58b;border-top:1px solid #b38b40;font:700 16px/1.35 system-ui,sans-serif}',
    '#center-page-actions button,#center-exit-dialog button{font:inherit;min-height:44px;padding:7px 12px;border:1px solid #aebdb0;border-radius:8px;background:#fff;color:#203d31;cursor:pointer}',
    '#center-page-actions button{flex:1;min-width:0;max-width:180px;min-height:48px;margin:0;padding:6px 4px;background:#282116;color:#f5d58b;border-color:#b38b40;font-size:clamp(14px,4vw,18px)}',
    '#center-page-actions button:focus-visible,#center-exit-dialog button:focus-visible{outline:3px solid #d79a48;outline-offset:2px}',
    '#center-page-actions .center-status{flex-basis:100%;margin:0;text-align:center;font-size:15px;color:inherit}',
    '#center-page-actions .center-status:empty{position:absolute;width:1px;height:1px;overflow:hidden}',
    '#center-exit-dialog{box-sizing:border-box;width:min(94vw,490px);margin:auto;padding:18px;background:#fafff8;color:#203d31;border:1px solid #aebdb0;border-radius:14px;font:16px/1.45 system-ui,sans-serif}',
    '#center-exit-dialog::backdrop{background:#13231dc4}',
    '#center-exit-dialog h2{margin:0 0 8px;color:#203d31;font:700 1.25rem/1.3 system-ui,sans-serif}',
    '#center-exit-dialog p{margin:0 0 10px;color:#203d31}',
    '#center-exit-dialog .center-buttons{display:flex;flex-wrap:wrap;gap:8px}',
    '#center-exit-dialog .center-primary{color:white;background:#285140}',
    '@media print{#center-page-actions,#center-exit-dialog{display:none!important}}'
  ].join('\n'));
  document.head.append(css);
  const bar = element('div', '', {id:'center-page-actions',role:'navigation','aria-label':'Navigáció és mentés'});
  const leave = element('button', 'Vissza', {type:'button'});
  const saveButton = element('button', 'Mentés', {type:'button'});
  const homeButton = element('button', 'Főoldal', {type:'button'});
  const barStatus = element('p', '', {class:'center-status',role:'status'});
  bar.append(leave, saveButton, homeButton, barStatus);
  document.body.append(bar);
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
  function requestNavigation(url) {
    targetURL = url;
    if (pending()) ask(url);
    else navigate();
  }
  async function runSave(exit) {
    if (exit) dialog.close();
    saveButton.disabled = true;
    leave.disabled = true;
    homeButton.disabled = true;
    barStatus.textContent = 'Mentés folyamatban…';
    try {
      const updated = await save();
      if (pending()) throw new Error('Van még mentésre váró módosítás.');
      barStatus.textContent = updated ? 'Mentve ebben a böngészőben.' : 'Nincs mentésre váró módosítás.';
      if (exit) navigate();
    } catch (error) {
      const message = error.name === 'QuotaExceededError' ? 'Megtelt a böngésző tárhelye.' : error.message;
      barStatus.textContent = message;
      if (exit) { ask(targetURL); guardStatus.textContent = message; }
    } finally {
      saveButton.disabled = false;
      leave.disabled = false;
      homeButton.disabled = false;
    }
  }
  leave.addEventListener('click', () => requestNavigation(back));
  homeButton.addEventListener('click', () => requestNavigation(home));
  saveButton.addEventListener('click', () => runSave(false));
  saveAndLeave.addEventListener('click', () => runSave(true));
  leaveWithout.addEventListener('click', navigate);
  cancel.addEventListener('click', () => dialog.close());
  document.addEventListener('click', event => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    const anchor = event.target.closest?.('a[href]');
    if (!anchor || anchor.hasAttribute('download') || (anchor.target && anchor.target !== '_self')) return;
    const url = new URL(anchor.href);
    if (url.origin !== home.origin || !url.pathname.startsWith(home.pathname) || url.pathname === location.pathname || !pending()) return;
    event.preventDefault();
    ask(url);
  });
})();
