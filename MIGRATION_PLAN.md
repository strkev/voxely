# Migrationsplan: Voxely ohne npm-Lieferkette

Stand: 08.12.2026 · Grundlage: Analyse von `backend/` und `frontend/` (ca. 15.000 Zeilen TS/TSX)

> **Status:** umgesetzt im Branch `go-rewrite`. Abweichungen vom Plan: Preact statt Vanilla-Komponenten, TLS direkt in Go (kein Caddy), eigener LiveKit auf demselben Host, Chat flüchtig mit Gruppen-E2EE. Aktueller Stand: README.md und ARCHITECTURE.md.

---

## 1. Ergebnis in Kürze

| Bereich | Heute | Ziel |
|---|---|---|
| Backend | Node.js + Express + Socket.IO + Prisma + Redis, **382 npm-Pakete** im Lockfile | **Go**, eine statische Binärdatei, **2–3 direkte Abhängigkeiten** (Postgres-Treiber, WebSocket, `x/crypto`) |
| Frontend | Next.js 16 + React 19 + Framer Motion + …, **623 npm-Pakete** | Statische Seiten, vom Go-Server ausgeliefert. TypeScript mit **Preact** (eine Datei, keine eigenen Abhängigkeiten) oder ganz ohne Framework. Tailwind-Klassen bleiben, **das Design ändert sich nicht** |
| Externe Dienste | Postgres, Redis, LiveKit | Postgres, LiveKit (**Redis fällt weg**) |
| Build-Werkzeuge | npm, Next, Turbopack, ESLint, Vitest | Go-Toolchain + zwei eigenständige Binärdateien (`esbuild`, `tailwindcss`), per SHA-256 festgeschrieben |
| Laufzeitbibliotheken im Browser | ca. 20 npm-Pakete | `livekit-client` (+ optional RNNoise-WASM, Hintergrund-Prozessor) als **feste, gehashte Dateien im Repo** |

**Warum Go:** Die Standardbibliothek deckt fast alles ab, was jetzt aus npm kommt: HTTP-Server mit Routing, TLS, Kryptografie (AES-GCM, HMAC, ECDH, sichere Zufallszahlen, konstante Laufzeit bei Vergleichen), JSON, Templates, Einbetten statischer Dateien und Tests. Seit Go 1 gilt eine Kompatibilitätszusage: Code von heute kompiliert auch in fünf Jahren noch. Gepflegt werden muss im Kern nur die Go-Version selbst (etwa zwei Releases im Jahr plus Sicherheits-Patches). Mit `govulncheck` gibt es außerdem einen offiziellen Scanner, der nur Lücken meldet, die der Code tatsächlich erreicht. Das spart den Großteil der Fehlalarme von `npm audit`. Dazu kommt: Der LiveKit-Server ist selbst in Go geschrieben, und sein Token-Format ist ein einfaches HS256-JWT.

---

## 2. Bestandsaufnahme: was die App heute tut

**REST (Express)**
- `/api/auth`: register (mit Invite-Code), login, logout, me (GET/PATCH/DELETE)
- `/api/friends`: Anfragen senden, auflisten, annehmen, ablehnen; Freunde auflisten und entfernen
- `/api/livekit/token`: LiveKit-Token plus Raum-Schlüssel ausgeben
- `/api/admin`: Nutzer auflisten, löschen (DSGVO Art. 17), exportieren (Art. 15)
- `/health`

**WebSocket (Socket.IO, nur Präsenz und Signalisierung):**
`presence:request-sync`, `presence:set-status`, `friend:invite`, `call:initiate|response|terminate`, `chat:join`, `chat:leave`, `room:set-open` sowie die zugehörigen Server-Events `friend:*`, `call:*` und `room:open-status`.

**Medien, Chat, Dateien:** laufen über LiveKit (WebRTC SFU). Chat nutzt `useChat()` (DataChannel), Dateiübertragung nutzt `publishData` in Chunks. Beides ist mit dem LiveKit-E2EE-Schlüssel verschlüsselt.

**Toter Code:** Die Socket-Handler `chat:message`, `chat:react` und `chat:typing`, die Tabelle `ChatMessage` und `prisma-field-encryption` verwendet das Frontend nicht mehr. Sie fallen ersatzlos weg, auch der Admin-Export von Chatnachrichten.

