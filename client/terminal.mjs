import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import './terminal.css';
import { element, button } from './ui.mjs';

export function mountTerminal(target, projectId, { api }) {
  const shell = element('section', undefined, 'workspace-terminal');
  const toolbar = element('div', undefined, 'terminal-toolbar');
  const status = element('span', '连接中…', 'terminal-status'); status.setAttribute('role', 'status');
  const screen = element('div', undefined, 'terminal-screen'); screen.setAttribute('aria-label', '项目终端');
  const terminal = new Terminal({ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 13, cursorBlink: true, scrollback: 2000, theme: { background: '#18232d', foreground: '#d9e2e9', cursor: '#d9e2e9', selectionBackground: '#47708c' } });
  const fit = new FitAddon(); terminal.loadAddon(fit);
  let socket;
  let ready = false;
  let connecting = false;
  let disposed = false;
  let available = true;
  let attempt = 0;
  let frame;
  let workspaceId;
  const size = () => {
    if (ready && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'resize', cols: Math.max(20, Math.min(400, terminal.cols)), rows: Math.max(5, Math.min(160, terminal.rows)) }));
  };
  const measure = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => { if (!disposed && screen.clientWidth > 0 && screen.clientHeight > 0) fit.fit(); });
  };
  const sync = () => { reconnect.disabled = connecting || ready || !available; stop.disabled = !connecting && !ready; };
  const end = () => {
    attempt += 1;
    connecting = false; ready = false;
    socket?.close(); socket = undefined;
    status.textContent = '已结束'; sync();
  };
  const connect = async () => {
    if (disposed || connecting || ready || !available) return;
    const currentAttempt = ++attempt;
    connecting = true; status.textContent = '连接中…'; sync();
    try {
      await api(`/api/projects/${projectId}/terminal`);
      if (disposed || !connecting || currentAttempt !== attempt) return;
      const address = new URL(`/api/projects/${projectId}/terminal`, location.href); address.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
      const current = new WebSocket(address); current.binaryType = 'arraybuffer'; socket = current;
      current.onmessage = event => {
        if (disposed || socket !== current) return;
        if (event.data instanceof ArrayBuffer) {
          terminal.write(new Uint8Array(event.data), () => { if (!disposed && socket === current && current.readyState === WebSocket.OPEN) current.send(JSON.stringify({ type: 'ack', bytes: event.data.byteLength })); });
          return;
        }
        const message = JSON.parse(event.data);
        if (message.type === 'ready') { ready = true; connecting = false; status.textContent = '/workspace/repos'; sync(); measure(); size(); terminal.focus(); }
        else if (message.type === 'error') { status.textContent = message.error; terminal.writeln(`\r\n${message.error}`); }
        else if (message.type === 'exit') { status.textContent = `已退出${message.code === null ? '' : ` · ${message.code}`}`; if (message.error) terminal.writeln(`\r\n${message.error}`); }
      };
      current.onclose = () => { if (socket !== current || disposed) return; ready = false; connecting = false; socket = undefined; if (status.textContent === '/workspace/repos' || status.textContent === '连接中…') status.textContent = '连接已关闭'; sync(); };
      current.onerror = () => { if (socket === current && !disposed) status.textContent = '连接失败，请重新连接'; };
    } catch (error) { if (!disposed && currentAttempt === attempt) { connecting = false; status.textContent = error.message; sync(); } }
  };
  const reconnect = button('重新连接', 'button subtle small', connect);
  const stop = button('结束终端', 'button subtle small', end);
  toolbar.append(status, reconnect, stop);
  shell.append(toolbar, screen, element('div', 'Ctrl+C 中断 · Ctrl+L 清屏', 'terminal-shortcuts'));
  target.replaceChildren(shell);
  terminal.open(screen);
  terminal.onData(data => {
    if (!ready || socket?.readyState !== WebSocket.OPEN) return;
    let chunk = '';
    for (const character of data) {
      chunk += character;
      if (chunk.length >= 2000) { socket.send(JSON.stringify({ type: 'input', data: chunk })); chunk = ''; }
    }
    if (chunk) socket.send(JSON.stringify({ type: 'input', data: chunk }));
  });
  terminal.onResize(size);
  terminal.attachCustomKeyEventHandler(event => {
    if (event.type === 'keydown' && (event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'c' && terminal.hasSelection()) {
      navigator.clipboard?.writeText(terminal.getSelection()).catch(() => {}); return false;
    }
    return true;
  });
  const observer = new ResizeObserver(measure); observer.observe(screen);
  measure(); connect();
  return {
    connected: () => ready || connecting,
    update(item) {
      available = item.workspace?.status === 'ready' && item.workspace?.setupStatus !== 'running' && !item.project.archived && !item.workspace.rebuildRequired && !item.workspace.restoreRequired;
      if (!available || workspaceId && workspaceId !== item.workspace.id) end();
      workspaceId = item.workspace.id;
      sync(); measure();
    },
    focus() { if (screen.clientWidth && !screen.closest('[inert]')) terminal.focus(); measure(); },
    dispose() { disposed = true; end(); cancelAnimationFrame(frame); observer.disconnect(); terminal.dispose(); },
  };
}
