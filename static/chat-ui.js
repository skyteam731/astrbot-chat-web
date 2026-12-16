/* The native control keeps keyboard focus, form submission and existing handlers. */
if (window.customElements) {
  customElements.whenDefined('cgo-button').then(() => {
    const smallScreen = matchMedia('(max-width: 600px), (pointer: coarse)');
    const controls = [];

    for (const button of document.querySelectorAll('[data-cgo-action]')) {
      const frame = document.createElement('span');
      frame.className = 'chat-component-button';
      frame.dataset.variant = button.dataset.cgoAction;
      frame.toggleAttribute('data-wide', button.hasAttribute('data-cgo-wide'));
      const visual = document.createElement('cgo-button');
      visual.inert = true;
      visual.setAttribute('aria-hidden', 'true');
      visual.variant = button.dataset.cgoAction;
      visual.icon = button.dataset.cgoGlyph || '';
      visual.iconOnly = button.hasAttribute('data-cgo-icon-only');
      visual.full = button.hasAttribute('data-cgo-wide');

      const sync = () => {
        frame.hidden = button.hidden;
        visual.disabled = button.disabled;
        visual.size = smallScreen.matches ? 'lg' : '';
        const label = button.textContent.trim();
        if (visual.textContent !== label) visual.textContent = label;
      };
      button.before(frame);
      frame.append(button, visual);
      sync();
      const observer = new MutationObserver(sync);
      observer.observe(button, {
        attributes: true, attributeFilter: ['disabled', 'hidden'],
        childList: true, characterData: true, subtree: true
      });
      visual.updateComplete.then(() => {
        if (visual.shadowRoot?.querySelector('button')) frame.dataset.ready = '';
      });
      controls.push(sync);
    }

    smallScreen.addEventListener('change', () => controls.forEach(sync => sync()));
  });
}

const workspaceDetails = document.getElementById('workspaceMenu');
const sidebarToggle = document.getElementById('sidebarToggle');
document.getElementById('sidebarClose').addEventListener('click', () => {
  if (matchMedia('(min-width: 901px)').matches) {
    sidebarToggle.click();
    sidebarToggle.focus();
  }
});

function wireWorkspaceMenu(menu, trigger) {
  menu.addEventListener('click', event => {
    const button = event.target.closest('button[data-workspace-target], button[data-menu-close], #chatMenu button');
    if (!button) return;
    menu.open = false;
    trigger.focus({ preventScroll: true });
    if (button.dataset.workspaceTarget) document.getElementById(button.dataset.workspaceTarget).click();
  });
}

const workspaceSummary = workspaceDetails.querySelector('summary');
wireWorkspaceMenu(workspaceDetails, workspaceSummary);
workspaceDetails.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || !workspaceDetails.open) return;
  event.preventDefault();
  event.stopPropagation();
  workspaceDetails.open = false;
  workspaceSummary.focus();
});
document.addEventListener('pointerdown', event => {
  if (workspaceDetails.open && !workspaceDetails.contains(event.target)) workspaceDetails.open = false;
});

function createFloatingControl(trigger) {
  const menu = document.createElement('cgo-dropdown');
  menu.className = 'chat-float-menu';
  trigger.slot = 'trigger';
  trigger.setAttribute('aria-expanded', 'false');
  menu.append(trigger);

  function items() {
    return Array.from(menu.querySelectorAll('button:not([slot]):not(:disabled)'))
      .filter(button => !button.closest('[hidden]'));
  }

  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      event.preventDefault();
      event.stopPropagation();
      menu.close();
      trigger.focus();
      return;
    }
    if (event.target === trigger && !trigger.disabled && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      menu.show();
      menu.updateComplete.then(() => {
        if (menu.open) items().at(event.key === 'ArrowDown' ? 0 : -1)?.focus();
      });
      return;
    }
    if (!menu.open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const buttons = items();
    const index = buttons.indexOf(event.target);
    if (index < 0) return;
    event.preventDefault();
    if (event.key === 'Home') buttons[0].focus();
    else if (event.key === 'End') buttons.at(-1).focus();
    else buttons[(index + (event.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length].focus();
  });

  // A pointer press on a button may blur the focused row before click.
  // Close only on a confirmed move outside, never on that transient blur.
  function dismissOutside(event) {
    if (menu.open && !event.composedPath().includes(menu)) menu.close();
  }
  document.addEventListener('focusin', dismissOutside, true);
  document.addEventListener('pointerdown', dismissOutside, true);
  new MutationObserver(() => {
    if (menu.hidden) menu.open = false;
    trigger.setAttribute('aria-expanded', String(menu.open));
  }).observe(menu, { attributes: true, attributeFilter: ['open', 'hidden'] });
  return menu;
}

