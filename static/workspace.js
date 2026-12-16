/* Templates and saved answers. Project space is intentionally disabled. */
let workspaceMode = 'chats';
let bookmarkCache = [], templateCache = [], publicTemplateCache = [], exampleCache = [];
let dialogOpener = null;
const workspaceDialog = $('#workspaceDialog');
const dialogBody = $('#dialogBody');
const templateApi = '/api/templates';
const canManagePublicTemplates = $('.shell').dataset.isAdmin === '1';
function setWorkspaceView(view) {
  if(!['chats','bookmarks'].includes(view)||busy||uploading||loading)return;
  workspaceMode=view;
  for (const button of document.querySelectorAll('.workspace-nav-item')) {
    const selected = button.dataset.view === view;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  }
  $('#chatSurface').hidden = view !== 'chats';
  $('#chatList').hidden=view!=='chats';$('#workspaceMenu').open=false;$('#chatMenu').hidden=view!=='chats'||!activeChat;
  document.querySelector('.history-heading').hidden=view!=='chats';$('#chatArchiveFilter').hidden=view!=='chats';
  $('#workspaceMain').hidden=view==='chats';$('#bookmarksPage').hidden=view!=='bookmarks';
  $('#conversation').hidden=view!=='chats';$('#composer').hidden=view!=='chats';
  $('#jumpLatest').hidden=view!=='chats'||followLatest;$('.model-control').hidden=view!=='chats';
  $('.page-title').textContent=view==='bookmarks'?'收藏与笔记':currentChat?.title||'新对话';
  closeSidebar();
  if (view === 'bookmarks') loadBookmarks().catch(error => notify(error.message));
}
function openDialog(title, html, opener = document.activeElement) {
  if(!workspaceDialog.open && !dialogOpener?.isConnected)dialogOpener = opener;
  $('#workspaceMenu').open=false;
  workspaceDialog.classList.toggle('template-manager',title==='提示模板');
  $('#dialogTitle').textContent = title;
  $('#dialogNotice').hidden = true;
  dialogBody.innerHTML = html;
  if(!workspaceDialog.open)workspaceDialog.showModal();
  workspaceDialog.scrollTop = 0;
  requestAnimationFrame(() => {
    if (!workspaceDialog.open) return;
    const first = dialogBody.querySelector('input,textarea,button');
    const target = first?.type === 'search' && matchMedia('(pointer:coarse)').matches ? $('#dialogClose') : first;
    target?.focus({preventScroll:true});
  });
}
function closeDialog() {
  if (workspaceDialog.open) workspaceDialog.close();
}
$('#dialogClose').onclick = closeDialog;
workspaceDialog.addEventListener('click', event => { if (event.target === workspaceDialog) closeDialog(); });
workspaceDialog.addEventListener('close', () => { if(workspaceDialog.open)return; dialogBody.replaceChildren(); if (dialogOpener?.isConnected) dialogOpener.focus({preventScroll:true}); dialogOpener = null; });

