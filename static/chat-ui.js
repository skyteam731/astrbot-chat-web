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

function createFloatingControl(trigger) {
  const menu = document.createElement('cgo-dropdown');
  menu.className = 'chat-float-menu';
  trigger.slot = 'trigger';
  trigger.setAttribute('aria-expanded', 'false');
  menu.append(trigger);

  function items() {
    return Array.from(menu.querySelectorAll('button:not([slot]):not(:disabled)'));
  }

  menu.addEventListener('keydown', event => {
    if (event.key === 'Escape' && menu.open) {
      event.preventDefault();
      event.stopPropagation();
      menu.close();
      trigger.focus();
      return;
    }
    if (event.target === trigger && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
      event.preventDefault();
      menu.show();
      menu.updateComplete.then(() => items().at(event.key === 'ArrowDown' ? 0 : -1)?.focus());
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

  menu.addEventListener('click', event => {
    if (items().includes(event.target)) trigger.focus();
  });
  menu.addEventListener('focusout', () => {
    queueMicrotask(() => {
      if (menu.open && !menu.contains(document.activeElement)) menu.close();
    });
  });
  new MutationObserver(() => {
    trigger.setAttribute('aria-expanded', String(menu.open));
    if (menu.hidden) menu.open = false;
  }).observe(menu, { attributes: true, attributeFilter: ['open', 'hidden'] });
  return menu;
}

if (window.customElements && HTMLElement.prototype.showPopover) {
  customElements.whenDefined('cgo-dropdown').then(() => {
    const details = document.querySelector('#chatMenu');
    const summary = details.querySelector('summary');
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.className = summary.className;
    trigger.setAttribute('aria-label', summary.getAttribute('aria-label'));
    trigger.title = summary.title;
    trigger.append(...summary.childNodes);

    const menu = createFloatingControl(trigger);
    menu.id = details.id;
    menu.hidden = details.hidden;
    const options = details.querySelectorAll('button');
    for (const option of options) {
      const icon = document.createElement('cgo-icon');
      icon.setAttribute('name', option.dataset.menuIcon);
      icon.setAttribute('size', '17');
      icon.setAttribute('color-mode', 'mono');
      icon.setAttribute('aria-hidden', 'true');
      // The chat controller rewrites the pin/archive labels in place.
      option.before(icon);
      const item = document.createElement('div');
      item.className = 'chat-menu-option';
      item.append(icon, option);
      menu.append(item);
    }
    details.replaceWith(menu);

    const select = document.querySelector('#modelSelect');
    const control = select.closest('.model-control');
    const modelTrigger = document.createElement('button');
    modelTrigger.type = 'button';
    modelTrigger.className = 'float-trigger model-trigger';
    const graphic = control.querySelector('.chat-icon').cloneNode(true);
    const caption = document.createElement('span');
    const chevron = document.createElement('cgo-icon');
    chevron.setAttribute('name', 'chevron-down');
    chevron.setAttribute('size', '14');
    chevron.setAttribute('aria-hidden', 'true');
    modelTrigger.append(graphic, caption, chevron);
    const modelMenu = createFloatingControl(modelTrigger);
    modelMenu.classList.add('model-float-menu');
    modelMenu.hidden = true;
    control.after(modelMenu);

    function syncModel() {
      modelMenu.hidden = control.hidden;
      modelTrigger.disabled = select.disabled;
      if (modelTrigger.disabled) modelMenu.open = false;
      caption.textContent = select.selectedOptions[0]?.textContent || '选择模型';
      modelTrigger.setAttribute('aria-label', '选择模型：' + caption.textContent);
      for (const button of modelMenu.querySelectorAll('button[data-model-value]')) {
        button.setAttribute('aria-current', String(select.selectedIndex >= 0 && button.dataset.modelValue === select.value));
      }
    }

    function renderModels() {
      modelMenu.querySelectorAll('button[data-model-value]').forEach(button => button.remove());
      for (const option of select.options) {
        const button = document.createElement('button');
        button.type = 'button';
        button.dataset.modelValue = option.value;
        button.textContent = option.textContent;
        button.disabled = option.disabled;
        button.addEventListener('click', () => {
          select.value = option.value;
          select.dispatchEvent(new Event('change', { bubbles: true }));
          syncModel();
        });
        modelMenu.append(button);
      }
      syncModel();
    }
    new MutationObserver(renderModels).observe(select, { childList: true, subtree: true });
    new MutationObserver(syncModel).observe(control, { attributeFilter: ['hidden'] });
    new MutationObserver(syncModel).observe(select, { attributeFilter: ['disabled'] });
    select.addEventListener('change', syncModel);
    renderModels();
    modelMenu.updateComplete.then(() => { control.classList.add('model-control-enhanced'); });
  });
}
