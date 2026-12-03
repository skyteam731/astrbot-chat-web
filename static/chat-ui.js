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
