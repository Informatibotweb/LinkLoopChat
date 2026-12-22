"use strict";
/* LinkLoopChat Web — client Telegram non ufficiale Nexiquar.
   Motore: GramJS (pacchetto npm "telegram") caricato da CDN come modulo ES,
   connessione MTProto via WebSocket (useWSS). Nessun server intermedio:
   numero, codice, password 2FA e sessione restano in questo browser. */

const $ = (s) => document.querySelector(s);
const config = window.LINKLOOP_CONFIG || { apiId: 0, apiHash: "" };
const configOk = Number(config.apiId) > 0 && typeof config.apiHash === "string" && config.apiHash.length >= 16;
const SESSION_KEY = "linkloopchat.session.v1";

const state = {
  client: null, Api: null, StringSession: null, me: null,
  dialogs: [], current: null, currentName: "", topic: null,
  messages: [], commands: [], handlerAdded: false,
  entities: new Map(),       // id(string) -> entità (utenti/chat/canali noti)
  photoCache: new Map(),     // id -> objectURL foto profilo
  mediaCache: new Map(),     // chiave -> objectURL media scaricato
  audioQueue: [], audioIndex: -1, audioMsgId: null,
  phone: "", phoneCodeHash: "", searchTimer: null, refreshTimer: null,
  typingAt: 0, loadingOlder: false,
};

/* ---------- helper generici ---------- */
function h(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
const cn = (o) => (o && (o.className || (o.constructor && o.constructor.name))) || "";
const idStr = (v) => (v == null ? "" : String(v.toString ? v.toString() : v));
function toast(msg, ms = 4200) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
}
function loading(show, text) {
  $("#loading").hidden = !show;
  if (text) $("#loadingText").textContent = text;
}
function errText(e) {
  const m = (e && (e.errorMessage || e.message)) || String(e || "Errore sconosciuto");
  const map = {
    PHONE_NUMBER_INVALID: "Numero non valido: controlla prefisso e cifre.",
    PHONE_CODE_INVALID: "Codice non corretto.",
    PHONE_CODE_EXPIRED: "Codice scaduto: richiedine uno nuovo.",
    PASSWORD_HASH_INVALID: "Password 2FA non corretta.",
    FLOOD_WAIT: "Telegram chiede di aspettare un po’ prima di riprovare (limite anti-spam).",
    API_ID_INVALID: "apiId/apiHash in config.js non validi.",
    SESSION_PASSWORD_NEEDED: "Serve la password di verifica in due passaggi.",
    CHANNEL_PRIVATE: "Canale/gruppo privato o non accessibile.",
    CHAT_WRITE_FORBIDDEN: "Non puoi scrivere in questa chat.",
    USER_BANNED_IN_CHANNEL: "Sei stato bannato da questo canale/gruppo.",
  };
  for (const k of Object.keys(map)) if (m.includes(k)) return map[k];
  return m;
}
const fmtTime = (unix) => new Date(unix * 1000).toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
function fmtDay(unix) {
  const d = new Date(unix * 1000), today = new Date();
  const same = (a, b) => a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
  if (same(d, today)) return "Oggi";
  const y = new Date(today); y.setDate(today.getDate() - 1);
  if (same(d, y)) return "Ieri";
  return d.toLocaleDateString("it-IT", { day: "numeric", month: "long", year: d.getFullYear() !== today.getFullYear() ? "numeric" : undefined });
}
function fmtListTime(unix) {
  if (!unix) return "";
  const d = new Date(unix * 1000), now = new Date();
  if (d.toDateString() === now.toDateString()) return fmtTime(unix);
  const diff = (now - d) / 864e5;
  if (diff < 7) return d.toLocaleDateString("it-IT", { weekday: "short" });
  return d.toLocaleDateString("it-IT", { day: "2-digit", month: "2-digit", year: "2-digit" });
}
function fmtSize(v) {
  let n = Number(idStr(v)); if (!isFinite(n) || n <= 0) return "";
  const u = ["B", "KB", "MB", "GB"]; let i = 0;
  while (n >= 1024 && i < 3) { n /= 1024; i++; }
  return n.toFixed(n >= 100 || i === 0 ? 0 : 1) + " " + u[i];
}
function fmtDur(sec) {
  sec = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(sec / 60), s = sec % 60;
  return m + ":" + String(s).padStart(2, "0");
}
const AVATAR_GRADS = [
  "linear-gradient(135deg,#ff8a80,#e53935)", "linear-gradient(135deg,#ffb74d,#f57c00)",
  "linear-gradient(135deg,#ba68c8,#7b1fa2)", "linear-gradient(135deg,#64b5f6,#1565c0)",
  "linear-gradient(135deg,#4db6ac,#00796b)", "linear-gradient(135deg,#81c784,#2e7d32)",
  "linear-gradient(135deg,#f06292,#c2185b)", "linear-gradient(135deg,#9575cd,#512da8)",
];
function gradFor(id) {
  let n = 0; for (const c of idStr(id)) n = (n * 31 + c.charCodeAt(0)) >>> 0;
  return AVATAR_GRADS[n % AVATAR_GRADS.length];
}
function initials(name) {
  const p = String(name || "?").trim().split(/\s+/).filter(Boolean);
  return ((p[0] || "?")[0] + (p[1] ? p[1][0] : "")).toUpperCase();
}

/* ---------- entità ---------- */
function entityTitle(e) {
  if (!e) return "Chat";
  if (state.me && idStr(e.id) === idStr(state.me.id) && cn(e) === "User") return "Messaggi salvati";
  if (e.title) return e.title;
  return [e.firstName, e.lastName].filter(Boolean).join(" ") || (e.username ? "@" + e.username : "Utente");
}
function entityKind(e) {
  const c = cn(e);
  if (c === "User") return e.bot ? "bot" : "utente";
  if (c === "Chat") return "gruppo";
  if (c === "Channel") return e.megagroup ? "gruppo" : "canale";
  return "chat";
}
function rememberEntities(list) {
  for (const e of list || []) if (e && e.id != null) state.entities.set(idStr(e.id), e);
}
function peerKey(peerId) {
  if (!peerId) return "";
  return idStr(peerId.userId || peerId.chatId || peerId.channelId || "");
}
function makeAvatar(entity, small) {
  const a = h("span", "avatar" + (small ? " small" : ""));
  const name = entityTitle(entity);
  a.style.background = gradFor(entity && entity.id);
  a.textContent = initials(name);
  if (entity && cn(entity.status) === "UserStatusOnline") a.appendChild(h("span", "online-dot"));
  if (entity && entity.photo && cn(entity.photo) !== "ChatPhotoEmpty" && cn(entity.photo) !== "UserProfilePhotoEmpty") {
    lazy(a, async () => {
      const url = await profilePhotoUrl(entity);
      if (url) { a.style.backgroundImage = `url("${url}")`; a.textContent = ""; 
        if (cn(entity.status) === "UserStatusOnline") a.appendChild(h("span", "online-dot")); }
    });
  }
  return a;
}
const lazyObserver = ("IntersectionObserver" in window)
  ? new IntersectionObserver((es) => es.forEach((en) => {
      if (en.isIntersecting) { lazyObserver.unobserve(en.target); const f = en.target._lazy; if (f) f(); }
    }), { rootMargin: "240px" })
  : null;
