// packages/stdin-text — read all of standard input, synchronously, from a pipe
// whose writer is still running.
//
// WHY. `readFileSync(0)` reads a blocking stdin to its end, but fails at once
// with EAGAIN when stdin has been switched to non-blocking — and anything that
// touches `process.stdin` does that, including the ESM line
// `import process from "node:process"`, which reads every property of the
// process object (stdin among them) to build the module. A slow writer on the
// other end of the pipe then loses the race: the reader fails with "EAGAIN:
// resource temporarily unavailable, read" while the writer is still working,
// and the writer dies of EPIPE. This reads chunk by chunk, waits briefly on EAGAIN, and stops
// only at end of input.

import { readSync } from "node:fs";

const CHUNK = 64 * 1024;
const WAIT_MS = 10;
const pause = new Int32Array(new SharedArrayBuffer(4));

/** Every byte on fd 0 up to end of input, decoded as UTF-8 once at the end so
 *  a character split across two reads stays whole. */
export function readStdinText(fd = 0): string {
  const parts: Buffer[] = [];
  const buf = Buffer.alloc(CHUNK);
  for (;;) {
    let n: number;
    try {
      n = readSync(fd, buf, 0, CHUNK, null);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        Atomics.wait(pause, 0, 0, WAIT_MS);
        continue;
      }
      // A closed stdin reads as no input, as readFileSync(0) gives "" for /dev/null.
      if (code === "EOF") break;
      throw e;
    }
    if (n === 0) break;
    parts.push(Buffer.from(buf.subarray(0, n)));
  }
  return Buffer.concat(parts).toString("utf8");
}
