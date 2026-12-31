# Voxely

Sichere Echtzeit-Kommunikation für Audio, Video, Bildschirmfreigabe und Text – mit
Ende-zu-Ende-Verschlüsselung auch in Gruppen, Chat und PWA-Unterstützung.

Voxely ist **ein einzelnes Go-Programm** (API, Echtzeit-Hub, Frontend, automatisches HTTPS),
das neben PostgreSQL und einem eigenen LiveKit-Server auf demselben Host läuft.
Kein Node.js, kein Docker, kein nginx und kein Redis im Betrieb.

Architektur, Protokolle und Sicherheitsmodell: [ARCHITECTURE.md](./ARCHITECTURE.md) ·
Betrieb und Wartung: [BETRIEB.md](./BETRIEB.md)

---

## Funktionen

* **Ende-zu-Ende-Verschlüsselung für alle Teilnehmer:** Audio, Video, Bildschirm, Chat und
  Dateien werden im Browser verschlüsselt. Jedes Gerät hat ein eigenes Schlüsselpaar, der
  Raumschlüssel wird pro Teilnehmer verschlüsselt verteilt und rotiert, sobald jemand den Raum
  verlässt. Der Server sieht nie einen Raumschlüssel. Sicherheitsnummern im Raum (Schild-Symbol)
  erlauben den Abgleich gegen Man-in-the-Middle.
* **Chat:** In Räumen und Anrufen existieren Nachrichten nur im Speicher der Teilnehmer. Freunde
  (1:1) und Gruppen haben einen dauerhaften Chat, den der Server nur Ende-zu-Ende-verschlüsselt
  speichert, mit Karten wie Umfrage, Terminfindung (`/when`), Event und Checkliste. Dazu
  Emoji-Reaktionen, Tipp-Anzeige, Lesebestätigungen (abschaltbar) und selbstlöschende Nachrichten
  (pro Chat: 24 Stunden, 7, 30 oder 90 Tage). Angefangener Text bleibt beim Wechsel des Chats stehen
  (nur im Speicher, bis Voxely neu geladen wird). Jeder Chat darf auf dem Server 100 MB belegen; die
  Einstellungen zeigen, wie voll er ist, und löschen auf Wunsch Älteres.
* **Sicherheitsnummern pro Freund:** Einmal verglichen, warnt die App, wenn sich der Schlüssel des
  Freundes ändert, und sendet bis zur Prüfung nichts.
* **Zero Knowledge pro Chat:** Auf Wunsch liegen die Nachrichten nur auf den Geräten der
  Beteiligten. Ist jemand offline, wartet eine Nachricht verschlüsselt auf dem Server, bis alle sie
  haben, höchstens 30 Tage, und wird dann gelöscht. Chats lassen sich als Backup (auch mit Passwort) oder Text
  exportieren und auf einem Gerät wieder importieren.
* **Freunde, Anrufe, Einladungen:** Freundesliste mit Online-Status, Direktanrufe,
  Raumeinladungen. Freunde lassen sich auch anrufen, wenn sie offline sind (per Push).
  Eine Anrufliste zeigt verpasste Anrufe der letzten 30 Tage. Mit dem Status „Do not disturb“
  klingelt nichts und es kommt kein Push.
* **Gäste ohne Konto:** Wer in einem Raum oder Anruf ist, kann per Link Gäste dazuholen. Jeder Link
  gilt für eine Person, einmal und nur während des Anrufs. Gäste geben nur einen Namen an, auf dem
  Server wird nichts über sie gespeichert. In Gruppen sind sie nur im Anruf, nicht im Gruppenchat. Das Admin-Panel zeigt nur die Anzahl pro Tag.
* **Push-Benachrichtigungen (Web Push):** Anrufe, Raumeinladungen und Freundschaftsanfragen
  erreichen das Gerät auch bei geschlossener App. Anrufe lassen sich direkt in der Benachrichtigung
  annehmen oder ablehnen, wo der Browser Knöpfe zeigt (nicht auf dem iPhone). Ungelesene Nachrichten stehen als Zahl im
  Tab-Titel und am Icon der installierten App, soweit das System es kann. Der Inhalt wird für das Gerät verschlüsselt
  (RFC 8291), kein Fremddienst außer dem Push-Dienst des Browsers. Auf dem iPhone/iPad nur,
  wenn Voxely zum Home-Bildschirm hinzugefügt wurde (iOS 16.4+).