function lazy(node, fn) {
  if (!lazyObserver) { fn(); return; }
  node._lazy = fn; lazyObserver.observe(node);
}
async function profilePhotoUrl(entity) {
  const key = idStr(entity.id);
  if (state.photoCache.has(key)) return state.photoCache.get(key);
  try {
    const buf = await state.client.downloadProfilePhoto(entity, { isBig: false });
    if (!buf || !buf.length) { state.photoCache.set(key, null); return null; }
    const url = URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
    state.photoCache.set(key, url); return url;
  } catch { state.photoCache.set(key, null); return null; }
}

/* ---------- caricamento GramJS da CDN ---------- */
let gramPromise = null;
function loadGram() {
  if (gramPromise) return gramPromise;
  gramPromise = (async () => {
    // GramJS si aspetta alcuni globali Node: li forniamo noi (buffer via CDN).
    window.global = window;
    if (!window.process) window.process = { env: {}, browser: true, nextTick: (f) => setTimeout(f, 0) };
    if (!window.Buffer) {
      try {
        const b = await import("https://esm.sh/buffer@6.0.3");
        window.Buffer = b.Buffer || (b.default && b.default.Buffer);
      } catch { /* esm.sh fornisce comunque i polyfill ai moduli che importa */ }
    }
    const sources = [
      { main: "https://esm.sh/telegram@2.26.22?target=es2022", sessions: "https://esm.sh/telegram@2.26.22/sessions?target=es2022" },
      { main: "https://cdn.jsdelivr.net/npm/telegram@2.26.22/+esm", sessions: "https://cdn.jsdelivr.net/npm/telegram@2.26.22/sessions/+esm" },
    ];
    let lastErr = null;
    for (const s of sources) {
      try {
        const [main, sess] = await Promise.all([import(s.main), import(s.sessions)]);
        const TelegramClient = main.TelegramClient || (main.default && main.default.TelegramClient);
        const Api = main.Api || (main.default && main.default.Api);
        const StringSession = sess.StringSession || (sess.default && sess.default.StringSession);
        if (TelegramClient && Api && StringSession) return { TelegramClient, Api, StringSession };
        lastErr = new Error("Modulo GramJS incompleto da " + s.main);
      } catch (e) { lastErr = e; }
    }
    throw lastErr || new Error("Impossibile caricare GramJS dalla CDN");
  })();
  return gramPromise;
}

async function connectClient(sessionString) {
  const { TelegramClient, Api, StringSession } = await loadGram();
  state.Api = Api; state.StringSession = StringSession;
  const client = new TelegramClient(new StringSession(sessionString || ""), Number(config.apiId), config.apiHash, {
    connectionRetries: 5,
    useWSS: true, // nel browser MTProto passa da WebSocket sicuro
    deviceModel: "LinkLoopChat Web",
    systemVersion: navigator.platform || "Web",
    appVersion: "1.0.0",
    langCode: "it", systemLangCode: "it",
  });
  await client.connect();
  state.client = client;
  return client;
}
function saveSession() {
  try { localStorage.setItem(SESSION_KEY, state.client.session.save()); } catch { /* storage pieno/bloccato */ }
}

/* ---------- login ---------- */
function loginStatus(msg, isError) {
  const s = $("#loginStatus"); s.textContent = msg || ""; s.classList.toggle("error", !!isError);
}
function showStep(id) {
  for (const f of ["phoneForm", "codeForm", "passwordForm"]) $("#" + f).hidden = f !== id;
}
async function onPhoneSubmit(ev) {
  ev.preventDefault();
  if (!configOk) return;
  const phone = $("#phoneInput").value.replace(/[\s()-]/g, "");
  if (!/^\+\d{7,15}$/.test(phone)) { loginStatus("Inserisci il numero con prefisso internazionale, es. +393331234567.", true); return; }
  state.phone = phone;
  $("#phoneBtn").disabled = true; loginStatus("Connessione a Telegram…");
  try {
    if (!state.client) await connectClient(localStorage.getItem(SESSION_KEY) || "");
    const res = await state.client.sendCode(
      { apiId: Number(config.apiId), apiHash: config.apiHash }, phone);
    state.phoneCodeHash = res.phoneCodeHash;
    showStep("codeForm"); $("#codeInput").focus();
    loginStatus(res.isCodeViaApp
      ? "Codice inviato nella tua app Telegram (messaggio di servizio)."
      : "Codice inviato via SMS/app. Controlla Telegram.");
  } catch (e) { loginStatus(errText(e), true); }
  finally { $("#phoneBtn").disabled = false; }
}
async function onCodeSubmit(ev) {
  ev.preventDefault();
  const code = $("#codeInput").value.trim();
  $("#codeBtn").disabled = true; loginStatus("Verifica del codice…");
  try {
    await state.client.invoke(new state.Api.auth.SignIn({
      phoneNumber: state.phone, phoneCodeHash: state.phoneCodeHash, phoneCode: code,
    }));
    await enterApp();
  } catch (e) {
    if (String(e.errorMessage || e.message || "").includes("SESSION_PASSWORD_NEEDED")) {
      showStep("passwordForm"); $("#passwordInput").focus();
      loginStatus("Questo account ha la verifica in due passaggi: inserisci la password.");
    } else loginStatus(errText(e), true);
  } finally { $("#codeBtn").disabled = false; }
}
async function onPasswordSubmit(ev) {
  ev.preventDefault();
  const pw = $("#passwordInput").value;
  $("#passwordBtn").disabled = true; loginStatus("Verifica della password…");
  try {
    await state.client.signInWithPassword(
      { apiId: Number(config.apiId), apiHash: config.apiHash },
      { password: async () => pw, onError: async (e) => { throw e; } });
    await enterApp();
  } catch (e) { loginStatus(errText(e), true); }
  finally { $("#passwordBtn").disabled = false; }
}

