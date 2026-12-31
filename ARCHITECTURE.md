# Architektur

**Voxely** – sichere Audio/Video/Chat-Plattform. Ein Go-Binary, PostgreSQL und ein eigener
LiveKit-Server auf demselben Host.

---

## Überblick

```
                 Internet
                    │
   80/443 (HTTPS)   │            443/udp, 7881/tcp (verschlüsselte Medien)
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
  store/               Datenzugriff (Benutzer, Sitzungen, Freunde, Räume, Gruppen, Gruppenchat)
  auth/                Argon2id-Passwörter, Sitzungstoken
  server/              HTTP: Routing, Middleware (CSP, CSRF, Rate-Limits), Handler, /rtc-Proxy
  realtime/            WebSocket-Hub: Präsenz, Anrufe, Raum-Mitglieder, Schlüssel-Relay
  livekit/             LiveKit-Zugangstoken (JWT HS256, ohne Fremdbibliothek)
  ratelimit/           Token-Bucket-Limiter im Speicher
  validate/            Eingabevalidierung
  admin/               CLI-Administration (voxely-admin)
web/
  src/                 Preact-Frontend (TypeScript)
    lib/e2ee/          Geräte- und Kontoschlüssel, Raum-Schlüsselvereinbarung, Gruppenchat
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
| `users` | Name (eindeutig, ohne Groß-/Kleinschreibung), Argon2id-Hash des Login-Schlüssels, KDF-Parameter für den Browser, öffentliche Kontoschlüssel, verschlüsseltes `key_backup`, Avatarfarbe, Einladungsrecht (`can_invite`), eingeladen von (`invited_by`), Lesebestätigungen (`read_receipts`), „Do not disturb“ (`dnd`) |
| `sessions` | SHA-256 des Sitzungstokens, öffentliche ID, grobe Gerätebezeichnung („Safari on iPhone“, keine IP), Benutzer, Ablaufzeit |
| `invites` | Nutzer-Einladungscodes: Ersteller, Ablauf, eingelöst von/am, widerrufen am |
| `push_subscriptions` | Web-Push-Abos, an eine Sitzung gebunden (Abmelden löscht das Abo mit) |
| `server_keys` | beim ersten Start erzeugte Server-Schlüssel (VAPID, Pepper für Fake-`prelogin`-Antworten) |
| `friendships` | symmetrische Freundschaften (zwei Zeilen) |
| `friend_requests` | offene Anfragen |
| `calls` | Anrufliste: Anrufer, Angerufener, Zeit, Ausgang (`missed` / `declined` / `answered`), gesehen ja/nein, je Seite ausgeblendet ja/nein |
| `rooms` | 22-Zeichen-ID (128 Bit Zufall), Name, Art (`room` / `call` / `group` / `direct`), letzte Aktivität, belegter Chat-Speicher (`chat_bytes`), Löschfrist neuer Nachrichten (`expire_after`) |
| `room_access` | wer einen Raum (`room` / `call`) betreten darf: Eingeladene und Angerufene (der Ersteller über `rooms.created_by`) |
| `room_members` | Mitglieder einer Gruppe: Rolle (`owner` / `admin` / `member`, genau ein Owner), Push bei Aktivität ja/nein, hinzugefügt am |
| `chat_epochs` | Gruppenchat: Epochen-Nummer pro Gruppe, Erzeuger (ohne Fremdschlüssel) und dessen öffentliche Kontoschlüssel zum Zeitpunkt der Erzeugung |
| `chat_epoch_keys` | Epochen-Schlüssel, im Browser für das Konto eines Mitglieds verpackt und vom Erzeuger signiert |
| `chat_messages` | Gruppenchat-Nachrichten als Chiffretext (max. 16 KiB): ID (vom Absender), laufende Nummer, Epoche, Absender, Zeit; `held`: wartet nur auf Zustellung (Zero Knowledge), `silent`: kein Chattext (Änderung, Hinweis); `expires_at`: wird dann gelöscht; `held_at`: wartet seit |
| `chat_card_responses` | Antworten auf Karten und Emoji-Reaktionen (`reaction`), je Mitglied und Nachricht, als Chiffretext |
| `direct_chats` | 1:1-Chat zweier Freunde: Raum (`rooms.kind = 'direct'`), beide Konten, geschlossen am (Freundschaft beendet) |

Gespeichert wird nur der Chat von **Gruppen** und **Freunden (1:1)**, Ende-zu-Ende-verschlüsselt
(siehe „Dauerhafter Gruppenchat“ und „1:1-Chats und Zero Knowledge“); er hängt per
`ON DELETE CASCADE` am Raum. Der Chat anderer
Räume wird nicht gespeichert. Abgelaufene Sitzungen und Räume, die 30 Tage unbenutzt waren,
werden stündlich gelöscht – Gruppen ausgenommen. Ebenso Einträge der Anrufliste nach 30 Tagen.

### Gruppen

Eine Gruppe ist ein fester Raum (`kind = 'group'`) mit Namen im Klartext (höchstens 32 Zeichen,
damit er in die Leiste oben im Raum passt) und festen Mitgliedern.

* **Zutritt** nur für Mitglieder (`room:join`, LiveKit-Token und `GET /api/rooms/{id}`).
  Öffnen für Freunde gibt es bei Gruppen nicht; Einladungen nur an Mitglieder.
* **Rollen:** Owner darf alles (Admins ernennen/zurückstufen, Gruppe löschen); Admins benennen um,
  fügen eigene Freunde hinzu und entfernen normale Mitglieder; Mitglieder können austreten.
* **Entfernen:** Der Hub wirft die Person aus dem Raum (`room:removed`), das E2EE-Schlüsselmanagement
  rotiert den Raumschlüssel, und der Server entfernt sie zusätzlich über die LiveKit-RoomService-API.
  Grenze: Ein vorher ausgestelltes LiveKit-Token (max. 6 h) könnte sich erneut mit der SFU verbinden,
  bekäme dort aber nur Chiffretext mit einem Schlüssel, den die Person nicht hat.
* **Lebensdauer:** Gruppen werden nicht automatisch gelöscht. Verlässt der Owner die Gruppe oder
  löscht sein Konto, geht sie an den dienstältesten Admin, sonst an das dienstälteste Mitglied.
  Tritt das letzte Mitglied aus, wird die Gruppe gelöscht.
* **Anwesenheit & Push:** Mitglieder sehen live, wer im Gruppenraum ist (`group:presence`, ohne
  unsichtbare Nutzer). Wird der Raum aktiv, bekommen offline Mitglieder mit eingeschaltetem
  „Notify me“ eine Push-Nachricht (höchstens alle 10 min pro Gruppe).
* **Chat:** bleibt erhalten, bis die Gruppe gelöscht wird, Ende-zu-Ende-verschlüsselt (siehe
  „Dauerhafter Gruppenchat“). Wer neu dazukommt, liest erst ab seinem Beitritt mit.

## Authentifizierung & Sitzungen

* **Das Passwort verlässt den Browser nicht.** Der Browser streckt es mit Argon2id
  (m = 64 MiB, t = 3, p = 1; Go-Code als WebAssembly in einem Worker, dieselbe Bibliothek wie der
  Server) und leitet daraus per HKDF zwei Schlüssel ab:

  ```
  stretched = Argon2id(passwort (NFC), salt)          salt + Parameter: POST /api/auth/prelogin
  loginKey  = HKDF(stretched, "voxely/v1/login")       → wird statt des Passworts gesendet
  wrapKey   = HKDF(stretched, "voxely/v1/key-backup")  → bleibt im Browser
  ```

  Der Server behandelt `loginKey` wie früher ein Passwort und speichert davon nur einen
  Argon2id-Hash (m = 19 MiB, t = 2, p = 1). Für unbekannte Namen antwortet `prelogin` mit festen,
  aus einem Server-Geheimnis abgeleiteten Fake-Parametern; der Login hat gleiche Antwortzeit.
* **Kontoschlüssel:** Jedes Konto hat ein ECDH- und ein ECDSA-Schlüsselpaar (P-256) und einen
  AES-Tresorschlüssel. Die öffentlichen Schlüssel liegen im Klartext beim Server, die privaten
  verschlüsselt mit `wrapKey` (`key_backup`, AES-256-GCM). Jedes Gerät, das das Passwort kennt,
  bekommt sie beim Login zurück, unabhängig vom Browserspeicher. Lokal liegen sie als nicht
  exportierbare `CryptoKey` in IndexedDB und werden beim Abmelden gelöscht. Der dauerhafte
  Gruppenchat verpackt seine Schlüssel damit (siehe „Dauerhafter Gruppenchat“).
* **Alte Konten** (ohne KDF-Parameter) werden beim nächsten Login still umgestellt: Der Browser
  sendet ein letztes Mal das Passwort und im selben Request `loginKey`, Parameter und neue
  Kontoschlüssel. Das Passwort bleibt dasselbe. bcrypt-Hashes aus der alten Node-Version werden
  dabei ebenfalls ersetzt. Ältere Browser-Versionen, die gar kein `credentials`/`upgrade` senden,
  funktionieren mit Konten, die noch nicht umgestellt sind, weiter wie bisher.
* **Passwortstärke** wird nur im Browser geprüft (der Server sieht das Passwort nicht): neue
  Passwörter müssen mindestens „Medium“ sein (≥ 10 Zeichen, geschätzt ≥ 45 Bit, keine
  Allerweltspasswörter, nicht auf dem Benutzernamen aufgebaut). Bestehende Passwörter bleiben gültig.
* **Passwort ändern:** Der Browser holt `key_backup` (nur gegen das aktuelle Passwort,
  `POST /api/auth/key-backup`), entschlüsselt es und verschlüsselt es für das neue Passwort neu.
* **Passwort vergessen:** Ein Admin erzeugt im Panel (mit seinem eigenen Passwort) oder mit
  `voxely-admin users reset-password` einen Link `/reset#<Token>` und gibt ihn selbst weiter
  (E-Mail-Adressen kennt Voxely nicht). Er gilt einmal und 24 Stunden, pro Konto gibt es höchstens
  einen; gespeichert wird nur der SHA-256-Hash (`password_resets`). Eine Passwortänderung macht ihn
  ungültig. Für andere Admins geht das nur auf dem Server.
  Beim Einlösen bekommt das Konto neue Kontoschlüssel, alle Sitzungen enden, und die für die alten
  Schlüssel verpackten Chat-Schlüssel werden gelöscht. Dadurch beginnt in den Gruppen eine neue
  Epoche: Frühere Nachrichten bleiben für das Konto unlesbar, auch für jemanden, der den Link
  abfängt. Neue Nachrichten könnte er lesen, bis das auffällt (das alte Passwort geht dann nicht mehr).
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
| Brute Force / Spam | Rate-Limits pro IP und pro Benutzername (Login, Registrierung, Freundschaftsanfragen, Räume, Tokens, Gruppenchat-Nachrichten und -Epochen, API allgemein) |
| Große Anfragen | JSON-Bodys max. 16 KiB (Ausnahmen: Gruppenchat-Nachricht ≈ 22 KiB für 16 KiB Chiffretext, neue Epoche 64 KiB), unbekannte Felder werden abgelehnt; WebSocket-Nachrichten max. 16 KiB |
| Raum-Zugriff | Raum-IDs mit 128 Bit Zufall, aber die ID allein reicht nicht (Räume werden nicht per Link geteilt): Räume nur für Ersteller, Eingeladene/Angerufene oder Freunde von Anwesenden in einem geöffneten Raum; Gruppen nur für Mitglieder; LiveKit-Token erst nach `room:join` im Hub |
| Anrufe | Annehmen nur für einen tatsächlich klingelnden Anruf (max. 2 min); sonst könnte ein Freund jemanden in einen Anruf ziehen oder dessen aktuelle Raum-ID erfahren |
| Identitätsfälschung | LiveKit-Identität und Anzeigename kommen aus der Sitzung, nie vom Client |
| Transport | HTTPS mit HSTS, TLS ≥ 1.2, HTTP nur für ACME und Redirect; der lokale Port 127.0.0.1:8080 beantwortet in Produktion nur `/healthz` |
| Betrieb | systemd-Härtung (eigener Benutzer, `ProtectSystem=strict`, `NoNewPrivileges`, …), PostgreSQL ohne Netzwerkzugang, LiveKit-API nur lokal |
| Lieferkette | Fremdpakete versioniert + Prüfsummen; LiveKit und Build-Tools mit gepinnten Hashes; Actions per Commit-SHA; Release-Attestierung; keine automatischen Merges |

