import { mkdir, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { createInterface } from "node:readline";
import { hashPassword, OperatorFile } from "../console/auth.ts";

/**
 * Create or replace the console's single operator account. Reads the username
 * and password from the terminal (the password is not echoed) and writes only
 * an scrypt hash, mode 0600, outside the repository.
 * Usage: pnpm console:passwd [username]   (file: WF_CONSOLE_OPERATOR_FILE or ~/.workforce/console-operator.json)
 */
const file = resolve(process.env.WF_CONSOLE_OPERATOR_FILE ?? join(homedir(), ".workforce", "console-operator.json"));
const repo = resolve(import.meta.dirname, "../../../..");
if (!relative(repo, file).startsWith("..")) {
  console.error(`refusing to write the operator file inside the repository (${file}); choose a path outside it`);
  process.exit(2);
}

async function ask(question: string, hidden: boolean): Promise<string> {
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY ?? false });
  if (hidden && process.stdin.isTTY) {
    (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = (s: string) => {
      if (s.includes(question)) process.stdout.write(question);
    };
  }
  return new Promise((done) => rl.question(question, (a) => {
    rl.close();
    if (hidden && process.stdin.isTTY) process.stdout.write("\n");
    done(a);
  }));
}

const username = process.argv[2] ?? (await ask("Operator username: ", false));
const password = await ask("Password (at least 12 characters, not shown): ", true);
const again = process.stdin.isTTY ? await ask("Repeat the password: ", true) : password;
if (password !== again) {
  console.error("the passwords differ; nothing was written");
  process.exit(1);
}
const record = OperatorFile.parse({ username, passwordHash: await hashPassword(password) });
await mkdir(dirname(file), { recursive: true, mode: 0o700 });
const tmp = `${file}.tmp`;
await writeFile(tmp, JSON.stringify(record, null, 2) + "\n", { mode: 0o600 });
await rename(tmp, file);
console.log(`operator ${username} written to ${file} (password hash only)`);
