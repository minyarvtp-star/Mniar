import "dotenv/config";
import Fastify from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import staticPlugin from "@fastify/static";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { TelegramGateway } from "./telegram.js";
import { SessionStore } from "./session-store.js";

const envSchema = z.object({
  PORT: z.coerce.number().default(8080),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  TELEGRAM_API_ID: z.preprocess((v) => v === "" ? undefined : v, z.coerce.number().int().positive().optional()),
  TELEGRAM_API_HASH: z.preprocess((v) => v === "" ? undefined : v, z.string().min(10).optional()),
  SESSION_TTL_MINUTES: z.coerce.number().min(5).max(43200).default(43200),
  DATABASE_URL: z.string().url().optional(),
  SESSION_ENCRYPTION_KEY: z.string().optional()
});
const env = envSchema.parse(process.env);
const app = Fastify({ logger: true, bodyLimit: 16 * 1024 * 1024, trustProxy: true });
const sessionStore = env.DATABASE_URL && env.SESSION_ENCRYPTION_KEY
  ? new SessionStore(env.DATABASE_URL, env.SESSION_ENCRYPTION_KEY)
  : undefined;
const telegram = new TelegramGateway(env.SESSION_TTL_MINUTES * 60_000, env.TELEGRAM_API_ID, env.TELEGRAM_API_HASH, sessionStore);
if (sessionStore) await telegram.initialize();
else app.log.warn("Persistent Telegram sessions are disabled: DATABASE_URL and SESSION_ENCRYPTION_KEY are required.");

await app.register(helmet);
await app.register(cors, { origin: (origin, callback) => {
  const allowed = !origin || env.WEB_ORIGIN.split(",").map((v) => v.trim()).includes(origin) || origin === process.env.RENDER_EXTERNAL_URL;
  callback(null, allowed);
}, credentials: true });
await app.register(rateLimit, { max: 180, timeWindow: "1 minute" });
await app.register(staticPlugin, {
  root: fileURLToPath(new URL("../../web/dist", import.meta.url)),
  prefix: "/"
});

app.get("/health", { config: { rateLimit: false } }, async () => ({ ok: true, service: "munyar-telegram-api", timestamp: new Date().toISOString() }));
app.get("/api/config", async () => ({
  telegramConfigured: Boolean(env.TELEGRAM_API_ID && env.TELEGRAM_API_HASH),
  mode: "telegram-mtproto",
  sessionPersistenceEnabled: Boolean(sessionStore)
}));

app.post<{ Body: { phone: string } }>("/api/auth/code", { config: { rateLimit: { max: 5, timeWindow: "1 minute" } } }, async (request, reply) => {
  const body = z.object({ phone: z.string().trim().min(5).max(24) }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: "أدخل رقم هاتف صحيحاً مع رمز الدولة." });
  if (!env.TELEGRAM_API_ID || !env.TELEGRAM_API_HASH) return reply.code(503).send({ error: "إعدادات Telegram API غير مكتملة على الخادم." });
  try {
    const result = await telegram.requestCode(body.data.phone, env.TELEGRAM_API_ID, env.TELEGRAM_API_HASH);
    return { ok: true, challengeId: result.challengeId, message: "تم طلب رمز التحقق من Telegram." };
  } catch (error) {
    request.log.error(error);
    return reply.code(502).send({ error: "تعذر طلب رمز التحقق من Telegram. تحقق من الرقم وحاول مجدداً." });
  }
});

app.post<{ Body: { challengeId: string; code: string; password?: string } }>("/api/auth/verify", { config: { rateLimit: { max: 10, timeWindow: "1 minute" } } }, async (request, reply) => {
  const body = z.object({
    challengeId: z.string().uuid(), code: z.string().trim().min(3).max(12),
    password: z.string().max(256).optional()
  }).safeParse(request.body);
  if (!body.success) return reply.code(400).send({ error: "بيانات التحقق غير مكتملة." });
  try {
    const result = await telegram.verify(body.data.challengeId, body.data.code, body.data.password);
    if (result.passwordNeeded) return reply.code(202).send({ passwordRequired: true, message: "يتطلب الحساب كلمة مرور التحقق بخطوتين." });
    return { ok: true, sessionToken: result.sessionToken, user: result.user };
  } catch (error) {
    request.log.error(error);
    return reply.code(401).send({ error: "فشل التحقق. تأكد من الرمز أو كلمة مرور التحقق بخطوتين." });
  }
});

app.post<{ Headers: { authorization?: string } }>("/api/auth/logout", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (token) await telegram.logout(token);
  return { ok: true };
});

app.get<{ Headers: { authorization?: string } }>("/api/me", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  const user = token ? telegram.getUser(token) : null;
  if (!user) return reply.code(401).send({ error: "انتهت الجلسة أو لم يتم تسجيل الدخول." });
  return { user };
});

