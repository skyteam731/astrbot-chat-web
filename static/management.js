import { mountPublicTemplates } from './admin-templates.js?v=manage1';

const management = document.querySelector('[data-management-window]');
const dialog = document.querySelector('#managementDialog');
const navigation = management.querySelector('.management-tabs');
const tabs = Array.from(navigation.querySelectorAll('[data-management-tab]'));
const content = management.querySelector('[data-management-content]');
const feedback = management.querySelector('[data-management-feedback]');
const scroll = management.querySelector('.management-scroll');
const defaultTab = management.dataset.managementInitial;
const mountedTemplates = new WeakSet();
let selected = defaultTab;
let opener;
let pendingLoad;
let saving = false;

function showFeedback(message, state = '') {
  feedback.hidden = !message;
  feedback.textContent = message;
  feedback.dataset.state = state;
  feedback.setAttribute('role', state === 'error' ? 'alert' : 'status');
}

function selectTab(name) {
  selected = name;
  for (const tab of tabs) {
    const active = tab.dataset.managementTab === name;
    tab.setAttribute('aria-selected', String(active));
    tab.removeAttribute('aria-current');
    tab.tabIndex = active ? 0 : -1;
  }
  for (const panel of content.querySelectorAll('[data-management-panel]')) {
    const active = panel.dataset.managementPanel === name;
    panel.hidden = !active;
    if (active && name === 'models') loadDefaults(panel);
    if (active && name === 'changes') loadChanges(panel);
    if (active && name === 'templates' && !mountedTemplates.has(panel)) {
      mountedTemplates.add(panel);
      mountPublicTemplates(panel);
    }
  }
  scroll.scrollTop = 0;
}

function prepareTabs() {
  navigation.setAttribute('role', 'tablist');
  for (const tab of tabs) {
    tab.id = 'management-tab-' + tab.dataset.managementTab;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'management-' + tab.dataset.managementTab);
  }
}

function preparePanels() {
  for (const panel of content.querySelectorAll('[data-management-panel]')) {
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'management-tab-' + panel.dataset.managementPanel);
    panel.tabIndex = 0;
  }
}

function updateFilter(input) {
  const panel = input.closest('[data-management-panel]');
  const query = input.value.trim().toLocaleLowerCase();
  let visible = 0;
  for (const member of panel.querySelectorAll('[data-member-record]')) {
    member.hidden = !member.querySelector('.management-identity').textContent.toLocaleLowerCase().includes(query);
    if (!member.hidden) visible++;
  }
  panel.querySelector('[data-member-empty]').hidden = visible > 0;
}

async function fetchManagement(url, options) {
  const response = await fetch(url, { cache: 'no-store', ...options });
  const path = new URL(response.url).pathname;
  const fromLogin = path === '/login';
  if (fromLogin) {
    location.assign(response.url);
    return null;
  }
  if (response.redirected && path === '/' && options?.method === 'POST') {
    location.assign(response.url);
    return null;
  }
  if (response.status === 403) throw new Error('当前账号已无管理权限。');
  if (!response.ok && response.status !== 400) throw new Error('操作失败，请稍后重试。');
  const page = new DOMParser().parseFromString(await response.text(), 'text/html');
  const incoming = page.querySelector('[data-management-content]');
  if (!incoming) throw new Error('操作失败，请刷新页面后重试。');
  return incoming;
}

function renderContent(incoming) {
  const filters = new Map(
    Array.from(content.querySelectorAll('[data-member-search]'),
      input => [input.closest('[data-management-panel]').dataset.managementPanel, input.value])
  );
  for (const panel of incoming.querySelectorAll('[data-management-panel]')) {
    const name = panel.dataset.managementPanel;
    const previous = content.querySelector('#' + panel.id);
    if (previous && name === 'templates') continue;
    const copy = document.importNode(panel, true);
    if (previous) previous.replaceWith(copy);
    else content.append(copy);
    const input = copy.querySelector('[data-member-search]');
    if (input && filters.has(name)) {
      input.value = filters.get(name);
      updateFilter(input);
    }
  }
  preparePanels();
}

function loadManagement() {
  if (pendingLoad || content.querySelector('#management-' + selected) || !management.dataset.managementUrl) return;
  showFeedback('正在读取管理内容…');
  pendingLoad = (async () => {
    try {
      const incoming = await fetchManagement(management.dataset.managementUrl);
      if (!incoming) return;
      renderContent(incoming);
      selectTab(selected);
      showFeedback('');
    } catch (error) {
      showFeedback(error.message || '读取失败，请关闭后重试。', 'error');
    } finally {
      pendingLoad = null;
    }
  })();
}

prepareTabs();
preparePanels();
const fragmentTab = location.hash.replace('#management-', '');
const resetFromHash = /^#management-reset-(\d+)$/.exec(location.hash)?.[1];
const initialTab = content.querySelector('#management-' + CSS.escape(fragmentTab)) ? fragmentTab : defaultTab;
selectTab(resetFromHash && content.querySelector('#management-access') ? 'access' : initialTab);
if (!dialog) loadManagement();
const initialReset = resetFromHash && document.getElementById('management-reset-' + resetFromHash);
if (initialReset) initialReset.open = true;

