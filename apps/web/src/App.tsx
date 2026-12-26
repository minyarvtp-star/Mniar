import { useEffect, useMemo, useRef, useState } from "react";
import { BrandMark } from "./components/BrandMark";
import { Search, Settings2, MessageCircle, Send, Paperclip, Smile, ShieldCheck, Smartphone, ArrowLeft, LogOut, RefreshCw, LockKeyhole, Sparkles, ImagePlus, UsersRound, RadioTower, UserRoundSearch, Pencil, Trash2, Forward, Pin, Heart, Reply, CalendarClock } from "lucide-react";

const API = import.meta.env.VITE_API_URL || "";
type Dialog = { id: string; title: string; unreadCount: number; lastMessage: string; date: string | null };
type User = { id: string; firstName: string; username?: string };
type ChatMessage = { id: string; text: string; outgoing: boolean; date: string | null; hasMedia?: boolean; mediaType?: string | null };

export default function App() {
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [twoFaPassword, setTwoFaPassword] = useState("");
  const [twoFa, setTwoFa] = useState(false);
  const [challenge, setChallenge] = useState("");
  const [token, setToken] = useState(localStorage.getItem("munyar_session") || "");
  const [user, setUser] = useState<User | null>(null);
  const [dialogs, setDialogs] = useState<Dialog[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [hasMoreMessages, setHasMoreMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const messageListRef = useRef<HTMLDivElement>(null);
  const stickToBottom = useRef(true);
  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>({});
  const [selected, setSelected] = useState<Dialog | null>(null);
  const [message, setMessage] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("جارٍ الاتصال بالخادم...");
  const [busy, setBusy] = useState(false);
  const [config, setConfig] = useState<{ telegramConfigured: boolean } | null>(null);
  const [error, setError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [contactQuery, setContactQuery] = useState("");
  const [contactResults, setContactResults] = useState<Array<{id:string;firstName:string;lastName:string;username?:string|null;phone?:string|null}>>([]);
  const [showContacts, setShowContacts] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);

  const headers = useMemo(() => ({ "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }), [token]);
  const mediaKey = messages.filter(item => item.hasMedia).map(item => item.id).join(",");

  async function loadConfig() {
    try {
      const [health, cfg] = await Promise.all([fetch(`${API}/health`), fetch(`${API}/api/config`)]);
      if (!health.ok || !cfg.ok) throw new Error();
      setConfig(await cfg.json()); setStatus("الخادم متصل");
    } catch { setStatus("بانتظار تشغيل الخادم"); }
  }
  async function loadDialogs(t = token) {
    const response = await fetch(`${API}/api/dialogs`, { headers: { Authorization: `Bearer ${t}` } });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "تعذر تحميل المحادثات");
    setDialogs(data.dialogs);
  }
  useEffect(() => { void loadConfig(); }, []);
  useEffect(() => {
    if (!token) return;
    let alive = true;
    const restore = async () => {
      try {
        const response = await fetch(`${API}/api/me`, { headers });
        if (!response.ok) throw new Error("Session expired");
        const data = await response.json();
        if (alive) { setUser(data.user); await loadDialogs(); }
      } catch { if (alive) await logout(); }
    };
    void restore();
    const timer = window.setInterval(() => { void loadDialogs().catch(() => undefined); }, 15000);
    return () => { alive = false; window.clearInterval(timer); };
  }, [token]);
  useEffect(() => {
    if (!token || !selected) { setMessages([]); setHasMoreMessages(false); return; }
    setMessages([]);
    setHasMoreMessages(false);
    stickToBottom.current = true;
    let alive = true;
    let refreshing = false;
    const refreshMessages = async () => {
      if (!alive || refreshing || document.visibilityState !== "visible") return;
      refreshing = true;
      try {
        const response = await fetch(`${API}/api/messages/${encodeURIComponent(selected.id)}?limit=50`, { headers });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "تعذر تحميل الرسائل");
        if (alive) {
          setHasMoreMessages(current => current || data.messages.length === 50);
          setMessages(current => {
            const recentIds = new Set((data.messages as ChatMessage[]).map(item => item.id));
            const older = current.filter(item => !recentIds.has(item.id) && !item.id.startsWith("pending-"));
            const tail = current.slice(-data.messages.length);
            const sameTail = tail.length === data.messages.length && tail.every((item, index) => item.id === data.messages[index]?.id && item.text === data.messages[index]?.text);
            return sameTail ? current : [...older, ...(data.messages as ChatMessage[])];
          });
          const latestIncoming = [...data.messages].reverse().find((item: ChatMessage) => !item.outgoing);
          if (latestIncoming) void fetch(`${API}/api/messages/read`, { method: "POST", headers, body: JSON.stringify({ peer: selected.id, messageId: Number(latestIncoming.id) }) });
        }
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : "تعذر تحميل الرسائل");
      } finally {
        refreshing = false;
      }
    };
    const onVisibilityChange = () => { if (document.visibilityState === "visible") void refreshMessages(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    stickToBottom.current = true;
    void refreshMessages();
    const timer = window.setInterval(() => { void refreshMessages(); }, 3000);
    return () => { alive = false; window.clearInterval(timer); document.removeEventListener("visibilitychange", onVisibilityChange); };
  }, [selected?.id, token]);


  useEffect(() => {
    let alive = true;
    const objectUrls: string[] = [];
    setMediaUrls({});
    const loadMedia = async () => {
      const pending = messages.filter(item => item.hasMedia);
      await Promise.all(pending.map(async item => {
        try {
          const response = await fetch(`${API}/api/media/${encodeURIComponent(selected?.id || "")}/${item.id}`, { headers: { Authorization: `Bearer ${token}` } });
          if (!response.ok) return;
          const url = URL.createObjectURL(await response.blob());
          objectUrls.push(url);
          if (alive) setMediaUrls(current => ({ ...current, [item.id]: url }));
          else URL.revokeObjectURL(url);
        } catch { /* keep the message visible if media is unavailable */ }
      }));
    };
    if (token && selected) void loadMedia();
    return () => { alive = false; objectUrls.forEach(url => URL.revokeObjectURL(url)); };
  }, [mediaKey, selected?.id, token]);

  async function requestCode(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await fetch(`${API}/api/auth/code`, { method: "POST", headers, body: JSON.stringify({ phone }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      setChallenge(d.challengeId);
    } catch (e) { setError(e instanceof Error ? e.message : "حدث خطأ"); }
    finally { setBusy(false); }
  }
  async function verify(e: React.FormEvent) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const r = await fetch(`${API}/api/auth/verify`, { method: "POST", headers, body: JSON.stringify({ challengeId: challenge, code, ...(twoFa ? { password: twoFaPassword } : {}) }) });
      const d = await r.json(); if (!r.ok && r.status !== 202) throw new Error(d.error);
      if (d.passwordRequired) { setTwoFa(true); setError("أدخل كلمة مرور التحقق بخطوتين لحسابك."); return; }
      localStorage.setItem("munyar_session", d.sessionToken); setToken(d.sessionToken); setUser(d.user);
    } catch (e) { setError(e instanceof Error ? e.message : "فشل التحقق"); }
    finally { setBusy(false); }
  }
  async function logout() { try { await fetch(`${API}/api/auth/logout`, { method: "POST", headers, body: JSON.stringify({}) }); } finally { localStorage.removeItem("munyar_session"); setToken(""); setUser(null); setDialogs([]); setSelected(null); } }
  async function loadOlderMessages() {
    if (!selected || loadingOlder || !hasMoreMessages || !messages.length) return;
    const oldestId = messages[0].id;
    setLoadingOlder(true);
    const list = messageListRef.current;
    const previousHeight = list?.scrollHeight ?? 0;
    try {
      const response = await fetch(`${API}/api/messages/${encodeURIComponent(selected.id)}?limit=50&offsetId=${encodeURIComponent(oldestId)}`, { headers });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "تعذر تحميل الرسائل الأقدم");
      setMessages(current => {
        const known = new Set(current.map(item => item.id));
        const older = (data.messages as ChatMessage[]).filter(item => !known.has(item.id));
        return [...older, ...current];
      });
      setHasMoreMessages(data.messages.length === 50);
      requestAnimationFrame(() => {
        if (list) list.scrollTop += list.scrollHeight - previousHeight;
      });
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحميل الرسائل الأقدم"); }
    finally { setLoadingOlder(false); }
  }

  useEffect(() => {
    const list = messageListRef.current;
    if (list && stickToBottom.current) list.scrollTop = list.scrollHeight;
  }, [messages]);

  async function send(e: React.FormEvent) {
    e.preventDefault(); if (!selected || !message.trim()) return;
    const text = message.trim();
    const peer = selected.id;
    const replyToId = replyTo ? Number(replyTo.id) : undefined;
    setBusy(true); setError("");
    try {
      const r = await fetch(`${API}/api/messages`, { method: "POST", headers, body: JSON.stringify({ peer, message: text, ...(replyToId ? { replyTo: replyToId } : {}) }) });
      const d = await r.json(); if (!r.ok) throw new Error(d.error);
      stickToBottom.current = true;
      setMessages(current => [...current, { id: `pending-${Date.now()}`, text, outgoing: true, date: new Date().toISOString() }]);
      setMessage(""); setReplyTo(null);
      void loadDialogs().catch(() => undefined);
      void fetch(`${API}/api/messages/${encodeURIComponent(peer)}?limit=50`, { headers })
        .then(async history => history.ok ? history.json() : null)
        .then(data => { if (data?.messages) {
          setMessages(current => {
            const recentIds = new Set((data.messages as ChatMessage[]).map(item => item.id));
            const older = current.filter(item => !recentIds.has(item.id) && !item.id.startsWith("pending-"));
            return [...older, ...(data.messages as ChatMessage[])];
          });
          setHasMoreMessages(current => current || data.messages.length === 50);
        } })
        .catch(() => undefined);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إرسال الرسالة"); }
    finally { setBusy(false); }
  }

  async function uploadImage(file?: File) {
    if (!file || !selected) return;
    if (!file.type || file.size === 0) { setError("اختر ملفاً صالحاً."); return; }
    if (file.size > 10 * 1024 * 1024) { setError("الحد الأقصى لحجم الملف 10 ميغابايت."); return; }
    setUploading(true); setError("");
    try {
      const data = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result).split(",")[1] || "");
        reader.onerror = () => reject(new Error("تعذرت قراءة الصورة."));
        reader.readAsDataURL(file);
      });
      const response = await fetch(`${API}/api/media`, {
        method: "POST", headers,
        body: JSON.stringify({ peer: selected.id, fileName: file.name, mimeType: file.type || "application/octet-stream", data })
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "تعذر إرسال الصورة.");
      const history = await fetch(`${API}/api/messages/${encodeURIComponent(selected.id)}`, { headers });
      const payload = await history.json();
      if (history.ok) setMessages(payload.messages);
      await loadDialogs();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إرسال الصورة."); }
    finally { setUploading(false); if (fileInput.current) fileInput.current.value = ""; }
  }

  async function messageAction(action: "edit" | "delete" | "pin" | "react" | "forward" | "reply", item: ChatMessage) {
    if (!selected) return;
    if (action === "reply") { setReplyTo(item); return; }
    try {
      let path = ""; let payload: Record<string, unknown> = { peer: selected.id, messageId: Number(item.id) };
      if (action === "edit") {
        if (!item.outgoing) return;
        const text = window.prompt("تعديل نص الرسالة", item.text);
        if (text === null || !text.trim()) return;
        path = "edit"; payload.text = text.trim();
      } else if (action === "delete") {
        if (!window.confirm("هل تريد حذف هذه الرسالة؟")) return;
        path = "delete"; payload.revoke = true;
      } else if (action === "pin") {
        path = "pin";
      } else if (action === "react") {
        const emoji = window.prompt("اكتب رمز التفاعل", "❤️");
        if (!emoji) return;
        path = "reaction"; payload.emoji = emoji;
      } else {
        const destination = window.prompt("أدخل معرّف المحادثة التي تريد إعادة التوجيه إليها");
        if (!destination) return;
        path = "forward"; payload = { fromPeer: selected.id, toPeer: destination, messageId: Number(item.id) };
      }
      const response = await fetch(`${API}/api/messages/${path}`, { method: "POST", headers, body: JSON.stringify(payload) });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "تعذر تنفيذ العملية");
      const history = await fetch(`${API}/api/messages/${encodeURIComponent(selected.id)}`, { headers });
      const data = await history.json(); if (history.ok) setMessages(data.messages);
      await loadDialogs();
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تنفيذ العملية"); }
  }

  async function searchPeople() {
    if (contactQuery.trim().length < 2) return;
    try {
      const response = await fetch(`${API}/api/contacts/search?q=${encodeURIComponent(contactQuery.trim())}`, { headers });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setContactResults(data.results || []); setShowContacts(true);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر البحث"); }
  }

  async function createCommunity(kind: "group" | "channel") {
    const title = window.prompt(kind === "group" ? "اسم المجموعة" : "اسم القناة");
    if (!title?.trim()) return;
    try {
      let path = ""; let payload: Record<string, unknown>;
      if (kind === "group") {
        const usernames = window.prompt("أدخل أسماء المستخدمين مفصولة بفواصل (مثال: user1,user2)");
        if (!usernames) return;
        path = "groups"; payload = { title: title.trim(), usernames: usernames.split(",").map(v => v.trim().replace(/^@/, "")).filter(Boolean) };
      } else {
        const broadcast = window.confirm("موافق = قناة بث، إلغاء = مجموعة كبيرة (Supergroup)");
        path = "channels"; payload = { title: title.trim(), about: "", broadcast };
      }
      const response = await fetch(`${API}/api/${path}`, { method: "POST", headers, body: JSON.stringify(payload) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      await loadDialogs();
      setError(kind === "group" ? "تم إنشاء المجموعة." : "تم إنشاء القناة.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر إنشاء المجتمع"); }
  }

  async function scheduleCurrentMessage() {
    if (!selected || !message.trim()) return;
    const value = window.prompt("موعد الإرسال بتوقيت جهازك بصيغة YYYY-MM-DDTHH:mm", "");
    if (!value) return;
    const timestamp = Math.floor(new Date(value).getTime() / 1000);
    if (!Number.isFinite(timestamp)) { setError("صيغة الموعد غير صحيحة."); return; }
    try {
      const response = await fetch(`${API}/api/messages/schedule`, { method: "POST", headers, body: JSON.stringify({ peer: selected.id, message, scheduleAt: timestamp }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setMessage(""); setError("تمت جدولة الرسالة في Telegram.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذرت جدولة الرسالة."); }
  }

  async function searchInChat() {
    if (!selected) return;
    const query = window.prompt("ابحث داخل هذه المحادثة");
    if (!query?.trim()) return;
    try {
      const response = await fetch(`${API}/api/messages/${encodeURIComponent(selected.id)}/search?q=${encodeURIComponent(query.trim())}`, { headers });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setMessages(data.messages || []);
      setError(`نتائج البحث: ${data.messages?.length ?? 0}`);
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر البحث."); }
  }

  async function editProfile() {
    const firstName = window.prompt("الاسم الأول", user?.firstName || "");
    if (firstName === null || !firstName.trim()) return;
    const about = window.prompt("نبذة الحساب (اختياري، حتى 70 حرفاً)", "");
    if (about === null) return;
    try {
      const response = await fetch(`${API}/api/profile`, { method: "PATCH", headers, body: JSON.stringify({ firstName: firstName.trim(), about }) });
      const data = await response.json(); if (!response.ok) throw new Error(data.error);
      setUser(data.user); setError("تم تحديث الملف الشخصي.");
    } catch (e) { setError(e instanceof Error ? e.message : "تعذر تحديث الملف الشخصي."); }
  }

  const filtered = dialogs.filter(d => d.title.toLowerCase().includes(search.toLowerCase()));

  if (!token || !user) return <main className="auth-page"><div className="auth-glow" /><nav className="top-brand"><BrandMark className="brand-mark" size={25}/><span>MUNYAR <b>TELEGRAM</b></span><span className="status"><i/> {status}</span></nav><section className="auth-card"><div className="eyebrow"><Sparkles size={14}/> YOUR PRIVATE SPACE</div><BrandMark className="hero-mark" size={38} orbit/><h1>كل محادثاتك،<br/><em>بتجربة مختلفة.</em></h1><p className="sub">واجهة جديدة للمراسلة، بسيطة وأنيقة، مع اتصال مباشر بخدمات Telegram.</p><div className="secure-note"><ShieldCheck size={17}/><span>اتصال آمن عبر خادم MUNYAR</span><span className="dot-sep"/> <LockKeyhole size={15}/><span>لا نطلب كلمة مرور Telegram</span></div>{!challenge ? <form onSubmit={requestCode} className="login-form"><label>رقم الهاتف مع رمز الدولة</label><div className="phone-field"><Smartphone size={18}/><input value={phone} onChange={e=>setPhone(e.target.value)} placeholder="+962 7X XXX XXXX" autoComplete="tel" required/></div><button disabled={busy || !config?.telegramConfigured}>{busy ? "جارٍ الإرسال..." : "إرسال رمز التحقق"} <ArrowLeft size={18}/></button>{!config?.telegramConfigured && <small>الخادم يحتاج إعداد TELEGRAM_API_ID و TELEGRAM_API_HASH في متغيرات البيئة.</small>}</form> : <form onSubmit={verify} className="login-form"><label>رمز التحقق المرسل من Telegram</label>{!twoFa ? <input className="code-input" value={code} onChange={e=>setCode(e.target.value)} placeholder="— — — — —" inputMode="numeric" autoComplete="one-time-code" required/> : <input className="code-input password-input" type="password" value={twoFaPassword} onChange={e=>setTwoFaPassword(e.target.value)} placeholder="كلمة مرور التحقق بخطوتين" autoComplete="current-password" required/>}<button disabled={busy}>{busy ? "جارٍ التحقق..." : "تأكيد الدخول"} <ArrowLeft size={18}/></button></form>}{error && <div className="error">{error}</div>}<div className="auth-foot">MUNYAR TELEGRAM <span>•</span> BUILT FOR CONNECTION</div></section><footer>© 2026 MUNYAR. تجربة مراسلة بهوية مستقلة.</footer></main>;

  return <main className="app-shell"><aside className={selected ? "sidebar mobile-hidden" : "sidebar"}><header className="side-head"><BrandMark className="brand-mark small" size={22}/><div><strong>MUNYAR <b>TELEGRAM</b></strong><small>مساحة تواصلك</small></div><button className="icon-btn" aria-label="تعديل الملف الشخصي" onClick={()=>void editProfile()}><Settings2 size={19}/></button></header><div className="profile-strip"><div className="avatar">{user.firstName.slice(0,1)}</div><div className="profile-copy" onClick={()=>void editProfile()}><strong>{user.firstName}</strong><small>@{user.username || "telegram_user"}</small></div><button className="icon-btn" onClick={logout} title="تسجيل الخروج"><LogOut size={17}/></button></div><div className="search-box"><Search size={17}/><input value={search} onChange={e=>setSearch(e.target.value)} placeholder="ابحث في المحادثات"/></div><div className="contact-search"><UserRoundSearch size={16}/><input value={contactQuery} onChange={e=>setContactQuery(e.target.value)} onKeyDown={e=>e.key==="Enter" && void searchPeople()} placeholder="ابحث عن أشخاص"/><button onClick={()=>void searchPeople()}>بحث</button></div><div className="community-actions"><button onClick={()=>void createCommunity("group")}><UsersRound size={15}/> مجموعة</button><button onClick={()=>void createCommunity("channel")}><RadioTower size={15}/> قناة</button></div>{showContacts && <div className="contact-results"><div className="contact-results-head"><b>نتائج البحث</b><button onClick={()=>setShowContacts(false)}>إغلاق</button></div>{contactResults.map(person=><button className="contact-result" key={person.id} onClick={()=>{setSelected({id:person.id,title:(person.firstName+" "+person.lastName).trim() || person.username || person.id,unreadCount:0,lastMessage:"",date:null});setShowContacts(false);}}><span>{person.firstName} {person.lastName}</span><small>{person.username ? "@"+person.username : person.phone || person.id}</small></button>)}</div>}<div className="list-title"><span>الرسائل</span><button onClick={()=>loadDialogs()} className="icon-btn" title="تحديث"><RefreshCw size={16}/></button></div><div className="dialog-list">{filtered.map(d=><button key={d.id} className={selected?.id===d.id?"dialog active":"dialog"} onClick={()=>setSelected(d)}><div className="avatar">{d.title.slice(0,1)}</div><div className="dialog-info"><strong>{d.title}</strong><p>{d.lastMessage || "ابدأ محادثتك الآن"}</p></div>{d.unreadCount>0 && <span className="unread">{d.unreadCount}</span>}</button>)}{!filtered.length && <div className="empty-list"><MessageCircle size={26}/><p>لا توجد محادثات لعرضها</p></div>}</div><div className="side-bottom"><ShieldCheck size={15}/> اتصال مباشر عبر Telegram</div></aside><section className={selected ? "chat-panel" : "chat-panel desktop-empty"}>{selected ? <><header className="chat-head"><button className="icon-btn back-btn" onClick={()=>setSelected(null)}><ArrowLeft/></button><div className="avatar">{selected.title.slice(0,1)}</div><div className="chat-head-title"><strong>{selected.title}</strong><small>{uploading ? "جارٍ إرسال الملف..." : "محادثة عبر Telegram"}</small></div><button className="icon-btn" title="بحث في المحادثة" onClick={()=>void searchInChat()}><Search size={17}/></button></header><div className="chat-content"><div className="message-list" ref={messageListRef} onScroll={event=>{const element=event.currentTarget;stickToBottom.current=element.scrollHeight-element.scrollTop-element.clientHeight<90;if(element.scrollTop<70)void loadOlderMessages();}}>{loadingOlder && <div className="history-loading">جارٍ تحميل الرسائل الأقدم…</div>}{messages.length ? messages.map(m=><div key={m.id} className={m.outgoing ? "bubble-wrap mine" : "bubble-wrap"}><div className={m.outgoing ? "bubble outgoing" : "bubble incoming"}>{m.text}{m.hasMedia && mediaUrls[m.id] && (m.mediaType?.startsWith("image/") || m.mediaType === "photo" ? <img className="message-media" src={mediaUrls[m.id]} alt="صورة عبر Telegram" loading="lazy"/> : m.mediaType?.startsWith("video/") ? <video className="message-media" src={mediaUrls[m.id]} controls playsInline/> : m.mediaType?.startsWith("audio/") ? <audio className="message-audio" src={mediaUrls[m.id]} controls/> : <a className="message-file" href={mediaUrls[m.id]} target="_blank" rel="noreferrer">فتح / تنزيل الملف</a>)}<small className="message-time">{m.date ? new Date(m.date).toLocaleTimeString("ar", {hour:"2-digit",minute:"2-digit"}) : ""}</small></div><div className="message-actions">{m.outgoing && <button title="تعديل" onClick={()=>void messageAction("edit",m)}><Pencil size={13}/></button>}<button title="رد" onClick={()=>void messageAction("reply",m)}><Reply size={13}/></button><button title="تفاعل" onClick={()=>void messageAction("react",m)}><Heart size={13}/></button><button title="تثبيت" onClick={()=>void messageAction("pin",m)}><Pin size={13}/></button><button title="إعادة توجيه" onClick={()=>void messageAction("forward",m)}><Forward size={13}/></button><button title="حذف" onClick={()=>void messageAction("delete",m)}><Trash2 size={13}/></button></div></div>) : <div className="chat-placeholder"><div className="placeholder-icon"><MessageCircle size={30}/></div><h2>أهلاً بك في محادثتك</h2><p>لا توجد رسائل نصية حديثة للعرض. يمكنك بدء المحادثة الآن.</p></div>}</div></div>{replyTo && <div className="reply-preview"><div><b>رد على رسالة</b><span>{replyTo.text || "وسائط"}</span></div><button type="button" onClick={()=>setReplyTo(null)}>×</button></div>}<form className="composer" onSubmit={send}><input ref={fileInput} type="file" accept="image/*,video/*,audio/*,.pdf,.doc,.docx,.zip,.txt" hidden onChange={e=>void uploadImage(e.target.files?.[0])}/><button type="button" className="icon-btn" aria-label="إرفاق صورة" disabled={uploading} onClick={()=>fileInput.current?.click()}><ImagePlus size={19}/></button><input value={message} onChange={e=>setMessage(e.target.value)} placeholder="اكتب رسالتك هنا..." /><button type="button" className="icon-btn" title="جدولة الرسالة" disabled={!message.trim()} onClick={()=>void scheduleCurrentMessage()}><CalendarClock size={18}/></button><button type="button" className="icon-btn"><Smile size={19}/></button><button className="send-btn" disabled={busy || uploading || !message.trim()}><Send size={18}/></button></form></> : <div className="welcome"><div className="welcome-art"><MessageCircle size={42}/><span/></div><h2>مساحتك تبدأ من هنا</h2><p>اختر محادثة من القائمة لعرضها،<br/> أو ابدأ تواصلك بكل بساطة.</p><div className="welcome-line"><span/> MUNYAR MESSENGER <span/></div></div>}</section>{error && <div className="toast">{error}</div>}</main>;
}
