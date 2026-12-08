# Architektur

**Voxely** – sichere Audio/Video/Chat-Plattform. Ein Go-Binary, PostgreSQL und ein eigener
LiveKit-Server auf demselben Host.

---

## Überblick

```
                 Internet
                    │
   80/443 (HTTPS)   │            7881/tcp, 50000–60000/udp (verschlüsselte Medien)
        ┌───────────┴──────────────┐───────────────────────────┐
        ▼                          │                           ▼
┌─────────────────────────────┐    │            ┌──────────────────────────┐
│ voxely (Go, systemd)        │    │            │ livekit-server (systemd) │
│  • TLS (Let's Encrypt)      │  /rtc (WebSocket-Proxy)        │  Signalisierung nur auf  │
│  • REST-API  /api/*         │───────────────────────────────►│  127.0.0.1:7880          │
│  • Echtzeit-Hub  /ws        │    │            └──────────────────────────┘
│  • Frontend (eingebettet)   │    │
└──────────────┬──────────────┘
               │ Unix-Socket (Peer-Auth)
               ▼
┌─────────────────────────────┐
│ PostgreSQL (nur lokal)      │
└─────────────────────────────┘
```

Nur Voxely ist von außen per HTTP erreichbar. LiveKit-Signalisierung läuft über denselben
Origin (`/rtc`), daher genügt ein Zertifikat und die CSP bleibt `connect-src 'self'`.

## Projektstruktur

```
cmd/voxely/            Einstiegspunkt: serve | migrate | admin | healthcheck | version
internal/
  config/              Konfiguration aus Umgebungsvariablen, mit Validierung
  db/                  Verbindungspool (pgx) + eingebettete SQL-Migrationen
  store/               Datenzugriff (Benutzer, Sitzungen, Freunde, Räume)
  auth/                Argon2id-Passwörter, Sitzungstoken
  server/              HTTP: Routing, Middleware (CSP, CSRF, Rate-Limits), Handler, /rtc-Proxy
  realtime/            WebSocket-Hub: Präsenz, Anrufe, Raum-Mitglieder, Schlüssel-Relay
  livekit/             LiveKit-Zugangstoken (JWT HS256, ohne Fremdbibliothek)
  ratelimit/           Token-Bucket-Limiter im Speicher
  validate/            Eingabevalidierung
  admin/               CLI-Administration (voxely-admin)
web/
  src/                 Preact-Frontend (TypeScript)
    lib/e2ee/          Geräteschlüssel + Gruppen-Schlüsselvereinbarung
    lib/livekit-react  schlanker Ersatz für @livekit/components-react
    lib/realtime.ts    WebSocket-Client mit Reconnect
  vendor/pkgs/         versionierte Fremdpakete (preact, livekit-client, …) + CHECKSUMS
  build.sh             esbuild + Tailwind-CLI → web/dist (wird ins Binary eingebettet)
deploy/                setup-server.sh, update.sh, cleanup-legacy.sh, systemd-Units, versions.env
scripts/               dev.sh, install-tools.sh
```

## Tech-Stack

| Bereich | Technik |
|---|---|
| Server | Go (stdlib `net/http`), pgx, coder/websocket, x/crypto (Argon2id, autocert) |
| Datenbank | PostgreSQL |
| Medien | LiveKit SFU (eigener Server, gepinnte Version) |
| Frontend | Preact + preact/compat, TypeScript, Tailwind CSS v4, livekit-client |
| Build | esbuild, Tailwind-Standalone-CLI – keine npm-Installation |

## Datenmodell

| Tabelle | Inhalt |
|---|---|
| `users` | Name (eindeutig, ohne Groß-/Kleinschreibung), Argon2id-Hash, Avatarfarbe, Einladungsrecht (`can_invite`), eingeladen von (`invited_by`) |
| `sessions` | SHA-256 des Sitzungstokens, öffentliche ID, grobe Gerätebezeichnung („Safari on iPhone“, keine IP), Benutzer, Ablaufzeit |
| `invites` | Nutzer-Einladungscodes: Ersteller, Ablauf, eingelöst von/am, widerrufen am |
| `push_subscriptions` | Web-Push-Abos, an eine Sitzung gebunden (Abmelden löscht das Abo mit) |
| `server_keys` | beim ersten Start erzeugte Server-Schlüssel (VAPID) |
| `friendships` | symmetrische Freundschaften (zwei Zeilen) |
| `friend_requests` | offene Anfragen |
| `rooms` | 22-Zeichen-ID (128 Bit Zufall), Name, Art (`room` / `call`), letzte Aktivität |
| `room_access` | wer einen `call`-Raum betreten darf |