/* ---------- ingresso app / lista chat ---------- */
async function enterApp() {
  saveSession();
  state.me = await state.client.getMe();
  rememberEntities([state.me]);
  $("#loginView").hidden = true;
  $("#appView").hidden = false;
  $("#meLabel").textContent = entityTitle(state.me) + (state.me.username ? " · @" + state.me.username : "");
  if (!state.handlerAdded) { state.client.addEventHandler(onUpdate); state.handlerAdded = true; }
  await loadDialogs();
}
async function loadDialogs() {
  try {
    const dialogs = await state.client.getDialogs({ limit: 120 });
    state.dialogs = Array.from(dialogs);
    rememberEntities(state.dialogs.map((d) => d.entity));
    renderDialogs($("#searchInput").value.trim());
  } catch (e) { toast("Non riesco a caricare le chat: " + errText(e)); }
}
function dialogPreview(d) {
  const m = d.message;
  if (!m) return "";
  const prefix = m.out ? "Tu: " : "";
  if (m.message) return prefix + m.message.replace(/\s+/g, " ");
  return prefix + mediaLabel(m);
}
function renderDialogs(filter) {
  const list = $("#dialogList");
  list.textContent = "";
  const q = (filter || "").toLowerCase();
  const rows = state.dialogs.filter((d) => !q || entityTitle(d.entity).toLowerCase().includes(q)
    || (d.entity.username || "").toLowerCase().includes(q.replace(/^@/, "")));
  if (!rows.length) {
    list.appendChild(h("div", "empty-list", q
      ? "Nessuna delle tue chat corrisponde. Qui sotto trovi i risultati pubblici."
      : "Nessuna chat ancora. Cerca un canale o un gruppo qui sopra."));
    return;
  }
  for (const d of rows) list.appendChild(dialogRow(d));
}
function dialogRow(d) {
  const e = d.entity, name = entityTitle(e);
  const row = h("button", "dialog-row" + (state.current && idStr(state.current.id) === idStr(e.id) ? " active" : ""));
  row.setAttribute("role", "option");
  row.appendChild(makeAvatar(e));
  const main = h("span", "dialog-main");
  const top = h("span", "dialog-top");
  top.appendChild(h("span", "dialog-name", (d.pinned ? "📌 " : "") + name));
  if (e.verified) top.appendChild(h("span", "tag", "verificato"));
  if (e.bot) top.appendChild(h("span", "tag", "bot"));
  top.appendChild(h("span", "dialog-time", d.message ? fmtListTime(d.message.date) : ""));
  main.appendChild(top);
  const bottom = h("span", "dialog-top");
  bottom.appendChild(h("span", "dialog-preview", dialogPreview(d)));
  if (d.unreadCount > 0) bottom.appendChild(h("span", "badge" + (d.unreadCount && d.entity && d.dialog && d.dialog.notifySettings && d.dialog.notifySettings.muteUntil ? " muted-badge" : ""), d.unreadCount > 999 ? "999+" : String(d.unreadCount)));
  main.appendChild(bottom);
  row.appendChild(main);
  row.addEventListener("click", () => openChat(e));
  return row;
}

/* ---------- ricerca pubblica ---------- */
async function publicSearch(q) {
  const box = $("#searchResults");
  if (q.length < 2) { box.hidden = true; box.textContent = ""; return; }
  box.hidden = false;
  box.textContent = "";
  box.appendChild(h("div", "list-section", "Canali, gruppi e utenti pubblici"));
  box.appendChild(h("div", "empty-list", "Ricerca in corso…"));
  try {
    const res = await state.client.invoke(new state.Api.contacts.Search({ q, limit: 30 }));
    const found = [...(res.users || []), ...(res.chats || [])];
    rememberEntities(found);
    const mine = new Set(state.dialogs.map((d) => idStr(d.entity.id)));
    const fresh = found.filter((e) => !mine.has(idStr(e.id)));
    box.textContent = "";
    box.appendChild(h("div", "list-section", "Canali, gruppi e utenti pubblici"));
    if (!fresh.length) { box.appendChild(h("div", "empty-list", "Nessun risultato pubblico nuovo per «" + q + "».")); return; }
    for (const e of fresh) box.appendChild(publicRow(e));
  } catch (e) {
    box.textContent = "";
    box.appendChild(h("div", "empty-list", "Ricerca pubblica non riuscita: " + errText(e)));
  }
}
function publicRow(e) {
  const row = h("div", "dialog-row");
  row.appendChild(makeAvatar(e));
  const main = h("span", "dialog-main");
  const top = h("span", "dialog-top");
  top.appendChild(h("span", "dialog-name", entityTitle(e)));
  top.appendChild(h("span", "tag", entityKind(e)));
  main.appendChild(top);
  main.appendChild(h("span", "dialog-preview",
    (e.username ? "@" + e.username + " · " : "") + (e.participantsCount ? e.participantsCount.toLocaleString("it-IT") + " membri" : "")));
  row.appendChild(main);
  const open = h("button", "btn chip", "Apri");
  open.addEventListener("click", () => openChat(e));
  row.appendChild(open);
  if (cn(e) === "Channel" || cn(e) === "Chat") {
    const join = h("button", "btn chip primary-chip", "Unisciti");
    join.addEventListener("click", async () => {
      join.disabled = true;
      try {
        await state.client.invoke(new state.Api.channels.JoinChannel({
          channel: await state.client.getInputEntity(e),
        }));
        toast("Ti sei unito a " + entityTitle(e));
        await loadDialogs(); openChat(e);
      } catch (err) { toast(errText(err)); join.disabled = false; }
    });
    row.appendChild(join);
  }
  return row;
}

/* ---------- apertura chat e cronologia ---------- */
async function openChat(entity, topic) {
  state.current = entity;
  state.currentName = entityTitle(entity);
  state.topic = topic || null;
  state.messages = [];
  document.body.classList.add("chat-open");
  $("#emptyChat").hidden = true;
  $("#chatMain").hidden = false;
  $("#chatName").textContent = state.currentName;
  $("#chatSub").textContent = subtitleFor(entity);
  const av = $("#chatAvatar");
  av.replaceWith(Object.assign(makeAvatar(entity, true), { id: "chatAvatar" }));
  $("#topicsBtn").hidden = !(cn(entity) === "Channel" && entity.forum);
  updateTopicBar();
  renderDialogs($("#searchInput").value.trim());
  await loadMessages(true);
  loadCommands(entity);
  try { await state.client.markAsRead(entity); } catch { /* canali non uniti ecc. */ }
  setTimeout(() => { const m = $("#messages"); m.scrollTop = m.scrollHeight; }, 60);
  if (window.innerWidth > 860) $("#composerInput").focus();
}
function subtitleFor(e) {
  if (state.topic) return "Sezione: " + state.topic.title;
  const c = cn(e);
  if (c === "User") {
    if (e.bot) return "bot" + (e.username ? " · @" + e.username : "");
    if (cn(e.status) === "UserStatusOnline") return "in linea";
    if (e.status && e.status.wasOnline) return "ultimo accesso " + fmtDay(e.status.wasOnline) + " " + fmtTime(e.status.wasOnline);
    return e.username ? "@" + e.username : "utente";
  }
  const n = e.participantsCount ? e.participantsCount.toLocaleString("it-IT") + (cn(e) === "Channel" && !e.megagroup ? " iscritti" : " membri") : "";
  return [entityKind(e), n, e.username ? "@" + e.username : ""].filter(Boolean).join(" · ");
}
function updateTopicBar() {
  $("#topicBar").hidden = !state.topic;
  if (state.topic) $("#topicName").textContent = state.topic.title;
  if (state.current) $("#chatSub").textContent = subtitleFor(state.current);
}
async function fetchMessages(offsetId) {
  const e = state.current;
  if (state.topic) {
    // Storia di una sezione forum: messages.search con topMsgId = id sezione.
    const res = await state.client.invoke(new state.Api.messages.Search({
      peer: await state.client.getInputEntity(e),
      q: "", filter: new state.Api.InputMessagesFilterEmpty(),
      minDate: 0, maxDate: 0, offsetId: offsetId || 0, addOffset: 0,
      limit: 50, maxId: 0, minId: 0,
      topMsgId: state.topic.id,
    }));
    rememberEntities([...(res.users || []), ...(res.chats || [])]);
    return res.messages || [];
  }
  const msgs = await state.client.getMessages(e, { limit: 50, offsetId: offsetId || undefined });
  return Array.from(msgs);
}
async function loadMessages(first) {
  const box = $("#messages");
  if (first) { box.textContent = ""; box.appendChild(h("div", "empty-list", "Caricamento messaggi…")); }
  try {
    const offsetId = first ? 0 : (state.messages.length ? state.messages[0].id : 0);
    const batch = (await fetchMessages(offsetId)).filter((m) => cn(m) === "Message");
    const known = new Set(state.messages.map((m) => m.id));
    const fresh = batch.filter((m) => !known.has(m.id)).sort((a, b) => a.id - b.id);
    state.messages = first ? fresh : [...fresh, ...state.messages];
    renderMessages(first);
    return fresh.length;
  } catch (e) {
    if (first) {
      box.textContent = "";
      box.appendChild(h("div", "empty-list",
        "Non riesco ad aprire questa chat: " + errText(e) +
        (cn(state.current) === "Channel" ? " Se non sei iscritto, prova prima con «Unisciti» dalla ricerca." : "")));
    } else toast(errText(e));
    return 0;
  }
}
function renderMessages(scrollBottom) {
  const box = $("#messages");
  const prevHeight = box.scrollHeight, prevTop = box.scrollTop;
  box.textContent = "";
  const older = h("button", "btn chip load-older", "Carica messaggi precedenti");
  older.addEventListener("click", async () => {
    if (state.loadingOlder) return;
    state.loadingOlder = true; older.disabled = true; older.textContent = "Caricamento…";
    const n = await loadMessages(false);
    if (!n) toast("Non ci sono altri messaggi.");
    state.loadingOlder = false;
  });
  box.appendChild(older);
  let lastDay = "";
  for (const m of state.messages) {
    const day = fmtDay(m.date);
    if (day !== lastDay) { box.appendChild(h("div", "date-sep", day)); lastDay = day; }
    box.appendChild(messageNode(m));
  }
  if (!state.messages.length) box.appendChild(h("div", "empty-list", "Nessun messaggio qui. Scrivi il primo!"));
  if (scrollBottom) box.scrollTop = box.scrollHeight;
  else box.scrollTop = box.scrollHeight - prevHeight + prevTop;
  rebuildAudioQueue();
}

