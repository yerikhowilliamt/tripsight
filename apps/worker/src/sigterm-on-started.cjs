// Loaded with --require by the SIGTERM test. It sends SIGTERM to the process in the same tick in which the
// start line is handed to the file system: the earliest moment a supervisor that waits for that line can send
// it. pino's stdout stream calls fs.write (or fs.writeSync) before the next statement of main.ts runs.
const fs = require('node:fs');

const MARK = '"msg":"worker started"';
for (const name of ['write', 'writeSync']) {
  const original = fs[name];
  fs[name] = function (fd, buffer, ...rest) {
    const result = original.call(this, fd, buffer, ...rest);
    if (fd === 1 && String(buffer).includes(MARK)) process.kill(process.pid, 'SIGTERM');
    return result;
  };
}
