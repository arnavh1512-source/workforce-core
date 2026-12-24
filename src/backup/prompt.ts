import { createInterface } from "node:readline";
import { Writable } from "node:stream";
import { BackupError } from "./format.ts";

/** Questions at the keyboard. A passphrase is only ever typed there: never an argument, a variable or a pipe. */
function question(text: string, hidden: boolean): Promise<string> {
  if (!process.stdin.isTTY) throw new BackupError("this must be typed at a keyboard: run it in a terminal yourself");
  let muted = false;
  const output = new Writable({
    write(chunk, _enc, done) {
      if (!muted) process.stdout.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  return new Promise((resolve, reject) => {
    rl.on("SIGINT", () => { rl.close(); reject(new BackupError("stopped")); });
    rl.question(text, (answer) => {
      rl.close();
      if (hidden) process.stdout.write("\n");
      resolve(answer);
    });
    muted = hidden;
  });
}
export const ask = (text: string) => question(text, false);
export const askHidden = (text: string) => question(text, true);