/* ---------- rendering messaggi e media ---------- */
function docOf(m) {
  const media = m && m.media;
  if (media && cn(media) === "MessageMediaDocument") return media.document;
  return null;
}
function attr(doc, name) {
  return (doc && doc.attributes || []).find((a) => cn(a) === name) || null;
}
function mediaLabel(m) {
  const media = m && m.media, c = cn(media);
  if (!media) return "";
  if (c === "MessageMediaPhoto") return "📷 Foto";
  if (c === "MessageMediaGeo" || c === "MessageMediaGeoLive") return "📍 Posizione";
  if (c === "MessageMediaContact") return "👤 Contatto";
  if (c === "MessageMediaPoll") return "📊 Sondaggio";
  if (c === "MessageMediaWebPage") return "🔗 Link";
  const doc = docOf(m);
  if (doc) {
    if (attr(doc, "DocumentAttributeSticker")) return "Sticker " + (attr(doc, "DocumentAttributeSticker").alt || "");
    const au = attr(doc, "DocumentAttributeAudio");
    if (au) return au.voice ? "🎤 Messaggio vocale" : "🎵 " + (au.title || "Audio");
    if (attr(doc, "DocumentAttributeVideo")) return "🎬 Video";
    const fn = attr(doc, "DocumentAttributeFilename");
    return "📎 " + (fn ? fn.fileName : "File");
  }
  return "Messaggio";
}
function linkify(text, parent) {
  const re = /(https?:\/\/[^\s<]+|@[A-Za-z0-9_]{4,})/g;
  let last = 0, match;
  while ((match = re.exec(text))) {
    if (match.index > last) parent.appendChild(document.createTextNode(text.slice(last, match.index)));
    const tok = match[0];
    if (tok.startsWith("http")) {
      const a = h("a", null, tok); a.href = tok; a.target = "_blank"; a.rel = "noopener noreferrer";
      parent.appendChild(a);
    } else {
      const a = h("a", null, tok); a.href = "#";
      a.addEventListener("click", async (ev) => {
        ev.preventDefault();
        try { openChat(await state.client.getEntity(tok)); }
        catch (e) { toast(errText(e)); }
      });
      parent.appendChild(a);
    }
    last = match.index + tok.length;
  }
  if (last < text.length) parent.appendChild(document.createTextNode(text.slice(last)));
}
function messageNode(m) {
  const row = h("div", "msg-row" + (m.out ? " out" : ""));
  row.dataset.mid = m.id;
  const doc = docOf(m);
  const isSticker = !!(doc && attr(doc, "DocumentAttributeSticker"));
  const bubble = h("div", "bubble" + (isSticker ? " sticker-bubble" : ""));

  const isGroupLike = state.current && (cn(state.current) !== "User" || state.current.bot);
  if (!m.out && isGroupLike && m.senderId && peerKey(m.senderId) !== idStr(state.current.id)) {
    const sn = h("div", "sender-name");
    const known = state.entities.get(peerKey(m.senderId));
    sn.textContent = known ? entityTitle(known) : "Utente";
    sn.style.color = ["#e53935", "#f57c00", "#7b1fa2", "#1565c0", "#00796b", "#2e7d32", "#c2185b"][Math.abs(hashCode(peerKey(m.senderId))) % 7];
    if (!known && m.getSender) m.getSender().then((s) => { if (s) { rememberEntities([s]); sn.textContent = entityTitle(s); } }).catch(() => {});
    bubble.appendChild(sn);
  }
  if (m.fwdFrom) bubble.appendChild(h("div", "fwd-label", "Inoltrato" + (m.fwdFrom.fromName ? " da " + m.fwdFrom.fromName : "")));
  if (m.replyTo && m.replyTo.replyToMsgId && !state.topic) {
    bubble.appendChild(h("div", "reply-label", "↩ Risposta al messaggio #" + m.replyTo.replyToMsgId));
  }

  const mediaNode = buildMedia(m);
  if (mediaNode) bubble.appendChild(mediaNode);

  if (m.message) {
    const t = h("div", "msg-text");
    linkify(m.message, t);
    bubble.appendChild(t);
  }
  if (m.replyMarkup && m.replyMarkup.rows) bubble.appendChild(inlineButtons(m));

  const meta = h("span", "msg-meta",
    (m.views ? "👁 " + m.views.toLocaleString("it-IT") + "  " : "") +
    (m.editDate ? "modificato " : "") + fmtTime(m.date) + (m.out ? " ✓" : ""));
  bubble.appendChild(meta);
  row.appendChild(bubble);
  return row;
}
function hashCode(s) { let n = 0; for (const c of String(s)) n = (n * 31 + c.charCodeAt(0)) | 0; return n; }

