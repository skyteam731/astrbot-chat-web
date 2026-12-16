(() => {
  const messages = document.querySelector('#messages');
  const modelSelect = document.querySelector('#modelSelect');
  const shell = document.querySelector('.shell');
  const input = document.querySelector('#messageInput');
  if (!messages || !modelSelect || !shell || !input) return;

  const accountId = shell.dataset.userId;
  const storageKey = `chat-model-favorites:v1:${accountId}`;
  const favoriteValues = new Set(readFavorites());
  let favoriteGroup = null;

  function readFavorites() {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) || '[]');
      return Array.isArray(value) ? value.filter(item => typeof item === 'string') : [];
    } catch {
      return [];
    }
  }

  function saveFavorites() {
    try {
      localStorage.setItem(storageKey, JSON.stringify([...favoriteValues]));
    } catch {
      notify('浏览器没有允许保存模型常用项。');
    }
  }

  function currentSelectionInside(textElement) {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !textElement) return '';
    const anchor = selection.anchorNode;
    const focus = selection.focusNode;
    if (!anchor || !focus || !textElement.contains(anchor) || !textElement.contains(focus)) return '';
    return selection.toString().trim();
  }

  function quoteBlock(text) {
    return text.split(/\r?\n/).map(line => line ? `> ${line}` : '>').join('\n');
  }

  function insertQuote(text) {
    const quote = quoteBlock(text);
    const existing = input.value;
    const separator = existing && !/\n\s*$/.test(existing) ? '\n\n' : (existing ? '\n' : '');
    const addition = `${separator}${quote}\n\n`;
    fillDraft(existing + addition);
  }

  function addQuoteActions(article) {
    if (!article.matches('.message.assistant') || article.dataset.modelToolsQuoted === '1') return;
    const actions = article.querySelector('.message-actions');
    const text = article.querySelector('.message-text');
    if (!actions || !text) return;
    article.dataset.modelToolsQuoted = '1';

    const full = document.createElement('button');
    full.type = 'button';
    full.className = 'message-action-quote';
    full.textContent = '引用全文';
    full.setAttribute('aria-label', '将这条回复全文引用到输入框');
    full.addEventListener('click', () => {
      const source = text.dataset.source || '';
      if (!source.trim()) return notify('这条回复还没有可引用的文本。');
      insertQuote(source);
    });

    const selected = document.createElement('button');
    selected.type = 'button';
    selected.className = 'message-action-quote quote-selection';
    selected.textContent = '引用选中';
    selected.disabled = true;
    selected.setAttribute('aria-label', '将这条回复中选中的文字引用到输入框');
    selected.addEventListener('pointerdown', () => {
      const selection = currentSelectionInside(text);
      if (selection) selected.dataset.quoteSelection = selection;
    });
    selected.addEventListener('click', () => {
      const selection = selected.dataset.quoteSelection || currentSelectionInside(text);
      if (!selection) return notify('请先选中这条回复中的文字。');
      clearQuoteSelection();
      insertQuote(selection);
    });
    actions.append(full, selected);
  }

  let selectionButton;
  function clearQuoteSelection() {
    if (!selectionButton) return;
    delete selectionButton.dataset.quoteSelection;
    selectionButton.disabled = true;
    selectionButton = null;
  }

  function refreshQuoteActions() {
    // A single selection can belong to at most one reply. Avoid scanning every
    // loaded message on each keystroke or selection change.
    const anchor = window.getSelection()?.anchorNode;
    const element = anchor?.nodeType === Node.ELEMENT_NODE ? anchor : anchor?.parentElement;
    const text = element?.closest('.message.assistant .message-text');
    const value = currentSelectionInside(text);
    if (!value || !messages.contains(text)) {
      if (selectionButton && !selectionButton.isConnected) clearQuoteSelection();
      return;
    }
    const button = text.closest('.message').querySelector('.quote-selection');
    if (!button) return;
    if (selectionButton !== button) clearQuoteSelection();
    selectionButton = button;
    button.dataset.quoteSelection = value;
    button.disabled = false;
  }

  function modelRecords() {
    return Array.from(modelSelect.options)
      .filter(option => option.value && !option.disabled)
      .map(option => ({ value: option.value, label: option.textContent }));
  }

  function updateFavoriteGroup() {
    const currentModels = modelRecords();

    const list = favoriteGroup.querySelector('.model-favorite-list');
    list.replaceChildren();
    const heading = favoriteGroup.querySelector('.model-favorites-heading');
    const availableFavorites = currentModels.filter(item => favoriteValues.has(item.value));
    heading.hidden = availableFavorites.length === 0;
    for (const model of availableFavorites) {
      const row = document.createElement('div');
      row.className = 'model-favorite-row';
      const choice = document.createElement('button');
      choice.type = 'button';
      choice.className = 'model-favorite-choice';
      choice.dataset.modelValue = model.value;
      choice.textContent = model.label;
      choice.setAttribute('aria-current', String(model.value === modelSelect.value));

      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'model-favorite-remove';
      remove.dataset.favoriteRemove = model.value;
      remove.textContent = '移除';
      remove.setAttribute('aria-label', `从常用模型移除 ${model.label}`);
      remove.addEventListener('click', event => {
        event.stopPropagation();
        favoriteValues.delete(model.value);
        saveFavorites();
        updateFavoriteGroup();
      });
      row.append(choice, remove);
      list.append(row);
    }

    const toggle = favoriteGroup.querySelector('.model-favorite-toggle');
    const selectedLabel = modelSelect.selectedOptions[0]?.textContent;
    toggle.disabled = !modelSelect.value || !selectedLabel;
    toggle.textContent = favoriteValues.has(modelSelect.value) ? '★ 移出常用' : '☆ 收藏当前模型';
    toggle.setAttribute('aria-label', favoriteValues.has(modelSelect.value)
      ? `将 ${selectedLabel} 移出常用模型`
      : `将 ${selectedLabel || '当前模型'} 加入常用模型`);
  }

  window.installModelFavorites = allModels => {
    favoriteGroup = document.createElement('section');
    favoriteGroup.className = 'model-favorites';
    favoriteGroup.setAttribute('aria-label', '常用模型');
    favoriteGroup.innerHTML = '<h3 class="model-favorites-heading">常用模型</h3><div class="model-favorite-list"></div><button class="model-favorite-toggle" type="button"></button><h3 class="model-all-heading">全部模型</h3>';
    allModels.before(favoriteGroup);
    favoriteGroup.querySelector('.model-favorite-toggle').addEventListener('click', event => {
      event.stopPropagation();
      const value = modelSelect.value;
      if (!value) return;
      if (favoriteValues.has(value)) favoriteValues.delete(value);
      else favoriteValues.add(value);
      saveFavorites();
      updateFavoriteGroup();
    });
    modelSelect.addEventListener('change', updateFavoriteGroup);
    return updateFavoriteGroup;
  };

  window.addQuoteActions = addQuoteActions;
  messages.querySelectorAll('.message.assistant').forEach(addQuoteActions);
  document.addEventListener('selectionchange', refreshQuoteActions);
})();
