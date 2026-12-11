const paths = {
  terminal: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  settings: '<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3"/><circle cx="15" cy="17" r="3"/>',
  studio: '<path d="M3 10 12 3l9 7v10H3Z"/><path d="M9 20v-7h6v7M3 10h18"/>',
  desk: '<rect x="5" y="3" width="14" height="10" rx="1"/><path d="M12 13v4M8 17h8M2 20h20M4 20v2M20 20v2"/>',
  server: '<rect x="4" y="2" width="16" height="20" rx="2"/><path d="M4 9h16M4 15h16M8 6h1M8 12h1M8 18h1M13 6h3M13 12h3M13 18h3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  minus: '<path d="M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  plug: '<path d="M8 2v5M16 2v5M6 7h12v3a6 6 0 0 1-12 0ZM12 16v6"/>',
  home: '<path d="m3 11 9-8 9 8M5 10v10h14V10M9 20v-6h6v6"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M3 6h1M3 12h1M3 18h1"/>',
  focus: '<path d="M3 8V3h5M16 3h5v5M21 16v5h-5M8 21H3v-5"/><circle cx="12" cy="12" r="3"/>',
  send: '<path d="m21 3-7 18-4-7-7-4ZM10 14 21 3"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  user: '<circle cx="12" cy="7" r="4"/><path d="M4 21v-3a8 6 0 0 1 16 0v3"/>',
  'arrow-up': '<path d="M12 19V5m-6 6 6-6 6 6"/>',
  'arrow-down': '<path d="M12 5v14m6-6-6 6-6-6"/>',
  'arrow-right': '<path d="M5 12h14m-6-6 6 6-6 6"/>',
  'chevron-left': '<path d="m15 6-6 6 6 6"/>',
  'chevron-right': '<path d="m9 6 6 6-6 6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  pause: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9v6M14.5 9v6"/>',
  play: '<circle cx="12" cy="12" r="9"/><path d="m10 8 6 4-6 4Z"/>',
  expand: '<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M8 21H3v-5"/>',
  sparkles: '<path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5ZM20 2v4M18 4h4"/>',
  leaf: '<path d="M20 3C4 1 1 10 6 17c7 5 16 2 14-14ZM4 21 16 9"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  folder: '<path d="M3 7V4h7l2 3h9v13H3Z"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  shield: '<path d="m12 2 8 3v6c0 5-4 9-8 11-4-2-8-6-8-11V5ZM8 11l3 3 5-5"/>',
  more: '<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>',
  paperclip: '<path d="m20 11-8.5 8.5a6 6 0 0 1-8.5-8.5L12 2a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.3-8.3"/>',
  image: '<rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="8.5" cy="9" r="1.5"/><path d="m21 15-5-5L5 20"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/>',
  file: '<path d="M6 2h8l4 4v16H6Z"/><path d="M14 2v5h5M9 12h6M9 16h6"/>',
  pin: '<path d="m9 3 6 2-1 5 4 4-7 1-3 6-1-7-4-2 4-5Z"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3"/>',
  edit: '<path d="M4 20h4L20 8l-4-4L4 16v4Z"/><path d="m13.5 6.5 4 4"/>',
  branch: '<circle cx="6" cy="5" r="2"/><circle cx="18" cy="7" r="2"/><circle cx="6" cy="19" r="2"/><path d="M6 7v10M8 12h5a5 5 0 0 0 5-5"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M7 7l1 14h8l1-14M10 11v6M14 11v6"/>',
  eye: '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.5"/>',
  archive: '<rect x="3" y="4" width="18" height="5" rx="1"/><path d="M5 9v11h14V9M9 13h6"/>',
  hand: '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5a1.5 1.5 0 0 1 3 0V11m0-3.5a1.5 1.5 0 0 1 3 0V12m0-2.5a1.5 1.5 0 0 1 3 0V15a6 6 0 0 1-6 6h-1.2a5 5 0 0 1-3.7-1.7L4.7 14a1.6 1.6 0 0 1 2.4-2.1L8 13"/>',
};

export const find = id => document.getElementById(id);

export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined && text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function icon(name) {
  const holder = document.createElement('span');
  holder.innerHTML = `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${paths[name] || paths.studio}</svg>`;
  return holder.firstElementChild;
}

export function hydrateIcons(root = document) {
  for (const node of root.querySelectorAll('[data-icon]')) node.replaceChildren(icon(node.dataset.icon));
}

export function button(label, className, action, iconName) {
  const node = element('button', undefined, className);
  node.type = 'button';
  if (iconName) node.append(icon(iconName));
  if (label) node.append(document.createTextNode(label));
  if (action) node.addEventListener('click', action);
  return node;
}

export function confirmAction({ title, body, confirmLabel = '确认', cancelLabel = '取消', danger = false }) {
  return new Promise(resolve => {
    const previousFocus = document.activeElement;
    const backdrop = element('div', undefined, 'confirm-backdrop');
    const dialog = element('div', undefined, 'confirm-dialog');
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-label', title);
    const heading = element('h3', title);
    const description = element('p', body, 'confirm-dialog-copy');
    const actions = element('div', undefined, 'confirm-dialog-actions');
    let closed = false;
    const close = answer => {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', keydown, true);
      backdrop.remove();
      previousFocus?.focus?.({ preventScroll: true });
      resolve(answer);
    };
    const cancel = button(cancelLabel, 'button subtle', () => close(false));
    const submit = button(confirmLabel, `button ${danger ? 'danger' : 'primary'}`, () => close(true));
    actions.append(cancel, submit);
    dialog.append(heading, description, actions);
    backdrop.append(dialog);
    const keydown = event => {
      if (event.key === 'Escape') { event.preventDefault(); close(false); return; }
      if (event.key !== 'Tab') return;
      event.preventDefault();
      const target = event.shiftKey ? (document.activeElement === cancel ? submit : cancel) : (document.activeElement === submit ? cancel : submit);
      target.focus({ preventScroll: true });
    };
    backdrop.addEventListener('pointerdown', event => { if (event.target === backdrop) close(false); });
    document.addEventListener('keydown', keydown, true);
    document.body.append(backdrop);
    submit.focus({ preventScroll: true });
  });
}