* **Konto:** Passwort ändern (beendet alle anderen Sitzungen), angemeldete Geräte sehen und
  einzeln abmelden. Passwort vergessen: Ein Admin erzeugt einen einmaligen Reset-Link (Admin-Panel oder
  `voxely-admin users reset-password <name>`, 24 Stunden gültig). Frühere Gruppennachrichten sind
  danach für dieses Konto nicht mehr lesbar, sie waren für das alte Passwort verschlüsselt.
* **Einladungscodes von Nutzern:** Vom Admin freigeschaltete Nutzer erzeugen einmalig nutzbare,
  ablaufende Codes für Freunde; wer wen eingeladen hat, sieht der Admin mit `voxely-admin`.
* **Medien:** WebRTC über LiveKit, Rauschunterdrückung, virtuelle Hintergründe (lokal, MediaPipe),
  Raumklang (Stimmen kommen aus der Richtung der Kachel) und Lautstärke-Ausgleich (leise und laute
  Personen gleich laut; der Lautstärkeregler gilt dann für alle, pro Person bleibt „Mute for me“); beides unter
  Einstellungen → Devices → Speaker → Advanced.
* **Bildschirmfreigabe:** Im Menü neben „Share screen“ steht, worauf es ankommt: „Text and details“
  (Standard, möglichst scharf, Bildrate und Auflösung wählbar) oder „Games and video“ (1080p mit
  60 fps in H.264, das Grafikkarten selbst kodieren können; bei Engpässen wird das Bild weicher statt ruckelig).
* **Push-to-Talk:** Mikrofon nur an, solange eine frei wählbare Taste (Standard: Leertaste) gedrückt
  ist. Standardmäßig aus; einstellbar unter Devices → Microphone und im Mikrofon-Menü im Anruf.
  Wirkt nur, solange das Voxely-Fenster den Fokus hat.
* **PWA:** installierbar auf Desktop und Mobilgeräten. Im Anruf bleibt der Bildschirm von Handys und
  Tablets an, solange Voxely im Vordergrund ist.
* **Interne Administration:** `voxely-admin` auf dem Server (Benutzer auflisten, exportieren,
  löschen, abmelden, Einladungsrecht und Admin-Recht vergeben).
* **Admin-Panel:** Für freigeschaltete Nutzer (`voxely-admin admins allow <name>`) zeigt `/admin`
  Serverlast, Dienste, Nutzung, Kontenentwicklung und die Nutzerliste. Dort lassen sich Konten
  exportieren, abmelden und löschen, das Einladungsrecht vergeben und Updates einspielen
  (nur offizielle, neuere Releases mit Prüfsumme und automatischem Rollback).

---

## Server einrichten (Produktion)

Voraussetzungen: Debian 12+/Ubuntu 22.04+ (amd64 oder arm64), root-Zugang, eine Domain, deren
A/AAAA-Eintrag auf den Server zeigt.

**Ports 80/443:** Ist der Server nur für Voxely da, bedient Voxely 80/443 selbst (automatisches
HTTPS). Liefert nginx dort schon andere Seiten aus, erkennen die Skripte das: nginx und dessen
Seiten bleiben unangetastet, Voxely läuft auf `127.0.0.1:8080` hinter einer eigenen nginx-Site
(`/etc/nginx/sites-available/voxely`), das Zertifikat holt certbot (erzwingen mit `--behind-nginx`).

### Umzug von der alten Node/Docker-Version (Konten bleiben erhalten)

Läuft auf dem Server noch die alte Version, ersetzt **ein** Skript die Schritte 1 und 3: es
sichert die alte Datenbank, entfernt die alte Installation, richtet alles neu ein und übernimmt
die Konten. Zuerst das Release herunterladen (Schritt 2), dann:

