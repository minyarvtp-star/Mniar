import { randomUUID } from "node:crypto";
import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { SessionStore } from "./session-store.js";

type Pending = { client: TelegramClient; phone: string; phoneCodeHash: string; expiresAt: number };
type Active = { client: TelegramClient; user: { id: string; firstName: string; username?: string }; expiresAt: number; peers: Map<string, any>; lastPersistedAt?: number };

export class TelegramGateway {
  private pending = new Map<string, Pending>();
  private active = new Map<string, Active>();
  constructor(private readonly ttlMs: number, private readonly apiId?: number, private readonly apiHash?: string, private readonly store?: SessionStore) {}

  async initialize() {
    if (!this.store || !this.apiId || !this.apiHash) return;
    await this.store.initialize();
    const saved = await this.store.loadAll();
    for (const item of saved) {
      if (item.expiresAt <= Date.now()) continue;
      const client = new TelegramClient(new StringSession(item.session), this.apiId, this.apiHash, { connectionRetries: 3 });
      try {
        await client.connect();
        const me: any = await client.getMe();
        this.active.set(item.token, { client, user: { id: String(me.id), firstName: me.firstName ?? item.user.firstName, username: me.username ?? item.user.username }, expiresAt: item.expiresAt, peers: new Map<string, any>() });
      } catch {
        await client.disconnect().catch(() => undefined);
        await this.store.delete(item.token).catch(() => undefined);
      }
    }
  }

  private pruneExpiredPending(now = Date.now()) {
    for (const [id, item] of this.pending) {
      if (item.expiresAt <= now) {
        this.pending.delete(id);
        void item.client.disconnect().catch(() => undefined);
      }
    }
  }

  private persistSession(token: string, session: Active) {
    if (!this.store) return;
    const now = Date.now();
    if (session.lastPersistedAt && now - session.lastPersistedAt < 60_000) return;
    session.lastPersistedAt = now;
    void this.store.save({ token, session: (session.client.session as StringSession).save(), user: session.user, expiresAt: session.expiresAt })
      .catch(() => { session.lastPersistedAt = 0; });
  }

