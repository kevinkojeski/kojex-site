// Why someone cancelled DeckSync. The keys are the only accepted reasons, and
// only the text written here reaches a subject line.
const CANCEL_REASONS = new Map([
  ['cost', 'It costs too much'],
  ['notneeded', "I don't need it right now"],
  ['problem', "Something didn't work well"],
  ['other', 'Something else'],
]);

// Typed text that ends up in a mail header must stay on one line.
const oneLine = (text) => text.replace(/[\r\n\v\f\u0085\u2028\u2029]+/g, ' ');

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') {
      return new Response(null, {
        headers: {
          'Access-Control-Allow-Origin': 'https://kojex.net',
          'Access-Control-Allow-Methods': 'POST',
          'Access-Control-Allow-Headers': 'Content-Type',
        },
      });
    }

    if (request.method !== 'POST') {
      return Response.json({ ok: false, error: 'Method not allowed' }, { status: 405 });
    }

    let body;
    try {
      body = await request.json();
    } catch {
      return Response.json({ ok: false, error: 'Invalid request body' }, { status: 400 });
    }

    let { name, email, message } = body;
    const { app, topic, reason } = body;

    // Undefined unless this is a DeckSync cancellation with a known reason.
    // Anything else is an ordinary request with all fields required.
    const cancelReason =
      topic === 'cancel' && (app === undefined || app === 'decksync')
        ? CANCEL_REASONS.get(reason)
        : undefined;

    if (cancelReason) {
      name ??= '';
      email ??= '';
      message ??= '';
    } else if (!name || !email || !message) {
      return Response.json({ ok: false, error: 'All fields are required.' }, { status: 400 });
    }

    if (typeof name !== 'string' || typeof email !== 'string' || typeof message !== 'string') {
      return Response.json({ ok: false, error: 'Invalid field types.' }, { status: 400 });
    }

    // Optional `app` field routes the subject line. Defaults to DeckSync to
    // preserve behavior for the existing form. Whitelist allowed values to
    // prevent header injection or arbitrary-string subjects.
    const APP_LABELS = { decksync: 'DeckSync', songshot: 'SongShot' };
    const appLabel = APP_LABELS[app] ?? 'DeckSync';

    const emailLeftOut = cancelReason && email === '';
    if (!emailLeftOut && (!email.includes('@') || email.length > 254)) {
      return Response.json({ ok: false, error: 'Please enter a valid email address.' }, { status: 400 });
    }

    if (message.length > 5000) {
      return Response.json({ ok: false, error: 'Message must be under 5000 characters.' }, { status: 400 });
    }

    if (name.length > 200) {
      return Response.json({ ok: false, error: 'Name must be under 200 characters.' }, { status: 400 });
    }

    let subject = `${appLabel} Support: ${oneLine(name)}`;
    let text = `From: ${name}\nEmail: ${email}\n\n${message}`;
    if (cancelReason) {
      subject = `DeckSync cancelled: ${cancelReason}`;
      text = `Reason: ${cancelReason}`;
      if (name) text += `\nFrom: ${name}`;
      if (email) text += `\nEmail: ${email}`;
      if (message) text += `\n\n${message}`;
    }

    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${env.RESEND_API_KEY}`,
        },
        body: JSON.stringify({
          from: `${env.FROM_NAME} <${env.FROM_EMAIL}>`,
          to: [env.SUPPORT_EMAIL],
          // Undefined is dropped from the JSON, so no email means no reply_to.
          reply_to: email ? oneLine(email) : undefined,
          subject,
          text,
        }),
      });

      if (!res.ok) {
        console.error('Resend error:', res.status, await res.text());
        return Response.json(
          { ok: false, error: 'Failed to send message. Please try again later.' },
          { status: 502 }
        );
      }

      return Response.json({ ok: true });
    } catch (err) {
      console.error('Worker error:', err);
      return Response.json(
        { ok: false, error: 'Failed to send message. Please try again later.' },
        { status: 500 }
      );
    }
  },
};