**Frontend-Funktionen:** Landing, Login, Registrierung, Dashboard (Raum erstellen/beitreten, offene Räume von Freunden), Raum (Video-Grid, Spotlight, eigene Steuerleiste, Lautstärke, Chat mit Links und Datei-Bubbles, Dateiübertragung mit Magic-Number-Prüfung, Rauschunterdrückung per RNNoise/Filter/Gain, virtueller Hintergrund, Sounds, Leave-Guard, Dev-Overlay), Einstellungen (Profil, Account, Audio, Video, Qualität, Sounds, Interface, Dark Mode), Freundes-Sidebar, Freundschaftsanfragen, eingehende Anrufe, Raum-Einladungen, Tutorial mit Spotlight, Maskottchen „Voxy“, Admin-Seite, PWA (Manifest, `sw.js`).

---

## 3. Sicherheitsbefunde: zuerst beheben, unabhängig von der Migration

Diese Punkte sind schwerwiegender als die npm-Frage und sollten **sofort** im bestehenden Code behoben werden.

### 3.1 Die „Ende-zu-Ende“-Verschlüsselung ist keine echte E2EE (kritisch)
`backend/src/controllers/livekit.ts` erzeugt den Raum-Schlüssel **auf dem Server** (`crypto.randomBytes(32)`) und gibt ihn mit dem Token an jeden Client aus. Der Server kennt damit jeden Schlüssel. Wer den Backend-Prozess kompromittiert oder dessen Speicher liest, kann Audio, Video, Chat und Dateien entschlüsseln. Die Angaben in `ARCHITECTURE.md` („ECDH-P256“, „Zero-Knowledge“, „useE2EEKeyManager.ts“) stimmen nicht mehr mit dem Code überein. Auch das Schloss-Symbol im Chat verspricht mehr, als tatsächlich geschützt ist.

### 3.2 Jeder eingeloggte Nutzer kann normale Räume betreten und bekommt den Schlüssel (hoch)
Raum-IDs entstehen so: `slug + Math.floor(10000 + Math.random() * 90000)`, also nur **90.000 Möglichkeiten** pro Raumname und nicht kryptografisch zufällig. `/api/livekit/token` prüft die Berechtigung **nur bei `call-…`-Räumen**. Jeder andere Raum lässt sich durch Ausprobieren finden; man erhält dann LiveKit-Token und E2EE-Schlüssel.

### 3.3 Private Anrufe werden nur über 8 Zeichen der User-ID geprüft (mittel)
`call-<uid[0:8]>-<uid[0:8]>`: Die Prüfung vergleicht nur ein 32-Bit-Präfix. Stattdessen braucht es eine serverseitige Zugriffsliste mit vollständigen IDs.

### 3.4 Die Pipeline ist selbst der größte Lieferketten-Hebel (hoch)
- `dependabot-auto-merge.yml` merged Minor- und Patch-Updates **automatisch** und `security-audit.yml` führt `npm audit fix` aus und merged ebenfalls automatisch. Danach holt `scripts/auto-security-fix.sh` auf dem Produktionsserver `git pull` und führt `npm install` aus. Ein kompromittiertes Paket (wie bei den npm-Wurm-Vorfällen 2025) liefe damit **ohne menschliche Prüfung in Produktion**.
- Es wird `npm install --legacy-peer-deps` statt `npm ci` verwendet. Das Lockfile wird also nicht strikt eingehalten, und Install-Skripte laufen mit.
- Actions sind nur per Tag gepinnt (`@v4`), nicht per Commit-SHA.

