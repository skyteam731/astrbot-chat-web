const listEl = document.querySelector('#chatList');
const messagesEl = document.querySelector('#messages');
const welcomeEl = document.querySelector('#welcome');
const inputEl = document.querySelector('#messageInput');
const deleteButton = document.querySelector('#deleteChat');
const modelSelect = document.querySelector('#modelSelect');
const pendingEl = document.querySelector('#pendingFiles');
const fileInput = document.querySelector('#fileInput');
let activeChat = null;
let busy = false;
let modelOptions = [];
let selectedModel = { provider_id: '', model: '' };
let pendingFiles = [];
const chatRoot = document.querySelector('meta[name="chat-root"]')?.content || '';
const chatPath = path => chatRoot + path;
const csrfToken = document.querySelector('meta[name="csrf-token"]')?.content || '';
const markdown = window.markdownit({ html: false, linkify: true, breaks: true, typographer: false });

markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  tokens[index].attrSet('target', '_blank');
  tokens[index].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, index, options);
};

function esc(value) {
  return String(value).replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  })[character]);
}

async function api(path, options = {}) {
  const response = await fetch(chatPath(path), {
    ...options,
    headers: {
      'X-CSRF-Token': csrfToken,
      ...(options.body && !(options.body instanceof FormData) ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {})
    }
  });
  if (response.status === 401) {
    location.href = chatPath('/login');
    throw new Error('登录已过期');
  }
  if (!response.ok) {
    let payload = {};
    try { payload = await response.json(); } catch {}
    throw new Error(payload.error || `请求失败 (${response.status})`);
  }
  return response.status === 204 ? null : response.json();
}

function protectMath(source) {
  const formulas = [];
  function preserve(value, raw, display = false) {
    const token = 'ASTROMATHTOKEN' + formulas.length + 'END';
    formulas.push({ token, value, source: raw, display });
    return token;
  }

  const delimited = /\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$[^$\n]+?\$/g;
  let protectedSource = String(source || '').replace(delimited, (raw, offset, full) => {
    if (full[offset - 1] === '\\') return raw;
    const display = raw.startsWith('$$') || raw.startsWith('\\[');
    const width = raw.startsWith('$') && !display ? 1 : 2;
    return preserve(raw.slice(width, -width), raw, display);
  });

  // Recover a broken parenthesized formula inside bold text without changing ordinary parentheses.
  const brokenBoldMath = /\*\*(\( *(\\(?:mathbf|mathrm|mathit|frac|sqrt|boxed)\b[^\n*]*?)\\{1,2}\)?)(?=\*\*)/g;
  protectedSource = protectedSource.replace(brokenBoldMath, (_, raw, value) => '**' + preserve(value, raw));

  const bareLatex = /\\(?:boxed|frac|sqrt|text|mathrm|mathbf|operatorname)\{(?:[^{}]|\{[^{}]*\})*\}(?:\{(?:[^{}]|\{[^{}]*\})*\})?/g;
  protectedSource = protectedSource.replace(bareLatex, (raw, offset, full) =>
    full[offset - 1] === '\\' ? raw : preserve(raw, raw));
  return { protectedSource, formulas };
}

function replaceMathTokens(target, formulas) {
  if (!formulas.length) return;
  const formulaByToken = new Map(formulas.map(formula => [formula.token, formula]));
  const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const tokenPattern = /ASTROMATHTOKEN\d+END/g;
  for (const node of nodes) {
    tokenPattern.lastIndex = 0;
    if (!tokenPattern.test(node.nodeValue)) continue;
    tokenPattern.lastIndex = 0;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const match of node.nodeValue.matchAll(tokenPattern)) {
      fragment.append(document.createTextNode(node.nodeValue.slice(cursor, match.index)));
      const formula = formulaByToken.get(match[0]);
      const insideCode = node.parentElement?.closest('code, pre');
      if (!formula || insideCode) {
        fragment.append(document.createTextNode(formula?.source || match[0]));
      } else {
        const element = document.createElement(formula.display ? 'div' : 'span');
        element.className = formula.display ? 'math-block' : 'math-inline';
        try {
          window.katex.render(formula.value, element, {
            displayMode: formula.display,
            throwOnError: false,
            strict: 'ignore',
            trust: false
          });
        } catch {
          element.textContent = formula.source;
        }
        fragment.append(element);
      }
      cursor = match.index + match[0].length;
    }
    fragment.append(document.createTextNode(node.nodeValue.slice(cursor)));
    node.replaceWith(fragment);
  }
}

function renderMarkdown(target, source) {
  const { protectedSource, formulas } = protectMath(source);
  target.innerHTML = window.DOMPurify.sanitize(markdown.render(protectedSource));
  replaceMathTokens(target, formulas);
}

function modelKey(item) {
  return encodeURIComponent(JSON.stringify([item.provider_id, item.model]));
}

function selectModelValue(value) {
  if (!value) return { provider_id: '', model: '' };
  const [provider_id, model] = JSON.parse(decodeURIComponent(value));
  return { provider_id, model };
}