## Echtzeit-Hub (`/ws`)

Eine WebSocket-Verbindung pro Tab; Nachrichten sind JSON `{"t": "...", "d": {...}}`.

| Client → Server | Server → Client |
|---|---|
| `presence:request-sync`, `presence:set-status` | `friend:online-list`, `friend:online`, `friend:offline`, `friend:status-changed`, `friend:open-rooms-list` |
| `friend:invite` | `friend:invite-received` |
| `call:initiate`, `call:response`, `call:terminate` | `call:ringing` (`via`: `app`/`push`/`none`/`dnd`), `call:incoming`, `call:accepted`, `call:rejected`, `call:terminated`, `call:unanswered`, `call:handled` (an anderem Gerät angenommen/abgelehnt), `call:not-member` (aus einem Gruppenraum angerufen, aber kein Mitglied: es klingelt nicht), `calls:changed` (Anrufliste neu laden) |
| `room:join`, `room:leave`, `room:set-open` | `room:joined`, `room:member-joined`, `room:member-left`, `room:open-status`, `room:error`, `room:removed` |
| `chat:typing` | `chat:typing` (tippt gerade; wird nicht gespeichert) |
| – | `chat:receipt` (Lesestand eines Mitglieds), `chat:purged` (Älteres gelöscht), `groups:changed`, `group:presence`, `chat:message` (gespeicherte Gruppenchat-Nachricht, Chiffretext), `chat:epoch` (neue Epoche) |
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