let bookmarkRequest = 0;
async function loadBookmarks() {
  const request = ++bookmarkRequest;
  const query = $('#bookmarkPageSearch').value.trim();
  const results = await api(`/api/bookmarks?q=${encodeURIComponent(query)}`);
  if (request !== bookmarkRequest) return;
  bookmarkCache = results;
  if (!query) $('#bookmarkCount').textContent = results.length || '';
  $('#bookmarkStatus').textContent = query
    ? (results.length ? `找到 ${results.length} 条收藏` : '没有匹配的收藏')
    : (results.length ? '' : '还没有收藏的回答');
  renderBookmarks();
}
function addBookmarkAction(article, bookmarkId) {
  const actions=article.querySelector('.message-actions'); if(!actions)return;
  let followup=actions.querySelector('.template-followup');
  if(!followup){followup=action('选模板',()=>{if(!busy)openTemplates();});followup.className='template-followup';actions.append(followup);}
  followup.hidden=!article.dataset.messageId;followup.disabled=!article.dataset.messageId||busy;
  const existing=actions.querySelector('.bookmark-action');if(existing){existing.disabled=!article.dataset.messageId||busy;return;}
  article.dataset.bookmarkId=bookmarkId || '';
  const button=document.createElement('button');button.type='button';button.className='bookmark-action';button.textContent=bookmarkId?'已收藏':'收藏';button.setAttribute('aria-pressed',String(!!bookmarkId));button.disabled=!bookmarkId&&(!article.dataset.messageId||busy);
  button.onclick=async()=>{
    if(busy||!article.dataset.messageId)return;
    button.disabled=true;
    try{
      if(article.dataset.bookmarkId){await api(`/api/bookmarks/${article.dataset.bookmarkId}`,{method:'DELETE'});article.dataset.bookmarkId='';button.textContent='收藏';button.setAttribute('aria-pressed','false');notify('已取消收藏');}
      else{const saved=await api('/api/bookmarks',{method:'POST',body:JSON.stringify({message_id:Number(article.dataset.messageId)})});article.dataset.bookmarkId=saved.id;button.textContent='已收藏';button.setAttribute('aria-pressed','true');notify('已加入收藏');}
    }catch(error){notify(error.message);}finally{button.disabled=false;}
  };
  actions.append(button);
}
window.addBookmarkAction=addBookmarkAction;
function renderBookmarks() {
  const target=$('#bookmarkResults');target.replaceChildren();
  for(const bookmark of bookmarkCache){
    const card=document.createElement('article');card.className='bookmark-card';
    const content=document.createElement('div');content.className='bookmark-content';
    renderMarkdown(content,bookmark.content||'');
    const meta=document.createElement('div');meta.className='bookmark-meta';
    const source=document.createElement('button');source.type='button';source.className='bookmark-source';source.textContent=bookmark.source_available?`↗ ${bookmark.source_title||'打开来源会话'}`:`来源会话已删除 · ${bookmark.source_title||'快照仍可阅读'}`;
    source.disabled=!bookmark.source_available;
    source.onclick = () => visitMessage(bookmark.source_chat_id, bookmark.message_id, () => workspaceMode === 'bookmarks')
      .catch(error => notify(error.message));
    const date=document.createElement('time');date.textContent=bookmark.created_at?new Date(bookmark.created_at).toLocaleString('zh-CN',{dateStyle:'short',timeStyle:'short'}):'';meta.append(source,date);
    const note=document.createElement('textarea');note.className='bookmark-note';note.rows=2;note.maxLength=10000;note.placeholder='添加备注…';note.value=bookmark.note||'';note.setAttribute('aria-label','收藏备注');
    const save=document.createElement('button');save.type='button';save.className='small-button bookmark-save';save.textContent='保存备注';
    let saving = false;
    function updateSaveState() {
      save.disabled = saving || note.value === (bookmark.note || '');
      save.textContent = saving ? '保存中…' : '保存备注';
    }
    note.addEventListener('input', updateSaveState);
    updateSaveState();
    save.onclick = async () => {
      if (save.disabled) return;
      const value = note.value;
      saving = true;
      updateSaveState();
      try {
        await api(`/api/bookmarks/${bookmark.id}`, {method:'PATCH', body:JSON.stringify({note:value})});
        bookmark.note = value;
        notify('备注已保存');
      } catch (error) {
        notify(error.message);
      } finally {
        saving = false;
        updateSaveState();
      }
    };
    const remove=document.createElement('button');remove.type='button';remove.className='quiet-icon bookmark-remove';remove.textContent='×';remove.title='取消收藏';remove.setAttribute('aria-label','取消收藏');
    remove.onclick=async()=>{try{await api(`/api/bookmarks/${bookmark.id}`,{method:'DELETE'});for(const a of messagesEl.querySelectorAll('.message.assistant'))if(Number(a.dataset.messageId)===bookmark.message_id){a.dataset.bookmarkId='';const btn=a.querySelector('.bookmark-action');if(btn){btn.textContent='收藏';btn.setAttribute('aria-pressed','false');}}await loadBookmarks();notify('已取消收藏');}catch(error){notify(error.message);}};
    card.append(content,meta,note,save,remove);target.append(card);
  }
}
// Search and bookmarks share one jump path and never reload an already visible message.
async function visitMessage(chatId, messageId, stillCurrent, query = '') {
  if (!guardNavigation()) return;
  const selector = `.message[data-message-id="${Number(messageId)}"]`;
  let article = activeChat === chatId && messagesEl.querySelector(selector);
  const chat = article ? currentChat : await api('/api/chats/' + encodeURIComponent(chatId));
  if (!stillCurrent() || !guardNavigation()) return;
  if (workspaceDialog.open) {
    dialogOpener = null;
    closeDialog();
  }
  const scopeChanged = $('#showArchived').checked !== !!chat.archived;
  $('#showArchived').checked = !!chat.archived;
  setWorkspaceView('chats');
  if (article && scopeChanged) refreshChats().catch(error => notify(error.message));
  if (!article) {
    await openChat(chat, messageId);
    article = messagesEl.querySelector(selector);
  }
  if (!article) return notify('没有找到原消息。');
  article.tabIndex = -1;
  article.focus({preventScroll:true});
  article.scrollIntoView({behavior:'instant', block:'center'});
  article.classList.add('bookmark-highlight');
  setTimeout(() => article.classList.remove('bookmark-highlight'), 2200);
  if (query) highlightHit(article.querySelector('.message-text'), query);
}