// API gateways can carry several model families. Keep their exact keys for routing.
const modelFamilies = [
  ['OpenAI', /^(?:gpt|chatgpt|o[1-9](?:[-.]|$)|codex)/],
  ['Anthropic', /^claude/],
  ['Google', /^(gemini|gemma)/],
  ['阿里通义', /^(qwen|qwq|qvq)/],
  ['DeepSeek', /^deepseek/],
  ['Meta', /^(?:meta-)?llama/],
  ['xAI', /^grok/],
  ['月之暗面', /^(kimi|moonshot)/],
  ['智谱', /^(glm|chatglm)/],
  ['MiniMax', /^(minimax|abab)/],
  ['Mistral AI', /^(mistral|mixtral|codestral|magistral|ministral|devstral)/],
  ['字节跳动', /^(doubao|seed-|豆包)/],
  ['百度', /^(ernie|文心)/],
  ['腾讯', /^hunyuan/],
  ['其他', /.*/]
];

let siteDefault = '';
function renderModelOptions() {
  const current = selectedModel.provider_id ? modelKey(selectedModel) : '';
  const groups = new Map();
  const defaults = new Option(siteDefault ? '默认 · ' + siteDefault : 'AstrBot 默认', '');
  for (const item of modelOptions) {
    const name = item.model.split('/').pop().trim() || item.model;
    const [maker] = modelFamilies.find(([, pattern]) => pattern.test(name.toLowerCase()));
    if (!groups.has(maker)) groups.set(maker, []);
    groups.get(maker).push({item, name});
  }
  const options = [defaults];
  for (const [maker] of modelFamilies) {
    const entries = groups.get(maker);
    if (!entries) continue;
    const group = document.createElement('optgroup');
    group.label = maker;
    const counts = new Map();
    for (const {name} of entries) counts.set(name, (counts.get(name) || 0) + 1);
    for (const {item, name} of entries) {
      const duplicate = counts.get(name) > 1;
      const label = duplicate ? item.label : name;
      const sameLabel = duplicate && entries.filter(e => e.item.label === label).length > 1;
      const title = sameLabel ? label + ' · ' + item.provider_id : label;
      const option = new Option(title, modelKey(item));
      option.dataset.name = name;
      option.title = item.label;
      group.append(option);
    }
    options.push(group);
  }
  modelSelect.replaceChildren(...options);
  modelSelect.value = current;
}

window.addEventListener('chat-default-changed', event => {
  siteDefault = event.detail;
  renderModelOptions();
});
async function loadModels() {
  try {
    const data = await api('/api/models');
    modelOptions = data.models || [];
    siteDefault = data.default_model || "";
    renderModelOptions();
  } catch {
    renderModelOptions();
    notify('模型列表暂不可用，可使用 AstrBot 默认模型。');
  }
}