  async requestCode(phone: string, apiId: number, apiHash: string) {
    this.pruneExpiredPending();
    const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 3 });
    try {
      await client.connect();
      const sent = await client.sendCode({ apiId, apiHash }, phone);
      const challengeId = randomUUID();
      this.pending.set(challengeId, { client, phone, phoneCodeHash: sent.phoneCodeHash, expiresAt: Date.now() + Math.min(this.ttlMs, 10 * 60_000) });
      return { challengeId };
    } catch (error) {
      await client.disconnect().catch(() => undefined);
      throw error;
    }
  }

  async verify(challengeId: string, code: string, password?: string) {
    this.pruneExpiredPending();
    const item = this.pending.get(challengeId);
    if (!item || item.expiresAt <= Date.now()) throw new Error("Challenge expired");
    try {
      await item.client.invoke(new Api.auth.SignIn({ phoneNumber: item.phone, phoneCodeHash: item.phoneCodeHash, phoneCode: code }));
    } catch (error: any) {
      if (error?.errorMessage === "SESSION_PASSWORD_NEEDED") {
        if (!password) return { passwordNeeded: true as const };
        await item.client.signInWithPassword(
          { apiId: Number(process.env.TELEGRAM_API_ID), apiHash: process.env.TELEGRAM_API_HASH! },
          { password: async () => password, onError: async (e) => { throw e; } }
        );
      } else throw error;
    }
    const me: any = await item.client.getMe();
    const sessionToken = randomUUID();
    const user = { id: String(me.id), firstName: me.firstName ?? "Telegram user", username: me.username };
    const expiresAt = Date.now() + this.ttlMs;
    if (this.store) await this.store.save({ token: sessionToken, session: (item.client.session as StringSession).save(), user, expiresAt });
    this.active.set(sessionToken, { client: item.client, user, expiresAt, peers: new Map<string, any>(), lastPersistedAt: Date.now() });
    this.pending.delete(challengeId);
    return { passwordNeeded: false as const, sessionToken, user: this.active.get(sessionToken)!.user };
  }

  getUser(token: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) {
      if (session) {
        this.active.delete(token);
        void session.client.disconnect().catch(() => undefined);
        void this.store?.delete(token).catch(() => undefined);
      }
      return null;
    }
    session.expiresAt = Date.now() + this.ttlMs;
    this.persistSession(token, session);
    return session.user;
  }

  async getDialogs(token: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const dialogs: any[] = [];
    for await (const dialog of session.client.iterDialogs({ limit: 50 })) {
      const dialogId = String(dialog.id);
      session.peers.set(dialogId, dialog.entity);
      dialogs.push({
        id: dialogId, title: dialog.title ?? "محادثة",
        unreadCount: dialog.unreadCount ?? 0,
        lastMessage: dialog.message?.message ?? "",
      });
    }
    return dialogs;
  }


  async getMessages(token: string, peer: string, limit = 50, offsetId?: number) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    const messages = await session.client.getMessages(entity, { limit, ...(offsetId ? { offsetId } : {}) });
    return messages.map((item: any) => ({
      id: String(item.id), text: item.message ?? "", outgoing: Boolean(item.out),
      date: item.date ? new Date(Number(item.date) * 1000).toISOString() : null,
      hasMedia: Boolean(item.media), mediaType: item.photo ? "photo" : item.media?.document?.mimeType ?? null
    })).filter((item: any) => item.text || item.hasMedia).reverse();
  }


  async getMedia(token: string, peer: string, messageId: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    const items: any = await session.client.getMessages(entity, { ids: [Number(messageId)] });
    const message = Array.isArray(items) ? items[0] : items;
    if (!message?.media) throw new Error("Message has no media");
    const data = await session.client.downloadMedia(message, {}) as Buffer | undefined;
    if (!data) throw new Error("Media download failed");
    const mimeType = message.media?.document?.mimeType || "image/jpeg";
    return { data, mimeType };
  }

  async sendMedia(token: string, peer: string, file: Buffer, fileName: string, mimeType: string, caption = "") {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    await session.client.sendFile(entity, { file, caption, forceDocument: !mimeType.startsWith("image/") });
  }

  async sendMessage(token: string, peer: string, message: string, replyTo?: number) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    await session.client.sendMessage(entity, { message, ...(replyTo ? { replyTo } : {}) });
  }

  private requireSession(token: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    session.expiresAt = Date.now() + this.ttlMs;
    this.persistSession(token, session);
    return session;
  }

  private requirePeer(token: string, peer: string) {
    const session = this.requireSession(token);
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    return { session, entity };
  }

  async editMessage(token: string, peer: string, messageId: number, text: string) {
    const { session, entity } = this.requirePeer(token, peer);
    await session.client.editMessage(entity, { message: messageId, text });
  }

  async deleteMessage(token: string, peer: string, messageId: number, revoke = true) {
    const { session, entity } = this.requirePeer(token, peer);
    await session.client.deleteMessages(entity, [messageId], { revoke });
  }

  async forwardMessage(token: string, fromPeer: string, toPeer: string, messageId: number) {
    const { session, entity: source } = this.requirePeer(token, fromPeer);
    const target = session.peers.get(toPeer);
    if (!target) throw new Error("Unknown destination peer");
    await session.client.forwardMessages(target, { messages: [messageId], fromPeer: source });
  }

  async pinMessage(token: string, peer: string, messageId: number, unpin = false) {
    const { session, entity } = this.requirePeer(token, peer);
    if (unpin) await session.client.unpinMessage(entity, messageId);
    else await session.client.pinMessage(entity, messageId, { notify: false });
  }

  async markRead(token: string, peer: string, maxId?: number) {
    const { session, entity } = this.requirePeer(token, peer);
    await session.client.markAsRead(entity, maxId);
  }

  async setTyping(token: string, peer: string) {
    const { session, entity } = this.requirePeer(token, peer);
    await session.client.invoke(new Api.messages.SetTyping({ peer: entity, action: new Api.SendMessageTypingAction() }));
  }

  async sendReaction(token: string, peer: string, messageId: number, emoji: string) {
    const { session, entity } = this.requirePeer(token, peer);
    await session.client.invoke(new Api.messages.SendReaction({
      peer: entity, msgId: messageId, reaction: [new Api.ReactionEmoji({ emoticon: emoji })]
    }));
  }

  async searchContacts(token: string, query: string) {
    const session = this.requireSession(token);
    const result: any = await session.client.invoke(new Api.contacts.Search({ q: query, limit: 30 }));
    return (result.users ?? []).map((u: any) => { session.peers.set(String(u.id), u); return {
      id: String(u.id), firstName: u.firstName ?? "", lastName: u.lastName ?? "",
      username: u.username ?? null, phone: u.phone ?? null, isBot: Boolean(u.bot)
    }; });
  }

  async createGroup(token: string, title: string, usernames: string[]) {
    const session = this.requireSession(token);
    const users = await Promise.all(usernames.map(name => session.client.getEntity(name)));
    const result: any = await session.client.invoke(new Api.messages.CreateChat({ users, title }));
    const chat = result.chats?.[0];
    if (!chat) throw new Error("Telegram did not return the created group");
    session.peers.set(String(chat.id), chat);
    return { id: String(chat.id), title: chat.title ?? title };
  }

  async createChannel(token: string, title: string, about: string, broadcast: boolean) {
    const session = this.requireSession(token);
    const result: any = await session.client.invoke(new Api.channels.CreateChannel({
      title, about, broadcast, megagroup: !broadcast
    }));
    const chat = result.chats?.[0];
    if (!chat) throw new Error("Telegram did not return the created channel");
    session.peers.set(String(chat.id), chat);
    return { id: String(chat.id), title: chat.title ?? title, broadcast };
  }

  async searchMessages(token: string, peer: string, query: string) {
    const { session, entity } = this.requirePeer(token, peer);
    const found = await session.client.getMessages(entity, { search: query, limit: 50 });
    return found.map((item: any) => ({
      id: String(item.id), text: item.message ?? "", outgoing: Boolean(item.out),
      date: item.date ? new Date(Number(item.date) * 1000).toISOString() : null,
      hasMedia: Boolean(item.media), mediaType: item.photo ? "photo" : item.media?.document?.mimeType ?? null
    }));
  }

  async scheduleMessage(token: string, peer: string, message: string, scheduleAt: number) {
    const { session, entity } = this.requirePeer(token, peer);
    const now = Math.floor(Date.now() / 1000);
    if (!Number.isInteger(scheduleAt) || scheduleAt < now + 10 || scheduleAt > now + 365 * 24 * 60 * 60) {
      throw new Error("Scheduled time must be between 10 seconds and one year from now");
    }
    await session.client.sendMessage(entity, { message, schedule: scheduleAt });
  }

  async updateProfile(token: string, profile: { firstName?: string; lastName?: string; about?: string }) {
    const session = this.requireSession(token);
    const result: any = await session.client.invoke(new Api.account.UpdateProfile({
      firstName: profile.firstName, lastName: profile.lastName, about: profile.about
    }));
    session.user.firstName = result.firstName ?? session.user.firstName;
    session.user.username = result.username ?? session.user.username;
    return session.user;
  }

  async setBlocked(token: string, peer: string, blocked: boolean) {
    const { session, entity } = this.requirePeer(token, peer);
    const input = await session.client.getInputEntity(entity);
    if (blocked) await session.client.invoke(new Api.contacts.Block({ id: input }));
    else await session.client.invoke(new Api.contacts.Unblock({ id: input }));
  }

  async getScheduledMessages(token: string, peer: string) {
    const { session, entity } = this.requirePeer(token, peer);
    const result: any = await session.client.invoke(new Api.messages.GetScheduledHistory({
      peer: await session.client.getInputEntity(entity), hash: 0 as any
    }));
    return (result.messages ?? []).map((item: any) => ({
      id: String(item.id), text: item.message ?? "",
      date: item.date ? new Date(Number(item.date) * 1000).toISOString() : null
    }));
  }

  async getContacts(token: string) {
    const session = this.requireSession(token);
    const result: any = await session.client.invoke(new Api.contacts.GetContacts({ hash: 0 as any }));
    return (result.users ?? []).map((u: any) => { session.peers.set(String(u.id), u); return {
      id: String(u.id), firstName: u.firstName ?? "", lastName: u.lastName ?? "",
      username: u.username ?? null, phone: u.phone ?? null
    }; });
  }

  async logout(token: string) {
    const session = this.active.get(token);
    if (!session) return;
    this.active.delete(token);
    await this.store?.delete(token).catch(() => undefined);
    await session.client.disconnect().catch(() => undefined);
  }

  async closeAll() {
    for (const item of this.pending.values()) await item.client.disconnect().catch(() => undefined);
    for (const item of this.active.values()) await item.client.disconnect().catch(() => undefined);
    this.pending.clear(); this.active.clear();
    await this.store?.close().catch(() => undefined);
  }
}
