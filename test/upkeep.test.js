import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mailConfig, buildMessage, sendMail } from "../server/mail.js";
import { jobDue, nextDue, hourAt, compareTotals, composeMail } from "../server/upkeep.js";

const H = 3_600_000, now = Date.UTC(2026, 11, 16, 8, 30); // 3:30 am in New York
const due = (age, hourNow, everyHours = 24, atHour = 3) => jobDue({ now, lastAt: now - age * H, everyHours, atHour, hourNow });

test("night jobs wait for their hour, and catch up when the night was missed", () => {
  assert.equal(hourAt(now), 3);
  assert.equal(due(18, 3), true, "yesterday morning's backup: tonight is due");
  assert.equal(due(18, 14), false, "not in the afternoon");
  assert.equal(due(0.5, 3), false, "not twice in the same night");
  assert.equal(due(37, 14), true, "the Mac slept through the night: run when it is back");
  assert.equal(due(160, 3, 168), true);
  assert.equal(due(150, 3, 168), false);
  assert.equal(due(6, 14, 6), true, "more than once a day: plain interval");
  assert.equal(jobDue({ now, lastAt: 0, everyHours: 24, atHour: 3, hourNow: 14 }), true, "never run before");
  assert.equal(hourAt(nextDue({ now: now + 6 * H, lastAt: now, everyHours: 24, atHour: 3 })), 3);
});

test("a restore is judged by its records", () => {
  const t = (n, a) => ({ rows: { contributions: n, local_item: 5000 }, dollars: { contributions: a, local_item: 10 } });
  assert.deepEqual(compareTotals(t(90_000, 1.5), t(90_000, 1.5), t(91_000, 2)), []);
  assert.match(compareTotals(t(90_000, 1.5), t(89_999, 1.5)).join(), /89999 rows after the restore, 90000 in the backup/);
  assert.match(compareTotals(t(90_000, 100), t(90_000, 50)).join(), /\$50 after the restore/);
  assert.match(compareTotals(t(50_000, 1), t(50_000, 1), t(90_000, 1)).join(), /the backup has 50000 rows, the live database 90000/);
  assert.match(compareTotals(t(0, 0), t(0, 0)).join(), /holds no contributions/);
});

test("mail settings: same rules as the other apps", () => {
  const ok = mailConfig({ SMTP_USER: "me@example.com", SMTP_PASSWORD: "abcd efgh ijkl mnop" });
  assert.equal(ok.ready, true);
  assert.equal(ok.password, "abcdefghijklmnop");
  assert.deepEqual([ok.host, ok.port, ok.to], ["smtp.gmail.com", 465, ["me@example.com"]]);
  assert.deepEqual(mailConfig({}).missing, ["SMTP_USER", "SMTP_PASSWORD"]);
  assert.match(mailConfig({ SMTP_USER: "me@example.com", SMTP_PASSWORD: "x", ALERT_EMAIL_TO: "nobody" }).problem, /ALERT_EMAIL_TO/);
  const named = mailConfig({ SMTP_USER: "me@example.com", SMTP_PASSWORD: "x", ALERT_EMAIL_FROM: "FEC, Terminal <fec@example.com>" });
  assert.equal(named.fromAddress, "fec@example.com");
  assert.match(buildMessage(named, { subject: "a\r\nBcc: x@example.com", text: "" }), /^From: "FEC, Terminal" <fec@example\.com>\r\n[\s\S]*\r\nSubject: a Bcc: x@example\.com\r\n/, "a line break cannot add a header");
});

// a mail server that speaks just enough SMTP, on this machine only
function fakeServer({ password = "secret", refuse = [] } = {}) {
  const got = { rcpt: [], data: "" };
  const server = net.createServer((s) => {
    let data = false, buf = "";
    s.write("220 test\r\n");
    s.on("error", () => {});
    s.on("data", (d) => {
      buf += d;
      for (;;) {
        if (data) { const e = buf.indexOf("\r\n.\r\n"); if (e < 0) return; got.data = buf.slice(0, e); buf = buf.slice(e + 5); data = false; s.write("250 queued\r\n"); continue; }
        const e = buf.indexOf("\r\n"); if (e < 0) return;
        const line = buf.slice(0, e); buf = buf.slice(e + 2);
        if (/^EHLO/.test(line)) { s.write("250-test\r\n250-SIZE 100\r\n"); setTimeout(() => s.write("250 AUTH LOGIN PLAIN\r\n"), 5); } // a reply in two pieces
        else if (/^AUTH PLAIN /.test(line)) s.write(Buffer.from(line.slice(11), "base64").toString() === `\0me@example.com\0${password}` ? "235 ok\r\n" : "535 5.7.8 bad credentials\r\n");
        else if (/^RCPT/.test(line)) { got.rcpt.push(line); s.write(refuse.some((r) => line.includes(r)) ? "550 no such user\r\n" : "250 ok\r\n"); }
        else if (line === "DATA") { data = true; s.write("354 go\r\n"); }
        else if (line === "QUIT") s.end("221 bye\r\n");
        else s.write("250 ok\r\n");
      }
    });
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ got, close: () => server.close(), connect: () => net.connect(server.address().port, "127.0.0.1") })));
}

test("an alert email arrives whole; a wrong password and a refused address are explained", async () => {
  const cfg = mailConfig({ SMTP_USER: "me@example.com", SMTP_PASSWORD: "secret", ALERT_EMAIL_TO: "a@example.com, b@example.com" });
  const mail = composeMail([{ subject: "The app stopped unexpectedly and restarted", at: now, detail: "signal SIGBUS — while reading" }]);
  const s = await fakeServer({ refuse: ["b@example.com"] });
  try {
    assert.deepEqual(await sendMail(cfg, mail, { connect: s.connect }), { accepted: 1, refused: 1 });
    assert.match(s.got.data, /Subject: FEC Terminal: The app stopped unexpectedly and restarted/);
    const body = Buffer.from(s.got.data.split("\r\n\r\n")[1], "base64").toString();
    assert.match(body, /Dec 16, 2026, 3:30.AM\nsignal SIGBUS — while reading/);
    await assert.rejects(sendMail({ ...cfg, to: ["b@example.com"] }, mail, { connect: s.connect }), /refused the recipients/);
  } finally { s.close(); }
  const bad = await fakeServer({ password: "other" });
  try { await assert.rejects(sendMail(cfg, mail, { connect: bad.connect }), (e) => /rejected the sign-in/.test(e.message) && !/secret/.test(e.message)); } finally { bad.close(); }
  assert.equal(composeMail([{ subject: "x", at: now }, { subject: "y", at: now }]).subject, "FEC Terminal: 2 problems (y)");
  await assert.rejects(sendMail(mailConfig({}), mail), /SMTP_USER and SMTP_PASSWORD missing/);
});
