import { mkdtempSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { Mailer } from "../src/services/mail.ts";

/** A minimal SMTP server that keeps each message's raw data. */
function fakeSmtp() {
  const messages: string[] = [];
  const server = createServer((socket) => {
    let data: string | null = null;
    let buffer = "";
    socket.write("220 fake ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (data !== null) {
        const end = buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        messages.push(buffer.slice(0, end));
        buffer = buffer.slice(end + 5);
        data = null;
        socket.write("250 queued\r\n");
      }
      let nl;
      while (data === null && (nl = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const cmd = line.slice(0, 4).toUpperCase();
        if (cmd === "EHLO" || cmd === "HELO") socket.write("250 fake\r\n");
        else if (cmd === "DATA") {
          data = "";
          socket.write("354 go ahead\r\n");
        } else if (cmd === "QUIT") socket.end("221 bye\r\n");
        else socket.write("250 ok\r\n");
      }
    });
  });
  return { server, messages };
}

describe("mail over SMTP", async () => {
  const { server, messages } = fakeSmtp();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  afterAll(() => server.close());

  it("turns off Mailgun's open and click tracking", async () => {
    const port = (server.address() as AddressInfo).port;
    const mailer = new Mailer(mkdtempSync(join(tmpdir(), "smd-mail-")), { host: "127.0.0.1", port, secure: false, from: "Signed.md <no-reply@example.com>" });
    await mailer.send({ to: "someone@example.com", subject: "NDA – ready for your signature", text: "Hello", html: "<p>Hello</p>" });
    expect(messages).toHaveLength(1);
    expect(messages[0]).toMatch(/^X-Mailgun-Track: no$/m);
  });
});
