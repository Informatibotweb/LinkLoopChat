/* ==========================================================================
   NexiAuth — account unico Nexiquar per tutta la suite NexiCloud
   --------------------------------------------------------------------------
   Stesso sistema di login di drive.html, condiviso da tutte le app:
   - gli account vivono nell'indice fissato nel canale Telegram del bot
     Nexiquar Cloud (campo "accounts" di nexiquar_index.json), insieme
     ai file del Drive: un solo database, nessuna copia separata;
   - la sessione è salvata in localStorage con la stessa chiave e lo
     stesso formato già usati da hub, Office e Drive
     ("nexiquar_cloud_session"), quindi accedendo in un'app si è
     connessi in tutta la suite (stesso dominio);
   - registrazione: il primo account è libero, per aggiungerne altri
     serve la password di un account già esistente, come nel Drive.

   Uso in una pagina della suite:
     <script src="../nexi-auth.js"></script>          (o "nexi-auth.js")
     NexiAuth.requireLogin({ app: 'NexiDocs' });      // gate + badge
     NexiAuth.mountBadge({ app: 'NexiMaps' });        // solo badge
     NexiAuth.session(); NexiAuth.login(id, pw);
     NexiAuth.register(id, pw, { nome, email, masterPassword });
     NexiAuth.logout();
   Eventi su window: "nexiauth:login", "nexiauth:logout".
   ========================================================================== */