const $ = selector => document.querySelector(selector);
const viewport = $('#conversation');
let currentChat = null, followLatest = true, loading = false, listRevision = 0;
let uploading = 0, draftTimer, draftChain = Promise.resolve();
const draftKey = () => `studio-draft:${$('.shell').dataset.userId}:${activeChat || 'new'}`;
let noticeTimer;
function notify(message) {
  clearTimeout(noticeTimer);
  for (const notice of [$('#notice'), $('#dialogNotice')]) notice.hidden = true;
  const notice = $('#workspaceDialog').open ? $('#dialogNotice') : $('#notice');
  notice.textContent = message;
  notice.hidden = !message;
  if (message) noticeTimer = setTimeout(() => { notice.hidden = true; }, 6000);
}
function setWelcome(visible) {
  welcomeEl.hidden = !visible;
  $('#chatSurface').classList.toggle('is-empty', visible);
  if (visible) {
    const today = new Date();
    $('#welcomeDate').dateTime = [today.getFullYear(), String(today.getMonth() + 1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-');
    const date = today.toLocaleDateString('zh-CN', {month:'long',day:'numeric'});
    const weekday = today.toLocaleDateString('zh-CN', {weekday:'long'});
    $('#welcomeDate').textContent = `${date} · ${weekday}`;
    $('#jumpLatest').hidden = true;
  }
}
setWelcome(true);
function action(label, callback) {
  const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
  button.onclick = () => Promise.resolve().then(callback).catch(error => notify(error.message)); return button;
}
function resizeInput() { inputEl.style.height = 'auto'; inputEl.style.height = `${Math.min(inputEl.scrollHeight, 160)}px`; }
// All programmatic inserts use the same length guard and autosave event as typing.
function fillDraft(next) {
  if (loading || busy || uploading) {
    notify('请等待当前操作完成。');
    return false;
  }
  if (next.length > inputEl.maxLength) {
    notify('插入后超过 20,000 字，请先精简草稿或选取较短的内容。');
    return false;
  }
  inputEl.value = next;
  inputEl.dispatchEvent(new Event('input', {bubbles:true}));
  inputEl.focus();
  inputEl.setSelectionRange(next.length, next.length);
  return true;
}
function appendDraft(text) {
  return fillDraft(inputEl.value ? inputEl.value + '\n\n' + text : text);
}
function saveDraft() {
  clearTimeout(draftTimer);
  try { sessionStorage.setItem(draftKey(), inputEl.value); } catch {}
  if (!activeChat) return Promise.resolve();
  const id = activeChat, draft = inputEl.value;
  draftChain = draftChain.catch(() => {}).then(() => api(`/api/chats/${id}`, {method:'PATCH',body:JSON.stringify({draft})}));
  return draftChain;
}
function restoreDraft(saved = '') {
  let local = null; try { local = sessionStorage.getItem(draftKey()); } catch {}
  inputEl.value = local ?? saved;
  resizeInput();
}
function scrollReply() {
  if (followLatest) viewport.scrollTop = viewport.scrollHeight;
  $('#jumpLatest').hidden = followLatest;
}
viewport.addEventListener('scroll', () => {
  followLatest = viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 90;
  $('#jumpLatest').hidden = followLatest;
});
$('#jumpLatest').onclick = () => { followLatest = true; scrollReply(); };
async function copyText(text, button) {
  try { await navigator.clipboard.writeText(text); button.textContent = '已复制'; setTimeout(() => button.textContent = '复制', 1500); }
  catch { notify('复制失败，请选择文本后复制。'); }
}
function renderAttachments(container, attachments = []) {
  const box = document.createElement('div'); box.className = 'message-files';
  for (const attachment of attachments) {
    const link = document.createElement('a'); link.target = '_blank'; link.rel = 'noopener';
    link.href = chatPath(`/api/attachments/${encodeURIComponent(attachment.id)}`);
    if (attachment.kind === 'image' || (attachment.mimetype || '').startsWith('image/')) {
      const image = document.createElement('img'); image.className = 'message-image'; image.src = link.href;
      image.alt = attachment.filename || '图片'; image.loading = 'lazy'; link.append(image);
    } else {
      link.className = 'file-card';
      link.textContent = (attachment.filename || '附件') + ' · 下载';
      if (attachment.read) {
        const status = document.createElement('small');
        status.className = 'read-receipt';
        status.textContent = (attachment.confirmed ? ' · 已附' : ' · ') + attachmentReader.rangeLabel(attachment.read);
        link.append(status);
      }
      link.href += '?download=1';
    }
    box.append(link);
    if (attachmentReader.canScan(attachment)) box.append(attachmentReader.scanButton(attachment));
    if (attachmentReader.supported(attachment)) {
      const reuse = action('重新附加', () => {
        if (busy || uploading || loading) return notify('请等待当前操作完成。');
        if (pendingFiles.some(file => file.id === attachment.id)) return notify('该文件已在输入框中。');
        if (pendingFiles.length >= 8) return notify('一次最多添加 8 个附件。');
        const {id, filename, kind, mimetype, read} = attachment;
        const file = {id, filename, kind, mimetype, read};
        pendingFiles.push(file);
        attachmentReader.prepare(file);
        renderPendingFiles();
        inputEl.focus();
      });
      reuse.className = 'read-again';
      box.append(reuse);
    }
  }
  if (attachments.length) container.append(box);
}
function renderMessage(role, content, attachments = [], messageId = null, bookmarkId = null, details = {}, parent = messagesEl) {
  const article = document.createElement('article'); article.className = `message ${role}`;
  if (messageId) article.dataset.messageId = messageId;
  const box = document.createElement('div'); box.className = 'message-content';
  const text = document.createElement('div'); text.className = 'message-text'; text.dataset.source = content || '';
  if (role === 'assistant' && content) renderMarkdown(text, content); else text.textContent = content || '';
  const actions = document.createElement('div'); actions.className = 'message-actions';
  const copy = action('复制', () => copyText(text.dataset.source, copy)); actions.append(copy);
  if (role === 'user' && content?.trim()) {
    const reuse = action('再次编辑', () => {
      if (appendDraft(content)) notify('已将文字追加到草稿，原消息保持不变。');
    });
    reuse.title = '仅将文字放入输入框，不重新附加文件';
    actions.append(reuse);
  }
  box.append(text);
  renderAttachments(box, attachments);
  if (details.requested_model) {
    const model = document.createElement('small');
    model.className = 'message-model';
    model.textContent = '请求模型：' + details.requested_model;
    box.append(model);
  }
  box.append(actions); article.append(box); parent.append(article);
  if (role === 'assistant') {
    article.dataset.bookmarkId = bookmarkId || '';
    window.addBookmarkAction?.(article, bookmarkId);
    window.workspaceFiles?.addExport(article);
    window.addQuoteActions?.(article);
  }
  return text;
}
function codeButtons(target) {
  for (const pre of target.querySelectorAll('pre')) {
    const code = pre.querySelector('code'); const button = action('复制', () => copyText(code?.textContent || '', button));
    button.className = 'code-copy'; pre.append(button);
  }
}
function setChatControls() {
  if ($('#chatSurface').hidden) return;
  $('.page-title').textContent = currentChat?.title || '新对话';
  $('#chatMenu').hidden = !activeChat;
  for (const id of ['deleteChat','renameChat','pinChat','archiveChat']) $('#'+id).hidden = !activeChat;
  $('#pinChat').textContent = currentChat?.pinned ? '取消置顶' : '置顶对话';
  $('#archiveChat').textContent = currentChat?.archived ? '移出归档' : '归档对话';
}
let chatCursor = null;
let lastHistoryGroup = '';
async function refreshChats(append = false) {
  const revision = ++listRevision;
  const archived = $('#showArchived').checked ? 1 : 0;
  const params = new URLSearchParams({q: $('#chatSearch').value, archived, limit: '50'});
  if (append && chatCursor) params.set('after', chatCursor);
  const page = await api('/api/chats?' + params);
  const {chats} = page;
  if (revision !== listRevision) return;
  chatCursor = page.next_cursor;
  listEl.querySelector('[data-more-chats]')?.remove();
  const updated=chats.find(c=>c.id===activeChat); if(updated){currentChat=updated;setChatControls();}
  if (!append) {
    listEl.replaceChildren();
    lastHistoryGroup = '';
  }
  if (!chats.length && !append) { const empty = document.createElement('p'); empty.className='empty-history'; empty.textContent=$('#chatSearch').value.trim()?'没有匹配的对话':archived?'暂无归档':'暂无对话'; listEl.append(empty); }
  for (const chat of chats) {
    const date = new Date(chat.updated_at), today = new Date();
    const group = chat.pinned ? '置顶' : date.toDateString() === today.toDateString() ? '今天' : '更早';
    if(group !== lastHistoryGroup) { const label=document.createElement('div'); label.className='side-label'; label.textContent=group; listEl.append(label); lastHistoryGroup=group; }
    const button = action('', () => openChat(chat)); button.className=`chat-item chat-row${activeChat===chat.id?' active':''}`;
    const title = document.createElement('span'); title.className='chat-title'; title.textContent=chat.title;
    button.append(title);
    if (Number.isFinite(date.getTime())) {
      const time = document.createElement('time');
      time.dateTime = chat.updated_at;
      time.textContent = date.toDateString() === today.toDateString()
        ? date.toLocaleTimeString('zh-CN', {hour:'2-digit', minute:'2-digit'})
        : date.toLocaleDateString('zh-CN', {month:'numeric', day:'numeric'});
      button.append(time);
    }
    if (activeChat === chat.id) button.setAttribute('aria-current', 'true');
    button.title=chat.title; listEl.append(button);
  }
  if (chatCursor) {
    const next = action('更多对话', async () => {
      next.disabled = true;
      try { await refreshChats(true); } catch (error) {
        notify(error.message);
        next.disabled = false;
      }
    });
    next.dataset.moreChats = '';
    next.className = 'workspace-nav-item';
    listEl.append(next);
  }
}
function renderHistory(page, before = null, floor = 0) {
  // Each window owns its cursor. A distant bookmark can leave a gap before the latest page.
  const fragment = document.createDocumentFragment();
  const cursor = page.next_cursor;
  if (cursor && (page.previous_id ?? cursor) > floor) {
    const button = action(floor ? '加载中间的消息' : '加载更早的消息', async () => {
      if (!guardNavigation()) return;
      loading = true;
      button.disabled = true;
      try {
        const earlier = await historyPage(activeChat, cursor);
        const anchor = button.nextElementSibling;
        const top = anchor.getBoundingClientRect().top;
        renderHistory(earlier, button, floor);
        button.remove();
        viewport.scrollTop += anchor.getBoundingClientRect().top - top;
      } finally {
        loading = false;
        button.disabled = false;
      }
    });
    button.dataset.moreMessages = '';
    button.className = 'secondary';
    fragment.append(button);
  }
  for (const row of page.messages) {
    if (row.id <= floor) continue;
    const target = renderMessage(row.role, row.content, row.attachments || [], row.id, row.bookmark_id, row, fragment);
    if (row.role === 'assistant') codeButtons(target);
  }
  messagesEl.insertBefore(fragment, before);
}
function historyPage(id, before) {
  return api(`/api/chats/${id}/messages?limit=50` + (before ? '&before=' + before : ''));
}
function guardNavigation() {
  if (busy || uploading || loading) {
    notify('请先停止当前回复或等待当前操作完成。');
    return false;
  }
  return true;
}
async function newChat() {
  if (!guardNavigation()) return;
  window.setWorkspaceView?.('chats');
  loading = true;
  try {
    await saveDraft();
    resetChat();
    await refreshChats();
  } finally { loading = false; }
}
function resetChat() {
  activeChat = currentChat = null;
  messagesEl.replaceChildren();
  setWelcome(true);
  setChatControls();
  restoreDraft();
  restoreAttachmentDraft();
  window.workspaceFiles?.render();
  closeSidebar();
}
async function openChat(chat, targetId = null) {
  if (!guardNavigation()) return;
  loading = true;
  try {
    if (activeChat || inputEl.value) await saveDraft();
    const [page, saved] = await Promise.all([historyPage(chat.id), api(`/api/chats/${chat.id}/draft`)]);
    // Seek directly instead of downloading every page back to the saved answer.
    const older = targetId && page.next_cursor && targetId < page.next_cursor
      ? await api(`/api/chats/${chat.id}/messages?limit=50&around=${targetId}`) : null;
    activeChat = chat.id;
    currentChat = chat;
    selectedModel = {provider_id: chat.selected_provider || '', model: chat.selected_model || ''};
    renderModelOptions();
    restoreAttachmentDraft();
    messagesEl.replaceChildren();
    setWelcome(!page.messages.length);
    if (older) renderHistory(older);
    renderHistory(page, null, older?.messages.at(-1)?.id || 0);
    restoreDraft(saved.draft);
    setChatControls();
    window.workspaceFiles?.render();
    await refreshChats().catch(error => notify(error.message));
    followLatest = true;
    scrollReply();
    closeSidebar();
    checkLastRun(chat.id).catch(() => {});
  } finally { loading = false; }
}
function restoreAttachmentDraft() {
  pendingFiles = [];
  try {
    const draft = JSON.parse(sessionStorage.getItem(draftKey() + ':attachments') || '[]');
    if (Array.isArray(draft)) pendingFiles = draft.filter(file => file && (typeof file.id === 'string' || Number.isSafeInteger(file.id))).slice(0, 8);
  } catch {}
  for (const file of pendingFiles) attachmentReader.prepare(file);
  renderPendingFiles();
}
function updateReadStatus() {
  const issue = attachmentReader.issue();
  const status = $('#readStatus');
  const rawOnly = pendingFiles.some(file => file.kind === 'file' && !attachmentReader.supported(file));
  const scan = pendingFiles.some(attachmentReader.canScan);
  status.hidden = !issue && !scan && !rawOnly && !pendingFiles.some(attachmentReader.supported);
  status.textContent = issue || (scan ? '可识别中英文，单件最多 10 MiB，PDF 最多 5 页。' : rawOnly ? '标注「仅原件」的文件未提取正文。需要阅读时请改传 MD、TXT、CSV 或 JSON。' : '点击文件预览，发送时将正文提供给当前模型。');
  status.classList.toggle('read-warning', !!issue || rawOnly);
  $('#sendButton').disabled = busy || !!uploading || !!issue;
}
function renderPendingFiles() {
  try {
    if (pendingFiles.length) sessionStorage.setItem(draftKey() + ':attachments', JSON.stringify(pendingFiles));
    else sessionStorage.removeItem(draftKey() + ':attachments');
  } catch {}
  pendingEl.replaceChildren();
  pendingFiles.forEach((file,index)=>{
    const item=document.createElement('div'); item.className='pending-file';
    if(file.kind==='image') { const img=document.createElement('img'); img.src=chatPath(`/api/attachments/${encodeURIComponent(file.id)}`); img.alt=''; item.append(img); }
    const card = attachmentReader.card(file);
    if (card) item.append(card);
    else {
      const name=document.createElement('span');
      name.textContent=(file.kind === 'file' ? '仅原件 · ' : '') + file.filename;
      name.title=name.textContent;
      item.append(name);
    }
    if (attachmentReader.canScan(file)) item.append(attachmentReader.scanButton(file));
    const remove=action('×',()=>{pendingFiles.splice(index,1);renderPendingFiles();}); remove.setAttribute('aria-label',`移除 ${file.filename}`); item.append(remove); pendingEl.append(item);
  });
  updateReadStatus();
}
function uploadOne(file) {
  return new Promise((resolve,reject)=>{
    const row=document.createElement('div'); row.className='upload-item';
    const label=document.createElement('span'); label.textContent=file.name;
    const progress=document.createElement('progress'); progress.max=100; progress.value=0;
    const xhr=new XMLHttpRequest(); const cancel=action('取消',()=>xhr.abort()); row.append(label,progress,cancel); $('#uploadQueue').append(row);
    xhr.open('POST',chatPath('/api/upload')); xhr.setRequestHeader('X-CSRF-Token',csrfToken);
    xhr.upload.onprogress=e=>{if(e.lengthComputable)progress.value=e.loaded/e.total*100;};
    xhr.onload=()=>{ let data={}; try{data=JSON.parse(xhr.responseText);}catch{} row.remove();
      if(xhr.status>=200&&xhr.status<300)resolve(data);else reject(new Error(data.error||'上传失败')); };
    xhr.onerror=()=>{row.remove();reject(new Error('网络连接中断'));};
    xhr.onabort=()=>{row.remove();reject(new Error('已取消上传'));};
    const form=new FormData(); form.append('file',file); xhr.send(form);
  });
}
async function uploadFiles(files) {
  if(busy || uploading || loading){notify('请等待当前操作完成。');return;}
  uploading++; $('#sendButton').disabled=true;
  try { for(const file of files){
    if(pendingFiles.length>=8){notify('一次最多添加 8 个附件。');break;}
    if(file.size>25*1024*1024){notify(`${file.name} 超过 25 MB。`);continue;}
    try {
      const uploaded = await uploadOne(file);
      pendingFiles.push(uploaded);
      renderPendingFiles();
      await attachmentReader.prepare(uploaded, file);
    }
    catch(error){ const row=document.createElement('div');row.className='upload-item message-error';row.append(document.createTextNode(`${file.name}：${error.message} `));
      row.append(action('重试',()=>{row.remove();return uploadFiles([file]);}),action('移除',()=>row.remove()));$('#uploadQueue').append(row); }
  }} finally{uploading--;updateReadStatus();fileInput.value='';}
}
const modelIdleTimeout = 75000;
const pendingStops = new Set();
let activeSend = null;
const retryReceipts = new Map();
const runStorageKey = id => `chat-run:${$('.shell').dataset.userId}:${id}`;
function forgetRun(id) {
  retryReceipts.delete(id);
  try { sessionStorage.removeItem(runStorageKey(id)); } catch {}
}
async function checkLastRun(id) {
  let key;
  try { key = sessionStorage.getItem(runStorageKey(id)); } catch {}
  if (!key) return;
  const response = await fetch(chatPath(`/api/chats/${id}/runs/${encodeURIComponent(key)}`));
  if (!response.ok || id !== activeChat) return;
  const {state} = await response.json();
  try { if (id !== activeChat || sessionStorage.getItem(runStorageKey(id)) !== key) return; } catch { return; }
  if (state === 'running') return notify('此会话上一条请求的结果尚未确认。');
  if (state === 'interrupted' || state === 'failed') notify('上一条回复未完成，请核对历史后重试。');
  forgetRun(id);
}

async function send(text) {
  text = text.trim();
  const studioFiles = window.workspaceFiles?.selected() || [];
  if ((!text && !pendingFiles.length && !studioFiles.length) || busy || uploading) return;
  if (loading) return notify('请等待当前操作完成后再发送。');
  if (pendingStops.has(activeChat)) {
    notify('正在确认上一条回复是否已停止，请稍候。');
    return;
  }

  const readIssue = attachmentReader.issue();
  if (readIssue) return notify(readIssue);
  if (studioFiles.length && !window.workspaceFiles?.consumeSendConsent()) return;
  busy = true;
  for (const button of messagesEl.querySelectorAll('.bookmark-action,.template-followup')) button.disabled = true;
  notify('');
  modelSelect.disabled = true;
  $('#sendButton').disabled = true;
  const stopButton = $('#stopButton');
  const attachments = [...pendingFiles];
  let target = null;
  let idleTimer;
  let reloadAfterReplay = false;

  const operation = { controller: new AbortController(), stopResult: null, timedOut: false };
  function watchForReply() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      operation.timedOut = true;
      operation.controller.abort();
    }, modelIdleTimeout);
  }
  function restoreInput() {
    inputEl.value = text;
    pendingFiles = attachments;
    renderPendingFiles();
    resizeInput();
    return saveDraft();
  }

  try {
    if (!activeChat) {
      const previousAttachmentDraft = draftKey() + ':attachments';
      const chat = await api('/api/chats', {
        method: 'POST',
        body: JSON.stringify({selected_provider: selectedModel.provider_id, selected_model: selectedModel.model})
      });
      window.workspaceFiles?.moveSelection(null, chat.id);
      activeChat = chat.id;
      currentChat = chat;
      setChatControls();
      try {
        sessionStorage.removeItem(`studio-draft:${$('.shell').dataset.userId}:new`);
        sessionStorage.removeItem(previousAttachmentDraft);
      } catch {}
    }
    pendingFiles = [];
    renderPendingFiles();
    inputEl.value = '';
    resizeInput();
    saveDraft().catch(() => notify('草稿同步失败'));
    setWelcome(false);
    const visibleText = studioFiles.length
      ? [text, '引用文件：' + studioFiles.map(file => file.name).join('、')].filter(Boolean).join('\n\n')
      : text;
    const userTarget = renderMessage('user', visibleText, attachments);
    target = renderMessage('assistant', '');
    target.textContent = '正在连接…';
    followLatest = true;
    scrollReply();

    operation.chatId = activeChat;
    activeSend = operation;
    stopButton.hidden = false;
    watchForReply();
    const body = JSON.stringify({message: text, attachments, workspace_files: studioFiles.map(file => file.ref)});
    const previous = retryReceipts.get(operation.chatId);
    const key = previous?.body === body
      ? previous.key
      : Array.from(crypto.getRandomValues(new Uint8Array(16)), value => value.toString(16).padStart(2, '0')).join('');
    retryReceipts.set(operation.chatId, {body, key});
    try { sessionStorage.setItem(runStorageKey(operation.chatId), key); } catch {}
    const response = await fetch(chatPath(`/api/chats/${operation.chatId}/send`), {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': csrfToken, 'Idempotency-Key': key},
      body,
      signal: operation.controller.signal
    });
    if (!response.ok) {
      const data = await response.json().catch(() => ({}));
      if (response.status < 500 && data.code !== 'run_pending') forgetRun(operation.chatId);
      throw new Error(data.error || `发送失败 (${response.status})`);
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let liveText = '';
    let rendered = null;
    let complete = false;
    while (!complete) {
      const {value, done} = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, {stream: true});
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop();
      for (const frame of frames) {
        const data = frame.split(/\r?\n/).filter(part => part.startsWith('data:'))
          .map(part => part.slice(5).replace(/^ /, '')).join('\n');
        if (!data) continue;
        const event = JSON.parse(data);
        if (event.error) {
          forgetRun(operation.chatId);
          throw new Error(event.error);
        }
        if (event.user_message_id) userTarget.closest('.message').dataset.messageId = event.user_message_id;
        if (event.status === 'waiting' && !liveText) target.textContent = '等待模型回复…';
        if (event.text) {
          rendered = null;
          liveText += event.text;
          target.textContent = liveText;
          target.classList.add('streaming-text');
          watchForReply();
        }
        if (Object.prototype.hasOwnProperty.call(event, 'final')) {
          liveText = event.final || '';
          target.classList.remove('streaming-text');
          if (!liveText) target.textContent = '';
          else if (rendered !== liveText) {
            renderMarkdown(target, liveText);
            rendered = liveText;
          }
          if (liveText) watchForReply();
        }
        target.dataset.source = liveText;
        if (event.done) {
          complete = true;
          reloadAfterReplay = Boolean(event.replayed);
          forgetRun(operation.chatId);
          if (event.assistant_message_id) target.closest('.message').dataset.messageId = event.assistant_message_id;
          break;
        }
        scrollReply();
      }
    }
    if (!complete) throw new Error('连接已中断，回复可能不完整。');
    for (const label of userTarget.closest('.message').querySelectorAll('.read-receipt')) {
      label.textContent = label.textContent.replace(' · ', ' · 已附');
    }
    window.workspaceFiles?.clear(operation.chatId);
    window.workspaceFiles?.addExport(target.closest('.message'));
    reader.cancel().catch(() => {});
    target.classList.remove('streaming-text');
    if (!liveText) target.textContent = '（本次没有文本回复）';
    else if (rendered !== liveText) renderMarkdown(target, liveText);
    codeButtons(target);
  } catch (error) {
    operation.controller.abort();
    const row = document.createElement('div');
    row.className = 'message-error';
    row.setAttribute('role', 'alert');
    const message = document.createElement('span');
    if (operation.stopResult) {
      if (operation.chatId) forgetRun(operation.chatId);
      message.textContent = '已停止网页等待。正在确认上游状态。';
      operation.stopResult.then(stopped => {
        message.textContent = stopped
          ? '已停止网页等待。AstrBot 已接受停止请求。'
          : '已停止网页等待。上游停止未确认，模型可能仍在处理。';
      });
    } else {
      message.textContent = operation.timedOut ? '模型回复超时，网页已停止等待。' : error.message;
    }
    row.append(message, action('恢复输入', restoreInput));
    (target?.parentElement || messagesEl).append(row);
    if (target && !target.dataset.source) target.textContent = '';
    if (!inputEl.value) restoreInput().catch(() => notify('草稿同步失败'));
  } finally {
    clearTimeout(idleTimer);
    activeSend = null;
    busy = false;
    for (const article of messagesEl.querySelectorAll('.message.assistant')) {
      window.addBookmarkAction?.(article, article.dataset.bookmarkId);
    }
    modelSelect.disabled = false;
    updateReadStatus();
    stopButton.hidden = true;
    stopButton.disabled = false;
    if (reloadAfterReplay && currentChat) openChat(currentChat).catch(error => notify(error.message));
    else refreshChats().catch(error => notify(error.message));
    scrollReply();
  }
}