app.get<{ Headers: { authorization?: string } }>("/api/dialogs", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  try { return { dialogs: await telegram.getDialogs(token) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحميل المحادثات." }); }
});


app.get<{ Headers: { authorization?: string }; Params: { peer: string }; Querystring: { limit?: string; offsetId?: string } }>("/api/messages/:peer", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  const limit = Math.min(100, Math.max(1, Number(request.query.limit ?? 50) || 50));
  const offsetId = request.query.offsetId ? Number(request.query.offsetId) : undefined;
  if (offsetId !== undefined && (!Number.isSafeInteger(offsetId) || offsetId <= 0)) return reply.code(400).send({ error: "مؤشر الرسائل غير صالح." });
  try { return { messages: await telegram.getMessages(token, request.params.peer, limit, offsetId) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحميل الرسائل." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; message: string; replyTo?: number } }>("/api/messages", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  const body = z.object({ peer: z.string().min(1).max(128), message: z.string().trim().min(1).max(4096), replyTo: z.number().int().positive().optional() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "نص الرسالة غير صالح." });
  try { await telegram.sendMessage(token, body.data.peer, body.data.message, body.data.replyTo); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر إرسال الرسالة." }); }
});



app.get<{ Headers: { authorization?: string }; Params: { peer: string; messageId: string } }>("/api/media/:peer/:messageId", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!/^\d+$/.test(request.params.messageId)) return reply.code(400).send({ error: "معرّف الرسالة غير صالح." });
  try {
    const media = await telegram.getMedia(token, request.params.peer, request.params.messageId);
    return reply.type(media.mimeType).header("Cache-Control", "private, no-store").send(media.data);
  } catch (error) {
    request.log.error(error);
    return reply.code(404).send({ error: "تعذر تحميل الوسائط." });
  }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; fileName: string; mimeType: string; data: string; caption?: string } }>("/api/media", async (request, reply) => {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, "");
  const body = z.object({
    peer: z.string().min(1).max(128),
    fileName: z.string().trim().min(1).max(180),
    mimeType: z.string().min(3).max(120),
    data: z.string().min(1).max(14_000_000).regex(/^[A-Za-z0-9+/]+={0,2}$/),
    caption: z.string().max(1024).optional()
  }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "ملف الصورة غير صالح أو حجمه كبير." });
  try {
    const file = Buffer.from(body.data.data, "base64");
    if (!file.length || file.length > 10 * 1024 * 1024) return reply.code(413).send({ error: "الحد الأقصى لحجم الملف 10 ميغابايت." });
    await telegram.sendMedia(token, body.data.peer, file, body.data.fileName, body.data.mimeType, body.data.caption ?? "");
    return { ok: true };
  } catch (error) {
    request.log.error(error);
    return reply.code(502).send({ error: "تعذر إرسال الملف عبر Telegram." });
  }
});

const authToken = (request: { headers: { authorization?: string } }) =>
  request.headers.authorization?.replace(/^Bearer\s+/i, "");