```bash
sudo ./deploy/migrate-from-legacy.sh --export-only --app-dir /pfad/zum/alten/voxely
```

(Probelauf: exportiert nur und zeigt, wie viele Konten übernommen würden – ändert nichts.)

```bash
sudo ./deploy/migrate-from-legacy.sh --domain voxely.example.com --email admin@example.com --binary ./voxely-linux-amd64 --app-dir /pfad/zum/alten/voxely
```

* **Übernommen:** Benutzer-ID, Name, Passwort, Avatarfarbe, Freundschaften, offene
  Freundschaftsanfragen, die Einladungscodes aus der alten `backend/.env`.
* **Passwörter:** Die alten bcrypt-Hashes werden übernommen; beim ersten Login prüft Voxely das
  Passwort und speichert es dann als Argon2id. Niemand muss ein neues Passwort setzen.
* **Einmal neu anmelden:** alte Sitzungen gelten nicht mehr – Name und Passwort bleiben gleich.
* **Nicht übernommen:** Chatverlauf (die neue Version speichert keinen Chat) und alte Raum-Links.
* **Namen, die sich nur in Groß-/Kleinschreibung unterscheiden** („Kevin“/„kevin“): das ältere
  Konto behält den Namen, das jüngere heißt danach z. B. `kevin-2`. Das Skript listet das auf.
* Vollständige Sicherung der alten Datenbank und der Bericht liegen unter
  `/root/voxely-migration-<Zeitpunkt>/`. Bricht etwas nach dem Entfernen ab, nennt das Skript
  die Befehle zum Fortsetzen (`--import <Ordner>` ist beliebig oft wiederholbar).

### 1. Alte Installation entfernen (ohne Datenübernahme)

```bash
sudo ./deploy/cleanup-legacy.sh --app-dir /pfad/zum/alten/voxely
```

Entfernt die pm2-Prozesse der alten App, Docker-Container und -Volumes (`voxely-postgres`,
`voxely-redis`, `voxely-livekit`, **inklusive der alten Datenbank**), die nginx-Site `voxely`,
alte Cron-Einträge und Firewall-Regeln und auf Wunsch das alte Verzeichnis. Andere
Docker-Container und pm2-Apps bleiben. Gibt es weitere nginx-Seiten, laufen nginx, certbot und
alle Zertifikate weiter; sonst werden nginx gestoppt und das alte Zertifikat gelöscht.
Fragt vorher nach (`delete` eintippen).

### 2. Release herunterladen

Von der GitHub-Release-Seite `voxely-linux-amd64` (bzw. `-arm64`), `voxely-deploy.tar.gz` und
`SHA256SUMS` herunterladen, dann prüfen und entpacken:

```bash
sha256sum -c --ignore-missing SHA256SUMS
```

```bash
gh attestation verify voxely-linux-amd64 --repo strkev/voxely
```

```bash
tar -xzf voxely-deploy.tar.gz
```

(Alternativ selbst bauen: `make release`, siehe unten.)

### 3. Einrichten

```bash
sudo ./deploy/setup-server.sh --domain voxely.example.com --email admin@example.com --binary ./voxely-linux-amd64
```

Das Skript installiert und konfiguriert (idempotent, kann erneut ausgeführt werden):

1. PostgreSQL lokal, Zugriff nur über den Unix-Socket (Peer-Auth, kein Datenbank-Passwort).
2. LiveKit in der gepinnten Version (SHA-256 geprüft), Signalisierung nur auf `127.0.0.1`.
3. Voxely nach `/usr/local/bin/voxely`, Konfiguration in `/etc/voxely/voxely.env`.
4. Gehärtete systemd-Units `voxely` und `livekit`.
5. Firewall (ufw): SSH (alle Ports, auf denen `sshd` lauscht – nicht nur 22), 80, 443, 7881/tcp,
   443/udp. War ufw vorher aus, nennt das Skript Ports, die ab jetzt gesperrt sind
   (von Docker veröffentlichte Ports umgehen ufw und bleiben erreichbar).
