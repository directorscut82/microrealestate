#!/usr/bin/env node
/**
 * A FAKE TELEGRAM for tests: never deployed, never a dependency of the app.
 *
 * The api and the emailer talk to `TELEGRAM_API_URL` (default: Telegram itself). Pointed at
 * this server, the bot's whole path — the long poll, the dialogue, the replies, a button
 * press, a bill photo, a voice note — runs on this machine. It speaks, for ANY token, the
 * part of the Bot API the app uses, and has a control door through which a script plays the
 * person in the chat. It also stands in for the voice recogniser (`VOICEASR_URL`).
 *
 *   node e2e-playwright/tools/fake-telegram.mjs --port 8941
 *     → prints «fake-telegram listening on http://127.0.0.1:8941» when it is ready
 *       (--port 0: the system picks one; the line names it). SIGINT / SIGTERM end it.
 *
 * Bot API (`/bot<token>/<method>`, GET or POST, JSON, form or query):
 *   getUpdates (offset, limit, timeout, allowed_updates) — a LONG poll: answered at once when
 *     an update with id ≥ offset is waiting, else the moment one arrives, else an empty list
 *     after `timeout` s. An offset confirms (drops) every update below it. A second
 *     getUpdates of the same token ends the open one with 409, as Telegram does.
 *   sendMessage, editMessageText, editMessageReplyMarkup, answerCallbackQuery (400 when the
 *     press is older than the press age, default 30 s, or was answered already), getFile,
 *     getMe, and the file download `/file/bot<token>/<file_path>`.
 *   As strict as Telegram where the app could be wrong: a bot cannot write first (sendMessage
 *   to a chat that never wrote to it → 400 «chat not found»); a text over 4,096 characters,
 *   a callback_data of 0 or over 64 bytes, a callback answer over 200 characters → 400; a
 *   message, a press and a file belong to the bot that sent or received them (another
 *   token's edit, answer, getFile or download → 400 / 404).
 *   Message numbers: ONE rising sequence per chat, the person's and the bot's messages alike.
 *
 * Control (`/_control/<what>`, POST JSON or GET query; every answer is JSON with `ok`):
 *   say {chatId, fromId?, text}                         → {messageId, updateId}
 *   open {chatId}   the chat is known to the bot without a message (as if the person had
 *     pressed «Start»); say / voice / photo / document open it too
 *   voice {chatId, fromId?, bytesBase64 | path}          → {messageId, updateId, fileId}
 *   photo / document {…the same, caption?, fileName?, mimeType?, mediaGroupId?}   mediaGroupId: the
 *     message carries it as `media_group_id` (text), as one message of an album does
 *   album {chatId, fromId?, mediaGroupId?, items: [{kind: 'photo' | 'document', bytesBase64 | path,
 *     caption?, fileName?, mimeType?}], split?, gapMs?}   N messages of ONE album, a photo or a file
 *     each, sharing one `media_group_id` (the one given, else a new one of digits). By default every
 *     update of the album waits before an open long poll is answered (one answer holds them all);
 *     `split: k` answers an open poll with the first k and leaves the rest for the next poll;
 *     `gapMs`: each message that long after the one before it, answered as it arrives. No bound on
 *     the count (Telegram's own is not modelled: a test may send more).
 *                                     → {mediaGroupId, messageIds, updateIds, fileIds, splitAnswered?}
 *   press {chatId, fromId?, messageId, text}  the button labelled `text` of that message, while
 *     it is shown; the update carries its callback_data as the bot sent it
 *                                                       → {updateId, callbackQueryId}
 *   outbox → {outbox: everything the bot sent, in order}
 *   chat {chatId} → {chat: the chat as a person reads it: who, text, the buttons still shown}
 *   status → {polls, waiting}   reset   fail {method, status, times?, body?}
 *   hold {method, ms}   clock {advanceMs?, pressMaxAgeMs?} → {now, pressMaxAgeMs}
 *   recognise {mode?, transcript, value, accept, p, lr, truncMargin?, truncAlt?}  queued for
 *     `POST /recognize?mode=…`
 *   heard → {heard: what the recogniser was asked}
 *   A control message may name `token`; without it, the first bot that called the Bot API.
 *
 * Listens on 127.0.0.1 only and keeps nothing on disk (`path` is read, never written).
 * Node alone: no dependency.
 */