async function downloadBlob(m, opts) {
  const key = idStr(state.current && state.current.id) + ":" + m.id + ":" + (opts && opts.thumb != null ? "t" + opts.thumb : "full");
  if (state.mediaCache.has(key)) return state.mediaCache.get(key);
  const buf = await state.client.downloadMedia(m, opts || {});
  if (!buf || !buf.length) throw new Error("Download vuoto");
  const doc = docOf(m);
  const type = (doc && doc.mimeType) || (cn(m.media) === "MessageMediaPhoto" ? "image/jpeg" : "application/octet-stream");
  const url = URL.createObjectURL(new Blob([buf], { type }));
  state.mediaCache.set(key, url);
  return url;
}
function buildMedia(m) {
  const media = m.media, c = cn(media);
  if (!media) return null;
  const wrap = h("div", "msg-media");

  if (c === "MessageMediaPhoto") {
    const ph = h("div", "media-placeholder", "📷 Foto — caricamento…");
    wrap.appendChild(ph);
    lazy(ph, async () => {
      try {
        const url = await downloadBlob(m);
        const img = h("img"); img.src = url; img.alt = "Foto"; img.loading = "lazy";
        img.addEventListener("click", () => openSheet("Foto", () => {
          const big = h("img", "big-photo"); big.src = url; big.alt = "Foto ingrandita"; return big;
        }));
        ph.replaceWith(img);
      } catch { ph.textContent = "📷 Foto non scaricabile"; }
    });
    return wrap;
  }
  if (c === "MessageMediaWebPage" && media.webpage && cn(media.webpage) === "WebPage") {
    const wp = media.webpage;
    const card = h("div", "reply-label");
    card.appendChild(h("strong", null, wp.siteName || wp.title || "Link"));
    if (wp.title && wp.siteName) card.appendChild(h("div", null, wp.title));
    if (wp.description) card.appendChild(h("div", "muted", wp.description));
    wrap.appendChild(card);
    return wrap;
  }
  if (c === "MessageMediaGeo" || c === "MessageMediaGeoLive") {
    const g = media.geo || {};
    const a = h("a", null, "📍 Apri posizione su mappa");
    a.href = "https://www.openstreetmap.org/?mlat=" + g.lat + "&mlon=" + g.long + "#map=15/" + g.lat + "/" + g.long;
    a.target = "_blank"; a.rel = "noopener noreferrer";
    wrap.appendChild(a); return wrap;
  }
  if (c === "MessageMediaContact") {
    wrap.appendChild(h("div", null, "👤 " + [media.firstName, media.lastName].filter(Boolean).join(" ") + " · " + (media.phoneNumber || "")));
    return wrap;
  }
  if (c === "MessageMediaPoll") {
    const p = media.poll || {};
    wrap.appendChild(h("strong", null, "📊 " + ((p.question && p.question.text) || "Sondaggio")));
    for (const ans of p.answers || []) wrap.appendChild(h("div", null, "• " + ((ans.text && ans.text.text) || "")));
    wrap.appendChild(h("div", "muted", "Voto dai sondaggi: usa l’app Telegram ufficiale."));
    return wrap;
  }

  const doc = docOf(m);
  if (!doc) { wrap.appendChild(h("div", "muted", mediaLabel(m))); return wrap; }
  const sticker = attr(doc, "DocumentAttributeSticker");
  const audio = attr(doc, "DocumentAttributeAudio");
  const video = attr(doc, "DocumentAttributeVideo");
  const fileAttr = attr(doc, "DocumentAttributeFilename");
  const mime = doc.mimeType || "";

  if (sticker) {
    const ph = h("div", "sticker-emoji", sticker.alt || "🙂");
    wrap.appendChild(ph);
    lazy(ph, async () => {
      try {
        if (mime === "application/x-tgsticker") {
          // Sticker animato TGS (Lottie gzippato): nel browser mostriamo la miniatura.
          const url = await downloadBlob(m, { thumb: 0 });
          const img = h("img", "sticker-img"); img.src = url; img.alt = "Sticker " + (sticker.alt || "");
          img.onerror = () => img.replaceWith(ph);
          ph.replaceWith(img);
        } else if (mime.startsWith("video/")) {
          const url = await downloadBlob(m);
          const v = h("video", "sticker-img"); v.src = url; v.autoplay = true; v.loop = true;
          v.muted = true; v.playsInline = true; v.setAttribute("aria-label", "Sticker animato");
          ph.replaceWith(v);
        } else {
          const url = await downloadBlob(m);
          const img = h("img", "sticker-img"); img.src = url; img.alt = "Sticker " + (sticker.alt || "");
          ph.replaceWith(img);
        }
      } catch { /* resta l’emoji alternativa */ }
    });
    return wrap;
  }

  if (audio || mime.startsWith("audio/")) {
    const card = h("div", "audio-card");
    const play = h("button", "play-round");
    play.setAttribute("aria-label", "Riproduci audio");
    play.innerHTML = '<svg viewBox="0 0 24 24"><path d="M7 4l13 8-13 8z"/></svg>';
    play.addEventListener("click", () => playAudioMessage(m));
    card.appendChild(play);
    const main = h("div", "file-main");
    main.appendChild(h("div", "file-name", audio && audio.voice ? "Messaggio vocale"
      : (audio && audio.title) || (fileAttr && fileAttr.fileName) || "Audio"));
    main.appendChild(h("div", "muted",
      [audio && audio.performer, audio ? fmtDur(audio.duration) : "", fmtSize(doc.size)].filter(Boolean).join(" · ")));
    card.appendChild(main);
    wrap.appendChild(card);
    return wrap;
  }

  if (video || mime.startsWith("video/") || mime === "image/gif") {
    const isGif = !!attr(doc, "DocumentAttributeAnimated") || mime === "image/gif";
    const ph = h("div", "media-placeholder");
    const label = (video && video.roundMessage ? "🎥 Video-messaggio" : isGif ? "GIF" : "🎬 Video") +
      (video ? " · " + fmtDur(video.duration) : "") + (fmtSize(doc.size) ? " · " + fmtSize(doc.size) : "");
    if (isGif) {
      ph.textContent = label + " — caricamento…";
      lazy(ph, async () => {
        try {
          const url = await downloadBlob(m);
          const v = h("video"); v.src = url; v.autoplay = true; v.loop = true; v.muted = true; v.playsInline = true;
          ph.replaceWith(v);
        } catch { ph.textContent = label + " non scaricabile"; }
      });
    } else {
      const btn = h("button", "btn chip primary-chip", "▶ " + label);
      btn.addEventListener("click", async () => {
        btn.disabled = true; btn.textContent = "Download in corso…";
        try {
          const url = await downloadBlob(m);
          const v = h("video", video && video.roundMessage ? "round" : "");
          v.src = url; v.controls = true; v.playsInline = true; v.autoplay = true;
          if (video && video.roundMessage) v.loop = true;
          ph.replaceWith(v);
        } catch (e) { btn.disabled = false; btn.textContent = "▶ Riprova — " + errText(e); }
      });
      ph.appendChild(btn);
    }
    wrap.appendChild(ph);
    return wrap;
  }

  // File generico / immagine documento
  const card = h("div", "file-card");
  const ext = ((fileAttr && fileAttr.fileName) || "").split(".").pop().slice(0, 4).toUpperCase() || "FILE";
  card.appendChild(h("span", "file-icon", ext));
  const main = h("div", "file-main");
  main.appendChild(h("div", "file-name", (fileAttr && fileAttr.fileName) || "Documento"));
  main.appendChild(h("div", "muted", fmtSize(doc.size)));
  card.appendChild(main);
  const dl = h("button", "btn chip", "Scarica");
  dl.addEventListener("click", async () => {
    dl.disabled = true; dl.textContent = "…";
    try {
      const url = await downloadBlob(m);
      const a = h("a"); a.href = url; a.download = (fileAttr && fileAttr.fileName) || "file";
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) { toast(errText(e)); }
    dl.disabled = false; dl.textContent = "Scarica";
  });
  card.appendChild(dl);
  wrap.appendChild(card);
  if (mime.startsWith("image/")) {
    lazy(card, async () => {
      try {
        const url = await downloadBlob(m);
        const img = h("img"); img.src = url; img.alt = (fileAttr && fileAttr.fileName) || "Immagine";
        wrap.insertBefore(img, card);
      } catch { /* resta la scheda file */ }
    });
  }
  return wrap;
}

