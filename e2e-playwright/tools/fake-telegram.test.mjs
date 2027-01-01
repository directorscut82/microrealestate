/**
 * The fake Telegram (order HARNESS, must-hold 5): it behaves like the parts of Telegram the
 * app relies on, or a test driven through it proves nothing.
 *
 * Run by `node --test` from the repository root. Every test starts its own fake on
 * 127.0.0.1 (port 0: the system picks one) and talks to it with fetch, as the api would.
 * Tokens, chats and texts are invented.
 */
/* eslint-env node */
import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeTelegram } from './fake-telegram.mjs';

const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fake-telegram.mjs');
const BOT = '7000:fake-bot-of-the-tests';
const OTHER_BOT = '7001:another-fake-bot';
const CHAT = 777;

let fake;
before(async () => {
  fake = await startFakeTelegram();
});
after(() => fake.close());
// the chat the tests write to has written to the bot first (a bot cannot open a chat)
beforeEach(async () => {
  await control('reset');
  await control('open', { chatId: CHAT, token: BOT });
});

async function control(what, body = {}) {
  const r = await fetch(`${fake.url}/_control/${what}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: r.status, ...(await r.json()) };
}
async function bot(method, body = {}, token = BOT) {
  const r = await fetch(`${fake.url}/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body)
  });
  return { status: r.status, body: await r.json() };
}
const poll = (params, token = BOT) => {
  const started = Date.now();
  return fetch(`${fake.url}/bot${token}/getUpdates?${new URLSearchParams(params)}`).then(async (r) => ({
    status: r.status,
    body: await r.json(),
    after: Date.now() - started,
    at: Date.now()
  }));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test('listens on 127.0.0.1 only', () => {
  assert.equal(fake.server.address().address, '127.0.0.1');
});

test('a long poll is answered within 100 ms of the update’s arrival', async () => {
  const open = poll({ offset: 1, timeout: 10 });
  await sleep(300);
  assert.equal((await control('status')).polls, 1);
  const said = await control('say', { chatId: CHAT, fromId: 1, text: 'καλημέρα' });
  const saidAt = Date.now();
  const r = await open;
  assert.equal(r.status, 200);
  assert.ok(r.at - saidAt < 100, `answered ${r.at - saidAt} ms after the update`);
  assert.equal(r.body.result.length, 1);
  assert.equal(r.body.result[0].update_id, said.updateId);
  assert.equal(r.body.result[0].message.text, 'καλημέρα');
  assert.equal(r.body.result[0].message.message_id, said.messageId);
  assert.deepEqual(r.body.result[0].message.chat, { id: CHAT, type: 'private' });
});

test('an update already waiting is answered at once; nothing waiting → an empty list at `timeout`', async () => {
  await control('say', { chatId: CHAT, text: 'ένα' });
  const at = await poll({ offset: 1, timeout: 5 });
  assert.ok(at.after < 200);
  assert.equal(at.body.result.length, 1);
  const empty = await poll({ offset: at.body.result[0].update_id + 1, timeout: 1 });
  assert.deepEqual(empty.body, { ok: true, result: [] });
  assert.ok(empty.after >= 950 && empty.after < 1500, `empty after ${empty.after} ms`);
});

test('a second getUpdates of the same token ends the open one with 409; another token is not touched', async () => {
  const first = poll({ offset: 1, timeout: 10 });
  const other = poll({ offset: 1, timeout: 1 }, OTHER_BOT);
  await sleep(200);
  const second = poll({ offset: 1, timeout: 10 });
  const r1 = await first;
  assert.equal(r1.status, 409);
  assert.equal(r1.body.ok, false);
  assert.equal(r1.body.error_code, 409);
  assert.match(r1.body.description, /^Conflict: terminated by other getUpdates request/);
  const said = await control('say', { chatId: CHAT, text: 'δύο', token: BOT });
  const r2 = await second;
  assert.equal(r2.status, 200);
  assert.equal(r2.body.result[0].update_id, said.updateId);
  assert.deepEqual((await other).body, { ok: true, result: [] });
});

test('an offset confirms the updates below it; allowed_updates is honoured', async () => {
  const a = await control('say', { chatId: CHAT, text: 'α' });
  const b = await control('say', { chatId: CHAT, text: 'β' });
  const both = await poll({ offset: 0, timeout: 0 });
  assert.deepEqual(both.body.result.map((u) => u.update_id), [a.updateId, b.updateId]);
  const rest = await poll({ offset: b.updateId, timeout: 0 });
  assert.deepEqual(rest.body.result.map((u) => u.update_id), [b.updateId]);
  // confirmed: a poll from 0 no longer sees «α»
  assert.deepEqual((await poll({ timeout: 0 })).body.result.map((u) => u.update_id), [b.updateId]);
  // a press is a callback_query: not delivered to a bot that asked for messages only
  const sent = await bot('sendMessage', { chat_id: CHAT, text: 'Επιλέξτε', reply_markup: { inline_keyboard: [[{ text: 'Ναι', callback_data: 'k:y' }]] } });
  const p = await control('press', { chatId: CHAT, fromId: 1, messageId: sent.body.result.message_id, text: 'Ναι' });
  const onlyMessages = await poll({ offset: b.updateId + 1, timeout: 0, allowed_updates: JSON.stringify(['message']) });
  assert.deepEqual(onlyMessages.body.result, []);
  const withPresses = await poll({ offset: b.updateId + 1, timeout: 0, allowed_updates: JSON.stringify(['message', 'callback_query']) });
  assert.deepEqual(withPresses.body.result.map((u) => u.update_id), [p.updateId]);
});

test('message numbers: ONE rising sequence per chat, the person’s and the bot’s alike', async () => {
  const ids = [];
  ids.push((await control('say', { chatId: CHAT, text: 'ενοίκιο' })).messageId);
  ids.push((await bot('sendMessage', { chat_id: CHAT, text: 'Επιβεβαιώστε' })).body.result.message_id);
  ids.push((await control('say', { chatId: CHAT, text: 'ναι' })).messageId);
  ids.push((await bot('sendMessage', { chat_id: String(CHAT), text: 'Έγινε' })).body.result.message_id);
  assert.deepEqual(ids, [ids[0], ids[0] + 1, ids[0] + 2, ids[0] + 3]);
  // another chat of the same bot has its own sequence
  const first = (await control('say', { chatId: 778, text: 'γεια' })).messageId;
  const second = (await bot('sendMessage', { chat_id: 778, text: 'γεια σας' })).body.result.message_id;
  assert.deepEqual([first, second], [1, 2]);
  assert.equal((await control('say', { chatId: CHAT, text: 'πάλι' })).messageId, ids[3] + 1);
});

test('press: the button of that message by its label, its callback_data as the bot sent it', async () => {
  const keyboard = [[{ text: 'Ναι', callback_data: 'vc:abcdefgh:y' }, { text: 'Όχι', callback_data: 'vc:abcdefgh:n' }]];
  const sent = await bot('sendMessage', { chat_id: CHAT, text: 'Επιβεβαιώστε', reply_markup: { inline_keyboard: keyboard } });
  const id = sent.body.result.message_id;
  assert.deepEqual(sent.body.result.reply_markup, { inline_keyboard: keyboard });
  const p = await control('press', { chatId: CHAT, fromId: 1, messageId: id, text: 'Όχι' });
  const [u] = (await poll({ offset: p.updateId, timeout: 0 })).body.result;
  assert.equal(u.callback_query.id, p.callbackQueryId);
  assert.equal(u.callback_query.data, 'vc:abcdefgh:n');
  assert.equal(u.callback_query.from.id, 1);
  assert.equal(u.callback_query.message.message_id, id);
  assert.deepEqual(u.callback_query.message.chat, { id: CHAT, type: 'private' });
  // a label the message does not show
  const none = await control('press', { chatId: CHAT, messageId: id, text: 'Ίσως' });
  assert.equal(none.status, 400);
  // the buttons removed: the chat shows none, and they can no longer be pressed
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: p.callbackQueryId })).body.result, true);
  const removed = await bot('editMessageReplyMarkup', { chat_id: CHAT, message_id: id, reply_markup: { inline_keyboard: [] } });
  assert.equal(removed.status, 200);
  assert.equal((await bot('editMessageReplyMarkup', { chat_id: CHAT, message_id: id, reply_markup: { inline_keyboard: [] } })).status, 400); // not modified
  assert.equal((await control('press', { chatId: CHAT, messageId: id, text: 'Ναι' })).status, 400);
  const { chat } = await control('chat', { chatId: CHAT });
  assert.deepEqual(chat.map((m) => [m.who, m.text, m.buttons]), [['bot', 'Επιβεβαιώστε', null]]);
  const { outbox } = await control('outbox');
  assert.deepEqual(outbox.map((x) => [x.method, x.messageId]), [['sendMessage', id], ['answerCallbackQuery', id], ['editMessageReplyMarkup', id]]);
  assert.deepEqual(outbox[0].buttons, [[{ text: 'Ναι', data: 'vc:abcdefgh:y' }, { text: 'Όχι', data: 'vc:abcdefgh:n' }]]);
});

