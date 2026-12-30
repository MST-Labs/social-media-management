// Telegram Bot API: https://core.telegram.org/bots/api

import { fileProblem } from './catalog.ts';
import { fileBlob, fileName, limits, need, permanent, request, unclear, withLink } from './http.ts';
import type { Adapter, Credentials, FetchLike, InboxMessage, MediaFile, PublishInput, PublishResult } from './types.ts';
import { NetworkError } from './types.ts';

async function call(
  cred: Credentials,
  fetch: FetchLike,
  method: string,
  params: Record<string, unknown> | FormData,
  step: 'create' | 'read' = 'read',
): Promise<any> {
  const token = need(cred, 'botToken', 'Telegram');
  const form = params instanceof FormData;
  const { data } = await request(fetch, `https://api.telegram.org/bot${token}/${method}`, {
    provider: 'Telegram',
    step,
    method: 'POST',
    secrets: [token],
    ...(form ? { body: params, timeoutMs: limits.uploadMs } : { json: params }),
    // An unknown or malformed token is answered with 404.
    classify: status =>
      status === 404
        ? new NetworkError('auth', 'Telegram does not recognise the bot token. Reconnect the account.')
        : status === 409
          ? permanent('Telegram cannot list messages because this bot is connected to a webhook elsewhere.')
          : undefined,
  });
  if (data?.ok !== true) throw unclear('Telegram', step, 'sent an unexpected reply');
  return data.result;
}

function toResult(result: any): PublishResult {
  const list = Array.isArray(result) ? result : [result];
  const chat = list[0]?.chat;
  if (!chat || list.some(m => !m?.message_id)) throw unclear('Telegram', 'create', 'did not say which message it created');
  return {
    remoteId: `${chat.id}:${list.map(m => m.message_id).join(',')}`,
    ...(chat.username ? { url: `https://t.me/${chat.username}/${list[0].message_id}` } : {}),
  };
}

function checkMedia(media: MediaFile[]): void {
  if (media.length > 10) throw permanent('Telegram allows at most 10 pictures or videos in one post.');
  for (const m of media) {
    const no = fileProblem('telegram', m);
    if (no) throw permanent(no);
  }
}

async function publish(cred: Credentials, input: PublishInput, fetch: FetchLike): Promise<PublishResult> {
  const chatId = need(cred, 'chatId', 'Telegram');
  const text = withLink(input);
  const { media } = input;
  const max = media.length ? 1024 : 4096;
  if ([...text].length > max)
    throw permanent(
      `This text is too long for Telegram: ${media.length ? 'a caption under a picture or video' : 'a message'} can have at most ${max} characters.`,
    );
  if (!media.length) {
    if (!text.trim()) throw permanent('This post has no text and no media.');
    return toResult(await call(cred, fetch, 'sendMessage', { chat_id: chatId, text }, 'create'));
  }
  checkMedia(media);
  const form = new FormData();
  form.set('chat_id', chatId);
  if (media.length === 1) {
    const [m] = media;
    const field = m.kind === 'image' ? 'photo' : 'video';
    form.set(field, await fileBlob(m), fileName(m));
    if (text) form.set('caption', text);
    return toResult(await call(cred, fetch, m.kind === 'image' ? 'sendPhoto' : 'sendVideo', form, 'create'));
  }
  const group = [];
  for (const [i, m] of media.entries()) {
    form.set(`file${i}`, await fileBlob(m), fileName(m));
    group.push({ type: m.kind === 'image' ? 'photo' : 'video', media: `attach://file${i}`, ...(i === 0 && text ? { caption: text } : {}) });
  }
  form.set('media', JSON.stringify(group));
  return toResult(await call(cred, fetch, 'sendMediaGroup', form, 'create'));
}

export const adapter: Adapter = {
  network: 'telegram',
  async verify(cred, fetch) {
    const me = await call(cred, fetch, 'getMe', {});
    const chat = await call(cred, fetch, 'getChat', { chat_id: need(cred, 'chatId', 'Telegram') });
    const name = chat.title ?? chat.username ?? String(chat.id);
    return {
      remoteAccountId: String(chat.id),
      handle: chat.username ? `@${chat.username}` : name,
      displayName: name,
      notes: [`Posts are sent by the bot @${me.username}. It must be allowed to post in this chat.`],
    };
  },
  publish,
  async accountMetrics(cred, fetch) {
    const count = await call(cred, fetch, 'getChatMemberCount', { chat_id: need(cred, 'chatId', 'Telegram') });
    return typeof count === 'number' ? [{ name: 'followers', value: count }] : [];
  },
  async inbox(cred, cursor, fetch) {
    const updates: any[] = await call(cred, fetch, 'getUpdates', {
      timeout: 0,
      allowed_updates: ['message'],
      ...(cursor ? { offset: Number(cursor) } : {}),
    });
    const messages: InboxMessage[] = [];
    let next = cursor;
    for (const u of updates) {
      next = String(u.update_id + 1);
      const m = u.message;
      if (m?.chat?.type !== 'private') continue;
      const text = m.text ?? m.caption;
      if (!text) continue;
      messages.push({
        remoteId: `${m.chat.id}:${m.message_id}`,
        kind: 'dm',
        text,
        author: m.from?.username ? `@${m.from.username}` : [m.from?.first_name, m.from?.last_name].filter(Boolean).join(' ') || 'Unknown',
        receivedAt: new Date(m.date * 1000).toISOString(),
        context: { chatId: String(m.chat.id), messageId: String(m.message_id) },
      });
    }
    return { messages, cursor: next };
  },
  async reply(cred, context, text, _key, fetch) {
    if ([...text].length > 4096) throw permanent('A Telegram message can have at most 4096 characters.');
    return toResult(
      await call(
        cred,
        fetch,
        'sendMessage',
        { chat_id: context.chatId, text, reply_parameters: { message_id: Number(context.messageId) } },
        'create',
      ),
    );
  },
};