/* ---------- pulsanti inline dei bot ---------- */
function inlineButtons(m) {
  const wrap = h("div", "inline-buttons");
  for (const row of m.replyMarkup.rows || []) {
    const r = h("div", "row");
    for (const b of row.buttons || []) {
      const btn = h("button", null, b.text || "Pulsante");
      const c = cn(b);
      btn.addEventListener("click", async () => {
        try {
          if (c === "KeyboardButtonUrl") { window.open(b.url, "_blank", "noopener"); return; }
          if (c === "KeyboardButtonCallback") {
            btn.disabled = true;
            const res = await state.client.invoke(new state.Api.messages.GetBotCallbackAnswer({
              peer: await state.client.getInputEntity(state.current),
              msgId: m.id, data: b.data,
            }));
            if (res.url) window.open(res.url, "_blank", "noopener");
            if (res.message) toast(res.message, 6000);
            btn.disabled = false;
            return;
          }
          if (c === "KeyboardButtonSwitchInline") {
            const botName = state.current.username ? "@" + state.current.username : "";
            setComposer((botName + " " + (b.query || "")).trim() + " ");
            return;
          }
          toast("Questo tipo di pulsante bot non è supportato nella versione web.");
        } catch (e) { toast(errText(e)); btn.disabled = false; }
      });
      r.appendChild(btn);
    }
    wrap.appendChild(r);
  }
  return wrap;
}

/* ---------- invio ---------- */
function setComposer(text) {
  const ta = $("#composerInput");
  ta.value = text; autoGrow(); ta.focus(); updateInlineHint();
}
function autoGrow() {
  const ta = $("#composerInput");
  ta.style.height = "auto";
  ta.style.height = Math.min(ta.scrollHeight, 140) + "px";
}
async function sendCurrent(ev) {
  ev.preventDefault();
  const ta = $("#composerInput");
  const text = ta.value.trim();
  if (!text || !state.current) return;
  $("#sendBtn").disabled = true;
  try {
    if (state.topic) {
      await state.client.invoke(new state.Api.messages.SendMessage({
        peer: await state.client.getInputEntity(state.current),
        message: text,
        randomId: Math.floor(Math.random() * 2 ** 53),
        replyTo: new state.Api.InputReplyToMessage({
          replyToMsgId: state.topic.id, topMsgId: state.topic.id,
        }),
      }));
    } else {
      await state.client.sendMessage(state.current, { message: text });
    }
    ta.value = ""; autoGrow(); updateInlineHint();
    await loadMessages(true);
    loadDialogs();
  } catch (e) { toast("Invio non riuscito: " + errText(e)); }
  finally { $("#sendBtn").disabled = false; }
}
function updateInlineHint() {
  const v = $("#composerInput").value;
  const match = v.match(/^@([A-Za-z0-9_]{4,})\s+(.+)$/s);
  $("#inlineHint").hidden = !match;
  if (match) {
    $("#inlineHintText").textContent = "Bot inline @" + match[1] + ": «" + match[2].trim() + "»";
    $("#inlineBtn").onclick = () => inlineSearch(match[1], match[2].trim());
  }
}
async function inlineSearch(botUsername, query) {
  if (!state.current) return;
  loading(true, "Ricerca inline @" + botUsername + "…");
  try {
    const bot = await state.client.getEntity("@" + botUsername);
    const res = await state.client.invoke(new state.Api.messages.GetInlineBotResults({
      bot: await state.client.getInputEntity(bot),
      peer: await state.client.getInputEntity(state.current),
      query, offset: "",
    }));
    loading(false);
    const results = res.results || [];
    openSheet("Risultati di @" + botUsername, () => {
      const list = h("div", "sheet-list");
      if (!results.length) list.appendChild(h("div", "empty-list", "Nessun risultato inline per «" + query + "»."));
      for (const r of results) {
        const item = h("button", "sheet-item");
        item.appendChild(h("strong", null, r.title || r.type || "Risultato"));
        item.appendChild(h("span", null, r.description || (r.sendMessage && r.sendMessage.message) || ""));
        item.addEventListener("click", async () => {
          closeSheet();
          try {
            await state.client.invoke(new state.Api.messages.SendInlineBotResult({
              peer: await state.client.getInputEntity(state.current),
              queryId: res.queryId, id: r.id,
              randomId: Math.floor(Math.random() * 2 ** 53),
            }));
            $("#composerInput").value = ""; autoGrow(); updateInlineHint();
            await loadMessages(true);
          } catch (e) { toast(errText(e)); }
        });
        list.appendChild(item);
      }
      return list;
    });
  } catch (e) { loading(false); toast("Inline non riuscito: " + errText(e)); }
}

/* ---------- comandi bot ---------- */
async function loadCommands(entity) {
  state.commands = [];
  $("#commandsBtn").hidden = true;
  try {
    let botInfo = entity.botInfo || null;
    if (!botInfo && cn(entity) === "User" && entity.bot) {
      const full = await state.client.invoke(new state.Api.users.GetFullUser({
        id: await state.client.getInputEntity(entity),
      }));
      botInfo = full.fullUser && full.fullUser.botInfo;
      rememberEntities(full.users || []);
    }
    if (botInfo && botInfo.commands && botInfo.commands.length) {
      state.commands = botInfo.commands;
      $("#commandsBtn").hidden = false;
    } else if (cn(entity) === "User" && entity.bot) {
      $("#commandsBtn").hidden = false; // almeno /start
    }
  } catch { /* comandi non disponibili: nessun blocco */ }
}
function openCommands() {
  openSheet("Comandi bot", () => {
    const list = h("div", "sheet-list");
    const cmds = state.commands.length ? state.commands : [{ command: "start", description: "Avvia il bot" }];
    for (const c of cmds) {
      const item = h("button", "sheet-item");
      item.appendChild(h("strong", null, "/" + c.command));
      if (c.description) item.appendChild(h("span", null, c.description));
      item.addEventListener("click", () => { closeSheet(); setComposer("/" + c.command + " "); });
      list.appendChild(item);
    }
    return list;
  });
}