app.get<{ Headers: { authorization?: string } }>("/api/contacts", async (request, reply) => {
  const token = authToken(request);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  try { return { contacts: await telegram.getContacts(token) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحميل جهات الاتصال." }); }
});

app.get<{ Headers: { authorization?: string }; Querystring: { q?: string } }>("/api/contacts/search", async (request, reply) => {
  const token = authToken(request);
  const q = (request.query.q ?? "").trim();
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (q.length < 2 || q.length > 100) return reply.code(400).send({ error: "أدخل حرفين على الأقل للبحث." });
  try { return { results: await telegram.searchContacts(token, q) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر البحث عن المستخدمين." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; messageId: number; text: string } }>("/api/messages/edit", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), messageId: z.number().int().positive(), text: z.string().min(1).max(4096) }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات تعديل الرسالة غير صالحة." });
  try { await telegram.editMessage(token, body.data.peer, body.data.messageId, body.data.text); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تعديل الرسالة. قد لا تملك صلاحية تعديلها." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; messageId: number; revoke?: boolean } }>("/api/messages/delete", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), messageId: z.number().int().positive(), revoke: z.boolean().optional() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات حذف الرسالة غير صالحة." });
  try { await telegram.deleteMessage(token, body.data.peer, body.data.messageId, body.data.revoke ?? true); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر حذف الرسالة." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { fromPeer: string; toPeer: string; messageId: number } }>("/api/messages/forward", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ fromPeer: z.string().min(1).max(128), toPeer: z.string().min(1).max(128), messageId: z.number().int().positive() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات إعادة التوجيه غير صالحة." });
  try { await telegram.forwardMessage(token, body.data.fromPeer, body.data.toPeer, body.data.messageId); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذرت إعادة توجيه الرسالة." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; messageId: number; unpin?: boolean } }>("/api/messages/pin", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), messageId: z.number().int().positive(), unpin: z.boolean().optional() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات تثبيت الرسالة غير صالحة." });
  try { await telegram.pinMessage(token, body.data.peer, body.data.messageId, body.data.unpin ?? false); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تثبيت الرسالة أو لا تملك الصلاحية." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; messageId?: number } }>("/api/messages/read", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), messageId: z.number().int().positive().optional() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات القراءة غير صالحة." });
  try { await telegram.markRead(token, body.data.peer, body.data.messageId); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحديث حالة القراءة." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; messageId: number; emoji: string } }>("/api/messages/reaction", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), messageId: z.number().int().positive(), emoji: z.string().min(1).max(16) }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "التفاعل غير صالح." });
  try { await telegram.sendReaction(token, body.data.peer, body.data.messageId, body.data.emoji); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر إرسال التفاعل." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string } }>("/api/messages/typing", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128) }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "المحادثة غير صالحة." });
  try { await telegram.setTyping(token, body.data.peer); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر إرسال حالة الكتابة." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { title: string; usernames: string[] } }>("/api/groups", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ title: z.string().trim().min(1).max(128), usernames: z.array(z.string().trim().min(1).max(64)).min(1).max(50) }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "أدخل اسم المجموعة ومستخدمًا واحدًا على الأقل." });
  try { return { ok: true, group: await telegram.createGroup(token, body.data.title, body.data.usernames) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر إنشاء المجموعة. تحقق من أسماء المستخدمين." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { title: string; about?: string; broadcast: boolean } }>("/api/channels", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ title: z.string().trim().min(1).max(128), about: z.string().max(255).optional(), broadcast: z.boolean() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات القناة غير صالحة." });
  try { return { ok: true, channel: await telegram.createChannel(token, body.data.title, body.data.about ?? "", body.data.broadcast) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر إنشاء القناة." }); }
});

app.get<{ Headers: { authorization?: string }; Params: { peer: string }; Querystring: { q?: string } }>("/api/messages/:peer/search", async (request, reply) => {
  const token = authToken(request);
  const q = (request.query.q ?? "").trim();
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (q.length < 2 || q.length > 200) return reply.code(400).send({ error: "أدخل حرفين على الأقل للبحث." });
  try { return { messages: await telegram.searchMessages(token, request.params.peer, q) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر البحث في المحادثة." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; message: string; scheduleAt: number } }>("/api/messages/schedule", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), message: z.string().trim().min(1).max(4096), scheduleAt: z.number().int().positive() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات جدولة الرسالة غير صالحة." });
  try { await telegram.scheduleMessage(token, body.data.peer, body.data.message, body.data.scheduleAt); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(400).send({ error: "تعذرت جدولة الرسالة. تحقق من الموعد." }); }
});

app.get<{ Headers: { authorization?: string }; Params: { peer: string } }>("/api/messages/:peer/scheduled", async (request, reply) => {
  const token = authToken(request);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  try { return { messages: await telegram.getScheduledMessages(token, request.params.peer) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحميل الرسائل المجدولة." }); }
});

app.patch<{ Headers: { authorization?: string }; Body: { firstName?: string; lastName?: string; about?: string } }>("/api/profile", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ firstName: z.string().trim().min(1).max(64).optional(), lastName: z.string().max(64).optional(), about: z.string().max(70).optional() }).refine(value => Object.keys(value).length > 0).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات الملف الشخصي غير صالحة." });
  try { return { ok: true, user: await telegram.updateProfile(token, body.data) }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحديث الملف الشخصي." }); }
});

app.post<{ Headers: { authorization?: string }; Body: { peer: string; blocked: boolean } }>("/api/contacts/block", async (request, reply) => {
  const token = authToken(request);
  const body = z.object({ peer: z.string().min(1).max(128), blocked: z.boolean() }).safeParse(request.body);
  if (!token || !telegram.getUser(token)) return reply.code(401).send({ error: "سجّل الدخول أولاً." });
  if (!body.success) return reply.code(400).send({ error: "بيانات الحظر غير صالحة." });
  try { await telegram.setBlocked(token, body.data.peer, body.data.blocked); return { ok: true }; }
  catch (error) { request.log.error(error); return reply.code(502).send({ error: "تعذر تحديث قائمة الحظر." }); }
});

app.setNotFoundHandler((request, reply) => {
  if (request.method === "GET" && !request.url.startsWith("/api/") && !request.url.startsWith("/health")) {
    return reply.sendFile("index.html");
  }
  return reply.code(404).send({ error: "Not found" });
});

app.addHook("onClose", async () => telegram.closeAll());
await app.listen({ port: env.PORT, host: "0.0.0.0" });