Chatnachrichten werden **nicht** gespeichert. Abgelaufene Sitzungen und Räume, die 30 Tage
unbenutzt waren, werden stündlich gelöscht.

## Authentifizierung & Sitzungen

* Passwörter: Argon2id (m = 19 MiB, t = 2, p = 1), gleiche Antwortzeit bei unbekanntem Namen.
  Aus der alten Version übernommene bcrypt-Hashes werden beim nächsten Login durch Argon2id ersetzt.
* Login erzeugt ein zufälliges 256-Bit-Token. Der Browser bekommt es als Cookie
  `__Host-voxely_session` (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`); in der Datenbank liegt
  nur der SHA-256-Hash. Kein Token in `localStorage`, kein JWT.
* Logout, Passwortänderung und Kontolöschung löschen Sitzungen serverseitig und schließen offene
  WebSockets sofort (Close-Code `4401`); bei `voxely-admin users logout/delete` (eigener Prozess)
  spätestens nach einer Minute.
* Konto löschen erfordert das Passwort – eine Sitzung allein reicht nicht.
* Registrierung nur mit Einladungscode, sofern `INVITE_CODES` gesetzt ist. Zusätzlich gelten
  Nutzer-Codes (`XXXX-XXXX-XXXX`, ~59 Bit Zufall): einmalig, ablaufend, nur von Nutzern mit
  `can_invite`. Code verbrauchen, Konto anlegen und Freundschaft eintragen passieren in einer
  Transaktion (`FOR UPDATE`), ein Code kann also nicht doppelt eingelöst werden.
* Geräte: Die Einstellungen zeigen alle Sitzungen (ID statt Token-Hash) und erlauben, einzelne
  oder alle anderen abzumelden; deren WebSockets werden sofort geschlossen.

## Schutzmaßnahmen

| Bedrohung | Maßnahme |
|---|---|
| XSS | strikte CSP (`script-src 'self' 'wasm-unsafe-eval'`, `style-src 'self'`, kein Inline-Code); Chattext wird nur als Text gerendert |
| CSRF | Prüfung des `Origin`-Headers bei allen zustandsändernden Anfragen und beim WebSocket-Handshake; `SameSite`-Cookie; nur `application/json` |
| Clickjacking | `frame-ancestors 'none'`, `X-Frame-Options: DENY` |
| Brute Force / Spam | Rate-Limits pro IP und pro Benutzername (Login, Registrierung, Freundschaftsanfragen, Räume, Tokens, API allgemein) |
| Große Anfragen | JSON-Bodys max. 16 KiB, unbekannte Felder werden abgelehnt; WebSocket-Nachrichten max. 16 KiB |
| Raum-Zugriff | Raum-IDs mit 128 Bit Zufall; `call`-Räume nur für Eingeladene oder Freunde von Anwesenden in einem geöffneten Raum; LiveKit-Token erst nach `room:join` im Hub |
| Anrufe | Annehmen nur für einen tatsächlich klingelnden Anruf (max. 2 min); sonst könnte ein Freund jemanden in einen Anruf ziehen oder dessen aktuelle Raum-ID erfahren |
| Identitätsfälschung | LiveKit-Identität und Anzeigename kommen aus der Sitzung, nie vom Client |
| Transport | HTTPS mit HSTS, TLS ≥ 1.2, HTTP nur für ACME und Redirect; der lokale Port 127.0.0.1:8080 beantwortet in Produktion nur `/healthz` |
| Betrieb | systemd-Härtung (eigener Benutzer, `ProtectSystem=strict`, `NoNewPrivileges`, …), PostgreSQL ohne Netzwerkzugang, LiveKit-API nur lokal |
| Lieferkette | Fremdpakete versioniert + Prüfsummen; LiveKit und Build-Tools mit gepinnten Hashes; Actions per Commit-SHA; Release-Attestierung; keine automatischen Merges |

## Echtzeit-Hub (`/ws`)

Eine WebSocket-Verbindung pro Tab; Nachrichten sind JSON `{"event": "...", "data": {...}}`.

| Client → Server | Server → Client |
|---|---|
| `presence:request-sync`, `presence:set-status` | `friend:online-list`, `friend:online`, `friend:offline`, `friend:status-changed`, `friend:open-rooms-list` |
| `friend:invite` | `friend:invite-received` |
| `call:initiate`, `call:response`, `call:terminate` | `call:ringing` (`via`: `app`/`push`/`none`), `call:incoming`, `call:accepted`, `call:rejected`, `call:terminated`, `call:unanswered`, `call:handled` (an anderem Gerät angenommen/abgelehnt) |
| `room:join`, `room:leave`, `room:set-open` | `room:joined`, `room:member-joined`, `room:member-left`, `room:open-status`, `room:error` |
| `e2ee:key`, `e2ee:request-key` | `e2ee:key`, `e2ee:key-requested` |

Der Hub prüft jede Nachricht (Freundschaft, Raummitgliedschaft, Größen) und leitet
`e2ee:key` nur an das adressierte Mitglied desselben Raums weiter. Er kann den Inhalt nicht
entschlüsseln.

### Anrufe an Offline-Nutzer und Web Push

Ist der Angerufene offline (oder unsichtbar – dann wird er genauso behandelt, damit der Status
nicht verraten wird), schickt der Server eine Push-Nachricht an alle seine Geräte mit Abo. Der
Anruf bleibt bis zu 2 Minuten „klingelnd“ gespeichert; öffnet der Angerufene die App in dieser
Zeit, bekommt er `call:incoming` beim Verbinden erneut. Danach erhält der Anrufer
`call:unanswered` und die Benachrichtigung wird durch „Verpasster Anruf“ ersetzt. Ohne Abo
meldet der Server `via: none` und der Anruf klingelt gar nicht erst.

Push (`internal/push`, nur Standardbibliothek): Nachrichten werden nach RFC 8291 (aes128gcm)
für das Gerät verschlüsselt und mit VAPID (RFC 8292, ES256) signiert; der Push-Dienst sieht nur
Chiffretext. Der Server sendet ausschließlich an die bekannten Push-Dienste (FCM, Mozilla,
Apple, Microsoft) – ein Abo kann ihn nicht in interne Netze schicken (SSRF). Antwortet der
Dienst 404/410, wird das Abo gelöscht. Push gibt es für Anrufe, Raumeinladungen,
Freundschaftsanfragen und wenn ein eingeladener Freund sich registriert.

## Ende-zu-Ende-Verschlüsselung

**Geräteschlüssel.** Jeder Browser erzeugt beim ersten Raumbeitritt ein ECDH-P-256-Schlüsselpaar.
Der private Schlüssel ist nicht exportierbar und liegt in IndexedDB. Der öffentliche Schlüssel
wird mit `room:join` angekündigt.

**Raumschlüssel.** Das Mitglied, das am längsten im Raum ist („Leader“), erzeugt einen zufälligen
256-Bit-Raumschlüssel und schickt ihn jedem Mitglied einzeln:

```
wrapKey = HKDF-SHA256( ECDH(leader, mitglied),
                       salt = roomId,
                       info = "voxely/v1/keywrap|<von>|<an>|<generation>" )
payload = AES-256-GCM(wrapKey, raumschlüssel, aad = "<roomId>|<generation>")
```

* Ein neues Mitglied bekommt den aktuellen Schlüssel.
* Verlässt jemand den Raum, erzeugt der (ggf. neue) Leader einen neuen Schlüssel mit der nächsten
  Generation (Schlüsselring mit 16 Plätzen, Platz = Generation mod 16). Ausgeschiedene können
  folgende Inhalte nicht mehr lesen.
* Schlüssel werden nur vom aktuellen Leader angenommen und nur mit einer höheren Generation als
  zuletzt von ihm erhalten. Ein bösartiges Mitglied kann so keinen eigenen Schlüssel unterschieben,
  und der Server kann keinen älteren (einem Ausgeschiedenen bekannten) Schlüssel erneut einspielen.
* Wer noch keinen Schlüssel hat, fragt alle 4 s nach (`e2ee:request-key`).

## Auslieferung des Frontends

Alle Dateien sind ins Binary eingebettet. Der Build legt für JS, CSS, WASM usw. eine
gzip-Variante an, die an Browser mit `Accept-Encoding: gzip` geht (z. B. Hintergrund-WASM
9,4 → 2,9 MB). Dateien mit Inhalts-Hash werden ein Jahr `immutable` gecacht; `index.html`
bindet `app.js`/`app.css` mit Subresource Integrity ein. Der Service Worker hat bewusst keinen
Fetch-Handler: keine zusätzliche Latenz und kein Cache für API-Antworten.

**Verwendung.**
* Audio, Video, Bildschirm: LiveKit-Frame-Verschlüsselung (Insertable Streams, Worker) mit dem
  Raumschlüssel; das SFU leitet nur Chiffretext weiter.
* Chat und Dateien: AES-256-GCM mit einem per HKDF (`info = "voxely/v1/data"`) abgeleiteten
  Schlüssel; Format `[1][index][iv 12 B][chiffretext + tag]`. Nicht entschlüsselbare Pakete
  werden verworfen.
* Der Chat existiert nur im Speicher der Teilnehmer (max. 500 Nachrichten) und ist nach dem
  Verlassen des Raums weg.

**Prüfen.** Im Raum zeigt das Schild-Symbol für jedes Mitglied eine 60-stellige Sicherheitsnummer
(SHA-256 über beide öffentlichen Schlüssel, 1024 Runden). Stimmt sie auf beiden Geräten überein,
sitzt niemand – auch nicht der Server – in der Mitte des Schlüsselaustauschs.

**Grenzen.** Der Server kennt Metadaten: wer wann in welchem Raum ist. Ohne Abgleich der
Sicherheitsnummern könnte ein kompromittierter Server beim Beitritt einen eigenen öffentlichen
Schlüssel unterschieben. Browser ohne Insertable Streams / Script Transform können Räumen nicht
beitreten (Meldung „unsupported“).

## HTTP-API

Alle Antworten JSON; Fehler als `{"error": "..."}`.

| Methode & Pfad | Zweck |
|---|---|
| `GET /healthz` | Health-Check (Datenbank) |
| `POST /api/auth/register`, `POST /api/auth/login` | Registrierung / Login (setzt Cookie) |
| `POST /api/auth/logout` | Sitzung beenden |
| `GET`, `PATCH`, `DELETE /api/auth/me` | Profil lesen / ändern / Konto löschen (Passwort erforderlich) |
| `GET /api/auth/devices`, `DELETE /api/auth/devices/{id}`, `POST /api/auth/devices/sign-out-others` | angemeldete Geräte |
| `GET`, `POST /api/invites`, `DELETE /api/invites/{code}` | eigene Einladungscodes (nur mit Einladungsrecht) |
| `GET /api/push`, `POST`, `DELETE /api/push/subscription` | VAPID-Schlüssel / Push-Abo dieses Geräts |
| `GET /api/friends`, `DELETE /api/friends/{friendId}` | Freunde |
| `POST /api/friends/request`, `GET /api/friends/requests` | Anfrage senden / offene Anfragen |
| `POST /api/friends/requests/{id}/accept`, `DELETE /api/friends/requests/{id}` | annehmen / ablehnen |
| `POST /api/rooms`, `GET /api/rooms/{id}` | Raum anlegen / Zugriff prüfen |
| `POST /api/livekit/token` | Medien-Token (nur nach `room:join`) |
| `GET /ws` | Echtzeit-Hub |
| `/rtc` | Proxy zur LiveKit-Signalisierung |

## Administration

`voxely admin …` (auf dem Server über `sudo voxely-admin …`) arbeitet direkt auf der Datenbank und
ist nicht über das Netz erreichbar: `users list`, `users export`, `users delete`,
`users logout`, `sessions purge`, `invites allow|deny|list|revoke`.