/* ---------- player audio con coda della chat ---------- */
function isAudioMsg(m) {
  const doc = docOf(m);
  return !!(doc && (attr(doc, "DocumentAttributeAudio") || (doc.mimeType || "").startsWith("audio/")));
}
function rebuildAudioQueue() {
  state.audioQueue = state.messages.filter(isAudioMsg);
  if (state.audioMsgId != null)
    state.audioIndex = state.audioQueue.findIndex((m) => m.id === state.audioMsgId);
}
async function playAudioMessage(m) {
  rebuildAudioQueue();
  state.audioIndex = state.audioQueue.findIndex((x) => x.id === m.id);
  await playAudioAt(state.audioIndex);
}
async function playAudioAt(index) {
  const m = state.audioQueue[index];
  if (!m) return;
  state.audioIndex = index; state.audioMsgId = m.id;
  const doc = docOf(m), au = attr(doc, "DocumentAttributeAudio");
  const fileAttr = attr(doc, "DocumentAttributeFilename");
  $("#audioPlayer").hidden = false;
  $("#audioTitle").textContent = au && au.voice ? "Messaggio vocale"
    : (au && au.title) || (fileAttr && fileAttr.fileName) || "Audio";
  $("#audioSub").textContent = [au && au.performer, state.currentName,
    "brano " + (index + 1) + " di " + state.audioQueue.length].filter(Boolean).join(" · ");
  const el = $("#audioEl");
  try {
    const url = await downloadBlob(m);
    if (el.dataset.mid !== String(m.id)) { el.src = url; el.dataset.mid = String(m.id); }
    await el.play();
  } catch (e) { toast("Audio non riproducibile: " + errText(e)); }
  updateAudioIcon();
}
function updateAudioIcon() {
  const el = $("#audioEl");
  $("#audioToggleIcon").innerHTML = el.paused
    ? '<path d="M7 4l13 8-13 8z"/>'
    : '<path d="M6 4h4v16H6zM14 4h4v16h-4z"/>';
}

/* ---------- fogli modali ---------- */
function openSheet(title, buildBody) {
  $("#sheetTitle").textContent = title;
  const body = $("#sheetBody");
  body.textContent = "";
  const node = buildBody();
  if (node) body.appendChild(node);
  $("#sheetBackdrop").hidden = false;
}
function closeSheet() { $("#sheetBackdrop").hidden = true; }

async function openInfo() {
  const e = state.current;
  if (!e) return;
  openSheet("Info", () => {
    const wrap = h("div");
    const center = h("div", "info-center");
    center.appendChild(makeAvatar(e));
    center.appendChild(h("h3", null, entityTitle(e)));
    center.appendChild(h("div", "muted", subtitleFor(e)));
    wrap.appendChild(center);
    const rows = h("div", "info-rows");
    const add = (k, v) => { if (v) { const r = h("div", "info-row"); r.append(h("span", null, k), h("span", null, v)); rows.appendChild(r); } };
    add("Tipo", entityKind(e));
    add("Username", e.username ? "@" + e.username : "");
    add("Telefono", e.phone ? "+" + e.phone : "");
    add("ID", idStr(e.id));
    add("Membri/iscritti", e.participantsCount ? e.participantsCount.toLocaleString("it-IT") : "");
    wrap.appendChild(rows);
    const about = h("p", "muted", "Caricamento descrizione…");
    wrap.appendChild(about);
    (async () => {
      try {
        let text = "";
        if (cn(e) === "User") {
          const full = await state.client.invoke(new state.Api.users.GetFullUser({
            id: await state.client.getInputEntity(e) }));
          text = full.fullUser && full.fullUser.about;
          rememberEntities(full.users || []);
        } else if (cn(e) === "Channel") {
          const full = await state.client.invoke(new state.Api.channels.GetFullChannel({
            channel: await state.client.getInputEntity(e) }));
          text = full.fullChat && full.fullChat.about;
          rememberEntities([...(full.chats || []), ...(full.users || [])]);
        }
        about.textContent = text || "";
        about.classList.remove("muted");
      } catch { about.textContent = ""; }
    })();
    if (cn(e) === "Channel" && e.forum) {
      const actions = h("div", "sheet-actions");
      const b = h("button", "btn primary big", "Apri le sezioni del forum");
      b.addEventListener("click", () => { closeSheet(); openTopics(); });
      actions.appendChild(b); wrap.appendChild(actions);
    }
    return wrap;
  });
}

async function openTopics() {
  const e = state.current;
  if (!e) return;
  loading(true, "Caricamento sezioni…");
  try {
    const res = await state.client.invoke(new state.Api.messages.GetForumTopics({
      channel: await state.client.getInputEntity(e),
      offsetDate: 0, offsetId: 0, offsetTopic: 0, limit: 100,
    }));
    rememberEntities([...(res.chats || []), ...(res.users || [])]);
    loading(false);
    const topics = (res.topics || []).filter((t) => cn(t) === "ForumTopic");
    openSheet("Sezioni del forum", () => {
      const list = h("div", "sheet-list");
      const general = h("button", "sheet-item");
      general.append(h("strong", null, "💬 Chat generale"), h("span", null, "Tutti i messaggi del gruppo"));
      general.addEventListener("click", () => { closeSheet(); openChat(e); });
      list.appendChild(general);
      if (!topics.length) list.appendChild(h("div", "empty-list", "Nessuna sezione trovata."));
      for (const t of topics) {
        const item = h("button", "sheet-item");
        item.appendChild(h("strong", null, (t.pinned ? "📌 " : "") + t.title + (t.closed ? " (chiusa)" : "")));
        item.appendChild(h("span", null,
          (t.unreadCount ? t.unreadCount + " non letti · " : "") + "sezione #" + t.id));
        item.addEventListener("click", () => {
          closeSheet();
          openChat(e, { id: t.id, title: t.title });
        });
        list.appendChild(item);
      }
      return list;
    });
  } catch (err) { loading(false); toast("Sezioni non disponibili: " + errText(err)); }
}

function openProfile() {
  const me = state.me;
  openSheet("Profilo", () => {
    const wrap = h("div");
    const center = h("div", "info-center");
    if (me) {
      center.appendChild(makeAvatar(me));
      center.appendChild(h("h3", null, entityTitle(me)));
      center.appendChild(h("div", "muted", me.username ? "@" + me.username : ""));
    }
    wrap.appendChild(center);
    const rows = h("div", "info-rows");
    const add = (k, v) => { if (v) { const r = h("div", "info-row"); r.append(h("span", null, k), h("span", null, v)); rows.appendChild(r); } };
    if (me) { add("Telefono", me.phone ? "+" + me.phone : ""); add("ID", idStr(me.id)); }
    add("Versione", "LinkLoopChat Web 1.0.0 (GramJS)");
    wrap.appendChild(rows);
    wrap.appendChild(h("p", "muted",
      "La sessione è salvata solo in questo browser. Se esci, dovrai rifare l’accesso con codice (e password 2FA)."));
    const actions = h("div", "sheet-actions");
    const refresh = h("button", "btn big", "Aggiorna elenco chat");
    refresh.addEventListener("click", async () => { closeSheet(); await loadDialogs(); toast("Elenco aggiornato."); });
    const logout = h("button", "btn big danger", "Esci dall’account");
    logout.addEventListener("click", async () => {
      if (!confirm("Uscire da LinkLoopChat su questo dispositivo?")) return;
      try { await state.client.invoke(new state.Api.auth.LogOut()); } catch { /* sessione già invalida */ }
      localStorage.removeItem(SESSION_KEY);
      location.reload();
    });
    actions.append(refresh, logout);
    wrap.appendChild(actions);
    return wrap;
  });
}