### 3.5 Weitere Punkte
| Befund | Stelle | Risiko |
|---|---|---|
| Logout und Token-Widerruf schlagen fehl, wenn Redis fehlt („Revoked tokens are being accepted“) | `services/auth.ts` | mittel |
| JWT mit 7 Tagen Laufzeit, zusätzlich im Response-Body, damit für JavaScript lesbar | `controllers/auth.ts` | mittel |
| CSP mit `'unsafe-inline'` und `'unsafe-eval'` | `index.ts` (Helmet) | mittel (relevant für E2EE) |
| Passwort-Hashing mit bcrypt, Kostenfaktor 10 | `services/auth.ts` | niedrig → Argon2id |
| Login-Limit nur pro IP; `skipSuccessfulRequests` erlaubt verteiltes Raten | `routes/auth.ts` | niedrig–mittel |
| CORS lässt Anfragen ohne `Origin` zu | `index.ts` | niedrig |
| Admin-Zugang über ein geteiltes Secret im Header | `routes/admin.ts` | niedrig–mittel |
| Socket-Handler fragen bei jedem Event die DB nach der Freundschaft (`await prisma…`), ohne Rate-Limit pro Event | `index.ts` | Performance/DoS |

### Sofortmaßnahmen (Phase 0, 1–3 Tage, im bestehenden Code)
1. Auto-Merge-Workflows deaktivieren und `auto-security-fix.sh` nicht mehr per Cron ausführen. Überall `npm ci --ignore-scripts` verwenden.
2. Raum-IDs mit `crypto.getRandomValues` erzeugen (mindestens 128 Bit, z. B. 22 Zeichen Base64url). Token und Schlüssel nur an berechtigte Nutzer ausgeben (Ersteller, Eingeladene, Freunde bei offenen Räumen).
3. Token-Widerruf „fail closed“ machen oder ohne Redis lösen (siehe 5.3).
4. `ARCHITECTURE.md` und die UI-Texte zur Verschlüsselung an den echten Stand anpassen.

---

## 4. Sprachwahl im Vergleich

| Kriterium | **Go** | Rust | Elixir/Phoenix | Deno / Bun (TS) |
|---|---|---|---|---|
| Was die Standardbibliothek abdeckt (HTTP, Krypto, JSON, Tests) | sehr hoch | gering (Tokio, Axum, Serde … nötig) | mittel (Hex-Pakete) | mittel, aber npm-Ökosystem bleibt |
| Typische Anzahl Abhängigkeiten für dieses Projekt | **3–8** | 150–300 (Crates) | 30–60 | wieder npm |
| Langzeitstabilität | Go-1-Kompatibilitätszusage | Editionen sind stabil, Crates wechseln oft | gut | mittel |
| Performance und Speicherbedarf | sehr gut, ca. 20–40 MB RAM | exzellent | gut (BEAM) | gut |
| Echtzeit/WebSocket | Goroutine pro Verbindung, sehr einfach | gut, aber async-Komplexität | hervorragend | gut |
| Deployment | eine statische Datei, kein Runtime | eine statische Datei | Release mit BEAM | Runtime nötig |
| Lernkurve von TS aus | flach | steil | mittel | keine |
| Offizieller Schwachstellen-Scan mit Erreichbarkeitsanalyse | `govulncheck` | `cargo audit` (ohne Erreichbarkeit) | – | – |

**Empfehlung: Go.** Rust wäre noch schneller, bringt aber wieder eine große Abhängigkeitsliste mit, also genau das, was du loswerden willst. Deno/Bun lösen das Lieferkettenproblem nicht.

**Frontend:** Im Browser bleibt JavaScript Pflicht. Go nach WebAssembly erzeugt mehrere MB große Bundles und hat schlechten DOM- und WebRTC-Zugriff. Daher bleibt das Frontend TypeScript, aber **ohne npm-Laufzeit**.

---

## 5. Zielarchitektur

```
                     ┌───────────────────────────────────────────┐
 Browser  ──HTTPS──► │  voxely (Go-Binary, systemd-sandboxed)    │
   │                 │  • statische Seiten + JS/CSS (go:embed)   │
   │                 │  • REST /api/*                            │
   │   ──WSS───────► │  • /ws  (Präsenz, Anrufe, Key-Relay)      │
   │                 │  • LiveKit-Token (HS256, selbst signiert) │
   │                 └──────────────┬────────────────────────────┘
   │                                │ pgx (TLS/Unix-Socket)
   │                                ▼
   │                         PostgreSQL
   │
   └──WebRTC (E2EE-Frames)──► LiveKit-Server (Go-Binary, unverändert)
```