(function (global) {
    'use strict';

    /* ---- configurazione: identica a drive.html ---- */
    var BOT_TOKEN = '9228481987:AAHQqHPR4pFGpkytXt1RPI5bpDZs_4FDd5M';
    var CHAT_ID = '-1004481979148';
    var INDEX_FILE = 'nexiquar_index.json';
    var API_BASE = 'https://api.telegram.org/bot' + BOT_TOKEN + '/';
    var FILE_BASE = 'https://api.telegram.org/file/bot' + BOT_TOKEN + '/';
    /* Proxy same-origin: ogni sito della suite (NexiCloud, Orbli,
       LinkLoopChat) ha la regola /telegram-file/* nel suo _redirects,
       cosi' niente CORS e niente dipendenze tra domini. */
    var FILE_PROXY = '/telegram-file/';
    var AUTH_SHA256 = '574a2df8887f25cb13064a1f0cb78e0db99af35f7866518d053b07c0df273cfe';
    var USERNAME_ALIASES = { 'nexiquar@gmail.com': 'nn lo so' };
    var DB_ACCOUNT = 'nexiquaraccount';

    var SESSION_KEY = 'nexiquar_cloud_session';   // hub + Office + Drive
    var MUSIC_KEY = 'nexiquar_music_session';     // NexiMusic
    var MAIL_KEY = 'nx_user';                     // NexiMail
    var SESSION_DAYS = 30;

    /* ---- util ---- */
    function pausa(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }
    function costanteUguale(a, b) {
        a = String(a || ''); b = String(b || '');
        if (a.length !== b.length) return false;
        var d = 0;
        for (var i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
        return d === 0;
    }
    function normalizzaUserId(valore) {
        var raw = String(valore || '').trim();
        var lower = raw.toLowerCase();
        return Object.prototype.hasOwnProperty.call(USERNAME_ALIASES, lower)
            ? USERNAME_ALIASES[lower] : raw;
    }
    function mailDi(username) {
        var u = String(username || '').trim().toLowerCase().replace(/[^a-z0-9._-]/g, '');
        return (u || 'utente') + '@nexiquar.nx';
    }

    /* ---- SHA-256 (WebCrypto, con ripiego JS puro come nel Drive) ---- */
    var SHA_K = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
        0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
        0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
        0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
        0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
        0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
        0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    function sha256js(str) {
        var bytes = new TextEncoder().encode(str);
        var bitLen = bytes.length * 8;
        var withOne = bytes.length + 1;
        var total = withOne + ((56 - (withOne % 64) + 64) % 64) + 8;
        var msg = new Uint8Array(total);
        msg.set(bytes); msg[bytes.length] = 0x80;
        var dv = new DataView(msg.buffer);
        dv.setUint32(total - 4, bitLen >>> 0);
        dv.setUint32(total - 8, Math.floor(bitLen / 4294967296));
        var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
        var w = new Uint32Array(64);
        function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
        for (var off = 0; off < total; off += 64) {
            for (var t = 0; t < 16; t++) w[t] = dv.getUint32(off + t * 4);
            for (t = 16; t < 64; t++) {
                var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
                var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
                w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
            }
            var a = H[0], b = H[1], c = H[2], d = H[3], e = H[4], f = H[5], g = H[6], h = H[7];
            for (t = 0; t < 64; t++) {
                var S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
                var ch = (e & f) ^ (~e & g);
                var t1 = (h + S1 + ch + SHA_K[t] + w[t]) >>> 0;
                var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
                var maj = (a & b) ^ (a & c) ^ (b & c);
                var t2 = (S0 + maj) >>> 0;
                h = g; g = f; f = e; e = (d + t1) >>> 0;
                d = c; c = b; b = a; a = (t1 + t2) >>> 0;
            }
            H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
            H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
        }
        return H.map(function (x) { return x.toString(16).padStart(8, '0'); }).join('');
    }
    async function sha256(str) {
        try {
            if (global.crypto && crypto.subtle && crypto.subtle.digest) {
                var buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
                return Array.from(new Uint8Array(buf))
                    .map(function (x) { return x.toString(16).padStart(2, '0'); }).join('');
            }
        } catch (e) { /* ripiego sotto */ }
        return sha256js(str);
    }

    /* ---- Telegram: indice fissato nel canale (come drive.html) ---- */
    async function tg(method, params, options) {
        var opts = options || {};
        var tentativi = opts.retries == null ? 3 : opts.retries;
        for (;;) {
            var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
            var timer = controller ? setTimeout(function () { controller.abort(); }, opts.timeout || 30000) : null;
            var res;
            try {
                var body = new URLSearchParams();
                Object.keys(params || {}).forEach(function (k) {
                    var v = params[k];
                    if (v !== undefined && v !== null) body.append(k, v);
                });
                res = await fetch(API_BASE + method, {
                    method: 'POST', body: body,
                    signal: controller ? controller.signal : undefined
                });
            } catch (e) {
                if (tentativi > 0) { tentativi--; await pausa(600); continue; }
                throw new Error('Telegram non raggiungibile: controlla la connessione e riprova.');
            } finally {
                if (timer) clearTimeout(timer);
            }
            var data = null;
            try { data = await res.json(); } catch (e) { /* risposta non JSON */ }
            if (data && data.ok && data.result !== undefined) return data.result;
            var code = res.status || (data && data.error_code) || 0;
            if ((code === 429 || code >= 500) && tentativi > 0) {
                tentativi--;
                var retryAfter = Number(data && data.parameters && data.parameters.retry_after) || 1;
                await pausa(code === 429 ? Math.min(60000, Math.max(1000, retryAfter * 1000)) : 800);
                continue;
            }
            throw new Error((data && data.description) || ('HTTP ' + code));
        }
    }
    async function tgUpload(blob, filename, caption) {
        var fd = new FormData();
        fd.append('chat_id', CHAT_ID);
        fd.append('document', blob, filename);
        if (caption) fd.append('caption', caption);
        var res = await fetch(API_BASE + 'sendDocument', { method: 'POST', body: fd });
        var data = null;
        try { data = await res.json(); } catch (e) { /* risposta non JSON */ }
        if (!data || !data.ok) {
            throw new Error((data && data.description) || ('Caricamento indice rifiutato (HTTP ' + res.status + ')'));
        }
        return data.result;
    }
    function percorsoTelegram(filePath, base) {
        var pulito = String(filePath || '').replace(/^\/+/, '');
        return base + pulito.split('/').map(encodeURIComponent).join('/');
    }
    async function scaricaTelegramFile(fileId) {
        var info = await tg('getFile', { file_id: fileId }, { timeout: 30000 });
        if (!info || !info.file_path) throw new Error('Percorso file Telegram non disponibile');
        var urls = [percorsoTelegram(info.file_path, FILE_PROXY), percorsoTelegram(info.file_path, FILE_BASE)];
        var ultimo = null;
        for (var i = 0; i < urls.length; i++) {
            try {
                var res = await fetch(urls[i], { cache: 'no-store' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                return await res.blob();
            } catch (e) { ultimo = e; }
        }
        throw ultimo || new Error('Download indice non riuscito');
    }

    /* Legge l'indice completo senza toccare i campi del Drive. */
    async function caricaIndice() {
        var chat = await tg('getChat', { chat_id: CHAT_ID }, { timeout: 20000 });
        var msg = chat && chat.pinned_message;
        if (!msg || !msg.document || !msg.document.file_id) {
            return { raw: { accounts: [] }, ref: null };
        }
        var blob = await scaricaTelegramFile(msg.document.file_id);
        var raw;
        try { raw = JSON.parse(await blob.text()); }
        catch (e) { throw new Error('Indice Telegram non valido'); }
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) raw = { accounts: [] };
        if (!Array.isArray(raw.accounts)) raw.accounts = [];
        return { raw: raw, ref: { fileId: msg.document.file_id, messageId: msg.message_id } };
    }
    /* Riscrive l'indice preservando tutto il resto (file, crypto, ...). */
    async function scriviIndice(raw, ref) {
        var copia = JSON.parse(JSON.stringify(raw));
        copia.accountsSchema = copia.accountsSchema || 'nexiquar-account/v1';
        copia.accountsUpdatedAt = new Date().toISOString();
        copia.updatedAt = copia.accountsUpdatedAt;
        var blob = new Blob([JSON.stringify(copia, null, 2)], { type: 'application/json' });
        var msg = await tgUpload(blob, INDEX_FILE, 'Nexiquar Cloud - indice');
        try {
            await tg('pinChatMessage', { chat_id: CHAT_ID, message_id: msg.message_id }, { retries: 1 });
        } catch (e) {
            throw new Error('Permesso "Fissa messaggi" mancante per il bot: ' + e.message);
        }
        if (ref && ref.messageId) {
            try { await tg('deleteMessage', { chat_id: CHAT_ID, message_id: ref.messageId }, { retries: 1 }); }
            catch (e) { /* il vecchio indice resta nel canale, nessun problema */ }
        }
        return { fileId: msg.document.file_id, messageId: msg.message_id };
    }

    /* ---- account ---- */
    var cacheAccounts = null, cacheQuando = 0;
    async function accounts(force) {
        if (!force && cacheAccounts && (Date.now() - cacheQuando) < 60000) return cacheAccounts;
        var idx = await caricaIndice();
        cacheAccounts = idx.raw.accounts;
        cacheQuando = Date.now();
        return cacheAccounts;
    }
    async function accountsPayload() {
        var lista = await accounts(true);
        return {
            database: DB_ACCOUNT, schema: 'nexiquar-account/v1',
            aggiornato_il: new Date().toISOString(), accounts: lista
        };
    }
    async function saveAccounts(lista) {
        var idx = await caricaIndice();
        idx.raw.accounts = Array.isArray(lista) ? lista : [];
        await scriviIndice(idx.raw, idx.ref);
        cacheAccounts = idx.raw.accounts; cacheQuando = Date.now();
        return idx.raw.accounts;
    }
    function trovaAccount(lista, userId, raw) {
        var rawLower = String(raw || '').trim().toLowerCase();
        return lista.find(function (a) {
            return a && (a.username === userId || a.username === rawLower ||
                (a.email && String(a.email).toLowerCase() === rawLower) ||
                mailDi(a.username) === rawLower);
        }) || null;
    }
    /* Accetta sia il formato Drive {alg,hash=sha256(pw)} sia quello
       storico dell'hub {salt,hash=sha256(salt:pw:salt)}. */
    async function verificaPassword(acc, password) {
        if (!acc || !acc.password || !acc.password.hash) return false;
        var hash = acc.password.salt
            ? await sha256(acc.password.salt + ':' + password + ':' + acc.password.salt)
            : await sha256(password);
        return costanteUguale(hash, acc.password.hash);
    }

    /* ---- sessione condivisa ---- */
    function session() {
        try {
            var raw = localStorage.getItem(SESSION_KEY);
            if (!raw) return null;
            var s = JSON.parse(raw);
            if (!s || !s.username) return null;
            if (s.login_il && (Date.now() - s.login_il) > SESSION_DAYS * 86400000) {
                logout(); return null;
            }
            return s;
        } catch (e) { return null; }
    }
    function setSession(acc) {
        var s = {
            id: acc.id, username: acc.username,
            nome: acc.nome || acc.username, email: acc.email || '',
            piano: acc.piano || null, icona: acc.icona || null,
            icona_ver: acc.icona_aggiornata_il || null,
            foto: acc.foto || null,
            login_il: (acc && acc._mantieniLogin) || Date.now()
        };
        try {
            localStorage.setItem(SESSION_KEY, JSON.stringify(s));
            localStorage.setItem(MUSIC_KEY, JSON.stringify(s));
            localStorage.setItem(MAIL_KEY, JSON.stringify({
                name: s.nome, email: mailDi(s.username),
                avatar: s.foto || ('https://ui-avatars.com/api/?name=' + encodeURIComponent(s.nome) +
                    '&background=7c6af7&color=fff&size=128'),
                nexiquar: true
            }));
        } catch (e) { /* storage pieno o bloccato */ }
        aggiornaBadge();
        try { global.dispatchEvent(new CustomEvent('nexiauth:login', { detail: s })); } catch (e) { /* ok */ }
        return s;
    }
    function logout() {
        try {
            localStorage.removeItem(SESSION_KEY);
            localStorage.removeItem(MUSIC_KEY);
            localStorage.removeItem(MAIL_KEY);
        } catch (e) { /* ok */ }
        aggiornaBadge();
        try { global.dispatchEvent(new CustomEvent('nexiauth:logout')); } catch (e) { /* ok */ }
    }

    async function login(idInput, password) {
        var raw = String(idInput || '').trim();
        if (!raw || !password) throw new Error('Inserisci ID utente e password Nexiquar');
        var userId = normalizzaUserId(raw);
        var idx = await caricaIndice();
        var lista = idx.raw.accounts;
        var account = trovaAccount(lista, userId, raw);
        var hash = await sha256(password);

        if (!account && costanteUguale(hash, AUTH_SHA256)) {
            /* come nel Drive: la password Nexiquar crea l'account al primo accesso */
            var now0 = new Date().toISOString();
            account = {
                id: lista.length ? Math.max.apply(null, lista.map(function (a) { return (a && a.id) || 0; })) + 1 : 1,
                username: userId, nome: raw,
                email: raw.indexOf('@') >= 0 ? raw : '',
                password: { alg: 'SHA-256', hash: AUTH_SHA256 },
                icona: null, icona_originale: null, icona_aggiornata_il: null,
                creato_il: now0, ultimo_accesso: now0, accessi: 1
            };
            lista.push(account);
            idx.raw.accounts = lista;
            await scriviIndice(idx.raw, idx.ref);
        }
        if (!account) throw new Error('ID utente non riconosciuto');
        if (!(await verificaPassword(account, password))) {
            throw new Error('Password Nexiquar non corretta');
        }
        /* ultimo accesso: aggiornato al massimo una volta l'ora, e senza
           far fallire il login se la scrittura dell'indice non riesce */
        var ultimo = Date.parse(account.ultimo_accesso || '') || 0;
        if (Date.now() - ultimo > 3600000) {
            account.ultimo_accesso = new Date().toISOString();
            account.accessi = (account.accessi || 0) + 1;
            try { await scriviIndice(idx.raw, idx.ref); } catch (e) { /* best effort */ }
        }
        cacheAccounts = lista; cacheQuando = Date.now();
        var s = setSession(account);
        return { session: s, account: account, passwordHash: hash };
    }

    async function register(idInput, password, opts) {
        opts = opts || {};
        var raw = String(idInput || '').trim();
        if (!raw) throw new Error('Inserisci il nuovo ID utente');
        if (!password || password.length < 6) {
            throw new Error('La nuova password deve avere almeno 6 caratteri');
        }
        var userId = normalizzaUserId(raw);
        var idx = await caricaIndice();
        var lista = idx.raw.accounts;
        if (trovaAccount(lista, userId, raw)) throw new Error('ID utente già in uso');
        var email = String(opts.email || (raw.indexOf('@') >= 0 ? raw : '')).trim();
        if (email && lista.some(function (a) {
            return a.email && String(a.email).toLowerCase() === email.toLowerCase();
        })) throw new Error('Email già in uso');

        if (lista.length) {
            if (!opts.masterPassword) {
                throw new Error('Inserisci la password di un account già esistente');
            }
            var masterHash = await sha256(opts.masterPassword);
            if (!costanteUguale(masterHash, AUTH_SHA256)) {
                throw new Error('Password Nexiquar non corretta');
            }
        }
        var now = new Date().toISOString();
        var account = {
            id: lista.length ? Math.max.apply(null, lista.map(function (a) { return (a && a.id) || 0; })) + 1 : 1,
            username: userId,
            nome: String(opts.nome || raw).trim() || raw,
            email: email,
            password: { alg: 'SHA-256', hash: await sha256(password) },
            icona: null, icona_originale: null, icona_aggiornata_il: null,
            creato_il: now, ultimo_accesso: now, accessi: 0
        };
        lista.push(account);
        idx.raw.accounts = lista;
        await scriviIndice(idx.raw, idx.ref);
        cacheAccounts = lista; cacheQuando = Date.now();
        return account;
    }

    /* ---- interfaccia: gate di accesso + badge account ---- */
    var gateOpts = null, badgeEl = null;

    function iniettaStili() {
        if (document.getElementById('nxauth-style')) return;
        var st = document.createElement('style');
        st.id = 'nxauth-style';
        st.textContent = [
            '#nxauth-gate{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(8,10,24,.72);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
            '#nxauth-gate .nx-card{width:100%;max-width:400px;background:rgba(22,26,48,.92);border:1px solid rgba(255,255,255,.14);border-radius:24px;padding:30px 28px;color:#f2f4ff;box-shadow:0 24px 70px rgba(0,0,0,.5)}',
            '#nxauth-gate .nx-logo{font-size:26px;font-weight:800;letter-spacing:-.02em;text-align:center}',
            '#nxauth-gate .nx-logo span{color:#7c6af7}',
            '#nxauth-gate .nx-sub{text-align:center;color:#aab2d5;font-size:14px;margin:6px 0 22px}',
            '#nxauth-gate label{display:block;font-size:13px;font-weight:600;color:#c6cdea;margin:14px 0 6px}',
            '#nxauth-gate input{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#fff;font-size:15px;outline:none}',
            '#nxauth-gate input:focus{border-color:#7c6af7}',
            '#nxauth-gate .nx-btn{width:100%;margin-top:20px;padding:13px;border:0;border-radius:12px;background:#7c6af7;color:#fff;font-size:15px;font-weight:700;cursor:pointer}',
            '#nxauth-gate .nx-btn:disabled{opacity:.55;cursor:wait}',
            '#nxauth-gate .nx-err{display:none;margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(220,60,60,.16);color:#ffb4b4;font-size:13.5px}',
            '#nxauth-gate .nx-switch{text-align:center;margin-top:16px;font-size:13.5px;color:#aab2d5}',
            '#nxauth-gate .nx-switch a{color:#b7aaff;font-weight:700;cursor:pointer;text-decoration:none}',
            '#nxauth-gate .nx-hint{font-size:12px;color:#8b93b8;margin-top:5px}',
            '#nxauth-badge{position:fixed;top:14px;right:14px;z-index:2147482000;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
            '#nxauth-badge .nx-chip{display:flex;align-items:center;gap:9px;padding:6px 14px 6px 6px;border-radius:999px;border:1px solid rgba(255,255,255,.22);background:rgba(18,21,40,.82);color:#f2f4ff;cursor:pointer;backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);box-shadow:0 8px 26px rgba(0,0,0,.35)}',
            '#nxauth-badge .nx-av{width:32px;height:32px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:13px;color:#fff;background:linear-gradient(135deg,#7c6af7,#00b8d9)}',
            '#nxauth-badge .nx-name{font-size:13.5px;font-weight:700;max-width:150px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
            '#nxauth-badge .nx-menu{display:none;position:absolute;right:0;top:52px;width:250px;background:rgba(22,26,48,.97);border:1px solid rgba(255,255,255,.14);border-radius:18px;padding:16px;color:#f2f4ff;box-shadow:0 20px 55px rgba(0,0,0,.5)}',
            '#nxauth-badge.open .nx-menu{display:block}',
            '#nxauth-badge .nx-menu .nx-mname{font-weight:800;font-size:15px}',
            '#nxauth-badge .nx-menu .nx-mmail{font-size:12.5px;color:#aab2d5;word-break:break-all;margin:2px 0 12px}',
            '#nxauth-badge .nx-menu a,#nxauth-badge .nx-menu button{display:block;width:100%;box-sizing:border-box;text-align:left;padding:10px 12px;margin-top:6px;border-radius:10px;border:0;background:rgba(255,255,255,.07);color:#f2f4ff;font-size:13.5px;font-weight:600;cursor:pointer;text-decoration:none}',
            '#nxauth-badge .nx-menu button.nx-out{background:rgba(220,60,60,.16);color:#ffb4b4}',
            '#nxauth-badge .nx-av img{width:100%;height:100%;border-radius:50%;object-fit:cover;display:block}',
            '#nxauth-profile{position:fixed;inset:0;z-index:2147483100;display:flex;align-items:center;justify-content:center;padding:18px;background:rgba(8,10,24,.72);backdrop-filter:blur(14px);-webkit-backdrop-filter:blur(14px);font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}',
            '#nxauth-profile .nx-card{width:100%;max-width:400px;background:rgba(22,26,48,.94);border:1px solid rgba(255,255,255,.14);border-radius:24px;padding:28px;color:#f2f4ff;box-shadow:0 24px 70px rgba(0,0,0,.5);text-align:center}',
            '#nxauth-profile .nx-logo{font-size:24px;font-weight:800}',
            '#nxauth-profile .nx-logo span{color:#7c6af7}',
            '#nxauth-profile .nx-sub{color:#aab2d5;font-size:13.5px;margin:4px 0 18px}',
            '#nxauth-profile .nx-foto{width:104px;height:104px;border-radius:50%;margin:0 auto 12px;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:34px;color:#fff;background:linear-gradient(135deg,#7c6af7,#00b8d9);overflow:hidden;cursor:pointer;border:3px solid rgba(255,255,255,.25)}',
            '#nxauth-profile .nx-foto img{width:100%;height:100%;object-fit:cover;display:block}',
            '#nxauth-profile label{display:block;text-align:left;font-size:13px;font-weight:600;color:#c6cdea;margin:16px 0 6px}',
            '#nxauth-profile input[type=email]{width:100%;box-sizing:border-box;padding:12px 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(255,255,255,.06);color:#fff;font-size:15px;outline:none}',
            '#nxauth-profile input[type=email]:focus{border-color:#7c6af7}',
            '#nxauth-profile .nx-hint{font-size:12px;color:#8b93b8;margin-top:5px;text-align:left}',
            '#nxauth-profile .nx-btn{width:100%;margin-top:20px;padding:13px;border:0;border-radius:12px;background:#7c6af7;color:#fff;font-size:15px;font-weight:700;cursor:pointer}',
            '#nxauth-profile .nx-btn:disabled{opacity:.55;cursor:wait}',
            '#nxauth-profile .nx-row{display:flex;gap:8px;justify-content:center;margin-top:10px}',
            '#nxauth-profile .nx-ghost{padding:9px 14px;border:0;border-radius:10px;background:rgba(255,255,255,.08);color:#f2f4ff;font-size:13px;font-weight:600;cursor:pointer}',
            '#nxauth-profile .nx-err{display:none;margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(220,60,60,.16);color:#ffb4b4;font-size:13.5px;text-align:left}',
            '#nxauth-profile .nx-ok{display:none;margin-top:14px;padding:10px 12px;border-radius:10px;background:rgba(46,204,113,.16);color:#a9f0c5;font-size:13.5px;text-align:left}'
        ].join('\n');
        document.head.appendChild(st);
    }
    function iniziali(nome) {
        var parti = String(nome || '?').replace(/[^a-z0-9]+/gi, ' ').trim().split(/\s+/);
        var ini = parti.filter(Boolean).map(function (p) { return p[0]; }).slice(0, 2).join('');
        return (ini || String(nome).slice(0, 2) || '?').toUpperCase();
    }
    function hubUrl() {
        return global.location.protocol === 'file:' ? 'index.html' : '/';
    }
    function aggiornaBadge() {
        if (!badgeEl) return;
        var s = session();
        if (!s) {
            badgeEl.innerHTML =
                '<button class="nx-chip" type="button"><span class="nx-av">?</span>' +
                '<span class="nx-name">Accedi</span></button>';
            badgeEl.querySelector('.nx-chip').addEventListener('click', function () {
                openGate(gateOpts || {});
            });
            return;
        }
        badgeEl.innerHTML =
            '<button class="nx-chip" type="button"><span class="nx-av">' +
            (s.foto ? '<img alt="" src="' + esc(s.foto) + '">' : esc(iniziali(s.nome))) + '</span>' +
            '<span class="nx-name">' + esc(s.nome) + '</span></button>' +
            '<div class="nx-menu"><div class="nx-mname">' + esc(s.nome) + '</div>' +
            '<div class="nx-mmail">' + esc(s.email || mailDi(s.username)) + '</div>' +
            '<button type="button" class="nx-profile">Foto profilo e email</button>' +
            '<a href="' + hubUrl() + '">Hub NexiCloud</a>' +
            '<a href="' + (global.location.protocol === 'file:' ? 'drive.html' : '/drive.html') + '">NexiCloud Drive</a>' +
            '<button type="button" class="nx-out">Esci da Nexiquar</button></div>';
        badgeEl.querySelector('.nx-profile').addEventListener('click', function () {
            badgeEl.classList.remove('open');
            openProfile(gateOpts || {});
        });
        badgeEl.querySelector('.nx-chip').addEventListener('click', function (e) {
            e.stopPropagation(); badgeEl.classList.toggle('open');
        });
        badgeEl.querySelector('.nx-out').addEventListener('click', function () {
            badgeEl.classList.remove('open');
            logout();
            if (gateOpts && gateOpts.require) openGate(gateOpts);
            else if (gateOpts && gateOpts.onLogout) gateOpts.onLogout();
        });
    }
    function mountBadge(opts) {
        gateOpts = opts || gateOpts || {};
        if (typeof document === 'undefined' || !document.body) {
            document.addEventListener('DOMContentLoaded', function () { mountBadge(opts); });
            return;
        }
        iniettaStili();
        if (!badgeEl) {
            badgeEl = document.createElement('div');
            badgeEl.id = 'nxauth-badge';
            document.body.appendChild(badgeEl);
            document.addEventListener('click', function (e) {
                if (badgeEl && !badgeEl.contains(e.target)) badgeEl.classList.remove('open');
            });
            global.addEventListener('storage', function (e) {
                if (e.key === SESSION_KEY) aggiornaBadge();
            });
        }
        aggiornaBadge();
    }



    /* ---- file applicativi nell'indice Telegram (es. LinkLoopChat) ----
       I file JSON delle app vivono in raw.linkloop_files[nome], cosi'
       contatti/messaggi funzionano senza il mini server penguin. */
    var indiceCache = null, indiceCacheAt = 0, codaScritture = Promise.resolve();
    async function indiceFresco(maxEtaMs) {
        if (indiceCache && (Date.now() - indiceCacheAt) < (maxEtaMs || 4000)) return indiceCache;
        indiceCache = await caricaIndice();
        indiceCacheAt = Date.now();
        return indiceCache;
    }
    async function fileLeggi(nome) {
        try {
            var idx = await indiceFresco(4000);
            var files = idx.raw.linkloop_files || {};
            return Object.prototype.hasOwnProperty.call(files, nome) ? files[nome] : undefined;
        } catch (e) { return null; }
    }
    function fileScrivi(nome, dati) {
        var lavoro = codaScritture.then(async function () {
            var idx = await caricaIndice();
            if (!idx.raw.linkloop_files || typeof idx.raw.linkloop_files !== 'object') {
                idx.raw.linkloop_files = {};
            }
            /* Merge anti-perdita: se nel frattempo un altro utente ha scritto
               messaggi piu' nuovi nello stesso file, li conservo invece di
               sovrascriverli (le scritture concorrenti si cancellavano). */
            var esistenti = idx.raw.linkloop_files[nome];
            if (Array.isArray(esistenti) && Array.isArray(dati) &&
                esistenti.length && dati.length &&
                esistenti[0] && typeof esistenti[0] === 'object' && 'id' in esistenti[0]) {
                var ids = {};
                var maxId = 0;
                dati.forEach(function (m) {
                    if (m && m.id != null) { ids[m.id] = true; if (m.id > maxId) maxId = m.id; }
                });
                var nuovi = esistenti.filter(function (m) {
                    return m && m.id != null && !ids[m.id] && m.id > maxId;
                });
                if (nuovi.length) dati = dati.concat(nuovi);
            }
            idx.raw.linkloop_files[nome] = dati;
            await scriviIndice(idx.raw, idx.ref);
            indiceCache = idx; indiceCacheAt = Date.now();
            return true;
        });
        codaScritture = lavoro.catch(function () { return false; });
        return lavoro.then(function () { return true; }, function () { return false; });
    }

    /* ---- profilo: email + foto, salvati nell'account (indice Telegram) ---- */
    async function updateProfile(campi) {
        var s = session();
        if (!s) throw new Error('Accedi prima di modificare il profilo');
        campi = campi || {};
        var idx = await caricaIndice();
        var lista = idx.raw.accounts;
        var mio = lista.find(function (a) {
            return a && a.id === s.id && a.username === s.username;
        }) || trovaAccount(lista, s.username, s.username);
        if (!mio) throw new Error('Account non trovato: accedi di nuovo');
        if ('email' in campi) {
            var email = String(campi.email || '').trim().toLowerCase();
            if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
                throw new Error('Indirizzo email non valido');
            }
            if (email) {
                var occupata = lista.some(function (a) {
                    return a && a !== mio && (
                        (a.email && String(a.email).toLowerCase() === email) ||
                        mailDi(a.username) === email);
                });
                if (occupata) throw new Error('Questa email è già usata da un altro account Nexiquar');
            }
            mio.email = email;
        }
        if ('foto' in campi) {
            var foto = campi.foto || null;
            if (foto && (typeof foto !== 'string' || foto.indexOf('data:image/') !== 0)) {
                throw new Error('Foto non valida');
            }
            if (foto && foto.length > 220000) throw new Error('Foto troppo grande');
            mio.foto = foto;
            mio.foto_aggiornata_il = new Date().toISOString();
        }
        idx.raw.accounts = lista;
        await scriviIndice(idx.raw, idx.ref);
        cacheAccounts = lista; cacheQuando = Date.now();
        mio._mantieniLogin = s.login_il || Date.now();
        var nuova = setSession(mio);
        delete mio._mantieniLogin;
        try { global.dispatchEvent(new CustomEvent('nexiauth:profile', { detail: nuova })); } catch (e) { /* ok */ }
        return { sessione: nuova, account: mio };
    }

    function riduciFoto(file) {
        return new Promise(function (resolve, reject) {
            var url = URL.createObjectURL(file);
            var img = new Image();
            img.onload = function () {
                try {
                    var lato = 256;
                    var canvas = document.createElement('canvas');
                    canvas.width = lato; canvas.height = lato;
                    var ctx = canvas.getContext('2d');
                    var scala = Math.max(lato / img.naturalWidth, lato / img.naturalHeight);
                    var w = img.naturalWidth * scala, h = img.naturalHeight * scala;
                    ctx.drawImage(img, (lato - w) / 2, (lato - h) / 2, w, h);
                    URL.revokeObjectURL(url);
                    resolve(canvas.toDataURL('image/jpeg', 0.85));
                } catch (e) { URL.revokeObjectURL(url); reject(e); }
            };
            img.onerror = function () {
                URL.revokeObjectURL(url);
                reject(new Error('Immagine non leggibile'));
            };
            img.src = url;
        });
    }

    function openProfile(opts) {
        opts = opts || {};
        var s = session();
        if (!s) { openGate(opts); return; }
        if (typeof document === 'undefined' || !document.body) return;
        iniettaStili();
        var vecchio = document.getElementById('nxauth-profile');
        if (vecchio) vecchio.remove();
        var fotoScelta = s.foto || null;
        var fotoToccata = false;
        var box = document.createElement('div');
        box.id = 'nxauth-profile';
        box.innerHTML =
            '<div class="nx-card">' +
            '<div class="nx-logo">Nexi<span>quar</span></div>' +
            '<div class="nx-sub">Profilo di <b>' + esc(s.nome) + '</b> · @' + esc(s.username) + '</div>' +
            '<div class="nx-foto" id="nxprof-foto" title="Cambia foto profilo"></div>' +
            '<div class="nx-row"><button type="button" class="nx-ghost" id="nxprof-scegli">Scegli foto</button>' +
            '<button type="button" class="nx-ghost" id="nxprof-rimuovi">Rimuovi foto</button></div>' +
            '<input type="file" id="nxprof-file" accept="image/*" style="display:none">' +
            '<label for="nxprof-email">Indirizzo email</label>' +
            '<input type="email" id="nxprof-email" placeholder="es. mario@gmail.com" autocomplete="email" spellcheck="false">' +
            '<div class="nx-hint">Puoi usarla anche per accedere, al posto dell\'ID utente. ' +
            'La tua casella Nexiquar resta ' + esc(mailDi(s.username)) + '.</div>' +
            '<div class="nx-err" id="nxprof-err"></div>' +
            '<div class="nx-ok" id="nxprof-ok"></div>' +
            '<button type="button" class="nx-btn" id="nxprof-save">Salva profilo</button>' +
            '<div class="nx-row"><button type="button" class="nx-ghost" id="nxprof-close">Chiudi</button></div>' +
            '</div>';
        document.body.appendChild(box);
        var fotoEl = box.querySelector('#nxprof-foto');
        var emailEl = box.querySelector('#nxprof-email');
        var errEl = box.querySelector('#nxprof-err');
        var okEl = box.querySelector('#nxprof-ok');
        var saveBtn = box.querySelector('#nxprof-save');
        emailEl.value = s.email || '';
        function mostraFoto() {
            fotoEl.innerHTML = fotoScelta
                ? '<img alt="" src="' + esc(fotoScelta) + '">'
                : esc(iniziali(s.nome));
        }
        function messaggio(el, testo) {
            errEl.style.display = 'none'; okEl.style.display = 'none';
            if (testo) { el.textContent = testo; el.style.display = 'block'; }
        }
        mostraFoto();
        box.querySelector('#nxprof-scegli').addEventListener('click', function () {
            box.querySelector('#nxprof-file').click();
        });
        fotoEl.addEventListener('click', function () {
            box.querySelector('#nxprof-file').click();
        });
        box.querySelector('#nxprof-file').addEventListener('change', async function (e) {
            var file = e.target.files && e.target.files[0];
            if (!file) return;
            try {
                fotoScelta = await riduciFoto(file);
                fotoToccata = true;
                mostraFoto();
                messaggio(null, '');
            } catch (err) { messaggio(errEl, err.message || 'Foto non leggibile'); }
        });
        box.querySelector('#nxprof-rimuovi').addEventListener('click', function () {
            fotoScelta = null; fotoToccata = true; mostraFoto();
        });
        box.querySelector('#nxprof-close').addEventListener('click', function () { box.remove(); });
        box.addEventListener('click', function (e) { if (e.target === box) box.remove(); });
        saveBtn.addEventListener('click', async function () {
            saveBtn.disabled = true; saveBtn.textContent = 'Salvataggio…';
            messaggio(null, '');
            try {
                var campi = { email: emailEl.value };
                if (fotoToccata) campi.foto = fotoScelta;
                var risultato = await updateProfile(campi);
                messaggio(okEl, 'Profilo salvato: email e foto valgono in tutta la suite NexiCloud.');
                if (opts.onSave) opts.onSave(risultato.sessione, risultato);
                setTimeout(function () { box.remove(); }, 900);
            } catch (err) {
                messaggio(errEl, err.message || 'Salvataggio non riuscito, riprova');
            } finally {
                saveBtn.disabled = false; saveBtn.textContent = 'Salva profilo';
            }
        });
    }

    function openGate(opts) {
        opts = opts || {};
        gateOpts = opts;
        if (typeof document === 'undefined' || !document.body) {
            return new Promise(function (resolve) {
                document.addEventListener('DOMContentLoaded', function () {
                    openGate(opts).then(resolve);
                });
            });
        }
        iniettaStili();
        var vecchio = document.getElementById('nxauth-gate');
        if (vecchio) vecchio.remove();
        var app = opts.app || 'NexiCloud';
        var gate = document.createElement('div');
        gate.id = 'nxauth-gate';
        gate.innerHTML =
            '<div class="nx-card">' +
            '<div class="nx-logo">Nexi<span>quar</span></div>' +
            '<div class="nx-sub">Accedi a <b>' + esc(app) + '</b><br>Inserisci ID utente e password Nexiquar. ' +
            'Gli account sono nell\'indice Telegram come hash SHA-256, come nel Drive.</div>' +
            '<form id="nxauth-form" autocomplete="on">' +
            '<div id="nxauth-login-box">' +
            '<label for="nxauth-id">ID utente Nexiquar</label>' +
            '<input id="nxauth-id" type="text" placeholder="es. nexiquar@gmail.com" autocomplete="username" spellcheck="false">' +
            '<label for="nxauth-pw">Password Nexiquar</label>' +
            '<input id="nxauth-pw" type="password" placeholder="La tua password Nexiquar" autocomplete="current-password">' +
            '</div>' +
            '<div id="nxauth-reg-box" style="display:none">' +
            '<label for="nxauth-reg-id">Nuovo ID utente Nexiquar</label>' +
            '<input id="nxauth-reg-id" type="text" placeholder="es. mario.rossi" autocomplete="username" spellcheck="false">' +
            '<label for="nxauth-reg-pw">Nuova password Nexiquar</label>' +
            '<input id="nxauth-reg-pw" type="password" placeholder="Almeno 6 caratteri" autocomplete="new-password">' +
            '<label for="nxauth-reg-pw2">Conferma nuova password</label>' +
            '<input id="nxauth-reg-pw2" type="password" placeholder="Ripeti la password" autocomplete="new-password">' +
            '<div id="nxauth-master-box" style="display:none">' +
            '<label for="nxauth-reg-master">Password di un account già esistente</label>' +
            '<input id="nxauth-reg-master" type="password" placeholder="Solo per aggiungere un altro account" autocomplete="current-password">' +
            '<div class="nx-hint">Serve per creare un nuovo account Nexiquar.</div>' +
            '</div></div>' +
            '<div class="nx-err" id="nxauth-err"></div>' +
            '<button class="nx-btn" id="nxauth-submit" type="submit">Accedi</button>' +
            '</form>' +
            '<div class="nx-switch" id="nxauth-switch"><a id="nxauth-to-reg">Crea un account</a></div>' +
            '</div>';
        document.body.appendChild(gate);

        var modo = 'login';
        var errEl = gate.querySelector('#nxauth-err');
        var btn = gate.querySelector('#nxauth-submit');
        function errore(t) {
            errEl.textContent = t || '';
            errEl.style.display = t ? 'block' : 'none';
        }
        function impostaModo(m) {
            modo = m;
            gate.querySelector('#nxauth-login-box').style.display = m === 'login' ? '' : 'none';
            gate.querySelector('#nxauth-reg-box').style.display = m === 'register' ? '' : 'none';
            btn.textContent = m === 'login' ? 'Accedi' : 'Crea account';
            gate.querySelector('#nxauth-switch').innerHTML = m === 'login'
                ? '<a id="nxauth-to-reg">Crea un account</a>'
                : '<a id="nxauth-to-login">Torna all\'accesso</a>';
            var aReg = gate.querySelector('#nxauth-to-reg');
            var aLog = gate.querySelector('#nxauth-to-login');
            if (aReg) aReg.addEventListener('click', function () { impostaModo('register'); });
            if (aLog) aLog.addEventListener('click', function () { impostaModo('login'); });
            errore('');
            if (m === 'register') {
                accounts().then(function (lista) {
                    gate.querySelector('#nxauth-master-box').style.display = lista.length ? '' : 'none';
                }).catch(function () { /* il controllo vero avviene all'invio */ });
            }
            setTimeout(function () {
                var el = gate.querySelector(m === 'login' ? '#nxauth-id' : '#nxauth-reg-id');
                if (el) el.focus();
            }, 60);
        }
        impostaModo('login');

        return new Promise(function (resolve) {
            gate.querySelector('#nxauth-form').addEventListener('submit', async function (e) {
                e.preventDefault();
                errore('');
                btn.disabled = true;
                btn.textContent = modo === 'login' ? 'Accesso…' : 'Creazione…';
                try {
                    var risultato;
                    if (modo === 'login') {
                        risultato = await login(
                            gate.querySelector('#nxauth-id').value,
                            gate.querySelector('#nxauth-pw').value
                        );
                    } else {
                        var pw = gate.querySelector('#nxauth-reg-pw').value;
                        if (pw !== gate.querySelector('#nxauth-reg-pw2').value) {
                            throw new Error('Le password non coincidono');
                        }
                        var acc = await register(
                            gate.querySelector('#nxauth-reg-id').value, pw, {
                                masterPassword: gate.querySelector('#nxauth-reg-master').value
                            });
                        risultato = await login(acc.username, pw);
                    }
                    gate.remove();
                    aggiornaBadge();
                    if (opts.onLogin) opts.onLogin(risultato.session, risultato);
                    resolve(risultato.session);
                } catch (err) {
                    var msg = err && err.message ? err.message : '';
                    errore(/failed to fetch|networkerror|load failed/i.test(msg)
                        ? 'Connessione non riuscita: controlla internet e riprova tra qualche secondo'
                        : (msg || 'Errore durante l\'operazione'));
                    btn.disabled = false;
                    btn.textContent = modo === 'login' ? 'Accedi' : 'Crea account';
                }
            });
        });
    }

    /* Gate obbligatorio: se c'è già la sessione condivisa, entra subito. */
    function requireLogin(opts) {
        opts = opts || {};
        opts.require = true;
        gateOpts = opts;
        if (opts.badge !== false) mountBadge(opts);
        var s = session();
        if (s) {
            if (opts.onLogin) {
                /* rimanda a DOM pronto: le app si inizializzano da sole */
                if (document.readyState === 'loading') {
                    document.addEventListener('DOMContentLoaded', function () { opts.onLogin(s, null); });
                } else opts.onLogin(s, null);
            }
            return Promise.resolve(s);
        }
        return openGate(opts);
    }

    global.NexiAuth = {
        session: session,
        setSession: setSession,
        login: login,
        register: register,
        logout: logout,
        accounts: accounts,
        accountsPayload: accountsPayload,
        saveAccounts: saveAccounts,
        mailDi: mailDi,
        sha256: sha256,
        requireLogin: requireLogin,
        openGate: openGate,
        openProfile: openProfile,
        updateProfile: updateProfile,
        fileLeggi: fileLeggi,
        fileScrivi: fileScrivi,
        mountBadge: mountBadge,
        SESSION_KEY: SESSION_KEY
    };
})(typeof window !== 'undefined' ? window : globalThis);
