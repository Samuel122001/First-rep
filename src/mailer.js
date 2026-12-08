'use strict';
// Sends the one-time sign-in codes. See config.mail for the transports.
const config = require('./config');

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function codeEmail(code) {
  const minutes = config.codeMinutes;
  const site = new URL(config.baseUrl).host;
  const subject = `${code} is your All Hands Archive sign-in code`;
  const text = `Your sign-in code for the DigitalTolk All Hands Archive is:

    ${code}

It is valid for ${minutes} minutes and can be used once.
If you did not try to sign in at ${site}, you can ignore this e-mail.`;
  // Inline styles only: e-mail clients ignore style sheets.
  const html = `<!DOCTYPE html><html><body style="margin:0;padding:0;background:#FAF8F9">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#FAF8F9;padding:32px 12px">
<tr><td align="center">
<table role="presentation" width="480" cellpadding="0" cellspacing="0" style="max-width:480px;background:#FFFFFF;border-radius:18px;padding:36px;font-family:Figtree,Segoe UI,Helvetica,Arial,sans-serif;color:#231F20">
<tr><td>
<p style="margin:0 0 6px;font-size:12px;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#5E5A5B">
<span style="display:inline-block;width:8px;height:8px;border-radius:8px;background:#DE5D83;margin-right:8px"></span>DigitalTolk · All Hands Archive</p>
<h1 style="margin:0 0 18px;font-size:26px;line-height:1.2;font-weight:600">Your sign-in code</h1>
<p style="margin:0 0 24px;font-size:15px;line-height:1.5;color:#4D494A">Enter this code on the sign-in page. It is valid for ${minutes} minutes and can be used once.</p>
<p style="margin:0 0 28px;font-size:36px;font-weight:700;letter-spacing:.3em;background:#FDEEF3;border-radius:14px;padding:18px 0;text-align:center;color:#231F20">${escapeHtml(code)}</p>
<p style="margin:0;font-size:13px;line-height:1.5;color:#5E5A5B">If you did not try to sign in at ${escapeHtml(site)}, you can ignore this e-mail. Never share the code with anyone.</p>
</td></tr></table>
<p style="margin:16px 0 0;font-family:Helvetica,Arial,sans-serif;font-size:12px;color:#B1AFB0">Internal – DigitalTolk</p>
</td></tr></table></body></html>`;
  return { subject, text, html };
}

// --- Microsoft Graph (application permission Mail.Send) ---------------------
let graphToken = { value: null, expires: 0 };
async function graphAccessToken() {
  if (graphToken.value && Date.now() < graphToken.expires - 60000) return graphToken.value;
  const { tenantId, clientId, clientSecret } = config.mail.graph;
  if (!tenantId || !clientId || !clientSecret) throw new Error('Graph mail is not configured (GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET).');
  const r = await fetch(`https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, grant_type: 'client_credentials', scope: 'https://graph.microsoft.com/.default' }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) throw new Error(`Graph token request failed (${r.status} ${j.error || ''})`);
  graphToken = { value: j.access_token, expires: Date.now() + (j.expires_in || 3600) * 1000 };
  return graphToken.value;
}

async function sendViaGraph(to, msg) {
  const token = await graphAccessToken();
  const r = await fetch(`https://graph.microsoft.com/v1.0/users/${encodeURIComponent(config.mail.from)}/sendMail`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: msg.subject,
        body: { contentType: 'HTML', content: msg.html },
        toRecipients: [{ emailAddress: { address: to } }],
      },
      saveToSentItems: false, // keep the sender's Sent Items free of sign-in codes
    }),
  });
  if (r.status !== 202) {
    const j = await r.json().catch(() => ({}));
    throw new Error(`Graph sendMail failed (${r.status} ${j.error?.code || ''})`);
  }
}

// --- SMTP -------------------------------------------------------------------
let smtp = null;
async function sendViaSmtp(to, msg) {
  if (!smtp) {
    const nodemailer = require('nodemailer');
    const { host, port, user, pass } = config.mail.smtp;
    if (!host) throw new Error('SMTP is not configured (SMTP_HOST, SMTP_USER, SMTP_PASS).');
    smtp = nodemailer.createTransport({
      host, port, secure: port === 465, requireTLS: port !== 465,
      auth: user ? { user, pass } : undefined,
      tls: { minVersion: 'TLSv1.2' },
    });
  }
  await smtp.sendMail({ from: { name: config.mail.fromName, address: config.mail.from }, to, subject: msg.subject, text: msg.text, html: msg.html });
}

async function sendLoginCode(to, code) {
  const msg = codeEmail(code);
  switch (config.mail.transport) {
    case 'graph': return sendViaGraph(to, msg);
    case 'smtp': return sendViaSmtp(to, msg);
    case 'console':
      console.log(`\n[sign-in code] ${to}: ${code}  (MAIL_TRANSPORT=console – local testing only)\n`);
      return undefined;
    default: throw new Error('No mail transport configured.');
  }
}

module.exports = { sendLoginCode, codeEmail };
