# LinkLoopChat Web

Versione web di **LinkLoopChat**, client Telegram non ufficiale Nexiquar di Mattia,
da pubblicare su https://linkloopchat.netlify.app al posto della vecchia web non funzionante.
Grafica Liquid Glass chiara con aurora pastello (come le app native), responsive:
una colonna + tab bar flottante su telefono, due colonne su tablet/desktop.

## Tecnologia scelta: GramJS (non tdweb)

- **tdweb da CDN statica non è praticabile**: il pacchetto crea un Web Worker dal proprio
  script e i browser vietano Worker cross-origin; caricare `tdweb.js` da jsdelivr e farlo
  partire su `linkloopchat.netlify.app` fallisce. Funzionerebbe solo auto-ospitando nel
  deploy tutti i file del pacchetto (worker + `.wasm`, diversi MB) — fuori specifica.
  Inoltre tdweb è fermo da anni a un layer TDLib vecchio.
- **GramJS** (pacchetto npm `telegram`, v2.26.22) gira da pagina statica: viene caricato
  come modulo ES da `https://esm.sh/telegram@2.26.22` (fallback automatico:
  `https://cdn.jsdelivr.net/npm/telegram@2.26.22/+esm`) e parla MTProto via WebSocket
  sicuro (`useWSS: true`). Nessun server intermedio, nessuna build.
- Nota onesta: anche GramJS è in manutenzione minima (il successore emergente è
  `teleproto`); se un domani esm.sh/GramJS si rompono, la migrazione naturale è lì,
  la UI resta uguale.

## File

| File | Cosa |
|---|---|
| `index.html` | Struttura: login, lista chat, conversazione, player audio, tab bar, fogli modali |
| `style.css` | Liquid Glass (blur+saturate, rim luminoso), aurora pastello, layout responsive, dark mode di sistema |
| `app.js` | Tutta la logica GramJS + UI (italiano) |
| `config.js` | **Placeholder** `window.LINKLOOP_CONFIG={apiId:0,apiHash:""}` — valori veri solo al deploy |
| `logo.png` / `icon.png` | Copiati dalle app native (`linkloopchat-telegram/assets/`) |
| `manifest.webmanifest` | Installabile come PWA |
| `netlify.toml` | Header: `config.js` mai in cache |

## Deploy su Netlify (con config vera)

Il repo GitHub deve contenere solo il placeholder. Le credenziali Nexiquar
(`apiId`/`apiHash`, le stesse delle build native) vanno iniettate **solo nella copia
pubblicata**, in uno di questi modi:

1. **Deploy manuale di cartella**: copia questa cartella, sostituisci in `config.js`
   i valori veri, poi trascina la cartella su Netlify (o `netlify deploy --prod --dir=.`).
2. **Build command su Netlify** (se il sito è collegato al repo): imposta come build
   command uno script che genera `config.js` dalle variabili d'ambiente
   `LINKLOOP_API_ID` / `LINKLOOP_API_HASH` impostate nel pannello Netlify, es.:
   `printf 'window.LINKLOOP_CONFIG={apiId:%s,apiHash:"%s"};' "$LINKLOOP_API_ID" "$LINKLOOP_API_HASH" > config.js`
   e publish directory `.`.

Attenzione onesta: in un client web `apiHash` è **visibile a chiunque** apra il sito
(come è estraibile dalle app native). È il modello normale dei client Telegram web
non ufficiali, ma va saputo: chi lo copia può usarlo per un altro client finché
Telegram non lo blocca. La sessione dell'utente invece resta nel suo browser
(`localStorage`), non passa da nessun server Nexiquar.

Se `config.js` è il placeholder, la pagina mostra un avviso onesto e disattiva il login.

## Funzioni implementate

- Login numero → codice (app/SMS) → password 2FA; sessione salvata nel browser, logout.
- Lista chat (120) con foto profilo, anteprima, non letti, fissate, badge bot/verificato,
  stato online; aggiornamenti in tempo reale (nuovi messaggi, modifiche, cancellazioni).
- Ricerca nelle proprie chat + ricerca pubblica canali/gruppi/utenti
  (`contacts.Search`), con Apri / Unisciti.
- Conversazione: cronologia con "carica precedenti", invio testo, indicatore
  "sta scrivendo", segno di lettura, date, inoltrati, risposte, link e @username cliccabili.
- Media: foto (anteprima + ingrandimento), video e video-messaggi rotondi, GIF animate,
  documenti con download, posizione, contatto, sondaggio (sola lettura), anteprima link.
- Sticker: webp statici, webm animati in loop; TGS animati mostrati come miniatura
  (il formato Lottie gzippato non è riproducibile senza un player dedicato).
- Audio e vocali: player interno con play/pausa, seek, precedente/successivo e
  coda automatica di tutti i brani caricati nella chat.
- Sezioni forum (topics): elenco sezioni, lettura e invio dentro la sezione.
- Bot: comandi (`/`) dal `botInfo`, pulsanti inline callback/URL/switch-inline,
  ricerca inline `@bot query` con invio del risultato.
- Info contatto/gruppo/canale (username, telefono, ID, membri, descrizione), profilo
  proprio, emoji picker.
- Responsive Android/Linux/Windows/macOS: tasti ≥44px, safe-area, `100dvh`,
  una colonna + tab bar su mobile, due colonne su desktop, dark mode di sistema.

## Limiti onesti

- Niente upload/allegati in invio, niente chiamate, chat segrete, storie, reazioni,
  modifica/cancellazione dei propri messaggi, voto nei sondaggi.
- I media si scaricano interi prima della riproduzione (niente streaming): video
  grandi richiedono attesa e memoria; la coda audio copre i messaggi caricati.
- Sticker TGS: solo miniatura, non animazione.
- La sessione in `localStorage` equivale all'accesso completo all'account su quel
  browser: non usare su computer condivisi; "Esci" la revoca.
- Non testata con un account vero in questa consegna (mancano credenziali e browser):
  verificati sintassi JS e servizio locale dei file; il primo login vero va provato
  dopo il deploy con config vera, idealmente su telefono e desktop.