TLS: entweder wie bisher über Nginx/Caddy davor oder direkt in Go über `golang.org/x/crypto/acme/autocert`.

### 5.1 Ersatz für jedes npm-Paket im Backend

| npm-Paket | Ersatz in Go | Aufwand |
|---|---|---|
| express, cors, cookie-parser | `net/http` (`ServeMux` mit Methoden- und Pfadmustern), `http.Cookie`. CORS entfällt bei gleicher Origin | gering |
| helmet | ca. 20 Zeilen Middleware mit festen Headern und strikter CSP | gering |
| express-rate-limit | Token-Bucket pro IP **und** pro Account, ca. 60 Zeilen mit `sync.Mutex` | gering |
| socket.io | `github.com/coder/websocket` (keine eigenen Abhängigkeiten) und ein JSON-Protokoll `{type, data}` mit denselben Event-Namen | mittel |
| prisma, @prisma/adapter-pg, pg | `github.com/jackc/pgx/v5` + handgeschriebenes SQL + eingebettete `.sql`-Migrationen (`embed`) mit ca. 80 Zeilen Migrator. Optional `sqlc` als reines Generator-Werkzeug | mittel |
| prisma-field-encryption | **entfällt** (nur für den toten Chat-Code genutzt). Falls nötig: `crypto/cipher` AES-GCM | – |
| jsonwebtoken + redis | **Opaque Session-Tokens**: 32 Byte Zufall, SHA-256-Hash in Tabelle `sessions`. Widerruf = Zeile löschen. Kein Redis | gering |
| bcryptjs | `golang.org/x/crypto/argon2` (Argon2id). Alte bcrypt-Hashes beim ersten Login mit `x/crypto/bcrypt` prüfen und umhashen | gering |
| livekit-server-sdk | LiveKit-Token = HS256-JWT mit `video`-Grant: ca. 40 Zeilen mit `crypto/hmac` | gering |
| sanitize-html | **entfällt**: Eingaben validieren (Länge, Zeichenklassen), Ausgabe **immer** escapen (`textContent` im Client, `html/template` auf dem Server) | gering |
| dotenv | systemd `EnvironmentFile=` bzw. `os.Getenv` | – |
| vitest, supertest, socket.io-client | `testing`, `net/http/httptest`, WebSocket-Client aus derselben Bibliothek | mittel |

**Endgültige `go.mod`:** `jackc/pgx/v5`, `coder/websocket` und `golang.org/x/crypto`. Mit indirekten Abhängigkeiten (u. a. `x/text`, `x/sync`, `jackc/puddle`) etwa 8 Module, alle mit Prüfsummen in `go.sum` und abgesichert über den öffentlichen Checksum-Server `sum.golang.org`.

### 5.2 Datenbank
Das Schema bleibt fast gleich (User, Friendship, FriendRequest, Room), dazu kommen:
- `sessions(token_hash, user_id, created_at, expires_at, last_seen, user_agent)`
- `room_members` bzw. `room_acl` (für 3.2 und 3.3)
- `user_public_keys` (für E2EE v2, siehe 5.4)

`ChatMessage` wird gelöscht. Die bestehende Postgres-Instanz kann weiterlaufen: Die erste Go-Migration übernimmt die vorhandenen Tabellen unverändert und ändert nur das Nötige.

### 5.3 Authentifizierung
- Session-Cookie: `__Host-session`, `HttpOnly`, `Secure`, `SameSite=Strict`, 14 Tage gleitend, serverseitig widerrufbar.
- Der Token landet **nicht** mehr im Response-Body. Der WebSocket authentifiziert sich über dasselbe Cookie, zusätzlich mit Origin-Prüfung beim Upgrade.
- CSRF: `SameSite=Strict` + Origin/`Sec-Fetch-Site`-Prüfung auf allen zustandsändernden Endpunkten.
- Admin: kein geteiltes Secret mehr, sondern eine `is_admin`-Rolle am Nutzer und Re-Authentifizierung für Löschen und Export.
- Login-Limit pro IP **und** pro Nutzername, mit progressiver Verzögerung.

### 5.4 Echte Ende-zu-Ende-Verschlüsselung (E2EE v2)
Ziel: Der Server sieht **nie** einen Medien-, Chat- oder Dateischlüssel.

