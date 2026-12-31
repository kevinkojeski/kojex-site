// Run from the repository root: node --test
// No packages, no network: fetch is replaced and every call is recorded.
import { test, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';

const env = {
  RESEND_API_KEY: 'test-key',
  SUPPORT_EMAIL: 'support@example.test',
  FROM_EMAIL: 'noreply@example.test',
  FROM_NAME: 'DeckSync Support',
};
const REASONS = {
  cost: 'It costs too much',
  notneeded: "I don't need it right now",
  problem: "Something didn't work well",
  other: 'Something else',
};
const REQUIRED = { ok: false, error: 'All fields are required.' };
const full = { name: 'Ann', email: 'ann@example.test', message: 'Hello' };

const realFetch = globalThis.fetch;
let calls;
beforeEach(() => {
  calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, mail: JSON.parse(init.body) });
    return new Response('{"id":"fake"}', { status: 200 });
  };
});
afterEach(() => { globalThis.fetch = realFetch; });

async function post(body) {
  const res = await worker.fetch(
    new Request('https://example.test/api/support', { method: 'POST', body: JSON.stringify(body) }),
    env
  );
  return { status: res.status, data: await res.json() };
}
async function sent(body) {
  assert.deepEqual(await post(body), { status: 200, data: { ok: true } });
  assert.equal(calls.length, 1);
  return calls[0].mail;
}
async function refused(body, error) {
  assert.deepEqual(await post(body), { status: 400, data: { ok: false, error } });
  assert.equal(calls.length, 0);
}
const base = { from: 'DeckSync Support <noreply@example.test>', to: ['support@example.test'] };

test('old DeckSync form sends the same mail as before', async () => {
  assert.deepEqual(await sent(full), {
    ...base,
    reply_to: 'ann@example.test',
    subject: 'DeckSync Support: Ann',
    text: 'From: Ann\nEmail: ann@example.test\n\nHello',
  });
  assert.equal(calls[0].url, 'https://api.resend.com/emails');
  assert.equal(calls[0].init.headers.Authorization, 'Bearer test-key');
});

test('SongShot form sends the same mail as before', async () => {
  assert.deepEqual(await sent({ app: 'songshot', ...full }), {
    ...base,
    reply_to: 'ann@example.test',
    subject: 'SongShot Support: Ann',
    text: 'From: Ann\nEmail: ann@example.test\n\nHello',
  });
});

for (const app of [undefined, 'songshot']) {
  for (const field of ['name', 'email', 'message']) {
    test(`${app ?? 'decksync'}: ${field} is required without the topic`, async () => {
      await refused({ app, ...full, [field]: '' }, REQUIRED.error);
      await refused({ app, ...full, [field]: undefined }, REQUIRED.error);
    });
  }
}

test('a reason without the topic does not make fields optional', async () => {
  await refused({ reason: 'cost' }, REQUIRED.error);
  await refused({ topic: 'other', reason: 'cost' }, REQUIRED.error);
});

for (const [reason, label] of Object.entries(REASONS)) {
  test(`cancel, ${reason}: nothing else is needed`, async () => {
    assert.deepEqual(await sent({ topic: 'cancel', reason }), {
      ...base,
      subject: `DeckSync cancelled: ${label}`,
      text: `Reason: ${label}`,
    });
  });
}

test('cancel: empty strings count as left out', async () => {
  const mail = await sent({ topic: 'cancel', reason: 'cost', name: '', email: '', message: '' });
  assert.equal('reply_to' in mail, false);
  assert.equal(mail.text, 'Reason: It costs too much');
});

test('cancel: given name, email and message arrive', async () => {
  assert.deepEqual(await sent({ topic: 'cancel', reason: 'problem', ...full }), {
    ...base,
    reply_to: 'ann@example.test',
    subject: "DeckSync cancelled: Something didn't work well",
    text: "Reason: Something didn't work well\nFrom: Ann\nEmail: ann@example.test\n\nHello",
  });
});

test('an unknown reason is an ordinary request', async () => {
  for (const reason of ['price', 'It costs too much', '', 'COST', 'constructor', '__proto__', ['cost'], null, undefined]) {
    await refused({ topic: 'cancel', reason }, REQUIRED.error);
  }
  const mail = await sent({ topic: 'cancel', reason: 'made up text', ...full });
  assert.equal(mail.subject, 'DeckSync Support: Ann');
  assert.equal(JSON.stringify(mail).includes('made up text'), false);
});

test('the cancel topic belongs to DeckSync only', async () => {
  await refused({ app: 'songshot', topic: 'cancel', reason: 'cost' }, REQUIRED.error);
});

test('cancel: a given email is checked as before', async () => {
  const error = 'Please enter a valid email address.';
  await refused({ topic: 'cancel', reason: 'cost', email: 'nope' }, error);
  await refused({ topic: 'cancel', reason: 'cost', email: '@'.padEnd(255, 'a') }, error);
});

test('cancel: given fields must be text', async () => {
  for (const field of ['name', 'email', 'message']) {
    for (const value of [1, 0, false, {}, ['a@b']]) {
      await refused({ topic: 'cancel', reason: 'cost', [field]: value }, 'Invalid field types.');
    }
  }
});

const BREAKS = ['\n', '\r', '\r\n', '\v', '\f', '\u0085', '\u2028', '\u2029'];
const oneLine = (s) => !/[\r\n\v\f\u0085\u2028\u2029]/.test(s);

test('a newline in the name cannot add a header line', async () => {
  for (const br of BREAKS) {
    for (const extra of [{}, { app: 'songshot' }, { topic: 'cancel', reason: 'cost' }]) {
      calls = [];
      const mail = await sent({ ...full, ...extra, name: `Ann${br}Bcc: x@example.test` });
      assert.ok(oneLine(mail.subject), JSON.stringify(mail.subject));
      assert.deepEqual(mail.to, base.to);
      assert.equal('bcc' in mail, false);
    }
  }
});

test('a newline in the email cannot add a header line', async () => {
  for (const br of BREAKS) {
    for (const extra of [{}, { topic: 'cancel', reason: 'cost' }]) {
      calls = [];
      const mail = await sent({ ...full, ...extra, email: `ann@example.test${br}Bcc: x@example.test` });
      assert.ok(oneLine(mail.reply_to), JSON.stringify(mail.reply_to));
    }
  }
});

test('length limits hold with and without the topic', async () => {
  for (const extra of [{}, { app: 'songshot' }, { topic: 'cancel', reason: 'other' }]) {
    await refused({ ...full, ...extra, message: 'm'.repeat(5001) }, 'Message must be under 5000 characters.');
    await refused({ ...full, ...extra, name: 'n'.repeat(201) }, 'Name must be under 200 characters.');
    calls = [];
    await sent({ ...full, ...extra, name: 'n'.repeat(200), message: 'm'.repeat(5000) });
    calls = [];
  }
});