if (window.customElements && HTMLElement.prototype.showPopover) {
  customElements.whenDefined('cgo-dropdown').then(() => {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.id = workspaceSummary.id;
    trigger.className = workspaceSummary.className;
    trigger.setAttribute('aria-controls', workspaceSummary.getAttribute('aria-controls'));
    trigger.append(...workspaceSummary.childNodes);
    const panel = workspaceDetails.querySelector('.chat-menu-items');
    panel.classList.remove('chat-menu-items');
    const menu = createFloatingControl(trigger);
    menu.id = workspaceDetails.id;
    menu.append(panel);

    for (const option of panel.querySelectorAll('button[data-menu-icon]')) {
      const icon = document.createElement('cgo-icon');
      icon.setAttribute('name', option.dataset.menuIcon);
      icon.setAttribute('size', '17');
      icon.setAttribute('color-mode', 'mono');
      icon.setAttribute('aria-hidden', 'true');
      // The chat controller updates the original action labels in place.
      const item = document.createElement('div');
      item.className = 'chat-menu-option';
      option.before(item);
      item.append(icon, option);
    }
    wireWorkspaceMenu(menu, trigger);
    workspaceDetails.replaceWith(menu);

    const select = document.querySelector('#modelSelect');
    const control = select.closest('.model-control');
    const modelTrigger = document.createElement('button');
    modelTrigger.type = 'button';
    modelTrigger.className = 'float-trigger model-trigger';
    const graphic = control.querySelector('.chat-icon').cloneNode(true);
    const caption = document.createElement('span');
    caption.className = 'model-caption';
    const compactCaption = document.createElement('span');
    compactCaption.className = 'model-compact-caption';
    compactCaption.textContent = '模型';
    modelTrigger.append(graphic, caption, compactCaption);
    const modelMenu = createFloatingControl(modelTrigger);
    modelMenu.classList.add('model-float-menu');
    modelMenu.hidden = true;
    const modelPanel = document.createElement('div');
    modelPanel.className = 'model-menu-panel';
    modelPanel.id = 'modelMenuPanel';
    modelPanel.innerHTML = '<div class="float-menu-heading"><span class="float-menu-caption">选择模型</span><button class="float-trigger float-dismiss" type="button" data-menu-close>关闭</button></div><div class="model-options"></div>';
    modelTrigger.setAttribute('aria-controls', modelPanel.id);
    modelMenu.append(modelPanel);
    control.after(modelMenu);
    const modelOptions = modelPanel.querySelector('.model-options');

    const updateFavorites = window.installModelFavorites?.(modelOptions);

    const heading = modelPanel.querySelector('.float-menu-caption');
    const favorites = modelPanel.querySelector('.model-favorites');
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'maker-back';
    back.textContent = '‹ 返回';
    back.setAttribute('aria-label', '返回模型厂家');
    heading.before(back);
    let group = null;

    function syncModel() {
      modelMenu.hidden = control.hidden;
      modelTrigger.disabled = select.disabled;
      if (modelTrigger.disabled) modelMenu.close();
      const selected = select.selectedOptions[0];
      caption.textContent = selected?.dataset.name || selected?.textContent || '模型';
      modelTrigger.title = selected?.title || caption.textContent;
      modelTrigger.setAttribute('aria-label', '选择模型：' + (selected?.textContent || caption.textContent));
      for (const button of modelOptions.children) {
        const active = button.dataset.maker
          ? selected?.parentElement?.label === button.dataset.maker
          : !!selected && button.dataset.modelValue === select.value;
        button.setAttribute('aria-current', String(active));
      }
    }

    function showLevel(next, focus = false) {
      const previous = group;
      group = next;
      heading.textContent = group?.label || '选择模型';
      back.hidden = !group;
      if (favorites) favorites.hidden = !!group;
      const buttons = Array.from((group || select).children, item => {
        const button = document.createElement('button');
        button.type = 'button';
        if (item.tagName === 'OPTGROUP') {
          button.dataset.maker = item.label;
          button.textContent = item.label;
          const count = document.createElement('small');
          count.textContent = item.children.length;
          count.setAttribute('aria-label', item.children.length + ' 个可选模型');
          button.append(count);
          button.addEventListener('click', event => { event.stopPropagation(); showLevel(item, true); });
        } else {
          button.dataset.modelValue = item.value;
          button.textContent = item.textContent;
          button.title = item.title;
          button.disabled = item.disabled;
        }
        return button;
      });
      modelOptions.replaceChildren(...buttons);
      modelPanel.scrollTop = 0;
      syncModel();
      if (focus) {
        const target = group ? modelOptions.querySelector('[aria-current="true"]')
          : buttons.find(b => b.dataset.maker === previous?.label);
        (target || buttons[0] || back).focus({preventScroll:true});
        if (modelPanel.scrollHeight > modelPanel.clientHeight) document.activeElement.scrollIntoView({block:'nearest'});
      }
    }

    function renderModels() {
      const hadFocus = modelOptions.contains(document.activeElement);
      updateFavorites?.();
      showLevel(null, hadFocus);
    }
    back.onclick = event => { event.stopPropagation(); showLevel(null, true); };
    modelPanel.addEventListener('keydown', event => {
      if (event.key === 'ArrowLeft' && group) {
        event.preventDefault();
        showLevel(null, true);
      } else if (event.key === 'ArrowRight' && event.target.dataset.maker) {
        event.preventDefault();
        event.target.click();
      }
    });
    new MutationObserver(() => {
      if (!modelMenu.open && group) showLevel(null);
    }).observe(modelMenu, {attributes:true, attributeFilter:['open']});

    modelPanel.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button || (!button.hasAttribute('data-model-value') && !button.hasAttribute('data-menu-close'))) return;
      modelMenu.close();
      modelTrigger.focus({ preventScroll: true });
      const value = button.dataset.modelValue;
      if (select.disabled || value === undefined || value === select.value) return;
      select.value = value;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    new MutationObserver(records => {
      if (records.some(record => record.type === 'childList')) renderModels();
      else syncModel();
    }).observe(select, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
    new MutationObserver(syncModel).observe(control, { attributeFilter: ['hidden'] });
    select.addEventListener('change', syncModel);
    renderModels();
    modelMenu.updateComplete.then(() => { control.classList.add('model-control-enhanced'); });
  });
}