import fs from 'node:fs';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const CONFLICT =
  'Conflict: terminated by other getUpdates request; make sure that only one bot instance is running';
const TOO_OLD =
  'Bad Request: query is too old and response timeout expired or query ID is invalid';
const NOT_MODIFIED =
  'Bad Request: message is not modified: specified new message content and reply markup are exactly the same as a current content and reply markup of the message';
const PRESS_MAX_AGE_MS = 30_000;
const MAX_BODY = 20 * 1024 * 1024;
// the bot of the control messages said before any bot called the Bot API
const NO_BOT_YET = '';

function freshState() {
  return {
    bots: new Map(), // token → { updates, nextUpdateId, poll, allowed, lastMessageId }
    chats: new Map(), // chat id (text) → { lastMessageId, messages }
    files: new Map(), // file_id → { path, bytes }
    presses: new Map(), // callback_query id → { at, chatId, messageId, answered }
    outbox: [],
    fails: new Map(), // method → { status, times, body }
    holds: new Map(), // method → ms
    recognitions: [],
    heard: [],
    clockOffsetMs: 0,
    pressMaxAgeMs: PRESS_MAX_AGE_MS,
    nextFile: 1,
    nextPress: 1,
    nextGroup: 1,
    firstToken: null
  };
}

/** The fake, not listening yet: `server.listen(port, '127.0.0.1')` (or startFakeTelegram). */
export function createFakeTelegram() {
  let state = freshState();
  const now = () => Date.now() + state.clockOffsetMs;
  const seconds = () => Math.floor(now() / 1000);

  // ── the bots, the chats ─────────────────────────────────────────────────────────────────
  function botOf(token) {
    if (token !== NO_BOT_YET && state.firstToken === null) {
      state.firstToken = token;
      // what was said before any bot asked is that first bot's
      const early = state.bots.get(NO_BOT_YET);
      if (early) {
        state.bots.delete(NO_BOT_YET);
        early.token = token;
        state.bots.set(token, early);
      }
    }
    if (!state.bots.has(token)) {
      state.bots.set(token, { token, updates: [], nextUpdateId: 1, poll: null, allowed: null, lastMessageId: 0 });
    }
    return state.bots.get(token);
  }
  const controlBot = (token) => botOf(token != null ? String(token) : state.firstToken ?? NO_BOT_YET);
  function chatOf(chatId) {
    const key = String(chatId);
    // knownBy: the bots this chat has written to (a bot cannot open a chat itself)
    if (!state.chats.has(key)) state.chats.set(key, { lastMessageId: 0, messages: [], knownBy: new Set() });
    return state.chats.get(key);
  }
  // Telegram numbers the messages of a chat in one sequence, whoever wrote them.
  function nextMessageId(bot, chat) {
    return ++chat.lastMessageId;
  }
  const chatIdValue = (chatId) => (/^-?\d+$/.test(String(chatId)) ? Number(chatId) : String(chatId));
  const botUser = (token) => ({
    id: Number(String(token).split(':')[0]) || 1,
    is_bot: true,
    first_name: 'Fake bot',
    username: 'fake_bot'
  });
  const person = (fromId) => ({ id: Number(fromId), is_bot: false, first_name: 'ΔΟΚΙΜΗ' });
  const keyboardOf = (buttons) => (buttons ? { inline_keyboard: buttons } : undefined);
  // one message of an album carries its group's id (a control that names none: a message of its own)
  const groupOf = (b) =>
    b.mediaGroupId != null && b.mediaGroupId !== '' ? { media_group_id: String(b.mediaGroupId) } : {};

  /** A stored message as the Bot API shows it. */
  function messageObject(token, chatId, m) {
    const out = {
      message_id: m.message_id,
      from: m.who === 'bot' ? botUser(token) : person(m.fromId),
      chat: { id: chatIdValue(chatId), type: 'private' },
      date: m.date,
      ...m.content
    };
    if (m.text !== undefined) out.text = m.text;
    if (m.caption !== undefined) out.caption = m.caption;
    if (m.edit_date) out.edit_date = m.edit_date;
    const kb = keyboardOf(m.buttons);
    if (kb) out.reply_markup = kb;
    return out;
  }

  // (album) while an album is put in, its updates wait together: the open poll is answered after
  let holdPolls = false;
  function deliver(bot, update) {
    update.update_id = bot.nextUpdateId++;
    bot.updates.push(update);
    if (!holdPolls) bot.poll?.check();
    return update.update_id;
  }
  const updateType = (u) => Object.keys(u).find((k) => k !== 'update_id');

  /** A message of the person in the chat → an update for the bot. */
  function personSays(body, fields) {
    if (body.chatId == null) throw new ControlError('chatId is required');
    const bot = controlBot(body.token);
    const chat = chatOf(body.chatId);
    const fromId = body.fromId ?? body.chatId;
    chat.knownBy.add(bot);
    const m = {
      message_id: nextMessageId(bot, chat),
      bot,
      who: 'user',
      fromId: Number(fromId),
      date: seconds(),
      ...fields
    };
    chat.messages.push(m);
    const updateId = deliver(bot, { message: messageObject(bot.token, body.chatId, m) });
    return { messageId: m.message_id, updateId };
  }

  function storeFile(body, folder, ext) {
    const bot = controlBot(body.token);
    let bytes;
    if (typeof body.bytesBase64 === 'string') bytes = Buffer.from(body.bytesBase64, 'base64');
    else if (typeof body.path === 'string') bytes = fs.readFileSync(body.path);
    else throw new ControlError('bytesBase64 or path is required');
    const n = state.nextFile++;
    const fileId = `fake-file-${n}`;
    const filePath = `${folder}/file_${n}.${ext}`;
    state.files.set(fileId, { path: filePath, bytes, bot });
    return { fileId, fileUniqueId: `fake-unique-${n}`, size: bytes.length };
  }

  // ── the Bot API ─────────────────────────────────────────────────────────────────────────
  const ok = (result) => [200, { ok: true, result }];
  const refuse = (status, description) => [status, { ok: false, error_code: status, description }];

  // a message belongs to the bot that sent or received it: another bot does not know it
  function findBotMessage(p, bot) {
    const chat = state.chats.get(String(p.chat_id));
    const m = chat?.messages.find((x) => x.message_id === Number(p.message_id));
    if (!m || m.bot !== bot) return [null, refuse(400, 'Bad Request: message to edit not found')];
    if (m.who !== 'bot') return [null, refuse(400, "Bad Request: message can't be edited")];
    return [m, null];
  }
  function buttonsFrom(markup) {
    const rows = parseMaybe(markup)?.inline_keyboard;
    return Array.isArray(rows) && rows.length && rows.some((r) => r.length) ? rows : null;
  }
  const badButtons = (rows) =>
    (rows || []).flat().some((b) => {
      const bytes = Buffer.byteLength(String(b?.callback_data ?? ''), 'utf8');
      return typeof b?.text !== 'string' || !b.text || bytes < 1 || bytes > 64;
    });
  const MAX_TEXT = 4096;
  const MAX_ANSWER = 200;

  const BOT_API = {
    getMe: (token) => ok(botUser(token)),

    getUpdates(token, p, ctx) {
      const bot = botOf(token);
      let allowed = p.allowed_updates;
      if (typeof allowed === 'string') {
        try {
          allowed = JSON.parse(allowed);
        } catch {
          return refuse(400, "Bad Request: can't parse allowed_updates JSON array");
        }
      }
      if (allowed !== undefined) bot.allowed = Array.isArray(allowed) && allowed.length ? allowed.map(String) : null;
      const offset = Number(p.offset) || 0;
      if (offset > 0) bot.updates = bot.updates.filter((u) => u.update_id >= offset);
      const limit = Math.min(Math.max(Number(p.limit) || 100, 1), 100);
      const timeoutS = Math.max(Number(p.timeout) || 0, 0);
      const ready = () =>
        bot.updates
          .filter((u) => u.update_id >= offset && (!bot.allowed || bot.allowed.includes(updateType(u))))
          .slice(0, limit)
          .map((u) => structuredClone(u));
      // a second poll of the same bot ends the open one, as Telegram does
      bot.poll?.end(...refuse(409, CONFLICT));
      const first = ready();
      if (first.length || timeoutS === 0) return ok(first);
      return new Promise((resolve) => {
        const poll = {
          check() {
            const r = ready();
            if (r.length) poll.end(...ok(r));
          },
          end(status, body) {
            if (bot.poll !== poll) return;
            bot.poll = null;
            clearTimeout(timer);
            resolve([status, body]);
          }
        };
        const timer = setTimeout(() => poll.end(...ok([])), timeoutS * 1000);
        bot.poll = poll;
        // the client gave up (an abort, a stop): nobody is listening on this poll any more
        ctx.onClose(() => {
          if (bot.poll === poll) {
            bot.poll = null;
            clearTimeout(timer);
          }
        });
      });
    },

    sendMessage(token, p) {
      if (p.chat_id == null || p.chat_id === '') return refuse(400, 'Bad Request: chat not found');
      if (typeof p.text !== 'string' || !p.text.trim()) return refuse(400, 'Bad Request: message text is empty');
      if (p.text.length > MAX_TEXT) return refuse(400, 'Bad Request: message is too long');
      const buttons = buttonsFrom(p.reply_markup);
      if (badButtons(buttons)) return refuse(400, 'Bad Request: BUTTON_DATA_INVALID');
      const bot = botOf(token);
      const chat = state.chats.get(String(p.chat_id));
      if (!chat?.knownBy.has(bot)) return refuse(400, 'Bad Request: chat not found');
      const m = { message_id: nextMessageId(bot, chat), bot, who: 'bot', date: seconds(), text: p.text, buttons };
      chat.messages.push(m);
      sent('sendMessage', p.chat_id, m.text, buttons, m.message_id);
      return ok(messageObject(token, p.chat_id, m));
    },

    editMessageText(token, p) {
      const [m, refused] = findBotMessage(p, botOf(token));
      if (refused) return refused;
      if (typeof p.text !== 'string' || !p.text.trim()) return refuse(400, 'Bad Request: message text is empty');
      if (p.text.length > MAX_TEXT) return refuse(400, 'Bad Request: message is too long');
      // Telegram drops the inline keyboard of a message whose text is edited without one
      const buttons = buttonsFrom(p.reply_markup);
      if (badButtons(buttons)) return refuse(400, 'Bad Request: BUTTON_DATA_INVALID');
      if (m.text === p.text && JSON.stringify(m.buttons) === JSON.stringify(buttons)) return refuse(400, NOT_MODIFIED);
      m.text = p.text;
      m.buttons = buttons;
      m.edit_date = seconds();
      sent('editMessageText', p.chat_id, m.text, buttons, m.message_id);
      return ok(messageObject(token, p.chat_id, m));
    },

    editMessageReplyMarkup(token, p) {
      const [m, refused] = findBotMessage(p, botOf(token));
      if (refused) return refused;
      const buttons = buttonsFrom(p.reply_markup);
      if (badButtons(buttons)) return refuse(400, 'Bad Request: BUTTON_DATA_INVALID');
      if (JSON.stringify(m.buttons) === JSON.stringify(buttons)) return refuse(400, NOT_MODIFIED);
      m.buttons = buttons;
      m.edit_date = seconds();
      sent('editMessageReplyMarkup', p.chat_id, m.text, buttons, m.message_id);
      return ok(messageObject(token, p.chat_id, m));
    },

    answerCallbackQuery(token, p) {
      const press = state.presses.get(String(p.callback_query_id ?? ''));
      if (!press || press.bot !== botOf(token) || press.answered || now() - press.at > state.pressMaxAgeMs) return refuse(400, TOO_OLD);
      if (p.text != null && String(p.text).length > MAX_ANSWER) return refuse(400, 'Bad Request: MESSAGE_TOO_LONG');
      press.answered = true;
      sent('answerCallbackQuery', press.chatId, p.text ?? null, null, press.messageId, { callbackQueryId: p.callback_query_id });
      return ok(true);
    },

    getFile(token, p) {
      const f = state.files.get(String(p.file_id ?? ''));
      if (!f || f.bot !== botOf(token)) return refuse(400, 'Bad Request: invalid file_id');
      return ok({ file_id: p.file_id, file_unique_id: `u-${p.file_id}`, file_size: f.bytes.length, file_path: f.path });
    }
  };

  function sent(method, chatId, text, buttons, messageId, extra = {}) {
    state.outbox.push({
      method,
      chatId: chatId == null ? null : chatIdValue(chatId),
      text,
      buttons: buttons ? buttons.map((r) => r.map((b) => ({ text: b.text, data: b.callback_data }))) : null,
      messageId,
      at: now(),
      ...extra
    });
  }

  // ── the control door ────────────────────────────────────────────────────────────────────
  const CONTROL = {
    say(b) {
      if (typeof b.text !== 'string' || !b.text) throw new ControlError('text is required');
      return personSays(b, { text: b.text, content: b.replyTo ? { reply_to_message: { message_id: Number(b.replyTo) } } : {} });
    },
    voice(b) {
      const f = storeFile(b, 'voice', 'oga');
      const voice = { file_id: f.fileId, file_unique_id: f.fileUniqueId, duration: Number(b.duration) || 2, mime_type: 'audio/ogg', file_size: f.size };
      return { ...personSays(b, { content: { voice } }), fileId: f.fileId };
    },
    photo(b) {
      const f = storeFile(b, 'photos', 'jpg');
      const photo = [{ file_id: f.fileId, file_unique_id: f.fileUniqueId, width: 1280, height: 960, file_size: f.size }];
      return { ...personSays(b, { caption: b.caption, content: { photo, ...groupOf(b) } }), fileId: f.fileId };
    },
    document(b) {
      const fileName = typeof b.fileName === 'string' && b.fileName ? b.fileName : 'document.pdf';
      const f = storeFile(b, 'documents', (fileName.split('.').pop() || 'bin').toLowerCase());
      const document = { file_id: f.fileId, file_unique_id: f.fileUniqueId, file_name: fileName, mime_type: b.mimeType || 'application/pdf', file_size: f.size };
      return { ...personSays(b, { caption: b.caption, content: { document, ...groupOf(b) } }), fileId: f.fileId };
    },
    async album(b) {
      const items = Array.isArray(b.items) ? b.items : [];
      if (!items.length) throw new ControlError('items is required');
      const mediaGroupId =
        b.mediaGroupId != null && b.mediaGroupId !== '' ? String(b.mediaGroupId) : `1390${String(state.nextGroup++).padStart(13, '0')}`;
      const split = Math.max(Number(b.split) || 0, 0);
      const gapMs = Math.max(Number(b.gapMs) || 0, 0);
      const bot = controlBot(b.token);
      const out = { mediaGroupId, messageIds: [], updateIds: [], fileIds: [] };
      for (const [k, item] of items.entries()) {
        if (gapMs && k) await sleep(gapMs);
        const body = { ...item, chatId: b.chatId, fromId: b.fromId, token: b.token, mediaGroupId };
        holdPolls = !gapMs;
        let r;
        try {
          r = item.kind === 'document' ? CONTROL.document(body) : CONTROL.photo(body);
        } finally {
          holdPolls = false;
        }
        out.messageIds.push(r.messageId);
        out.updateIds.push(r.updateId);
        out.fileIds.push(r.fileId);
        if (split && k + 1 === split && k + 1 < items.length) {
          out.splitAnswered = !!bot.poll;
          bot.poll?.check();
        }
      }
      bot.poll?.check();
      return out;
    },
    press(b) {
      const chat = state.chats.get(String(b.chatId));
      const m = chat?.messages.find((x) => x.message_id === Number(b.messageId));
      if (!m) throw new ControlError(`no message ${b.messageId} in chat ${b.chatId}`);
      const button = (m.buttons || []).flat().find((x) => x.text === b.text);
      if (!button) throw new ControlError(`message ${b.messageId} shows no button «${b.text}»`);
      // the press goes to the bot whose message it is
      const bot = m.bot;
      const id = `fake-press-${state.nextPress++}`;
      state.presses.set(id, { at: now(), chatId: b.chatId, messageId: m.message_id, answered: false, bot });
      const updateId = deliver(bot, {
        callback_query: {
          id,
          from: person(b.fromId ?? b.chatId),
          message: messageObject(bot.token, b.chatId, m),
          chat_instance: 'fake-chat-instance',
          data: button.callback_data
        }
      });
      return { updateId, callbackQueryId: id };
    },
    open(b) {
      if (b.chatId == null) throw new ControlError('chatId is required');
      chatOf(b.chatId).knownBy.add(controlBot(b.token));
      return {};
    },
    outbox: () => ({ outbox: structuredClone(state.outbox) }),
    chat(b) {
      const chat = state.chats.get(String(b.chatId));
      return {
        chat: (chat?.messages || []).map((m) => ({
          messageId: m.message_id,
          who: m.who,
          ...(m.who === 'user' ? { fromId: m.fromId } : {}),
          kind: m.content?.voice ? 'voice' : m.content?.photo ? 'photo' : m.content?.document ? 'document' : 'text',
          text: m.text ?? m.caption ?? null,
          buttons: m.buttons ? m.buttons.map((r) => r.map((x) => x.text)) : null,
          date: m.date,
          edited: !!m.edit_date
        }))
      };
    },
    status: () => ({
      polls: [...state.bots.values()].filter((x) => x.poll).length,
      waiting: [...state.bots.values()].reduce((n, x) => n + x.updates.length, 0)
    }),
    reset() {
      for (const bot of state.bots.values()) bot.poll?.end(...ok([]));
      state = freshState();
      return {};
    },
    fail(b) {
      if (!b.method || !Number.isInteger(Number(b.status))) throw new ControlError('method and status are required');
      state.fails.set(String(b.method), { status: Number(b.status), times: Number(b.times) || 1, body: b.body });
      return {};
    },
    hold(b) {
      if (!b.method) throw new ControlError('method is required');
      if (Number(b.ms) > 0) state.holds.set(String(b.method), Number(b.ms));
      else state.holds.delete(String(b.method));
      return {};
    },
    clock(b) {
      if (b.advanceMs != null) state.clockOffsetMs += Number(b.advanceMs) || 0;
      if (b.pressMaxAgeMs != null) state.pressMaxAgeMs = Number(b.pressMaxAgeMs);
      return { now: now(), pressMaxAgeMs: state.pressMaxAgeMs };
    },
    recognise(b) {
      state.recognitions.push({ ...b });
      return { queued: state.recognitions.length };
    },
    heard: () => ({ heard: structuredClone(state.heard) })
  };
  CONTROL.recognize = CONTROL.recognise;

  function recognize(mode, bytes) {
    state.heard.push({ mode, bytes: bytes.length, at: now() });
    const i = state.recognitions.findIndex((r) => !r.mode || r.mode === mode);
    if (i < 0) return [503, { ok: false, reason: 'nothing queued for the fake recogniser' }];
    const [r] = state.recognitions.splice(i, 1);
    return [
      200,
      {
        ok: true,
        mode,
        transcript: r.transcript ?? null,
        value: r.value ?? null,
        p: r.p ?? 0.99,
        lr: r.lr ?? null,
        accept: r.accept ?? true,
        reason: r.reason ?? '',
        nFrames: r.nFrames ?? 100,
        // the truncation margin (amount mode) and its longer amount, only when the test tells one
        ...('truncMargin' in r ? { truncMargin: r.truncMargin, truncAlt: r.truncAlt ?? null } : {}),
        ms: 1
      }
    ];
  }

  // ── HTTP ────────────────────────────────────────────────────────────────────────────────
  async function handle(req, res) {
    const url = new URL(req.url, 'http://127.0.0.1');
    const closers = [];
    res.on('close', () => closers.forEach((f) => f()));
    const ctx = { onClose: (f) => closers.push(f) };
    let raw;
    try {
      raw = await readBody(req);
    } catch {
      return reply(res, 413, { ok: false, error_code: 413, description: 'Request Entity Too Large' });
    }

    const file = /^\/file\/bot([^/]+)\/(.+)$/.exec(url.pathname);
    if (file) {
      const bot = botOf(decodeURIComponent(file[1]));
      const f = [...state.files.values()].find((x) => x.path === decodeURIComponent(file[2]) && x.bot === bot);
      if (!f) return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': f.bytes.length });
      return res.end(f.bytes);
    }

    const api = /^\/bot([^/]+)\/([A-Za-z]+)$/.exec(url.pathname);
    if (api) {
      const token = decodeURIComponent(api[1]);
      const name = Object.keys(BOT_API).find((k) => k.toLowerCase() === api[2].toLowerCase());
      let params;
      try {
        params = { ...Object.fromEntries(url.searchParams), ...parseParams(req, raw) };
      } catch {
        return reply(res, 400, { ok: false, error_code: 400, description: "Bad Request: can't parse JSON" });
      }
      if (!name) {
        botOf(token);
        return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
      }
      const held = state.holds.get(name);
      if (held) await sleep(held);
      const fail = state.fails.get(name);
      if (fail) {
        if (--fail.times <= 0) state.fails.delete(name);
        botOf(token);
        return reply(res, fail.status, fail.body ?? { ok: false, error_code: fail.status, description: `Fake failure (${fail.status})` });
      }
      const [status, body] = await BOT_API[name](token, params, ctx);
      return reply(res, status, body);
    }

    if (url.pathname === '/recognize' && req.method === 'POST') {
      const held = state.holds.get('recognize');
      if (held) await sleep(held);
      const [status, body] = recognize(url.searchParams.get('mode') || 'command', raw);
      return reply(res, status, body);
    }

    const control = /^\/_control\/([a-z]+)$/.exec(url.pathname);
    if (control && CONTROL[control[1]]) {
      let body;
      try {
        body = { ...Object.fromEntries(url.searchParams), ...(raw.length ? JSON.parse(raw.toString('utf8')) : {}) };
        return reply(res, 200, { ok: true, ...(await CONTROL[control[1]](body)) });
      } catch (err) {
        return reply(res, 400, { ok: false, error: err instanceof ControlError ? err.message : `bad request: ${err?.message || err}` });
      }
    }
    return reply(res, 404, { ok: false, error_code: 404, description: 'Not Found' });
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) reply(res, 500, { ok: false, error_code: 500, description: `fake-telegram: ${err?.message || err}` });
    });
  });
  // a long poll is held up to its `timeout`: never cut by the server's own limits
  server.requestTimeout = 0;
  return { server };
}

class ControlError extends Error {}

function parseMaybe(v) {
  if (typeof v !== 'string') return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

function parseParams(req, raw) {
  if (!raw.length) return {};
  const type = String(req.headers['content-type'] || '');
  if (type.includes('application/json')) return JSON.parse(raw.toString('utf8'));
  if (type.includes('application/x-www-form-urlencoded')) return Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
  // multipart (sendDocument) is not spoken: its fields are not read
  return {};
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(new Error('too big'));
        req.destroy();
      } else parts.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(parts)));
    req.on('error', reject);
  });
}

function reply(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) });
  res.end(text);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Start the fake on 127.0.0.1; `port` 0 lets the system pick one. */
export async function startFakeTelegram({ port = 0 } = {}) {
  const { server } = createFakeTelegram();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const actual = server.address().port;
  return {
    server,
    port: actual,
    url: `http://127.0.0.1:${actual}`,
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      })
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === fs.realpathSync(process.argv[1])) {
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 0;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error('usage: node fake-telegram.mjs --port <port>');
    process.exit(2);
  }
  const fake = await startFakeTelegram({ port });
  console.log(`fake-telegram listening on ${fake.url}`);
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, () => fake.close().then(() => process.exit(0)));
  }
}
