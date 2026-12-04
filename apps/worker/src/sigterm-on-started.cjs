// Loaded with --require by the SIGTERM test. It sends SIGTERM to the process from inside the logger call that
// writes the start line: the earliest moment a supervisor that waits for that line can send it, whatever pino
// still holds in its buffer. Replacing process.stdout.write makes pino log to process.stdout directly instead
// of through its own buffered stream, so the write below runs inside logger.log.
const write = process.stdout.write;
process.stdout.write = function (chunk, ...rest) {
  const result = write.call(this, chunk, ...rest);
  if (String(chunk).includes('"msg":"worker started"')) process.kill(process.pid, 'SIGTERM');
  return result;
};