Die Benachrichtigung hat die Knöpfe „Accept“ und „Decline“. Der Service Worker (`web/public/sw.js`)
antwortet damit selbst über `POST /api/calls/answer`, ohne dass die App offen ist. Beim Annehmen
nennt der Server den Raum, und erst dann öffnet sich `/room/{id}`. Bewusst gibt es keinen Link, der
einen Anruf annimmt: Den könnte ein Freund verschicken, während er anruft. Ist der Anruf schon
vorbei (410), öffnet sich das Dashboard. Browser ohne Knöpfe ignorieren sie; dort öffnet ein Tippen die App.

**Ungelesen-Zähler:** Die offene App zählt selbst (Tab-Titel und `setAppBadge`). Bei geschlossener App
setzt der Service Worker nur einen Punkt, denn den genauen Stand kennt er nicht (Pushes sind
gedrosselt, Zero-Knowledge-Chats zählt nur das Gerät). In einem Tab im Hintergrund gilt nichts als gelesen,
auch nicht im geöffneten Chat.

**Anrufliste:** Jeder Anruf wird mit seinem Ausgang gespeichert, auch wenn er gar nicht klingeln
konnte; der Angerufene sieht ihn dann als verpasst. Nicht angenommen, abgebrochen und nicht
erreichbar zählen alle als `missed`, der Anrufer kann „unsichtbar“ also auch hier nicht von
„offline“ unterscheiden. Wer innerhalb von 2 Minuten erneut anruft, aktualisiert den Eintrag.
Leeren betrifft nur die eigene Liste; haben beide Seiten geleert, wird der Eintrag gelöscht.
Jede Liste behält höchstens die neuesten 50 Anrufe der letzten 30 Tage, ältere räumt der Server
regelmäßig weg. Steht ein Anruf bei der anderen Seite noch unter den 50, bleibt er nur dort.