test('a press older than the age (default 30 s, settable) is refused with 400; a fresh one is answered once', async () => {
  const sent = await bot('sendMessage', { chat_id: CHAT, text: 'Επιβεβαιώστε', reply_markup: { inline_keyboard: [[{ text: 'Ναι', callback_data: 'k:y' }]] } });
  const id = sent.body.result.message_id;
  const late = await control('press', { chatId: CHAT, messageId: id, text: 'Ναι' });
  await control('clock', { advanceMs: 31_000 });
  const refused = await bot('answerCallbackQuery', { callback_query_id: late.callbackQueryId });
  assert.equal(refused.status, 400);
  assert.match(refused.body.description, /query is too old/);
  const fresh = await control('press', { chatId: CHAT, messageId: id, text: 'Ναι' });
  await control('clock', { advanceMs: 29_000 });
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: fresh.callbackQueryId, text: 'ok' })).status, 200);
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: fresh.callbackQueryId })).status, 400); // answered already
  const short = await control('clock', { pressMaxAgeMs: 1000 });
  assert.equal(short.pressMaxAgeMs, 1000);
  const quick = await control('press', { chatId: CHAT, messageId: id, text: 'Ναι' });
  await control('clock', { advanceMs: 1500 });
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: quick.callbackQueryId })).status, 400);
});