navigation.addEventListener('click', event => {
  const tab = event.target.closest('[data-management-tab]');
  if (!tab || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const name = tab.dataset.managementTab;
  if (!management.dataset.managementUrl && !content.querySelector('#management-' + name)) return;
  event.preventDefault();
  selectTab(name);
  loadManagement();
  if (!dialog) history.replaceState(null, '', '#management-' + name);
});

navigation.addEventListener('keydown', event => {
  if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
  const index = tabs.indexOf(event.target);
  if (index < 0) return;
  event.preventDefault();
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
    (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
  tabs[next].focus();
  tabs[next].click();
});

content.addEventListener('input', event => {
  if (event.target.matches('[data-member-search]')) updateFilter(event.target);
});

content.addEventListener('click', event => {
  const link = event.target.closest('[data-management-reset]');
  if (!link) return;
  const record = content.querySelector('#management-reset-' + link.dataset.managementReset);
  if (!record) return;
  event.preventDefault();
  selectTab('access');
  const filter = record.closest('[data-management-panel]').querySelector('[data-member-search]');
  filter.value = '';
  updateFilter(filter);
  record.open = true;
  record.querySelector('summary').focus();
});

content.addEventListener('submit', async event => {
  const form = event.target.closest('[data-management-form]');
  if (!form) return;
  event.preventDefault();
  if (saving) return;
  const submit = event.submitter || form.querySelector('button[type="submit"]');
  saving = true;
  submit.disabled = true;
  showFeedback('正在保存…');
  scroll.scrollTop = 0;
  try {
    const incoming = await fetchManagement(form.action, { method: 'POST', body: new FormData(form) });
    if (!incoming) return;
    const result = incoming.querySelector('[data-management-result]');
    const state = result?.dataset.managementResult;
    if (state !== 'error') {
      renderContent(incoming);
      selectTab(selected);
      if (!dialog || dialog.open) navigation.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true });
    }
    showFeedback(result?.textContent.trim() || '已保存。', state);
  } catch (error) {
    showFeedback(error.message || '保存失败，请稍后重试。', 'error');
  } finally {
    submit.disabled = false;
    saving = false;
  }
});

if (dialog?.showModal) {
  document.addEventListener('click', event => {
    const trigger = event.target.closest('[data-open-management]');
    if (!trigger || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    opener = trigger;
    selectTab(trigger.dataset.openManagement || defaultTab);
    if (!dialog.open) dialog.showModal();
    management.querySelector('[data-management-close]').focus({ preventScroll: true });
    loadManagement();
  });
  management.querySelector('[data-management-close]').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener('close', () => { opener?.focus({ preventScroll: true }); });
}

async function adminRequest(path, value) {
  const root = document.querySelector('meta[name="chat-root"]').content;
  const response = await fetch(root + '/api/' + path, {cache:'no-store', ...(value ? {
    method:'PUT', body:JSON.stringify(value), headers:{'Content-Type':'application/json',
      'X-CSRF-Token':document.querySelector('meta[name="csrf-token"]').content}
  } : {})});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '操作失败，请刷新后重试。');
  return data;
}

async function loadDefaults(panel) {
  if (panel.dataset.busy) return;
  const select = panel.querySelector('select'), save = panel.querySelector('button');
  const note = panel.querySelector('[role=status]');
  panel.dataset.busy = '1';
  select.disabled = save.disabled = true;
  note.textContent = '正在读取…';
  try {
    const current = await adminRequest('admin/default-model');
    const {models} = await adminRequest('models').catch(() => ({models:[]}));
    const choices = [{provider_id:'',model:'',label:'跟随 AstrBot'}, ...models];
    select.replaceChildren(...choices.map((item,i) => new Option(item.label +
      (choices.some(other => other !== item && other.label === item.label) ? ' · ' + item.provider_id : ''), String(i))));
    let index = choices.findIndex(item => item.provider_id === current.provider_id && item.model === current.model);
    if (index === -1) {
      const unavailable = new Option('不可用 · ' + current.model, '-1');
      unavailable.disabled = true;
      select.append(unavailable);
    }
    select.value = String(index);
    note.textContent = models.length ? '' : '未读取到可用模型，可恢复跟随 AstrBot。';
    select.disabled = false;
    select.onchange = () => { save.disabled = Number(select.value) === index; note.textContent = ''; };
    save.onclick = async () => {
      const {provider_id,model} = choices[select.value];
      panel.dataset.busy = '1';
      select.disabled = save.disabled = true;
      try {
        await adminRequest('admin/default-model', {provider_id,model});
        index = Number(select.value);
        window.dispatchEvent(new CustomEvent('chat-default-changed',{detail:model}));
        note.textContent = '已保存，从下一条消息生效。';
      } catch (error) { note.textContent = error.message; save.disabled = false; }
      finally { select.disabled = false; delete panel.dataset.busy; }
    };
  } catch (error) { note.textContent = error.message; }
  finally { delete panel.dataset.busy; }
}

async function loadChanges(panel, before) {
  if (panel.dataset.busy) return;
  panel.dataset.busy = '1';
  const [refresh, more] = panel.querySelectorAll('button');
  const list = panel.querySelector('ol'), note = panel.querySelector('[role=status]');
  refresh.onclick = () => loadChanges(panel);
  refresh.disabled = more.disabled = true;
  note.textContent = '正在读取…';
  try {
    const {items,next_cursor} = await adminRequest('admin/changes' + (before ? '?before=' + before : ''));
    if (!before) list.replaceChildren();
    for (const item of items) {
      const row = document.createElement('li'), actor = document.createElement('strong');
      const time = document.createElement('time'), detail = document.createElement('div');
      actor.textContent = item.actor + ' · #' + item.actor_id;
      time.textContent = new Date(item.created_at).toLocaleString('zh-CN',{hour12:false});
      detail.textContent = item.content;
      row.append(actor,time,detail);
      list.append(row);
    }
    note.textContent = list.children.length ? '' : '暂无更改记录';
    more.hidden = !next_cursor;
    more.onclick = () => loadChanges(panel,next_cursor);
  } catch (error) { note.textContent = error.message; }
  finally { refresh.disabled = more.disabled = false; delete panel.dataset.busy; }
}