1. Jeder Client erzeugt beim Login ein Schlüsselpaar mit **WebCrypto** (X25519 bzw. ECDH P-256). Der private Schlüssel bleibt als *non-extractable* `CryptoKey` in IndexedDB, der öffentliche Schlüssel geht an den Server (`user_public_keys`).
2. Der erste Teilnehmer eines Raums erzeugt den Raum-Schlüssel lokal (`crypto.getRandomValues`, 32 Byte).
3. Tritt jemand bei, „wrappt“ ein vorhandenes Mitglied den Schlüssel für den öffentlichen Schlüssel des Neuen (ECDH → HKDF → AES-GCM) und schickt ihn über `/ws` (`e2ee:key-wrap`). Der Server leitet nur weiter.
4. Verlässt jemand den Raum, erzeugt ein Mitglied einen neuen Schlüssel und verteilt ihn (`ExternalE2EEKeyProvider.setKey(key, index)` mit Key-Index). Ehemalige Teilnehmer können danach nichts mehr entschlüsseln.
5. Chat- und Datei-Payloads werden zusätzlich explizit mit AES-GCM verschlüsselt, bevor sie per `publishData` rausgehen. So hängt die Sicherheit nicht davon ab, ob die LiveKit-Version Daten-Pakete mitverschlüsselt.
6. **Sicherheitsnummern:** Fingerprints der öffentlichen Schlüssel werden im Raum angezeigt und lassen sich vergleichen. Ohne diesen Schritt könnte ein kompromittierter Server falsche öffentliche Schlüssel unterschieben (Man-in-the-Middle).

Eine grundsätzliche Grenze von Web-E2EE bleibt: Der Server liefert auch das JavaScript aus. Gegenmaßnahmen: strikte CSP ohne `unsafe-inline`/`unsafe-eval`, keine Skripte von Drittanbietern, Subresource Integrity, reproduzierbarer Build mit veröffentlichten Hashes. Optional später als PWA/Desktop-App mit signierten Releases.

### 5.5 Frontend: gleiches Design, keine npm-Laufzeit

**Design-Erhalt:** Alle Tailwind-Klassen und `globals.css` sowie `styles/*.css` (ca. 1.600 Zeilen) werden 1:1 übernommen. Die **Tailwind-v4-Standalone-CLI** ist eine einzelne Binärdatei ohne npm. Sie erzeugt aus denselben Klassen dasselbe CSS. Damit bleibt das Aussehen pixelgleich, abgesichert durch Screenshot-Tests (siehe 6).

**Komponenten-Ansatz** (eine der beiden Varianten wählen):

| | **A: Preact, vendored (empfohlen)** | B: Ohne Framework (Web Components) |
|---|---|---|
| Laufzeitcode | `preact` + `preact/hooks` + `@preact/signals` als eine geprüfte Datei im Repo (~15 KB), keine eigenen Abhängigkeiten | 0 Fremdcode |
| Umbau der ca. 60 TSX-Dateien | Größtenteils mechanisch: JSX und Hooks bleiben, Next-spezifisches fällt weg | Kompletter Neubau jeder Komponente |
| Aufwand | ca. 3–4 Wochen | ca. 6–8 Wochen |
| Updates | Preact ist API-stabil; Updates von Hand und selten | keine |

Ersatz der übrigen Frontend-Pakete:

