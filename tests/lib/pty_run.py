"""Runs a command in a pseudo-terminal of a given size, so a suite can drive a full-screen program as a
person's terminal would. Usage: pty_run.py <cols> <rows> <command> [args...]

What arrives on this process's stdin is typed into the terminal; what the program writes to the
terminal comes out on this process's stdout, unchanged. Exits with the program's exit code once it
has exited and its output is drained (128 + the signal for one killed by a signal).
"""
import fcntl
import os
import pty
import select
import struct
import sys
import termios


def main():
    cols, rows, cmd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3:]
    pid, fd = pty.fork()
    if pid == 0:
        fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', rows, cols, 0, 0))
        os.execvp(cmd[0], cmd)
    stdin, stdout = sys.stdin.fileno(), sys.stdout.fileno()
    watch = [fd, stdin]
    status = None
    while True:
        try:
            ready, _, _ = select.select(watch, [], [], 0.05)
        except InterruptedError:
            continue
        if fd in ready:
            try:
                data = os.read(fd, 65536)
            except OSError:
                data = b''
            if not data:
                break
            os.write(stdout, data)
        if stdin in ready:
            data = os.read(stdin, 65536)
            if data:
                os.write(fd, data)
            else:
                watch.remove(stdin)
        if status is None:
            done, st = os.waitpid(pid, os.WNOHANG)
            if done:
                status = st
    if status is None:
        _, status = os.waitpid(pid, 0)
    sys.exit(os.waitstatus_to_exitcode(status) if os.WIFEXITED(status) else 128 + os.WTERMSIG(status))


main()