/* ---------- aggiornamenti in tempo reale ---------- */
function onUpdate(update) {
  const c = cn(update);
  if (c === "UpdateNewMessage" || c === "UpdateNewChannelMessage") {
    const m = update.message;
    if (m && state.current && peerKey(m.peerId) === idStr(state.current.id) && cn(m) === "Message") {
      if (!state.messages.some((x) => x.id === m.id)) {
        const prev = state.messages[state.messages.length - 1];
        state.messages.push(m);
        state.messages.sort((a, b) => a.id - b.id);
        const box = $("#messages");
        const nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 220;
        if (prev && fmtDay(prev.date) === fmtDay(m.date) && state.messages[state.messages.length - 1] === m) {
          box.appendChild(messageNode(m)); // append: non resetta video/audio in riproduzione
          rebuildAudioQueue();
          if (nearBottom) box.scrollTop = box.scrollHeight;
        } else renderMessages(nearBottom);
        state.client.markAsRead(state.current).catch(() => {});
      }
    }
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(loadDialogs, 900);
  } else if (c === "UpdateEditMessage" || c === "UpdateEditChannelMessage") {
    const m = update.message;
    const i = state.messages.findIndex((x) => x.id === (m && m.id));
    if (i >= 0) { state.messages[i] = m; renderMessages(false); }
  } else if (c === "UpdateDeleteMessages" || c === "UpdateDeleteChannelMessages") {
    const ids = new Set(update.messages || []);
    const before = state.messages.length;
    state.messages = state.messages.filter((x) => !ids.has(x.id));
    if (state.messages.length !== before) renderMessages(false);
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(loadDialogs, 900);
  } else if (c === "UpdateReadHistoryInbox" || c === "UpdateReadChannelInbox") {
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(loadDialogs, 900);
  }
}

/* ---------- avvio e collegamenti UI ---------- */
const EMOJIS = ["😀","😂","🥰","😍","😎","🤔","😅","🙏","👍","👎","❤️","🔥","🎉","👏","💪","🤝","👀","💯","🚀","⭐","🍕","☕","🌙","☀️","⚽","🎮","🎵","📷","💡","✅","❌","⚠️","😴","🤯","🥳","😭","😡","🫡","🤙","✌️"];
function buildEmojiBar() {
  const bar = $("#emojiBar");
  for (const e of EMOJIS) {
    const b = h("button", null, e);
    b.type = "button"; b.setAttribute("aria-label", "Emoji " + e);
    b.addEventListener("click", () => {
      const ta = $("#composerInput");
      ta.value += e; autoGrow(); ta.focus(); updateInlineHint();
    });
    bar.appendChild(b);
  }
}
function wireUi() {
  $("#phoneForm").addEventListener("submit", onPhoneSubmit);
  $("#codeForm").addEventListener("submit", onCodeSubmit);
  $("#passwordForm").addEventListener("submit", onPasswordSubmit);
  $("#backToPhone").addEventListener("click", () => { showStep("phoneForm"); loginStatus(""); });
  $("#composer").addEventListener("submit", sendCurrent);
  const ta = $("#composerInput");
  ta.addEventListener("input", () => {
    autoGrow(); updateInlineHint();
    const now = Date.now();
    if (state.current && now - state.typingAt > 4000) {
      state.typingAt = now;
      state.client.getInputEntity(state.current)
        .then((peer) => state.client.invoke(new state.Api.messages.SetTyping({
          peer, topMsgId: state.topic ? state.topic.id : undefined,
          action: new state.Api.SendMessageTypingAction() })))
        .catch(() => {});
    }
  });
  ta.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" && !ev.shiftKey && window.innerWidth > 860) {
      ev.preventDefault(); sendCurrent(ev);
    }
  });
  $("#emojiBtn").addEventListener("click", () => { $("#emojiBar").hidden = !$("#emojiBar").hidden; });
  $("#commandsBtn").addEventListener("click", openCommands);
  $("#backBtn").addEventListener("click", () => document.body.classList.remove("chat-open"));
  $("#infoBtn").addEventListener("click", openInfo);
  $("#chatTitleBtn").addEventListener("click", openInfo);
  $("#topicsBtn").addEventListener("click", openTopics);
  $("#topicExit").addEventListener("click", () => { if (state.current) openChat(state.current); });
  $("#profileBtn").addEventListener("click", openProfile);
  $("#sheetClose").addEventListener("click", closeSheet);
  $("#sheetBackdrop").addEventListener("click", (ev) => { if (ev.target.id === "sheetBackdrop") closeSheet(); });
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeSheet(); });

  const search = $("#searchInput");
  search.addEventListener("input", () => {
    const q = search.value.trim();
    $("#searchClear").hidden = !q;
    renderDialogs(q);
    clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => publicSearch(q.replace(/^@/, "")), 450);
  });
  $("#searchClear").addEventListener("click", () => {
    search.value = ""; $("#searchClear").hidden = true;
    renderDialogs(""); publicSearch(""); search.focus();
  });

  const setTab = (id) => document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.id === id));
  $("#tabChats").addEventListener("click", () => { setTab("tabChats"); document.body.classList.remove("chat-open"); });
  $("#tabSearch").addEventListener("click", () => {
    setTab("tabSearch"); document.body.classList.remove("chat-open");
    setTimeout(() => search.focus(), 60);
  });
  $("#tabProfile").addEventListener("click", () => { setTab("tabProfile"); openProfile(); });

  const el = $("#audioEl");
  $("#audioToggle").addEventListener("click", async () => {
    if (el.paused) { try { await el.play(); } catch (e) { toast(errText(e)); } } else el.pause();
    updateAudioIcon();
  });
  $("#audioPrev").addEventListener("click", () => playAudioAt(state.audioIndex - 1));
  $("#audioNext").addEventListener("click", () => playAudioAt(state.audioIndex + 1));
  $("#audioClose").addEventListener("click", () => { el.pause(); $("#audioPlayer").hidden = true; updateAudioIcon(); });
  el.addEventListener("play", updateAudioIcon);
  el.addEventListener("pause", updateAudioIcon);
  el.addEventListener("ended", () => {
    if (state.audioIndex + 1 < state.audioQueue.length) playAudioAt(state.audioIndex + 1);
    else updateAudioIcon();
  });
  el.addEventListener("loadedmetadata", () => { $("#audioDur").textContent = fmtDur(el.duration); });
  el.addEventListener("timeupdate", () => {
    $("#audioCur").textContent = fmtDur(el.currentTime);
    if (el.duration) $("#audioSeek").value = String(Math.round((el.currentTime / el.duration) * 1000));
  });
  $("#audioSeek").addEventListener("input", (ev) => {
    if (el.duration) el.currentTime = (Number(ev.target.value) / 1000) * el.duration;
  });
}

async function init() {
  buildEmojiBar();
  wireUi();
  if (!configOk) {
    $("#configWarning").hidden = false;
    $("#phoneBtn").disabled = true;
    loginStatus("In attesa della configurazione Nexiquar (config.js).");
    return;
  }
  const saved = localStorage.getItem(SESSION_KEY);
  if (saved) {
    loading(true, "Riconnessione a Telegram…");
    try {
      await connectClient(saved);
      if (await state.client.isUserAuthorized()) {
        await enterApp();
        loading(false);
        return;
      }
      loginStatus("Sessione scaduta: accedi di nuovo.");
    } catch (e) {
      loginStatus("Riconnessione non riuscita: " + errText(e) + " Puoi riprovare con l’accesso.", true);
    }
    loading(false);
  }
}
document.addEventListener("DOMContentLoaded", init);