Wer aus einem Raum heraus anruft, bekommt kein Popup: Im Raster erscheint eine ausgegraute
Kachel („Calling…“, mit Abbrechen). Nimmt die Person an, wird sie zu ihrer normalen Kachel;
bei Ablehnung oder ohne Antwort zeigt die Kachel kurz „Declined“ bzw. „No answer“. Aus einem
Gruppenraum klingelt es nur bei Mitgliedern; Owner und Admins können einen Freund vorher per
Rückfrage hinzufügen, für normale Mitglieder ist der Anrufknopf bei Nicht-Mitgliedern ausgegraut.

Push (`internal/push`, nur Standardbibliothek): Nachrichten werden nach RFC 8291 (aes128gcm)
für das Gerät verschlüsselt und mit VAPID (RFC 8292, ES256) signiert; der Push-Dienst sieht nur
Chiffretext. Der Server sendet ausschließlich an die bekannten Push-Dienste (FCM, Mozilla,
Apple, Microsoft) – ein Abo kann ihn nicht in interne Netze schicken (SSRF). Antwortet der
Dienst 404/410, wird das Abo gelöscht. Push gibt es für Anrufe, Raumeinladungen,
Freundschaftsanfragen und wenn ein eingeladener Freund sich registriert.

## Gäste ohne Konto

Code: `internal/realtime/guests.go`, `internal/server/handlers_guests.go`, `web/src/lib/guest.ts`.

Wer ein Konto hat und in einem Raum oder Anruf ist, kann einen Gast-Link erzeugen
(`/guest#<token>`, 256 Bit; das Fragment erreicht nie ein Server-Log).

* **Einmalig:** Ein Link lässt genau eine Person herein. Offene Links und Gäste zusammen sind auf
  20 pro Raum begrenzt.
* **Nur im Arbeitsspeicher:** Links, Namen und Sitzungen der Gäste stehen nie in der Datenbank. Ein
  Neustart des Servers beendet alle Gastbesuche. Gespeichert werden nur zwei Zahlen pro Tag
  (`guest_stats_daily`: erzeugte und eingelöste Links) für das Admin-Panel.
* **Nur dieser Raum:** Das eigene Cookie (`__Host-voxely_guest`) öffnet nur Raum, Medien-Token und
  WebSocket; dort sind nur `room:join`, `room:leave` und der Schlüsselaustausch erlaubt.
