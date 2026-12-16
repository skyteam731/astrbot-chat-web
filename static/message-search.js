// Match plain text only. Never render a message snippet as HTML.
function messageMatch(query) {
  return new RegExp(query.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'), 'i');
}

function highlightHit(text, query) {
  const match = messageMatch(query);
  const walker = document.createTreeWalker(text, NodeFilter.SHOW_TEXT);
  for (let node; (node = walker.nextNode());) {
    const found = match.exec(node.data);
    if (!found || !node.parentElement.getClientRects().length) continue;
    const range = new Range();
    range.setStart(node, found.index);
    range.setEnd(node, found.index + found[0].length);
    const rect = range.getBoundingClientRect();
    if (!rect.height) continue;
    viewport.scrollTop += rect.top - viewport.getBoundingClientRect().top - viewport.clientHeight * .38;
    if (window.Highlight && CSS.highlights) {
      const hit = new Highlight(range);
      CSS.highlights.set('message-hit', hit);
      setTimeout(() => {
        if (CSS.highlights.get('message-hit') === hit) CSS.highlights.delete('message-hit');
      }, 3500);
    }
    break;
  }
}

(() => {
  const trigger = $('#findMessages');
  trigger.querySelector('kbd').textContent = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘ K' : 'Ctrl K';
  trigger.onclick = openSearch;
  document.addEventListener('keydown', event => {
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.isComposing ||
        event.key.toLowerCase() !== 'k' || document.querySelector('dialog[open]')) return;
    event.preventDefault();
    openSearch();
  });

  function resultButton(item, query) {
    const row = action('', () => visitMessage(item.chat_id, item.id, () => row.isConnected && workspaceDialog.open, query));
    row.className = 'message-result';
    const meta = document.createElement('span');
    const title = document.createElement('b');
    title.textContent = item.title;
    const time = document.createElement('time');
    const date = new Date(item.created_at);
    if (Number.isFinite(date.getTime())) {
      time.dateTime = item.created_at;
      time.textContent = date.toLocaleDateString('zh-CN', {year:'numeric', month:'numeric', day:'numeric'});
    }
    meta.append(title, time);
    const snippet = document.createElement('span');
    const source = document.createElement('strong');
    source.textContent = item.role === 'user' ? '我' : '助手';
    snippet.append(source);
    const match = messageMatch(query).exec(item.snippet);
    if (match) {
      const mark = document.createElement('mark');
      mark.textContent = match[0];
      snippet.append(item.snippet.slice(0, match.index), mark, item.snippet.slice(match.index + match[0].length));
    } else snippet.append(item.snippet);
    row.append(meta, snippet);
    return row;
  }

  function openSearch() {
    if (!guardNavigation()) return;
    openDialog('查找消息', [
      '<div class="message-finder">',
      '<label class="search-box"><input id="messageQuery" type="search" maxlength="120" placeholder="输入消息中的文字" aria-label="查找消息" enterkeyhint="search"></label>',
      '<div class="message-filters"><select aria-label="查找范围" id="messageScope">',
      activeChat ? '<option value="current">当前会话</option>' : '',
      '<option value="active">未归档会话</option><option value="archive">已归档会话</option></select>',
      '<select aria-label="发送者" id="messageRole"><option value="">全部发送者</option><option value="user">我发送的</option><option value="assistant">助手回复</option></select></div>',
      '<div id="messageStatus" role="status"></div><div id="messageResults"></div></div>'
    ].join(''));
    const input = $('#messageQuery'), scope = $('#messageScope'), role = $('#messageRole');
    const status = $('#messageStatus'), results = $('#messageResults');
    scope.value = $('#showArchived').checked ? 'archive' : 'active';
    input.value = Array.from($('#chatSearch').value.trim()).slice(0, 120).join('');
    let timer, pending;

    function cancel() {
      clearTimeout(timer);
      pending?.abort();
    }
    workspaceDialog.addEventListener('close', cancel, {once:true});
    function restart(delay = 0) {
      cancel();
      status.textContent = '';
      results.replaceChildren();
      results.scrollTop = 0;
      if (input.value.trim() && delay !== null) timer = setTimeout(() => search(), delay);
    }
    async function search(before, more) {
      cancel();
      const query = input.value.trim();
      if (!query) return;
      const body = {q:query, archived:Number(scope.value === 'archive'), role:role.value, before};
      if (scope.value === 'current') {
        body.chat_id = activeChat;
        body.archived = Number(!!currentChat.archived);
      }
      const controller = pending = new AbortController();
      const isCurrent = () => input.isConnected && workspaceDialog.open && !controller.signal.aborted;
      if (more) more.disabled = true;
      status.textContent = '查找中…';
      try {
        const page = await api('/api/messages/search', {
          method:'POST', body:JSON.stringify(body), signal:controller.signal
        });
        if (!isCurrent()) return;
        more?.remove();
        const firstNew = results.childElementCount;
        for (const item of page.items) results.append(resultButton(item, query));
        status.textContent = results.childElementCount ? '' : '没有找到匹配的消息';
        if (page.next_cursor) {
          const next = action('显示更多', () => search(page.next_cursor, next));
          next.className = 'secondary';
          results.append(next);
        }
        if (more) results.children[firstNew]?.focus({preventScroll:true});
      } catch (error) {
        if (!isCurrent()) return;
        status.textContent = error.message;
        if (more) more.disabled = false;
        else results.append(action('重试', () => restart()));
      }
    }
    input.oninput = event => restart(event.isComposing ? null : 240);
    input.oncompositionend = () => restart(240);
    input.onkeydown = event => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Enter' || event.key === 'ArrowDown') {
        event.preventDefault();
        if (results.firstElementChild) results.firstElementChild.focus();
        else restart();
      }
    };
    results.onkeydown = event => {
      if (!['ArrowUp','ArrowDown'].includes(event.key)) return;
      event.preventDefault();
      if (event.key === 'ArrowUp') (event.target.previousElementSibling || input).focus();
      else event.target.nextElementSibling?.focus();
    };
    scope.onchange = role.onchange = () => restart();
    restart();
  }
})();