6. Nur hinter nginx: nginx-Site `voxely` (Reverse Proxy inkl. WebSockets) und Zertifikat per certbot.
7. `voxely-admin` und `voxely-update`.

Das TLS-Zertifikat holt Voxely beim ersten HTTPS-Aufruf selbst von Let's Encrypt (hinter nginx:
certbot, Erneuerung über `certbot.timer`). Am Ende wird
der **Einladungscode** ausgegeben (zufällig erzeugt; eigener mit `--invite-code`, offene
Registrierung mit `--open-registration`).

### Betrieb

Alle Befehle für Wartung und Betrieb – Status, Logs, Herunterfahren/Deaktivieren/Starten,
Updates, Backup und Wiederherstellung, Benutzerverwaltung, komplettes Entfernen – stehen in
**[BETRIEB.md](./BETRIEB.md)**. Die wichtigsten:

| Aufgabe | Befehl |
|---|---|
| Status | `systemctl status voxely livekit` |
| Logs | `journalctl -u voxely -f` |
| Update (mit Healthcheck + automatischem Rollback) | `sudo ./deploy/update.sh --binary ./voxely-linux-amd64` |
| Benutzer auflisten | `sudo voxely-admin users list` |
| Datenbank-Backup | `sudo -u postgres pg_dump -Fc voxely > voxely-$(date +%F).dump` |

### Automatisches Deployment (optional)

`.github/workflows/deploy.yml` spielt ein Release manuell per „Run workflow“ auf den Server ein
(Prüfsumme und Build-Provenance werden vorher verifiziert). Einrichtung – Secrets, Environment
`production` mit Reviewern und die eingeschränkte sudoers-Regel – steht oben in der Workflow-Datei.

---

## Konfiguration

`/etc/voxely/voxely.env` (bzw. `.env.development` lokal):

