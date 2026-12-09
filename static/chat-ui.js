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

  menu.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (menu.open && !menu.contains(document.activeElement)) menu.close();
    });
  });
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

    function syncModel() {
      modelMenu.hidden = control.hidden;
      modelTrigger.disabled = select.disabled;
      if (modelTrigger.disabled) modelMenu.open = false;
      caption.textContent = select.selectedOptions[0]?.textContent || '模型';
      modelTrigger.setAttribute('aria-label', '选择模型：' + caption.textContent);
      for (const button of modelOptions.children) {
        button.setAttribute('aria-current', String(select.selectedIndex >= 0 && button.dataset.modelValue === select.value));
      }
    }

    function renderModels() {
      const focusedValue = modelOptions.contains(document.activeElement) ? document.activeElement.dataset.modelValue : null;
      const buttons = Array.from(select.options, option => {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.modelValue = option.value;
        button.textContent = option.textContent;
        button.disabled = option.disabled;
        return button;
      });
      modelOptions.replaceChildren(...buttons);
      syncModel();
      if (focusedValue !== null) {
        const focused = buttons.find(button => button.dataset.modelValue === focusedValue && !button.disabled);
        (focused || modelTrigger).focus();
      }
    }

    modelPanel.addEventListener('click', event => {
      const button = event.target.closest('button');
      if (!button) return;
      modelMenu.close();
      modelTrigger.focus({ preventScroll: true });
      if (!button.hasAttribute('data-model-value')) return;
      select.value = button.dataset.modelValue;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    new MutationObserver(renderModels).observe(select, { childList: true, subtree: true });
    new MutationObserver(syncModel).observe(control, { attributeFilter: ['hidden'] });
    new MutationObserver(syncModel).observe(select, { attributeFilter: ['disabled'] });
    select.addEventListener('change', syncModel);
    renderModels();
    modelMenu.updateComplete.then(() => { control.classList.add('model-control-enhanced'); });
  });
}
