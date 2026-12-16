(() => {
  const dialog = document.querySelector('#workspaceFileDialog');
  const opener = document.querySelector('#workspaceFilePicker');
  const results = document.querySelector('#workspaceFileResults');
  const status = document.querySelector('#workspaceFileStatus');
  const more = document.querySelector('#workspaceFileMore');
  const scope = document.querySelector('#workspaceFileScope');
  const chosen = document.querySelector('#workspaceSelectedFiles');
  const sendConfirm = document.querySelector('#workspaceSendConfirm');
  const sendContinue = document.querySelector('#workspaceSendContinue');
  const sendCancel = document.querySelector('#workspaceSendCancel');
  if (!dialog || !opener || !results || !chosen) return;
  const selections = new Map();
  let sendConsent = '';
  let cursor = null;
  scope.value = dialog.dataset.fileSource;
  let requestVersion = 0;

  const selected = () => selections.get(activeChat) || [];
  const selectionKey = () => selected().map(file => file.ref).sort().join('\n');
  function cancelConsent() { sendConsent = ''; if (sendConfirm) sendConfirm.hidden = true; }

  function render() {
    chosen.replaceChildren(...selected().map(file => {
      const element = action(file.name + ' ×', () => {
        if (busy) return;
        selections.set(activeChat, selected().filter(attachment => attachment.ref !== file.ref));
        cancelConsent();
        render();
      });
      element.className = 'secondary';
      element.setAttribute('aria-label', '移除引用 ' + file.name);
      return element;
    }));
    updateReadStatus();
  }

  function add(file) {
    const current = selected();
    if (!file.ref || current.some(item => item.ref === file.ref || (item.id === file.id && item.source === file.source))) return true;
    if (current.length >= 4 || current.reduce((sum, item) => sum + item.size, file.size) > 65536) {
      status.textContent = '一次最多引用 4 个文件，合计 64 KiB。';
      return false;
    }
    selections.set(activeChat, [...current, file]);
    cancelConsent();
    render();
    return true;
  }

  async function list(before, targetId) {
    const version = ++requestVersion;
    if (!before || targetId) results.replaceChildren();
    more.hidden = true;
    status.textContent = '正在读取文件…';
    try {
      const params = new URLSearchParams({source: scope.value});
      if (before) params.set('before', before);
      const data = await api('/api/workspace/files?' + params);
      if (version !== requestVersion) return;
      for (const file of data.files) {
        const button = action(file.name, () => {
          if (add(file)) dialog.close();
        });
        button.className = 'secondary';
        button.disabled = !file.ref;
        if (!file.ref) button.title = '仅支持不超过 32 KiB 的 UTF-8 文本文件';
        results.append(button);
      }
      cursor = data.next_cursor;
      more.hidden = !cursor;
      const file = targetId && data.files.find(item => item.id === targetId);
      status.textContent = results.children.length ? '选择文件，确认发送前可移除。' : '还没有可以选择的文件。';
      if (file && file.ref && add(file)) dialog.close();
      else if (targetId) status.textContent = '请选择要使用的文件。';
    } catch (error) {
      if (version === requestVersion) status.textContent = error.message;
    }
  }

  opener.onclick = () => {
    if (busy || loading || uploading || dialog.open) return;
    dialog.showModal();
    scope.focus();
    list(null, null);
  };
  scope.onchange = () => { cancelConsent(); list(null, null); };
  sendContinue?.addEventListener('click', () => {
    sendConsent = selectionKey();
    sendConfirm.hidden = true;
    document.querySelector('#composer').requestSubmit();
  });
  sendCancel?.addEventListener('click', () => { cancelConsent(); document.querySelector('#messageInput').focus(); });
  more.onclick = () => {
    if (cursor) list(cursor, null);
  };
  dialog.addEventListener('close', () => {
    requestVersion++;
    opener.focus();
  });

  window.workspaceFiles = {
    selected,
    consumeSendConsent() {
      const key = selectionKey();
      if (!sendConsent || sendConsent !== key) {
        sendConsent = '';
        if (sendConfirm) { sendConfirm.hidden = false; sendContinue.focus(); }
        return false;
      }
      cancelConsent();
      return true;
    },
    render,
    moveSelection(from, to) {
      if (selections.has(from)) {
        selections.set(to, selections.get(from));
        selections.delete(from);
      }
    },
    clear(chatId) {
      selections.delete(chatId);
      render();
    },
    addExport(article) {
      const messageId = Number(article?.dataset.messageId);
      const actions = article?.querySelector('.message-actions');
      if (!messageId || !actions || actions.querySelector('[data-studio-export]')) return;
      const feedback = document.createElement('span');
      feedback.className = 'studio-export-feedback';
      feedback.setAttribute('role', 'status');
      const button = action('保存到文件', async () => {
        button.disabled = true;
        try {
          const saved = await api('/api/workspace/exports/' + messageId, {method: 'POST'});
          const link = document.createElement('a');
          link.href = dialog.dataset.filesUrl + '#file-' + saved.id;
          link.textContent = '已保存 · 打开文件';
          feedback.replaceChildren(link);
          try {
            const context = await fetch('/workspace/api/v1/context', {credentials: 'same-origin'});
            if (context.ok) {
              const permissions = await context.json();
              if (permissions.can_edit) {
                const publish = action('创建发布草稿', async () => {
                  publish.disabled = true;
                  try {
                    const response = await fetch(`/workspace/api/v1/resource-drafts/${encodeURIComponent(saved.id)}`, {
                      method: 'POST', credentials: 'same-origin',
                      headers: {'Content-Type': 'application/json', 'X-CSRF-Token': permissions.csrf},
                      body: '{}'
                    });
                    const result = await response.json().catch(() => ({}));
                    if (!response.ok) throw new Error(result.error || `创建失败 (${response.status})`);
                    const draftLink = document.createElement('a');
                    draftLink.href = result.url;
                    draftLink.textContent = '已创建发布草稿 · 打开';
                    feedback.replaceChildren(link, document.createTextNode(' · '), draftLink);
                  } catch (error) { feedback.append(document.createTextNode(` · ${error.message}`)); publish.disabled = false; }
                });
                publish.className = 'secondary';
                feedback.append(document.createTextNode(' · '), publish);
              }
            }
          } catch { /* Keep the saved file link available when Studio is unreachable. */ }
          button.replaceWith(feedback);
        } catch (error) {
          notify(error.message);
          button.disabled = false;
        }
      });
      button.dataset.studioExport = '';
      actions.append(button);
    }
  };
  const initial = Number(dialog.dataset.selectedFile);
  if (initial > 0) {
    const destination = new URL(location.href);
    destination.searchParams.delete('from_file');
    destination.searchParams.delete('source');
    history.replaceState(null, '', destination);
    if (!dialog.open) dialog.showModal();
    list(initial + 1, initial);
  }
})();