test('editMessageText changes the text and, without reply_markup, drops the buttons (as Telegram does)', async () => {
  const sent = await bot('sendMessage', { chat_id: CHAT, text: 'διαβάζω…', reply_markup: { inline_keyboard: [[{ text: 'Άκυρο', callback_data: 'c' }]] } });
  const id = sent.body.result.message_id;
  const edited = await bot('editMessageText', { chat_id: CHAT, message_id: id, text: 'Έτοιμο' });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.result.text, 'Έτοιμο');
  assert.equal(edited.body.result.reply_markup, undefined);
  assert.equal((await bot('editMessageText', { chat_id: CHAT, message_id: id, text: 'Έτοιμο' })).status, 400); // not modified
  assert.equal((await bot('editMessageText', { chat_id: CHAT, message_id: 999, text: 'x' })).status, 400);
  const { chat } = await control('chat', { chatId: CHAT });
  assert.deepEqual(chat, [{ messageId: id, who: 'bot', kind: 'text', text: 'Έτοιμο', buttons: null, date: chat[0].date, edited: true }]);
});

test('a photo and a voice note: getFile and the download give the bytes back', async () => {
  const jpg = Buffer.from('fake jpeg bytes');
  const photo = await control('photo', { chatId: CHAT, fromId: 1, bytesBase64: jpg.toString('base64'), caption: 'ΔΕΗ' });
  const voice = await control('voice', { chatId: CHAT, fromId: 1, bytesBase64: Buffer.from('ogg').toString('base64') });
  assert.equal(voice.messageId, photo.messageId + 1);
  const [u1, u2] = (await poll({ offset: 1, timeout: 0 })).body.result;
  assert.equal(u1.message.photo.at(-1).file_id, photo.fileId);
  assert.equal(u1.message.caption, 'ΔΕΗ');
  assert.equal(u2.message.voice.file_id, voice.fileId);
  const info = await bot('getFile', { file_id: photo.fileId });
  assert.equal(info.body.result.file_size, jpg.length);
  const file = await fetch(`${fake.url}/file/bot${BOT}/${info.body.result.file_path}`);
  assert.equal(file.status, 200);
  assert.deepEqual(Buffer.from(await file.arrayBuffer()), jpg);
  assert.equal((await bot('getFile', { file_id: 'nope' })).status, 400);
  assert.equal((await fetch(`${fake.url}/file/bot${BOT}/photos/none.jpg`)).status, 404);
  const { chat } = await control('chat', { chatId: CHAT });
  assert.deepEqual(chat.map((m) => [m.who, m.kind, m.text]), [['user', 'photo', 'ΔΕΗ'], ['user', 'voice', null]]);
});

