export function composerKeyAction(event, composing = false, recentlyComposed = false) {
  if (event.defaultPrevented || composing || event.isComposing || event.keyCode === 229) return 'none';
  if (event.key === 'Escape') return 'blur';
  if (event.key !== 'Enter') return 'none';
  if (recentlyComposed || event.repeat) return 'suppress';
  if (event.shiftKey || event.altKey) return 'newline';
  return 'send';
}

export function composerSlashQuery(value, caret = value.length) {
  if (caret !== value.length) return null;
  const match = value.match(/^\/([^\s/]*)$/);
  return match ? match[1] : null;
}

export function filterComposerItems(items, query = '') {
  const needle = query.trim().toLocaleLowerCase('zh-CN');
  if (!needle) return items;
  return items.filter(item => [item.label, item.hint, ...(item.keywords || [])]
    .filter(Boolean).some(value => String(value).toLocaleLowerCase('zh-CN').includes(needle)));
}

export function moveComposerSelection(index, direction, length) {
  if (!length) return 0;
  return (index + direction + length) % length;
}

export function mountComposer(form, input, send, options = {}) {
  let available = false;
  let composing = false;
  let compositionEndedAt = -Infinity;
  let measurement = '';
  const resize = () => {
    if (form.hidden || !input.clientWidth) return;
    const maximum = Math.max(28, Math.min(152, form.parentElement.clientHeight * 0.45 - 64));
    const signature = JSON.stringify([input.value, input.clientWidth, maximum]);
    if (signature === measurement) return;
    measurement = signature;
    input.style.height = '0px';
    input.style.height = `${Math.min(maximum, Math.max(28, input.scrollHeight))}px`;
  };
  const sync = () => {
    if (!options.isBusy?.()) send.disabled = !available || composing || input.disabled || options.canSend?.() === false || !(input.value.trim() || options.hasContent?.());
    resize();
  };
  input.addEventListener('input', sync);
  input.addEventListener('compositionstart', () => { composing = true; sync(); });
  input.addEventListener('compositionend', () => { composing = false; compositionEndedAt = performance.now(); sync(); });
  input.addEventListener('keydown', event => {
    if (composing || event.isComposing || event.keyCode === 229) { event.stopPropagation(); return; }
    if (options.onKeyDown?.(event)) { event.preventDefault(); event.stopPropagation(); return; }
    const action = composerKeyAction(event, composing, performance.now() - compositionEndedAt < 80);
    if (action === 'none' || action === 'newline') return;
    event.preventDefault(); event.stopPropagation();
    if (action === 'send' && !send.disabled && (!options.isBusy?.() || options.canSubmitWhileBusy?.())) form.requestSubmit(send);
    if (action === 'blur') input.blur();
  });
  const observer = new ResizeObserver(resize);
  observer.observe(form.parentElement);
  observer.observe(input);
  sync();
  return {
    sync,
    setAvailable(value) { available = value; sync(); },
    dispose() { observer.disconnect(); },
  };
}