| Variable | Standard | Bedeutung |
|---|---|---|
| `VOXELY_ENV` | `production` | `production` oder `development` |
| `VOXELY_DOMAIN` | – | Domain; aktiviert HTTPS auf :443 mit Let's Encrypt und Redirect auf :80 |
| `VOXELY_ACME_EMAIL` | – | Kontakt für Let's Encrypt |
| `VOXELY_TLS_CACHE_DIR` | `/var/lib/voxely/acme` | Zertifikatsspeicher |
| `VOXELY_HTTP_ADDR` | `127.0.0.1:8080` | HTTP-Adresse ohne `VOXELY_DOMAIN` (Entwicklung / eigener Proxy) |
| `VOXELY_PUBLIC_ORIGIN` | `https://$VOXELY_DOMAIN` | Öffentliche URL (CSRF-/Origin-Prüfung) |
| `VOXELY_TRUST_PROXY` | `false` | `X-Forwarded-For` vertrauen (nur hinter eigenem Proxy) |
| `VOXELY_SESSION_TTL` | `336h` (14 Tage) | Gültigkeit einer Sitzung |
| `DATABASE_URL` | – | PostgreSQL-URL |
| `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | – | Müssen zu `/etc/livekit/livekit.yaml` passen (Secret ≥ 32 Zeichen) |
| `LIVEKIT_INTERNAL_URL` | `http://127.0.0.1:7880` | LiveKit-Signalisierung (wird unter `/rtc` durchgereicht) |
| `LIVEKIT_PUBLIC_URL` | aus Origin abgeleitet | Nur setzen, wenn LiveKit unter einer anderen URL erreichbar ist |
| `INVITE_CODES` | leer | Kommagetrennte Einladungscodes; leer = offene Registrierung. Einladungscodes von Nutzern werden zusätzlich immer akzeptiert ([BETRIEB.md](BETRIEB.md#einladungen)) |
| `VOXELY_INVITE_TTL` | `168h` (7 Tage) | Gültigkeit eines Nutzer-Einladungscodes (1h–2160h) |
| `VOXELY_INVITE_MAX_OPEN` | `5` | Maximal offene Codes pro Nutzer (1–100) |
| `VOXELY_WEB_DIR` | – | Nur Entwicklung: Frontend von der Platte statt aus dem Binary |

---

## Entwicklung

Benötigt: Go (Version in `go.mod`), PostgreSQL, `livekit-server`, `esbuild` und `tailwindcss`
in den Versionen aus [deploy/versions.env](./deploy/versions.env) (macOS: `brew install go
postgresql livekit esbuild tailwindcss`; Linux x64: `make tools`).

```bash
make dev
```

Startet LiveKit und Voxely auf http://localhost:8080 und baut das Frontend bei Änderungen neu.
Beim ersten Start wird `.env.development` angelegt – dort ggf. `DATABASE_URL` anpassen.

| Befehl | Zweck |
|---|---|
| `make` | Frontend + Binary für diesen Rechner (`bin/voxely`) |
| `make test` | Go-Tests; Integrationstest mit `VOXELY_TEST_DATABASE_URL=postgres://…` (löscht diese DB!) |
| `make test-web` | Frontend-Tests in Node: Verschlüsselung (Konto, Gruppenchat, Anruf-Schlüssel) gegen einen nachgebauten, auch böswilligen Server, Lautstärke-Ausgleich |
| `make test-e2e` | Ganze Anrufe in echten Browsern: Ton, Gruppen- und 1:1-Chat, Zero Knowledge, Export und Import, Reaktionen, Lesebestätigungen, Entwürfe, Chatwechsel, Ungelesen-Zähler, Benachrichtigungsknöpfe, Speicheranzeige, Push-to-Talk, Dateien, Gäste, eingefrorener Tab, Lautstärke, Passwort-Reset, Medienserver weg. Braucht Chrome, `livekit-server` und `VOXELY_E2E_DATABASE_URL=postgres://…` (eigene Test-DB) |
| `make check` | `go vet`, staticcheck, govulncheck, TypeScript-Typprüfung |
| `make release` | Linux amd64/arm64-Binaries + `SHA256SUMS` in `bin/` |

### Frontend-Abhängigkeiten

Es gibt kein `npm install`. Die Pakete liegen versioniert in `web/vendor/pkgs`, jede Datei ist in
`web/vendor/CHECKSUMS` erfasst und wird vor jedem Build geprüft. Ein Update ist bewusst manuell:
neue Version herunterladen, Änderungen lesen, Dateien ersetzen, dann

```bash
cd web && find vendor/pkgs public/vendor public/fonts -type f | LC_ALL=C sort | xargs shasum -a 256 > vendor/CHECKSUMS
```

Eine Datei weicht vom Original ab: `livekit-client.esm.mjs` (2.26.3) kennzeichnet verschlüsselte
Datenpakete beim Senden nicht, dadurch würde der Empfänger jede Datei ablehnen. Die ergänzte Zeile
(Kommentar „Voxely: from upstream“) ist bei LiveKit schon eingebaut (livekit/client-sdk-js, PR 2362),
aber noch nicht veröffentlicht. Beim nächsten Update prüfen, ob sie noch nötig ist.

Nach einem LiveKit-Update `make test-web` und `make test-e2e` laufen lassen: Sie prüfen auch die
Verschlüsselung und den Dateiversand mit der echten Bibliothek.

### CI / Releases

* `ci.yml` – bei Push/PR: gepinnte Tools (Prüfsumme), Vendor-Prüfung, Build, Frontend-Tests, Typprüfung,
  vet, staticcheck, govulncheck, Tests gegen PostgreSQL, Browser-Tests ganzer Anrufe, shellcheck.
* `release.yml` – bei Tag `v*`: Binaries, `voxely-deploy.tar.gz`, `SHA256SUMS`, Build-Attestierung.
* `deploy.yml` – manuell, siehe oben.
* Dependabot öffnet nur Pull Requests (Go-Module, Actions); gemergt wird von Hand. Auto-Merge
  ist in den Repository-Einstellungen ausgeschaltet.

---

## Lizenz

Proprietäres Projekt. Alle Rechte vorbehalten.