* **Gruppen:** Jedes Mitglied im Anruf kann Gäste holen. Sie sind nur im Anruf: Der gespeicherte
  Gruppenchat verlangt Konto und Mitgliedschaft, seine Schlüssel bekommen sie nie. Dateien gehen
  in Gruppen gezielt nur an Mitglieder (`destinationIdentities`), Dateien von Gästen werden
  verworfen. Gäste zählen nicht zur Gruppen-Anwesenheit und lösen keinen Push aus. Wer aus der
  Gruppe entfernt wird, verliert auch seine unbenutzten Gast-Links.
* **Ende des Besuchs:** wenn der Gast geht, von jemandem mit Konto entfernt wird, länger als 60 s
  weg ist oder seit 60 s niemand mit Konto mehr im Raum ist. Danach braucht es einen neuen Link.
* **Name:** Der Server hängt „(Guest)“ an. Kontonamen dürfen keine Klammern enthalten, ein Gast
  kann sich also nicht als registrierte Person ausgeben.

Gäste nehmen normal am Schlüsselaustausch teil; ihr Geräteschlüssel liegt nur im Speicher des Tabs.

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
* Antwortet der Leader nicht innerhalb von 6 s (eingefrorener Tab, tote Verbindung nach einem
  Netzwechsel), nimmt der Server ihn aus dem Raum, und das nächste Mitglied erzeugt einen neuen
  Schlüssel (`internal/realtime/keywait.go`). War das Gerät nur langsam, verbindet es sich selbst
  neu. Der Server sieht dabei nur, dass ein Schlüssel verschickt wurde, nie seinen Inhalt.
* Die App prüft alle 15 s (und sofort nach einem Netzwechsel oder wenn der Tab wieder sichtbar wird),
  ob ihre WebSocket-Verbindung noch lebt (`ping`/`pong`). Ohne Antwort binnen 8 s verbindet sie sich
  neu und tritt dem Raum wieder bei (`web/src/lib/realtime.ts`).
* **Gemerkte Sicherheitsnummern:** Wer eine Sicherheitsnummer verglichen und als „verifiziert“
  markiert hat, dessen Gerät merkt sich den öffentlichen Schlüssel des Gegenübers (localStorage,
  pro Konto, nie an den Server). Taucht diese Person später mit einem anderen Schlüssel auf,
  zeigt der Raum eine Warnung.

### Dauerhafter Gruppenchat

Konzept: [KONZEPT_GRUPPENCHAT.md](KONZEPT_GRUPPENCHAT.md). Code: `web/src/lib/e2ee/group-chat.ts`,
`internal/store/chat.go`, `internal/server/handlers_chat.go`.

**Epochen.** Jede Gruppe hat nummerierte Epochen mit je einem zufälligen 256-Bit-Schlüssel `K_e`.
Der Browser eines Mitglieds erzeugt ihn und verpackt ihn für das ECDH-Kontoschlüsselpaar jedes
Mitglieds (auch das eigene):

```
info    = "voxely/v1/chat-epoch|<gruppe>|<e>|<erzeuger>|<mitglied>"
kek     = HKDF-SHA256(ECDH(erzeuger, mitglied), salt = gruppe, info)
wrapped = IV ‖ AES-256-GCM(kek, K_e, aad = info)                     60 Byte
sig     = ECDSA-P256-SHA256(Signaturschlüssel des Erzeugers, info ‖ wrapped)
```

Der Server speichert die Epoche mit den öffentlichen Kontoschlüsseln des Erzeugers (damit sie
nach dessen Kontolöschung lesbar bleibt). Er nimmt eine Epoche nur an, wenn ihre Nummer die
nächste ist und sie **genau** die Mitglieder mit Kontoschlüsseln abdeckt (Sperre auf die Gruppe,
gleichzeitige Versuche bekommen `409`).

**Aktuelle Epoche.** Die neueste Epoche gilt nur, solange ihre Schlüsselinhaber genau die
Mitglieder mit Kontoschlüsseln sind. Jede Mitgliederänderung (hinzufügen, entfernen, austreten,
ein altes Konto bekommt beim Login Kontoschlüssel) macht sie ungültig; der Server lehnt dann
Nachrichten ab (`409 epoch_stale`). Der Browser, der die Änderung auslöst, erzeugt sofort die
nächste Epoche; sonst tut es der nächste Absender vor dem Senden. Folge:

* Neue Mitglieder bekommen nur Schlüssel ab ihrem Beitritt und sehen ältere Nachrichten nicht
  einmal (der Server liefert nur Nachrichten aus Epochen, für die das Konto einen Schlüssel hat).