| npm-Paket | Ersatz |
|---|---|
| next (Routing, SSR) | Go liefert pro Route eine kleine HTML-Shell aus (`/`, `/login`, `/register`, `/dashboard`, `/room/{id}`, `/settings`, `/admin`); clientseitiges Mini-Routing nach Bedarf. SSR ist nicht nötig |
| react, react-dom | Preact (A) oder Web Components (B) |
| zustand | `@preact/signals` bzw. ein Store mit ca. 40 Zeilen auf Basis von `EventTarget` |
| framer-motion (5 Dateien, v. a. `voxy.tsx`) | CSS-Transitions/Keyframes + **Web Animations API** (`element.animate()`); Federphysik als kleine Funktion mit ca. 30 Zeilen |
| lucide-react | Benötigte Icons als SVG-Sprite (`icons.svg`, ISC-Lizenz beachten) |
| react-hot-toast | eigene Toast-Komponente, ca. 60 Zeilen |
| socket.io-client | nativer `WebSocket` + Reconnect mit Backoff + gleiche Event-Namen, ca. 100 Zeilen |
| isomorphic-dompurify | **entfällt**: Nachrichten werden ausschließlich per `textContent` bzw. als JSX-Text gerendert. Links erzeugt der Code über `createElement('a')` mit `rel="noopener noreferrer"` und erlaubt nur `https:` |
| clsx, tailwind-merge | `cn()` mit ca. 10 Zeilen (Klassen-Konflikte vermeiden, statt sie zur Laufzeit zu mergen) |
| sharp | **entfällt** (Bildoptimierung von Next). Icons liegen schon in den passenden Größen vor |
| @livekit/components-react / -core / -styles | Die genutzten Hooks (`useTracks`, `useChat`, `useLocalParticipant`, `useTrackToggle`, `useMediaDeviceSelect`, `useConnectionState`, `useRoomContext`) als eigene dünne Hooks direkt auf `livekit-client` nachbauen. Das benötigte CSS aus `livekit.css` übernehmen |
| livekit-client | **bleibt**, als vendored ESM-Bundle mit SHA-256 im Repo (WebRTC-Signalisierung und das LiveKit-Protokoll selbst nachzubauen wäre unverhältnismäßig) |
| @shiguredo/rnnoise-wasm, @livekit/track-processors | **bleiben optional** als vendored Dateien (WASM/Modelle); werden lazy geladen wie heute |
| eslint, vitest, testing-library, jsdom | TypeScript-Typprüfung (`tsc --noEmit`) als **reines CI-Werkzeug**; Logik-Tests mit `node --test` oder als Browser-Tests im E2E-Lauf |

**Build:** `esbuild` (eine Go-Binärdatei) bündelt TS/TSX nach `dist/`, die Tailwind-CLI erzeugt `app.css`. Go bettet beides per `//go:embed` ein. Ergebnis ist **eine** auslieferbare Datei.

„Vendored“ heißt: Die Datei liegt im Repo unter `web/vendor/`, ihr SHA-256 steht in `web/vendor/CHECKSUMS`, die CI prüft ihn, und aktualisiert wird nur bewusst per Skript (`make vendor-update`) mit sichtbarem Diff. Install-Skripte laufen nie.

---

## 6. Automatisierte Pipeline (neu)

**Grundsätze:** keine automatischen Merges von Abhängigkeiten; alles Externe ist per Hash gepinnt; der Produktionsserver baut nichts selbst.

```
PR / Push ──► CI ──────────────────────────────────────────────────────────┐
             ├─ go vet ./... · staticcheck · govulncheck ./...              │
             ├─ go test -race -cover ./...  (inkl. Postgres-Service)        │
             ├─ Tools laden: esbuild, tailwindcss, tsc → SHA-256 prüfen     │
             ├─ tsc --noEmit (Typcheck Frontend)                            │
             ├─ Vendor-Checksummen prüfen                                   │
             ├─ Build: CGO_ENABLED=0 go build -trimpath -ldflags="-s -w"    │
             └─ E2E + Screenshot-Vergleich (Playwright im gepinnten        │
                Container, nur CI) gegen Baseline-Bilder der Next-App       │
                                                                            ▼
Tag vX.Y.Z ──► Release: Binary + SHA256SUMS (+ optional Signatur via
               Sigstore/cosign oder minisign) als GitHub-Release-Artefakt
                                                                            ▼
Deploy (Action per SSH oder Pull-Timer auf dem Server):
  Binary laden → Hash prüfen → nach /opt/voxely/releases/vX.Y.Z →
  Symlink umstellen → systemctl restart → /health prüfen →
  bei Fehler: Symlink zurück auf vorherige Version (automatisches Rollback)
```

