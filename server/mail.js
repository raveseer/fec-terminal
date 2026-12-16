// Sends the app's own trouble reports by email. Same settings as the owner's other Docker apps:
//
//   SMTP_USER, SMTP_PASSWORD   the sending account and its app password (Gmail shows it with
//                              spaces; they are ignored)
//   ALERT_EMAIL_TO             who gets the mail, comma separated; blank = SMTP_USER
//   ALERT_EMAIL_FROM           optional, e.g. FEC Terminal <you@gmail.com>
//   SMTP_HOST, SMTP_PORT       smtp.gmail.com and 465 unless set (465 = TLS from the first byte,
//                              any other port = STARTTLS)
//
// A small client over node:tls rather than a package: it only ever sends one plain-text message to
// one server. The password is never sent over an unencrypted connection and never appears in an
// error message.
import net from "node:net";
import tls from "node:tls";
import crypto from "node:crypto";

const ADDRESS = /^[^\s@<>,;"]+@[^\s@<>,;"]+$/;
const STEP_TIMEOUT_MS = 20_000;
const oneLine = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

export function mailConfig(env = process.env) {
  const get = (k) => String(env[k] || "").trim();
  const user = get("SMTP_USER"), password = get("SMTP_PASSWORD").replace(/\s+/g, "");
  const to = get("ALERT_EMAIL_TO").split(",").map((a) => a.trim()).filter(Boolean);
  const from = get("ALERT_EMAIL_FROM") || user;
  const named = from.match(/^(.*)<([^>]+)>$/);
  const port = Number(get("SMTP_PORT"));
  const cfg = { host: get("SMTP_HOST") || "smtp.gmail.com", port: port > 0 ? port : 465, user, password, to: to.length ? to : user ? [user] : [],
    fromName: oneLine(named ? named[1].replace(/"/g, "") : "") || "FEC Terminal", fromAddress: oneLine(named ? named[2] : from) };
  const missing = [...(user ? [] : ["SMTP_USER"]), ...(password ? [] : ["SMTP_PASSWORD"])];
  let problem = null;
  if (!missing.length) {
    if (cfg.to.some((a) => !ADDRESS.test(a))) problem = "ALERT_EMAIL_TO has an entry that is not an email address";
    else if (!ADDRESS.test(cfg.fromAddress)) problem = "ALERT_EMAIL_FROM is not an email address (set it when SMTP_USER is not one)";
  }
  return { ...cfg, missing, problem, ready: !missing.length && !problem };
}

const encodeHeader = (s) => (/^[\x20-\x7e]*$/.test(s) ? s : (s.match(/[\s\S]{1,10}/gu) || []).map((part) => `=?UTF-8?B?${Buffer.from(part).toString("base64")}?=`).join("\r\n "));

export function buildMessage(cfg, { subject, text }) {
  const name = /^[A-Za-z0-9 ]*$/.test(cfg.fromName) ? cfg.fromName : /^[\x20-\x7e]*$/.test(cfg.fromName) ? `"${cfg.fromName.replace(/[\\"]/g, "")}"` : encodeHeader(cfg.fromName);
  return [
    `From: ${name} <${cfg.fromAddress}>`,
    `To: ${cfg.to.join(", ")}`,
    `Subject: ${encodeHeader(oneLine(subject).slice(0, 180))}`,
    `Date: ${new Date().toUTCString().replace("GMT", "+0000")}`,
    `Message-ID: <${crypto.randomUUID()}@fec-terminal>`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: base64", // also keeps lines short and free of leading dots
    "",
    (Buffer.from(`${String(text ?? "").trimEnd()}\n`).toString("base64").match(/.{1,76}/g) || []).join("\r\n"),
  ].join("\r\n");
}

// One SMTP conversation. `connect` is for tests; in use the connection is always encrypted before
// the password is sent.
async function session(cfg, work, { connect = null, tlsOptions = {} } = {}) {
  let sock, buffer = "", waiting = null, failure = null;
  const fail = (e) => { failure = failure || e; if (waiting) { const w = waiting; waiting = null; w.reject(failure); } };
  const pump = () => {
    const m = buffer.match(/^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\r?\n/); // a reply ends at the first line without a dash
    if (m && waiting) { buffer = buffer.slice(m[0].length); const w = waiting; waiting = null; w.resolve({ code: Number(m[1]), text: m[0] }); }
  };
  const attach = (s) => {
    sock = s;
    s.setTimeout(STEP_TIMEOUT_MS, () => { fail(Object.assign(new Error("timed out"), { network: true })); s.destroy(); });
    s.on("data", (d) => { buffer += d.toString("utf8"); pump(); });
    s.on("error", (e) => fail(Object.assign(new Error(e.code || e.message), { network: true })));
    s.on("close", () => fail(Object.assign(new Error("the connection closed"), { network: true })));
  };
  const reply = () => new Promise((resolve, reject) => { if (failure) return reject(failure); waiting = { resolve, reject }; pump(); });
  const say = async (line, ok, what) => {
    if (line != null) sock.write(`${line}\r\n`);
    const r = await reply();
    if (!ok.includes(r.code)) throw Object.assign(new Error(`${what}: ${oneLine(r.text).slice(0, 160)}`), { code: r.code, step: what });
    return r;
  };
  const ready = (s, event) => new Promise((resolve, reject) => { s.once(event, resolve); s.once("error", (e) => reject(Object.assign(new Error(e.code || e.message), { network: true }))); });
  const hello = async () => (await say("EHLO fec-terminal", [250], "greeting")).text.toUpperCase();
  try {
    let encrypted = true;
    if (connect) { attach(connect()); encrypted = false; }
    else if (cfg.port === 465) { const s = tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host, ...tlsOptions }); attach(s); await ready(s, "secureConnect"); }
    else { const s = net.connect({ host: cfg.host, port: cfg.port }); attach(s); await ready(s, "connect"); encrypted = false; }
    await say(null, [220], "welcome");
    let caps = await hello();
    if (!encrypted && !connect) {
      if (!/STARTTLS/.test(caps)) throw Object.assign(new Error("the mail server offers no encryption on this port, so the password was not sent"), { step: "encryption" });
      await say("STARTTLS", [220], "encryption");
      const plain = sock;
      for (const ev of ["data", "error", "close", "timeout"]) plain.removeAllListeners(ev);
      buffer = "";
      const s = tls.connect({ socket: plain, servername: cfg.host, ...tlsOptions });
      attach(s); await ready(s, "secureConnect");
      caps = await hello();
    }
    if (/AUTH[^\n]*\bPLAIN\b/.test(caps) || !/AUTH[^\n]*\bLOGIN\b/.test(caps)) {
      await say(`AUTH PLAIN ${Buffer.from(`\0${cfg.user}\0${cfg.password}`).toString("base64")}`, [235], "sign-in");
    } else {
      await say("AUTH LOGIN", [334], "sign-in");
      await say(Buffer.from(cfg.user).toString("base64"), [334], "sign-in");
      await say(Buffer.from(cfg.password).toString("base64"), [235], "sign-in");
    }
    const out = await work(say);
    try { sock.write("QUIT\r\n"); } catch { /* the message is already accepted */ }
    return out;
  } catch (e) { throw new Error(explain(cfg, e)); }
  finally { failure = failure || new Error("closed"); try { sock?.end(); sock?.destroy(); } catch { /* gone already */ } }
}

// Why it failed, in words that say what to fix
function explain(cfg, e) {
  if (e.step === "sign-in") return "the mail server rejected the sign-in: check SMTP_USER and the app password in SMTP_PASSWORD";
  if (e.step === "recipient") return "the mail server refused the recipients: check ALERT_EMAIL_TO";
  if (e.network) return `could not reach ${cfg.host}:${cfg.port} (${e.message})`;
  return e.message;
}

export async function sendMail(cfg, message, opts) {
  if (cfg.missing?.length) throw new Error(`Email is not set up: ${cfg.missing.join(" and ")} missing in .env`);
  if (cfg.problem) throw new Error(cfg.problem);
  return session(cfg, async (say) => {
    await say(`MAIL FROM:<${cfg.fromAddress}>`, [250], "sender");
    let accepted = 0, refused = null;
    for (const a of cfg.to) { try { await say(`RCPT TO:<${a}>`, [250, 251], "recipient"); accepted++; } catch (e) { if (e.network) throw e; refused = e; } }
    if (!accepted) throw refused;
    await say("DATA", [354], "message");
    await say(`${buildMessage(cfg, message)}\r\n.`, [250], "message");
    return { accepted, refused: cfg.to.length - accepted };
  }, opts);
}