* Entfernte Mitglieder bekommen keine neuen Schlüssel und keinen Zugriff mehr auf die API.
* Konten ohne Kontoschlüssel (noch nicht umgestellt) blockieren den Chat nicht; sie können ihn
  erst nach dem nächsten Login nutzen.

**Nachrichten.**

```
blob = IV ‖ AES-256-GCM(K_e, {"v":1,"text":…}, aad = "voxely/v1/chat-msg|<gruppe>|<e>|<absender>|<id>")
```

Die ID (UUID) wählt der Absender, den Absender setzt der Server aus der Sitzung. Weil beides in
der AAD steckt, kann der Server eine Nachricht weder einem anderen Mitglied zuschreiben noch
zwischen Gruppen oder Epochen verschieben; sie ließe sich dann nicht entschlüsseln und erscheint
als „This message could not be decrypted“. Neue Nachrichten verteilt der Hub als
`chat:message` an alle Verbindungen aller Mitglieder; der Verlauf wird zu je 50 Nachrichten
geladen. Grenzen: 2000 Zeichen pro Nachricht im Browser, 16 KiB Chiffretext, 60 Nachrichten/min
und 60 neue Epochen/h pro Nutzer.

**Grenzen.** Die öffentlichen Kontoschlüssel kommen vom Server; ein kompromittierter Server
könnte für ein Mitglied einen eigenen unterschieben und bekäme ab der nächsten Epoche mit
(Abhilfe: „Sicherheitsnummern pro Freund“). Innerhalb einer Epoche gibt es
keine Vorwärtssicherheit. Metadaten (wer wann wie viel schreibt) sieht der Server.

### 1:1-Chats und Zero Knowledge

Code: `internal/store/direct.go`, `heldchat.go`; im Browser `web/src/lib/e2ee/local-chat.ts`
(Gerätespeicher), `chat-timeline.ts` (führt Server, Gerät und Import zusammen), `chat-archive.ts`.

Ein **1:1-Chat** ist eine Gruppe mit genau zwei festen Mitgliedern und demselben Verfahren, aber ohne
Sprachraum. Er entsteht beim ersten Öffnen, schließt mit dem Ende der Freundschaft und wird 30 Tage
später gelöscht, wenn sie nicht erneuert wird; mit einem der Konten sofort.

**Zero Knowledge** (`rooms.zero_knowledge`) gilt für alle im Chat. Umschalten kann jeder der beiden
Freunde, in Gruppen Owner und Admins; ein Hinweis im Chat zeigt es an.

* Nachrichten werden als `held` gespeichert, weiter nur als Chiffretext. Jedes Mitglied holt sie ab
  (`GET …/chat/held`), legt sie in IndexedDB ab und meldet das erst danach (`PUT …/chat/stored`).
  Haben alle sie, die den Epochen-Schlüssel besitzen, löscht der Server sie. Ganz ohne Zwischenlager
  ginge es nur, wenn alle gleichzeitig online sind. Nach 30 Tagen (`HeldAge`) löscht der Server sie
  auch dann, wenn jemand sie nie abgeholt hat; bei dieser Person fehlen sie.
* Beim Einschalten wird auch der bisherige Verlauf `held` und wandert so auf die Geräte. Jedes
  Einschalten beginnt eine neue Runde (`rooms.held_round`); Meldungen aus einer älteren zählen nicht,
  sonst ginge verloren, was dazwischen gespeichert wurde. Ausschalten lädt nichts wieder hoch.
* Bearbeiten, Löschen, Anheften und Abstimmen gehen als verschlüsselte, stille Nachrichten, denn der
  Server hat die ursprüngliche nicht mehr. Erinnerungen entfallen: Der Server müsste die Zeit kennen.
* Auf dem Gerät liegt derselbe Chiffretext, lesbar nur mit den Kontoschlüsseln. Pro **Gerät**
  (Browser) gibt es nur, was es selbst empfangen hat. Gelöschte Browserdaten heißen: Verlauf weg.
  Nach einem Passwort-Reset durch den Admin ist der alte Verlauf nicht mehr lesbar.
* Der Server sieht weiterhin, wer wann mit wem schreibt und wie viel.

* Antwortet der Gerätespeicher nicht (`lib/open-db.ts`; Chrome kann sich daran verhaken, wenn die
  Seite beim ersten Anlegen verlassen wird), öffnet der Chat nach 5 s ohne ihn. Wartende Nachrichten
  bleiben dann auf dem Server. Abhilfe ist ein Neustart des Browsers.