- **Dependabot:** nur noch für `gomod` und `github-actions`. PRs werden **nicht** automatisch gemerged.
- **Wöchentlicher Sicherheitsjob:** `govulncheck` auf `main` sowie eine Prüfung der Go-Version und der Vendor-Dateien auf neue Releases. Findet er etwas, **öffnet er ein Issue**; Mergen bleibt eine manuelle Entscheidung, die ca. 5 Minuten dauert.
- **Actions** werden per Commit-SHA gepinnt und `permissions:` minimal gesetzt (`contents: read`).
- **Go-Updates:** `toolchain`-Zeile in `go.mod` anheben; Dependabot meldet neue Versionen.

**Server-Härtung (systemd-Unit):** `DynamicUser=yes`, `ProtectSystem=strict`, `ProtectHome=yes`, `NoNewPrivileges=yes`, `PrivateTmp=yes`, `MemoryDenyWriteExecute=yes`, `RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX`, `CapabilityBoundingSet=` (leer), `SystemCallFilter=@system-service`. Secrets per `LoadCredential=`.

**Performance (erwartet):** ein Go-Prozess mit ca. 20–40 MB RAM statt Node (Next + Express zusammen meist 300–600 MB), Kaltstart unter 50 ms, Präsenz-Maps hinter `sync.RWMutex`. Freundeslisten werden pro Verbindung gecacht und bei Änderungen invalidiert, statt bei jedem Event die DB abzufragen.

---

## 7. Migrationsphasen

Die Umstellung erfolgt schrittweise nach dem „Strangler“-Prinzip: Die alte App bleibt nutzbar, bis die neue gleichwertig ist.

| Phase | Inhalt | Ergebnis | Aufwand (eine Person) |
|---|---|---|---|
| **0** | Sofortmaßnahmen aus Abschnitt 3 im bestehenden Code | Akute Lücken zu, Pipeline nicht mehr selbst-mergend | 1–3 Tage |
| **1** | Baseline: Playwright-Screenshots aller Seiten und Zustände (hell/dunkel, mobil/desktop) der aktuellen App + API-Vertrag (Endpunkte, Payloads, WS-Events) als Testfälle festhalten | Referenz für Funktions- und Design-Parität | 2–4 Tage |
| **2** | Go-Backend: HTTP, Sessions, Freunde, Admin, LiveKit-Token, `/ws`, Präsenz, Anrufe, offene Räume, Raum-ACL. Tests aus `security.test.ts`/`socket.test.ts` nach Go portieren | Neues Backend läuft parallel auf anderem Port | 2–3 Wochen |
| **3** | Frontend-Port Seite für Seite: Login/Register → Dashboard → Settings → Raum → Maskottchen/Tutorial. Socket.IO-Client gegen WS-Client tauschen | Screenshot-Tests grün | 3–4 Wochen (A) / 6–8 Wochen (B) |
| **4** | E2EE v2 (5.4) inkl. Key-Rotation und Sicherheitsnummern | Server kennt keine Schlüssel mehr | 1–2 Wochen |
| **5** | Neue Pipeline, systemd-Unit, Datenbank-Migration, Umstellung, Rückbau von Node, Redis und Nginx (optional) | Ein Binary in Produktion | ca. 1 Woche |

**Datenübernahme:** Nutzer und Freundschaften bleiben in Postgres. Passwort-Hashes (bcrypt) werden beim nächsten Login transparent auf Argon2id umgestellt. Bestehende JWTs werden ungültig, also melden sich alle einmal neu an.

---

## 8. Offene Entscheidungen

1. **Frontend-Variante A (Preact vendored) oder B (ohne Framework)?** A ist etwa doppelt so schnell umgesetzt, bringt aber eine kleine, sehr stabile Fremddatei mit.
2. **TLS:** weiter Nginx/Caddy davor oder direkt in Go (`autocert`)?
3. **Eigener LiveKit-Server** bleibt Voraussetzung. Läuft er auf demselben Host? (Betrifft systemd-Setup und Firewall.)
4. **Admin-Seite:** ins Haupt-Binary oder als separates, nur intern erreichbares Kommando (`voxely admin export <user>`)? Letzteres verkleinert die Angriffsfläche.
5. **Chatverlauf:** Bleibt der Chat flüchtig (wie heute faktisch über LiveKit) oder soll es einen E2EE-verschlüsselten Verlauf geben? Dann würde der Server nur Ciphertext speichern.