$('#stopButton').onclick = () => {
  const operation = activeSend;
  if (!operation || operation.stopResult) return;
  const chatId = operation.chatId;
  pendingStops.add(chatId);
  const controller = new AbortController();
  const deadline = setTimeout(() => controller.abort(), 10000);
  operation.stopResult = api(`/api/chats/${chatId}/stop`, {method: 'POST', signal: controller.signal})
    .then(result => result?.stopped === true, () => false)
    .finally(() => {
      clearTimeout(deadline);
      pendingStops.delete(chatId);
    });
  operation.controller.abort();
};
const drawerMedia = matchMedia('(max-width: 900px)');
function syncSidebarAccess() {
  const mobile = drawerMedia.matches;
  const body = document.body;
  if (!mobile) body.classList.remove('sidebar-open');
  const open = mobile ? body.classList.contains('sidebar-open') : !body.classList.contains('sidebar-collapsed');
  $('#sidebar').inert = !open;
  $('.main').inert = mobile && open;
  $('#sidebarToggle').setAttribute('aria-expanded', String(open));
}
function closeSidebar() {
  const wasOpen = document.body.classList.contains('sidebar-open');
  document.body.classList.remove('sidebar-open');
  syncSidebarAccess();
  if (wasOpen) $('#sidebarToggle').focus();
}
$('#sidebarToggle').onclick = () => {
  document.body.classList.toggle(drawerMedia.matches ? 'sidebar-open' : 'sidebar-collapsed');
  syncSidebarAccess();
  if (drawerMedia.matches && document.body.classList.contains('sidebar-open')) $('#newChat').focus();
};
$('#attachFile').onclick = () => fileInput.click();
$('#sidebarBackdrop').onclick=closeSidebar;
$('#sidebarClose').onclick=closeSidebar;
document.addEventListener('keydown',e=>{if(e.key==='Escape' && !document.querySelector('dialog[open]'))closeSidebar();});
$('#newChat').onclick=()=>newChat().catch(e=>notify(e.message));
$('#composer').onsubmit=e=>{e.preventDefault();send(inputEl.value);};
inputEl.onkeydown=e=>{if(e.key==='Enter'&&!e.shiftKey&&!e.isComposing&&e.keyCode!==229){e.preventDefault();send(inputEl.value);}};
inputEl.oninput=()=>{resizeInput();try{sessionStorage.setItem(draftKey(),inputEl.value);}catch{}clearTimeout(draftTimer);draftTimer=setTimeout(()=>saveDraft().catch(e=>notify('草稿同步失败：'+e.message)),500);};
inputEl.addEventListener('paste',e=>{const files=[...(e.clipboardData?.files||[])];if(files.length){e.preventDefault();uploadFiles(files);}});
const composer=$('#composer');composer.ondragover=e=>{e.preventDefault();composer.classList.add('drag-over');};
composer.ondragleave=()=>composer.classList.remove('drag-over');composer.ondrop=e=>{e.preventDefault();composer.classList.remove('drag-over');uploadFiles([...e.dataTransfer.files]);};
fileInput.onchange=()=>uploadFiles([...fileInput.files]);
let searchTimer;$('#chatSearch').oninput=()=>{clearTimeout(searchTimer);if(typeof workspaceMode!=='undefined'&&workspaceMode!=='chats')return;searchTimer=setTimeout(()=>refreshChats().catch(e=>notify(e.message)),200);};
$('#showArchived').onchange=()=>refreshChats().catch(e=>notify(e.message));
async function changeChat(patch) {
  if (!activeChat || !guardNavigation()) return;
  const id = activeChat;
  await api(`/api/chats/${id}`, {method:'PATCH', body:JSON.stringify(patch)});
  if (activeChat === id) {
    Object.assign(currentChat, patch);
    setChatControls();
  }
  await refreshChats();
}
$('#renameChat').onclick=()=>{const title=prompt('对话名称',currentChat?.title||'');if(title?.trim())changeChat({title:title.trim()}).catch(e=>notify(e.message));};
$('#pinChat').onclick=()=>changeChat({pinned:!currentChat?.pinned}).catch(e=>notify(e.message));
$('#archiveChat').onclick=()=>changeChat({archived:!currentChat?.archived}).catch(e=>notify(e.message));
deleteButton.onclick = async () => {
  if (!activeChat || !guardNavigation() || !confirm('删除这段对话？此操作不可撤销。')) return;
  loading = true;
  try {
    await api(`/api/chats/${activeChat}`, {method:'DELETE'});
    clearTimeout(draftTimer);
    forgetRun(activeChat);
    window.workspaceFiles?.clear(activeChat);
    try {
      sessionStorage.removeItem(draftKey());
      sessionStorage.removeItem(draftKey() + ':attachments');
    } catch {}
    resetChat();
    await refreshChats();
  } catch (error) { notify(error.message); }
  finally { loading = false; }
};
modelSelect.onchange = async () => {
  if (busy || loading || uploading) {
    renderModelOptions();
    return;
  }
  const next = selectModelValue(modelSelect.value);
  if (!activeChat) {
    selectedModel = next;
    return;
  }
  loading = true;
  modelSelect.disabled = true;
  try {
    const patch = {selected_provider: next.provider_id, selected_model: next.model};
    await api(`/api/chats/${activeChat}`, {method:'PATCH', body:JSON.stringify(patch)});
    selectedModel = next;
    Object.assign(currentChat, patch);
  } catch (error) {
    renderModelOptions();
    notify(error.message);
  } finally {
    modelSelect.disabled = false;
    loading = false;
  }
};
if (window.visualViewport) {
  function fitViewport() {
    if (visualViewport.scale !== 1) return;
    document.documentElement.style.setProperty('--app-height', `${visualViewport.height}px`);
    $('#chatSurface').classList.toggle('compact', visualViewport.height < 510);
  }
  visualViewport.addEventListener('resize', fitViewport);
  fitViewport();
}
(async () => {
  try {
    loadModels().catch(error => notify(error.message));
    const chatId = new URLSearchParams(location.search).get('chat');
    if (chatId) {
      try {
        const chat = await api('/api/chats/' + encodeURIComponent(chatId));
        $('#showArchived').checked = Boolean(chat.archived);
        await openChat(chat);
      } catch (error) {
        await refreshChats();
        throw error;
      }
    } else {
      restoreDraft();
      restoreAttachmentDraft();
      setChatControls();
      await refreshChats();
    }
  } catch (error) {
    notify(error.message);
  }
})();

drawerMedia.addEventListener('change',syncSidebarAccess);syncSidebarAccess();