**Export und Import** passieren nur im Browser. Das Backup (JSON) lässt sich mit einem Passwort
verschlüsseln; der Text-Export ist nur zum Lesen. Ein Import geht nur in denselben Chat, bleibt
verschlüsselt auf dem Gerät und wird nicht verteilt. Weil eine Datei veränderbar ist, sind importierte
Nachrichten als „imported“ markiert und nie Grundlage für Änderungen am Chat.

### Reaktionen, Lesestand, Fristen und Speicher

Gilt für alle gespeicherten Chats (Gruppen und 1:1). Code: `internal/store/chatstorage.go`.

* **Reaktionen** sind wie Nachrichten verschlüsselt (eigene AAD `voxely/v1/chat-reaction|…`), höchstens
  eine pro Person und Nachricht. Der Server sieht, wer reagiert, nicht womit. Bei Zero Knowledge gehen
  sie als stille Nachricht.
* **Lesebestätigungen** gelten gegenseitig: Wer sie abschaltet, sieht auch die der anderen nicht. Den
  Lesestand kennt der Server in jedem Fall, er braucht ihn für die Zähler.
* **Selbstlöschende Nachrichten:** Jede neue Nachricht trägt ihre Frist (`expires_at`). Der Server löscht
  sie jede Minute, die Geräte löschen ihre Kopie selbst. Ältere Nachrichten bleiben, Exporte lassen
  Nachrichten mit Frist aus. Wer sie vorher kopiert oder abfotografiert, behält sie.
* **Speicher:** Pro Chat 100 MB (`MaxChatBytes`), gezählt als Chiffretext plus pauschal 200 Byte je
  Zeile, per Trigger in `rooms.chat_bytes`. Ist er voll, lehnt der Server neue Nachrichten ab
  (`507 chat_full`). Löschen darf in Gruppen nur Owner und Admins, im 1:1-Chat jeder der beiden.
  Dateien zählen nicht, sie liegen nie auf dem Server.

### Sicherheitsnummern pro Freund

Code: `web/src/lib/e2ee/contacts.ts`. Die Nummer (60 Ziffern) entsteht aus den öffentlichen
Kontoschlüsseln beider; die eigenen kommen vom Gerät, nie vom Server. Wer sie außerhalb des Chats
vergleicht, schließt einen Server aus, der falsche Schlüssel verteilt.

* Nach dem Vergleich gilt nur noch dieser Schlüssel: Kommt ein anderer, warnt der Chat, sendet nichts
  und nimmt keine damit erzeugten Chat-Schlüssel an, bis neu verglichen wurde. Das passiert auch,
  wenn der Freund sein Passwort zurücksetzen lässt.
* Ohne Vergleich merkt sich das Gerät den ersten Schlüssel und weist nur auf eine Änderung hin.
* Der Vergleich gilt pro Gerät und verlässt es nicht.
* **Grenzen:** Eine Epoche, die schon vor dem Vergleich mit falschen Schlüsseln erzeugt wurde, bleibt
  lesbar. In Gruppen warnt die App bei geänderten Schlüsseln verglichener Freunde, aber nicht vor einem
  Mitglied, das der Server zusätzlich einschleust; es stünde allerdings sichtbar in der Mitgliederliste.

### „Do not disturb“

