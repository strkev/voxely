# Voxely – Projektdokumentation

Überblick über Tech-Stack, Aufbau, Sicherheit, Daten und Betrieb von **Voxely**.
Details: [ARCHITECTURE.md](./ARCHITECTURE.md), Einrichtung: [README.md](./README.md).

## 1. Tech-Stack

**Server** (ein Binary `voxely`)
- **Sprache:** Go, nur Standardbibliothek plus pgx (PostgreSQL), coder/websocket, x/crypto
- **Datenbank:** PostgreSQL, lokal über Unix-Socket
- **Echtzeit:** eigener WebSocket-Hub (Präsenz, Anrufe, Raum-Mitglieder, Schlüsselverteilung)
- **Medien:** eigener LiveKit-Server (WebRTC-SFU) auf demselben Host
- **HTTPS:** direkt in Voxely (Let's Encrypt, automatische Verlängerung)

**Frontend** (im Binary eingebettet)
- **Framework:** Preact (React-kompatibel), TypeScript
- **Styling:** Tailwind CSS v4
- **Medien:** livekit-client mit Ende-zu-Ende-Verschlüsselung
- **PWA:** installierbar, Service Worker
- **Build:** esbuild + Tailwind-CLI; Fremdpakete versioniert und per Prüfsumme gesichert

Entfallen gegenüber der früheren Version: Node.js, Next.js, Express, Prisma, Socket.IO, Redis,
Docker, nginx, certbot, pm2.

## 2. Seiten und Komponenten

**Seiten**
- `/` – Startseite
- `/login`, `/register` – Anmeldung, Registrierung mit Einladungscode
- `/dashboard` – Freunde hinzufügen, Gruppen, offene Räume von Freunden, Raum anlegen (kein Beitritt per Code oder Link: Zugang nur über Einladung, Anruf oder einen geöffneten Raum eines Freundes)
- `/room/<id>` – Audio/Video, Bildschirmfreigabe, verschlüsselter Chat und Dateien
- Einstellungen (Profil, Audio/Video, Qualität, Konto) als Dialog über das Benutzermenü, keine eigene Seite

**Wichtige Komponenten**
- `AuthProvider` – Sitzung prüfen (Cookie), Abmeldung bei Sitzungsende
- `FriendsProvider` / `FriendsSidebar` – Freunde, Online-Status, Einladungen
- `ChatSidebar` – verschlüsselter Chat (flüchtig in Räumen, dauerhaft in Gruppen und mit Freunden)
- `DirectChatPanel` – 1:1-Chat mit eigener Topbar; `ChatPrivacy` – Zero Knowledge, Löschfrist, Export, Import
- `ChatStorage` – Speicheranzeige und Löschen von Älterem; `ContactSafety` – Sicherheitsnummer pro Freund
- `EncryptionInfoModal` – Sicherheitsnummern der Raumteilnehmer
- `voxy.tsx` / `TutorialSpotlight` – Maskottchen und geführte Tour

## 3. Sicherheit

- **Ende-zu-Ende-Verschlüsselung** für Audio, Video, Bildschirm, Chat und Dateien – auch mit
  mehreren Teilnehmern. Raumschlüssel werden nur zwischen den Geräten ausgetauscht und beim
  Verlassen eines Teilnehmers erneuert. Sicherheitsnummern zum Gegenprüfen.
- **Chatverlauf nur verschlüsselt auf dem Server** (Gruppen, Freunde), mit Zero Knowledge nur auf
  den Geräten; der Chat anderer Räume wird nicht gespeichert.
- **Passwörter:** Argon2id (übernommene alte bcrypt-Passwörter werden beim ersten Login umgestellt).
- **Konto löschen** nur mit Passwort; Anrufe können nur angenommen werden, solange sie klingeln.
- **Sitzungen:** zufälliges Token im `HttpOnly`-Cookie, in der Datenbank nur als Hash; sofort
  widerrufbar.
- **Web-Schutz:** strikte Content-Security-Policy, CSRF-Schutz über Origin-Prüfung, HSTS.
- **Rate-Limits** für Login, Registrierung, Anfragen, Räume und Tokens.
- **Betrieb:** gehärtete systemd-Dienste, Datenbank und LiveKit-API nicht aus dem Netz erreichbar,
  Firewall.
- **Lieferkette:** gepinnte und geprüfte Abhängigkeiten, signierte Releases, keine automatischen
  Dependency-Merges.

## 4. Datenmodell

PostgreSQL speichert nur, was dauerhaft nötig ist:
- **users** – Name, Passwort-Hash, Avatarfarbe
- **sessions** – Hash des Sitzungstokens, Ablaufzeit
- **friendships**, **friend_requests**
- **rooms**, **room_access** – Räume und wer sie betreten darf (Eingeladene, Angerufene)

- **chat_messages**, **chat_epochs**, **chat_epoch_keys**, **chat_card_responses** – Chats von Gruppen und
  Freunden, nur als Chiffretext (höchstens 100 MB pro Chat)

Ungenutzte Räume (30 Tage) und abgelaufene Sitzungen werden automatisch
gelöscht.

## 5. Betrieb und Verwaltung

**Dienste (systemd)**
- `voxely` – Webanwendung, API, Echtzeit, HTTPS
- `livekit` – Medienserver
- `postgresql` – Datenbank

**Befehle**
- Einrichten: `sudo ./deploy/setup-server.sh --domain … --email …`
- Update: `sudo ./deploy/update.sh --binary ./voxely-linux-amd64`
- Logs: `journalctl -u voxely -f`
- Verwaltung: `sudo voxely-admin users list | users export | users delete | users logout`
- Umzug von der alten Version mit allen Konten: `sudo ./deploy/migrate-from-legacy.sh --domain … --email … --binary …`
- Alte Installation ohne Datenübernahme entfernen: `sudo ./deploy/cleanup-legacy.sh`

---
*Voxely – Sicher. Minimalistisch. Echtzeit.*