test('an album: N messages sharing one media_group_id, all in ONE answer of an open poll; a message without one has none', async () => {
  const single = await control('photo', { chatId: CHAT, fromId: 1, bytesBase64: Buffer.from('p0').toString('base64') });
  const none = (await poll({ offset: single.updateId, timeout: 0 })).body.result[0];
  assert.equal('media_group_id' in none.message, false);
  const open = poll({ offset: single.updateId + 1, timeout: 10 });
  await sleep(200);
  const a = await control('album', {
    chatId: CHAT,
    fromId: 1,
    items: [
      { kind: 'photo', bytesBase64: Buffer.from('p1').toString('base64'), caption: 'ΔΕΗ' },
      { kind: 'photo', bytesBase64: Buffer.from('p2').toString('base64') }
    ]
  });
  assert.match(a.mediaGroupId, /^\d+$/);
  assert.deepEqual(a.messageIds, [single.messageId + 1, single.messageId + 2]);
  const r = (await open).body.result;
  assert.deepEqual(r.map((u) => u.update_id), a.updateIds);
  assert.deepEqual(r.map((u) => u.message.media_group_id), [a.mediaGroupId, a.mediaGroupId]);
  assert.deepEqual(r.map((u) => u.message.caption), ['ΔΕΗ', undefined]);
  assert.deepEqual(r.map((u) => u.message.photo.at(-1).file_id), a.fileIds);
});

test('the album ids the fake makes are distinct texts of digits (none above MAX_SAFE_INTEGER as a Number)', async () => {
  const ids = [];
  for (let k = 0; k < 6; k++) {
    ids.push((await control('album', { chatId: CHAT, items: [{ kind: 'photo', bytesBase64: Buffer.from(`g${k}`).toString('base64') }] })).mediaGroupId);
  }
  assert.equal(new Set(ids).size, 6);
  for (const id of ids) assert.match(id, /^\d+$/);
});