Der Status liegt am Konto, damit er auch bei geschlossener App gilt: kein Klingeln, kein Push, kein
Hinweis auf Erwähnungen. Ungelesen-Zähler und Einladungen in der App bleiben. Freunde sehen den Status,
solange die App offen ist; Anrufer erfahren es dann sofort (`via: dnd`). Ist sie geschlossen, sieht es für
sie aus wie „nicht erreichbar“ (`via: none`). Der Anruf steht in jedem Fall als verpasst in der Liste.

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
  Verlassen des Raums weg – außer in Gruppen (nächster Abschnitt). Dateien gehen auch in Gruppen
  nur live über den Datenkanal.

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
| `POST /api/auth/prelogin` | Salt und Argon2id-Parameter für einen Namen (bzw. `legacy`) |
| `POST /api/auth/register`, `POST /api/auth/login` | Registrierung / Login mit Login-Schlüssel (setzt Cookie; Login liefert `keyBackup`, stellt alte Konten um) |
| `POST /api/auth/key-backup` | verschlüsselte Kontoschlüssel (nur gegen das aktuelle Passwort) |
| `POST /api/auth/reset/check`, `POST /api/auth/reset` | Reset-Link prüfen / neues Passwort setzen (setzt Cookie) |
| `POST /api/auth/logout` | Sitzung beenden |
| `GET`, `PATCH`, `DELETE /api/auth/me` | Profil lesen / ändern / Konto löschen (Passwort erforderlich) |
| `GET /api/auth/devices`, `DELETE /api/auth/devices/{id}`, `POST /api/auth/devices/sign-out-others` | angemeldete Geräte |
| `GET`, `POST /api/invites`, `DELETE /api/invites/{code}` | eigene Einladungscodes (nur mit Einladungsrecht) |
| `GET /api/push`, `POST`, `DELETE /api/push/subscription` | VAPID-Schlüssel / Push-Abo dieses Geräts |
| `GET /api/friends`, `DELETE /api/friends/{friendId}` | Freunde |
| `POST /api/friends/{friendId}/chat` | 1:1-Chat öffnen (legt ihn beim ersten Mal an) |
| `POST /api/calls/answer` | Klingelnden Anruf annehmen (`accept`, liefert `roomId`) oder ablehnen; 410, wenn er vorbei ist |
| `GET /api/calls`, `POST /api/calls/seen`, `DELETE /api/calls` | Anrufliste lesen / verpasste als gesehen markieren / eigene Liste leeren |
| `POST /api/friends/request`, `GET /api/friends/requests` | Anfrage senden / offene Anfragen |
| `POST /api/friends/requests/{id}/accept`, `DELETE /api/friends/requests/{id}` | annehmen / ablehnen |
| `POST /api/rooms`, `GET /api/rooms/{id}` | Raum anlegen / Zugriff prüfen |
| `POST /api/rooms/{id}/guest-links`, `DELETE /api/rooms/{id}/guests/{guestId}` | Gast-Link erzeugen / Gast entfernen (nur wer im Raum ist) |
| `POST /api/guest/check`, `POST /api/guest/join`, `POST /api/guest/leave` | Gast-Link prüfen / einlösen (setzt Gast-Cookie) / Besuch beenden |
| `GET`, `POST /api/groups` | eigene Gruppen (mit Anwesenden) und 1:1-Chats (`directs`) / Gruppe anlegen |
| `PATCH`, `DELETE /api/groups/{id}` | umbenennen (Owner/Admin) / löschen (Owner) |
| `POST /api/groups/{id}/members`, `DELETE /api/groups/{id}/members/{userId}` | Freund hinzufügen / entfernen bzw. austreten |
| `PUT /api/groups/{id}/members/{userId}/role` | Admin ernennen oder zurückstufen (Owner) |
| `PUT /api/groups/{id}/notify` | Push bei Aktivität ein/aus |
| `GET /api/groups/{id}/chat/keys` | Gruppenchat: aktuelle Epoche und ob sie gilt, die für mich verpackten Epochen-Schlüssel, öffentliche Kontoschlüssel der Mitglieder (nur Mitglieder) |
| `POST /api/groups/{id}/chat/epochs` | neue Epoche mit verpackten Schlüsseln für genau die Mitglieder (nur Mitglieder) |
| `GET /api/groups/{id}/chat/messages?before=&limit=` | Verlauf seitenweise, neueste zuerst, nur lesbare Epochen (nur Mitglieder) |
| `POST /api/groups/{id}/chat/messages` | verschlüsselte Nachricht speichern und live verteilen (nur Mitglieder, nur in der aktuellen Epoche) |
| `PUT /api/groups/{id}/chat/zero-knowledge` | Zero Knowledge ein/aus, mit verschlüsseltem Hinweis für den Chat |
| `GET /api/groups/{id}/chat/held?after=`, `PUT /api/groups/{id}/chat/stored` | wartende Nachrichten abholen / auf dem Gerät gespeichert melden |
| `PUT /api/groups/{id}/chat/expiry` | selbstlöschende Nachrichten: Frist oder aus, mit verschlüsseltem Hinweis für den Chat |
| `GET /api/groups/{id}/chat/storage`, `POST /api/groups/{id}/chat/purge` | belegter Speicher nach Alter / Älteres löschen |
| `PUT`, `DELETE /api/groups/{id}/chat/messages/{msgId}/reaction` | verschlüsselte Emoji-Reaktion setzen / zurücknehmen |
| `PUT /api/auth/read-receipts` | Lesebestätigungen ein/aus |
| `POST /api/livekit/token` | Medien-Token (nur nach `room:join`) |
| `GET /ws` | Echtzeit-Hub |
| `/rtc` | Proxy zur LiveKit-Signalisierung |

## Administration

`voxely admin …` (auf dem Server über `sudo voxely-admin …`) arbeitet direkt auf der Datenbank und
ist nicht über das Netz erreichbar: `users list`, `users export`, `users delete`,
`users logout`, `users reset-password`, `sessions purge`, `invites allow|deny|list|revoke`.
