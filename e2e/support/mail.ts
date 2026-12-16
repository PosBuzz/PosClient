import { expect } from "@playwright/test";

/** Mailpit, the local mail catcher of the e2e stack (docker-compose.e2e.yml). Two-step login codes are read from here. */
const MAILPIT = "http://localhost:58025/api/v1";

type Summary = { ID: string; Subject: string; Created: string };

async function mailTo(address: string): Promise<Summary[]> {
  const response = await fetch(`${MAILPIT}/search?query=${encodeURIComponent(`to:${address}`)}`);
  expect(response.ok, `Mailpit search: ${response.status}`).toBe(true);
  return ((await response.json()) as { messages: Summary[] }).messages ?? [];
}

/** How many messages the address has received so far; take it before the step that sends a code. */
export async function mailCount(address: string): Promise<number> {
  return (await mailTo(address)).length;
}

/** Waits for a new message to `address` (beyond `seen`) that carries a 6-digit code and returns the code. */
export async function nextCode(address: string, seen: number): Promise<string> {
  let code = "";
  await expect
    .poll(
      async () => {
        const messages = await mailTo(address);
        if (messages.length <= seen) return "";
        const newest = messages[0]; // Mailpit lists newest first
        const text = ((await (await fetch(`${MAILPIT}/message/${newest.ID}`)).json()) as { Text: string }).Text;
        code = /\b(\d{6})\b/.exec(text)?.[1] ?? "";
        return code;
      },
      { message: `a code mailed to ${address}`, timeout: 20000 },
    )
    .toMatch(/^\d{6}$/);
  return code;
}