test('an album split over two answers (`split`), a document album, a photo given a media_group_id', async () => {
  const open = poll({ offset: 1, timeout: 10 });
  await sleep(200);
  const a = await control('album', {
    chatId: CHAT,
    mediaGroupId: '555',
    split: 1,
    items: [1, 2, 3].map((n) => ({ kind: 'document', fileName: `p${n}.pdf`, bytesBase64: Buffer.from(`%PDF ${n}`).toString('base64') }))
  });
  assert.equal(a.splitAnswered, true);
  const first = (await open).body.result;
  assert.deepEqual(first.map((u) => u.update_id), a.updateIds.slice(0, 1));
  const rest = (await poll({ offset: a.updateIds[0] + 1, timeout: 0 })).body.result;
  assert.deepEqual(rest.map((u) => u.update_id), a.updateIds.slice(1));
  assert.deepEqual([...first, ...rest].map((u) => [u.message.media_group_id, u.message.document.file_name]), [['555', 'p1.pdf'], ['555', 'p2.pdf'], ['555', 'p3.pdf']]);
  const one = await control('photo', { chatId: CHAT, mediaGroupId: 777001, bytesBase64: Buffer.from('p').toString('base64') });
  const u = (await poll({ offset: one.updateId, timeout: 0 })).body.result[0];
  assert.equal(u.message.media_group_id, '777001');
});

test('fail answers the next N calls of a method with a status; hold answers late', async () => {
  await control('fail', { method: 'sendMessage', status: 502, times: 2 });
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: 'α' })).status, 502);
  const custom = await control('fail', { method: 'sendMessage', status: 429, body: { ok: false, error_code: 429, parameters: { retry_after: 3 } } });
  assert.equal(custom.ok, true);
  const r429 = await bot('sendMessage', { chat_id: CHAT, text: 'α' });
  assert.equal(r429.status, 429);
  assert.equal(r429.body.parameters.retry_after, 3);
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: 'α' })).status, 200);
  await control('hold', { method: 'getMe', ms: 400 });
  const t0 = Date.now();
  assert.equal((await bot('getMe')).body.result.is_bot, true);
  assert.ok(Date.now() - t0 >= 380);
  // nothing failed was sent: the outbox holds the one message that went out
  assert.equal((await control('outbox')).outbox.length, 1);
});

test('the fake recogniser answers what was queued for its mode, and says what it heard', async () => {
  await control('recognise', { mode: 'amount', transcript: 'τριακόσια', value: 300, accept: true, p: 0.97, lr: 4.2 });
  const empty = await fetch(`${fake.url}/recognize?mode=yesno`, { method: 'POST', body: Buffer.from('ogg') });
  assert.equal(empty.status, 503);
  const r = await fetch(`${fake.url}/recognize?mode=amount`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from('oggogg') });
  assert.deepEqual(await r.json(), { ok: true, mode: 'amount', transcript: 'τριακόσια', value: 300, p: 0.97, lr: 4.2, accept: true, reason: '', nFrames: 100, ms: 1 });
  const { heard } = await control('heard');
  assert.deepEqual(heard.map((h) => [h.mode, h.bytes]), [['yesno', 3], ['amount', 6]]);
});

test('a bot cannot write first: sendMessage to a chat that never wrote to it → 400 «chat not found»', async () => {
  const never = await bot('sendMessage', { chat_id: 779, text: 'γεια' });
  assert.equal(never.status, 400);
  assert.equal(never.body.description, 'Bad Request: chat not found');
  await control('say', { chatId: 779, text: 'γεια' });
  assert.equal((await bot('sendMessage', { chat_id: 779, text: 'γεια σας' })).status, 200);
  await control('open', { chatId: 780 });
  assert.equal((await bot('sendMessage', { chat_id: 780, text: 'γεια σας' })).status, 200);
});