async function openTemplates(preferredGroup) {
  if(busy||uploading||loading){notify('请先等待当前操作完成。');return;}
  try{[templateCache,publicTemplateCache,exampleCache]=await Promise.all([api('/api/templates'),api('/api/public-templates'),templateExamples()]);renderTemplateManager(preferredGroup);}
  catch(error){notify(error.message);}
}
function renderTemplateManager(preferredGroup, initialQuery = '') {
  const groups = [
    {kind:'public', title:'公共', id:'publicTemplates', items:publicTemplateCache},
    {kind:'private', title:'我的', id:'myTemplates', items:templateCache},
    {kind:'example', title:'示例', id:'exampleTemplates', items:exampleCache},
  ];
  let selected = groups.find(group => group.kind === preferredGroup) || null;
  openDialog('提示模板', `
    <div class="template-toolbar">
      <label class="search-box"><input id="templateSearch" type="search" placeholder="搜索模板名称和内容" aria-label="搜索模板名称和内容" enterkeyhint="search"></label>
      <button id="newTemplate" class="secondary" type="button">新建个人模板</button>
      ${canManagePublicTemplates ? `<a href="${chatPath('/admin/templates')}" class="secondary" data-open-management="templates">管理公共模板</a>` : ''}
    </div>
    <div id="templateGroups" class="template-groups" role="group" aria-label="模板分类"></div>
    <div class="template-columns">${groups.map(group => `<section><h3>${group.title}模板</h3><div id="${group.id}" class="template-list"></div></section>`).join('')}</div>
    <p id="templateEmpty" class="empty-history" role="status" hidden></p>`);
  const search = $('#templateSearch');
  const groupControl = $('#templateGroups');
  search.value = initialQuery;
  const categories = [null, ...groups];
  const controls = categories.map(category => {
    const label = category?.title || '全部';
    const button = action(label, () => {
      selected = category;
      renderLists();
    });
    groupControl.append(button);
    return button;
  });
  if (window.customElements) {
    customElements.whenDefined('cgo-tabs').then(() => {
      if (!groupControl.isConnected || groupControl.contains(document.activeElement)) return;
      const tabs = document.createElement('cgo-tabs');
      tabs.setAttribute('inline', '');
      tabs.index = categories.indexOf(selected);
      for (const category of categories) {
        const tab = document.createElement('cgo-tab');
        tab.label = category?.title || '全部';
        tabs.append(tab);
      }
      tabs.addEventListener('cgo-tab-change', event => {
        selected = categories[event.detail.index] ?? null;
        renderLists();
      });
      groupControl.replaceChildren(tabs);
    });
  }
  function renderLists() {
    const query = search.value.trim().toLocaleLowerCase();
    let total = 0;
    controls.forEach((button, index) => {
      button.setAttribute('aria-pressed', String(selected === categories[index]));
    });
    groups.forEach(group => {
      const list = $('#' + group.id);
      const matches = group.items.filter(item => `${item.name} ${item.content}`.toLocaleLowerCase().includes(query));
      const visible = (!selected || selected === group) && matches.length > 0;
      list.parentElement.hidden = !visible;
      list.previousElementSibling.hidden = Boolean(selected);
      list.replaceChildren();
      if (visible) {
        total += matches.length;
        for (const item of matches) list.append(templateCard(item, group.kind, () => renderTemplateManager(selected?.kind, search.value)));
      }
    });
    $('#templateEmpty').hidden = total > 0;
    $('#templateEmpty').textContent = query ? '没有匹配的模板' : '暂无模板';
  }
  renderLists();
  search.oninput = renderLists;
  $('#newTemplate').onclick = () => editTemplate();
}
function templateCard(item, kind, back) {
  const card=document.createElement('article');card.className='template-card';
  const title=document.createElement('h4');title.textContent=item.name;
  const preview=document.createElement('p');preview.textContent=item.content;preview.className='template-preview';
  const actions=document.createElement('div');actions.className='template-card-actions';
  const use=action('插入草稿',()=>previewTemplate(item, back));use.className='small-button';actions.append(use);
  if(kind!=='private'){const copy=action('复制为个人模板',()=>editTemplate({name:item.name,content:item.content}));copy.className='quiet-icon';actions.append(copy);}
  else{const edit=action('编辑',()=>editTemplate(item));edit.className='quiet-icon';const remove=action('删除',()=>deleteTemplate(item));remove.className='quiet-icon danger-text';actions.append(edit,remove);}
  card.append(title,preview,actions);return card;
}
function editTemplate(item=null) {
  const editing=!!item?.id;
  openDialog(editing?'编辑个人模板':item?'复制为个人模板':'新建个人模板',`<form id="templateForm" class="workspace-form"><label>模板名称<input name="name" maxlength="80" required value="${item?esc(item.name):''}"></label><label>模板正文<textarea name="content" rows="9" maxlength="20000" required>${item?esc(item.content):''}</textarea></label><div class="form-actions"><button class="primary" type="submit">保存个人模板</button><button class="secondary" type="button" data-dialog-close>取消</button></div></form>`);
  dialogBody.querySelector('[data-dialog-close]').onclick=closeDialog;
  $('#templateForm').onsubmit=async event=>{event.preventDefault();const button=event.submitter;button.disabled=true;const data=new FormData(event.currentTarget);try{await api(editing?`${templateApi}/${item.id}`:templateApi,{method:editing?'PATCH':'POST',body:JSON.stringify({name:String(data.get('name')).trim(),content:String(data.get('content'))})});await openTemplates('private');notify('个人模板已保存');}catch(error){notify(error.message);}finally{button.disabled=false;}};
}
function deleteTemplate(item) {
  openDialog('删除个人模板？',`<p class="dialog-copy">删除“${esc(item.name)}”后无法恢复。</p><div class="form-actions"><button id="confirmDeleteTemplate" class="danger-button" type="button">删除模板</button><button class="secondary" type="button" data-dialog-close>取消</button></div>`);
  dialogBody.querySelector('[data-dialog-close]').onclick=closeDialog;
  $('#confirmDeleteTemplate').onclick=async()=>{try{await api(`${templateApi}/${item.id}`,{method:'DELETE'});await openTemplates('private');notify('个人模板已删除');}catch(error){notify(error.message);}};
}
function previewTemplate(item, back) {
  openDialog(item.name,`<div class="template-preview-full"><pre>${esc(item.content)}</pre></div><div class="form-actions"><button id="insertAppend" class="primary" type="button">${inputEl.value.trim()?'追加到草稿':'插入草稿'}</button>${inputEl.value.trim()?'<button id="insertReplace" class="secondary" type="button">替换现有草稿</button>':''}<button class="secondary" type="button" data-dialog-close>${back ? '返回' : '取消'}</button></div>`);
  $('#insertAppend').onclick=()=>insertTemplate(item.content,false);$('#insertReplace')?.addEventListener('click',()=>insertTemplate(item.content,true));dialogBody.querySelector('[data-dialog-close]').onclick=back || closeDialog;
}
function insertTemplate(content, replace) {
  const next=replace||!inputEl.value.trim()?content:`${inputEl.value.trimEnd()}\n\n${content}`;
  if (!fillDraft(next)) return;
  if (workspaceMode === 'bookmarks') { setWorkspaceView('chats'); resizeInput(); }
  dialogOpener = inputEl;
  closeDialog();
  inputEl.focus();
  notify('已填入草稿');
}
$('#navChats').onclick = () => {
  if (!guardNavigation()) return;
  setWorkspaceView('chats');
  refreshChats().catch(error => notify(error.message));
};
$('#navBookmarks').onclick = () => setWorkspaceView('bookmarks');
$('#bookmarkPageSearch').oninput=()=>loadBookmarks().catch(error=>notify(error.message));$('#openTemplates').onclick=openTemplates;

let examplesRequest;
function templateExamples() {
  return examplesRequest ??= api('/api/template-examples').catch(error => {
    examplesRequest = null;
    throw error;
  });
}

async function showQuickTemplates() {
  const examples = await templateExamples();
  const row = $('#quickTemplates');
  for (const item of examples.slice(0, 3)) {
    const button = action(item.name, () => {
      if (!busy && !uploading && !loading) previewTemplate(item);
    });
    const arrow = document.createElement('span');
    arrow.setAttribute('aria-hidden','true');
    arrow.textContent = '↗';
    button.append(arrow);
    row.append(button);
  }
}
showQuickTemplates().catch(() => {});
