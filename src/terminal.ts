import { createInterface, type Interface } from "node:readline";
import { stdin, stdout } from "node:process";

let rl: Interface | undefined;
// Lines can arrive before anyone asks (piped input), so buffer them.
const buffered: string[] = [];
const waiting: Array<(line: string) => void> = [];
let closed = false;

function open() {
  if (rl) return;
  rl = createInterface({ input: stdin, terminal: stdin.isTTY });
  rl.on("line", (line) => {
    const next = waiting.shift();
    if (next) next(line);
    else {
      buffered.push(line);
      // Endless piped input (e.g. `yes y |`) would grow this without limit.
      if (buffered.length >= 200) rl?.pause();
    }
  });
  rl.on("close", () => {
    closed = true;
    while (waiting.length) waiting.shift()!("");
  });
}

// The agent pauses on these prompts; a person answers in the terminal.
export async function ask(prompt: string): Promise<string> {
  open();
  stdout.write(prompt);
  if (buffered.length) {
    const line = buffered.shift()!;
    if (buffered.length < 100) rl?.resume();
    if (!stdin.isTTY) stdout.write(`${line}\n`);
    return line.trim();
  }
  if (closed) {
    stdout.write("\n");
    return "";
  }
  const first = await new Promise<string>((resolve) => waiting.push(resolve));
  // A paste of several lines arrives in one burst: keep it together as one
  // answer instead of letting the extra lines answer the next questions.
  let line = first;
  if (stdin.isTTY) {
    await new Promise((r) => setTimeout(r, 60));
    while (buffered.length) line += `\n${buffered.shift()}`;
  }
  if (!stdin.isTTY) stdout.write(`${line}\n`);
  return line.trim();
}

export function closeTerminal() {
  rl?.close();
  rl = undefined;
}

export const color = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
};