test('the bounds of Telegram: 4,096 characters of text, 1 to 64 bytes of callback_data, 200 characters of an answer', async () => {
  const long = 'α'.repeat(4097);
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: long })).status, 400);
  const sent = await bot('sendMessage', { chat_id: CHAT, text: long.slice(1) });
  assert.equal(sent.status, 200);
  const id = sent.body.result.message_id;
  assert.equal((await bot('editMessageText', { chat_id: CHAT, message_id: id, text: long })).status, 400);
  const keyboard = (data) => ({ inline_keyboard: [[{ text: 'Ναι', callback_data: data }]] });
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: 'α', reply_markup: keyboard('') })).status, 400);
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: 'α', reply_markup: keyboard('x'.repeat(65)) })).status, 400);
  assert.equal((await bot('editMessageText', { chat_id: CHAT, message_id: id, text: 'β', reply_markup: keyboard('x'.repeat(65)) })).status, 400);
  const withButton = await bot('sendMessage', { chat_id: CHAT, text: 'α', reply_markup: keyboard('x'.repeat(64)) });
  assert.equal(withButton.status, 200);
  const p = await control('press', { chatId: CHAT, messageId: withButton.body.result.message_id, text: 'Ναι' });
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: p.callbackQueryId, text: 'ω'.repeat(201) })).status, 400);
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: p.callbackQueryId, text: 'ω'.repeat(200) })).status, 200);
});

test('bots apart: a message, a press and a file belong to the bot that sent or received them', async () => {
  const sent = await bot('sendMessage', { chat_id: CHAT, text: 'Επιβεβαιώστε', reply_markup: { inline_keyboard: [[{ text: 'Ναι', callback_data: 'k:y' }]] } });
  const id = sent.body.result.message_id;
  // another bot does not know this chat, this message, its press or a file sent to the first
  assert.equal((await bot('sendMessage', { chat_id: CHAT, text: 'γεια' }, OTHER_BOT)).status, 400);
  assert.equal((await bot('editMessageText', { chat_id: CHAT, message_id: id, text: 'άλλο' }, OTHER_BOT)).status, 400);
  assert.equal((await bot('editMessageReplyMarkup', { chat_id: CHAT, message_id: id, reply_markup: { inline_keyboard: [] } }, OTHER_BOT)).status, 400);
  const p = await control('press', { chatId: CHAT, messageId: id, text: 'Ναι' });
  assert.deepEqual((await poll({ timeout: 0 }, OTHER_BOT)).body.result, []);
  assert.deepEqual((await poll({ timeout: 0 })).body.result.map((u) => u.update_id), [p.updateId]);
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: p.callbackQueryId }, OTHER_BOT)).status, 400);
  const photo = await control('photo', { chatId: CHAT, token: BOT, bytesBase64: Buffer.from('jpg').toString('base64') });
  assert.equal((await bot('getFile', { file_id: photo.fileId }, OTHER_BOT)).status, 400);
  const info = await bot('getFile', { file_id: photo.fileId });
  assert.equal(info.status, 200);
  assert.equal((await fetch(`${fake.url}/file/bot${OTHER_BOT}/${info.body.result.file_path}`)).status, 404);
  assert.equal((await fetch(`${fake.url}/file/bot${BOT}/${info.body.result.file_path}`)).status, 200);
  // the bot it belongs to still can
  assert.equal((await bot('answerCallbackQuery', { callback_query_id: p.callbackQueryId })).status, 200);
  assert.equal((await bot('editMessageReplyMarkup', { chat_id: CHAT, message_id: id, reply_markup: { inline_keyboard: [] } })).status, 200);
});

test('the command line: `node fake-telegram.mjs --port 0` prints its address and serves the control door', async () => {
  const child = spawn(process.execPath, [SCRIPT, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const url = await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (c) => {
        out += c;
        const m = /fake-telegram listening on (http:\/\/127\.0\.0\.1:\d+)/.exec(out);
        if (m) resolve(m[1]);
      });
      child.once('exit', (code) => reject(new Error(`exited ${code}`)));
    });
    const said = await (await fetch(`${url}/_control/say`, { method: 'POST', body: JSON.stringify({ chatId: CHAT, text: 'γεια' }) })).json();
    assert.deepEqual(said, { ok: true, messageId: 1, updateId: 1 });
    const chat = await (await fetch(`${url}/_control/chat?chatId=${CHAT}`)).json();
    assert.equal(chat.chat[0].text, 'γεια');
  } finally {
    child.kill('SIGTERM');
  }
});
