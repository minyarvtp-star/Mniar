import { randomUUID } from "node:crypto";
import { Api, TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions/index.js";
import { SessionStore } from "./session-store.js";

type Pending = { client: TelegramClient; phone: string; phoneCodeHash: string; expiresAt: number };
type Active = { client: TelegramClient; user: { id: string; firstName: string; username?: string }; expiresAt: number; peers: Map<string, any> };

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

  async requestCode(phone: string, apiId: number, apiHash: string) {
    const client = new TelegramClient(new StringSession(""), apiId, apiHash, { connectionRetries: 3 });
    await client.connect();
    const sent = await client.sendCode({ apiId, apiHash }, phone);
    const challengeId = randomUUID();
    this.pending.set(challengeId, { client, phone, phoneCodeHash: sent.phoneCodeHash, expiresAt: Date.now() + this.ttlMs });
    return { challengeId };
  }

  async verify(challengeId: string, code: string, password?: string) {
    const item = this.pending.get(challengeId);
    if (!item || item.expiresAt < Date.now()) throw new Error("Challenge expired");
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
    this.active.set(sessionToken, { client: item.client, user, expiresAt, peers: new Map<string, any>() });
    this.pending.delete(challengeId);
    return { passwordNeeded: false as const, sessionToken, user: this.active.get(sessionToken)!.user };
  }

  getUser(token: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) { this.active.delete(token); return null; }
    session.expiresAt = Date.now() + this.ttlMs;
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


  async getMessages(token: string, peer: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    const messages = await session.client.getMessages(entity, { limit: 50 });
    return messages.map((item: any) => ({
      id: String(item.id), text: item.message ?? "", outgoing: Boolean(item.out),
      date: item.date ? new Date(Number(item.date) * 1000).toISOString() : null
      hasMedia: Boolean(item.media), mediaType: item.photo ? "photo" : item.media?.document?.mimeType ?? null\n    })).filter((item: any) => item.text || item.hasMedia);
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

  async sendMessage(token: string, peer: string, message: string) {
    const session = this.active.get(token);
    if (!session || session.expiresAt < Date.now()) throw new Error("Session expired");
    const entity = session.peers.get(peer);
    if (!entity) throw new Error("Unknown peer; refresh dialogs first");
    await session.client.sendMessage(entity, { message });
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
