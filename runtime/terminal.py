import base64
import errno
import fcntl
import json
import os
import pty
import select
import signal
import struct
import sys
import termios
import time


def session_processes(session):
    processes = []
    for name in os.listdir('/proc'):
        if not name.isdigit():
            continue
        try:
            with open('/proc/' + name + '/stat') as status:
                fields = status.read().rsplit(')', 1)[1].split()
            if int(fields[3]) == session:
                processes.append(int(name))
        except (OSError, ValueError, IndexError):
            pass
    return processes


def terminate(session):
    for kind in (signal.SIGHUP, signal.SIGKILL):
        for process in session_processes(session):
            try:
                os.kill(process, kind)
            except ProcessLookupError:
                pass
        if kind == signal.SIGHUP:
            time.sleep(0.15)


def resize(descriptor, columns, rows):
    if type(columns) is not int or type(rows) is not int or not 20 <= columns <= 400 or not 5 <= rows <= 160:
        raise ValueError('Invalid terminal size')
    fcntl.ioctl(descriptor, termios.TIOCSWINSZ, struct.pack('HHHH', rows, columns, 0, 0))


def main():
    child, descriptor = pty.fork()
    if child == 0:
        os.environ.update(TERM='xterm-256color', COLORTERM='truecolor', HISTFILE='/dev/null', PS1=r'\w \$ ')
        os.execv('/bin/bash', ['bash', '--noprofile', '--norc', '-i'])
    resize(descriptor, 80, 24)
    os.set_blocking(descriptor, False)
    protocol = b''
    pending = b''
    status = None
    try:
        while True:
            readable, writable, _ = select.select([0, descriptor], [descriptor] if pending else [], [])
            if 0 in readable:
                incoming = os.read(0, 16384)
                if not incoming:
                    break
                protocol += incoming
                if len(protocol) > 131072:
                    raise ValueError('Terminal input too large')
                while b'\n' in protocol:
                    line, protocol = protocol.split(b'\n', 1)
                    message = json.loads(line)
                    if message['type'] == 'input':
                        pending += base64.b64decode(message['data'], validate=True)
                        if len(pending) > 131072:
                            raise ValueError('Terminal input too large')
                    elif message['type'] == 'resize':
                        resize(descriptor, message['cols'], message['rows'])
                    else:
                        raise ValueError('Invalid terminal message')
            if descriptor in writable:
                try:
                    pending = pending[os.write(descriptor, pending):]
                except BlockingIOError:
                    pass
            if descriptor in readable:
                try:
                    output = os.read(descriptor, 16384)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    break
                if not output:
                    break
                sys.stdout.buffer.write(output)
                sys.stdout.buffer.flush()
            if status is None:
                exited, result = os.waitpid(child, os.WNOHANG)
                if exited:
                    status = result
    finally:
        terminate(child)
        os.close(descriptor)
        if status is None:
            _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status)


if __name__ == '__main__':
    try:
        code = main()
        sys.exit(code if code >= 0 else 128 - code)
    except (ValueError, KeyError, TypeError, json.JSONDecodeError):
        sys.stderr.write('Invalid terminal protocol\n')
        sys.exit(1)
