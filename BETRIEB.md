# Voxely – Betrieb und Wartung

Befehle für den laufenden Server. Einrichtung und Umzug stehen in der [README](./README.md).
Alle Befehle als root bzw. mit `sudo` auf dem Server.

## Überblick: was wo liegt

| Was | Wo |
|---|---|
| Programm | `/usr/local/bin/voxely` (vorherige Version nach einem Update: `voxely.prev`) |
| LiveKit | `/usr/local/bin/livekit-server` |
| Konfiguration | `/etc/voxely/voxely.env`, `/etc/livekit/livekit.yaml` (enthalten Secrets) |
| Dienste | `voxely`, `livekit` (systemd) |
| Datenbank | PostgreSQL lokal, Datenbank und Rolle `voxely` (nur Unix-Socket) |
| Zertifikat | ohne nginx: `/var/lib/voxely/acme` (automatisch) · hinter nginx: certbot |
| nginx-Site (nur hinter nginx) | `/etc/nginx/sites-available/voxely` |
| Werkzeuge | `voxely-admin` (Benutzer), `voxely-update` (Updates) |

In der Datenbank liegen Konten, Freundschaften, Anfragen, Sitzungen, Gruppen und die Chats von
Gruppen und Freunden, diese nur Ende-zu-Ende-verschlüsselt. In Chats mit Zero Knowledge liegen
dort nur Nachrichten, die noch nicht alle empfangen haben, höchstens 30 Tage. Ein Chat belegt
höchstens 100 MB; dann müssen seine Mitglieder Älteres löschen. Medien, Dateien und der Chat anderer
Räume werden nie gespeichert.

---

## Status und Logs

```bash
systemctl status voxely livekit
```
```bash
journalctl -u voxely -f
```
```bash
journalctl -u livekit -f
```
```bash
journalctl -u voxely --since "1 hour ago"
```
```bash
voxely healthcheck && echo OK
```
```bash
voxely version
```

---

## Herunterfahren, deaktivieren, wieder starten

| Aufgabe | Befehl |
|---|---|
| Anhalten (startet nach Neustart des Servers wieder) | `sudo systemctl stop voxely livekit` |
| Starten | `sudo systemctl start livekit voxely` |
| Neu starten (z. B. nach Änderung der `voxely.env`) | `sudo systemctl restart voxely` |
| **Deaktivieren** (bleibt aus, auch nach Neustart) | `sudo systemctl disable --now voxely livekit` |
| **Nach Deaktivierung wieder einschalten** | `sudo systemctl enable --now livekit voxely` |

Hinter nginx zeigt die Domain bei angehaltenem Voxely „502 Bad Gateway“. Die anderen Seiten
laufen normal weiter. Soll nginx die Domain währenddessen gar nicht ausliefern:

```bash
sudo rm /etc/nginx/sites-enabled/voxely && sudo systemctl reload nginx
```

Wieder einschalten:

```bash
sudo ln -s /etc/nginx/sites-available/voxely /etc/nginx/sites-enabled/voxely && sudo nginx -t && sudo systemctl reload nginx
```

---

## Updates

### Aus dem Admin-Panel (empfohlen)

Das Panel prüft alle 6 Stunden (und auf Knopfdruck „Check now“), ob es auf GitHub ein neueres
Release gibt. Ist eins da, startet **Update to vX.Y.Z** (mit dem eigenen Passwort bestätigt) das
Update auf dem Server. Den Fortschritt zeigt das Panel an.

Dahinter steckt ein kleiner Root-Helfer, denn Voxely selbst läuft ohne Rechte und kann sich nicht
selbst ersetzen. Voxely legt nur eine Anfrage in `/var/lib/voxely/update/` ab. Die systemd-Unit
`voxely-updater.path` startet daraufhin `voxely-self-update`. Das Skript

* installiert **nur das neueste offizielle Release** von GitHub und nur, wenn es neuer ist (kein Downgrade),
* prüft `SHA256SUMS` (und die Build-Attestation, falls die GitHub-CLI `gh` installiert ist),
* übernimmt Hilfsskripte und systemd-Units aus dem Release,
* spielt das Binary mit `voxely-update` ein (Healthcheck, automatischer Rollback),
* bringt LiveKit auf die Version aus `deploy/versions.env` (SHA-256 geprüft, Rollback, falls es nicht
  startet). Nur dann startet LiveKit neu, und laufende Calls brechen ab.

Log des Helfers: `journalctl -u voxely-updater`. Von Hand auslösen: `sudo voxely-self-update`.

**Einmalig auf Servern, die vor v2.3.0 eingerichtet wurden:** Den Helfer installieren. Danach
gehen alle weiteren Updates über das Panel. Im entpackten Release (siehe nächster Abschnitt):

```bash
sudo install -m 0755 deploy/self-update.sh /usr/local/sbin/voxely-self-update
```
```bash
sudo install -m 0644 deploy/systemd/voxely.service deploy/systemd/voxely-updater.service deploy/systemd/voxely-updater.path /etc/systemd/system/
```
```bash
sudo systemctl daemon-reload && sudo systemctl enable --now voxely-updater.path
```

Ohne Helfer zeigt das Panel nur an, dass ein Update verfügbar ist.

**LiveKit-Webhooks (ab v2.6.0):** LiveKit meldet Voxely, wer mit dem Medienserver verbunden ist.
Wer dort ohne Room-Mitgliedschaft hängt (z. B. nach einer widerrufenen Session), wird nach
60 Sekunden entfernt. Beim ersten Update auf v2.6.0 ergänzt `voxely-update` dafür einmalig einen
`webhook:`-Block in `/etc/livekit/livekit.yaml` und startet LiveKit neu. Laufende Calls brechen
dabei einmal kurz ab, also besser updaten, wenn niemand telefoniert. Prüfen:
`journalctl -u voxely | grep livekit/webhook` zeigt nach einem Room-Beitritt `status=204`.

### Voxely von Hand

Neues Release herunterladen (Version anpassen), prüfen und einspielen. `voxely-update` macht
vorher eine Kopie, startet neu, prüft den Healthcheck und rollt bei einem Fehler automatisch
zurück. Datenbank-Migrationen laufen beim Start von selbst.

```bash
V=v2.0.1; mkdir -p ~/voxely-$V && cd ~/voxely-$V
```
```bash
for f in voxely-linux-amd64 voxely-deploy.tar.gz SHA256SUMS; do curl -fLO "https://github.com/strkev/voxely/releases/download/$V/$f"; done
```
```bash
sha256sum -c --ignore-missing SHA256SUMS && tar -xzf voxely-deploy.tar.gz && chmod +x voxely-linux-amd64
```
```bash
sudo ./deploy/update.sh --binary ./voxely-linux-amd64
```

Aus dem entpackten Release heraus aktualisiert das Skript auch LiveKit. Schlägt nur das fehl, läuft
die alte LiveKit-Version weiter und das Skript gibt eine Warnung aus; einfach noch einmal ausführen.
Prüfen: `livekit-server --version`.

Releases: https://github.com/strkev/voxely/releases

### Manuell zur vorherigen Version zurück

```bash
sudo mv /usr/local/bin/voxely.prev /usr/local/bin/voxely && sudo systemctl restart voxely
```

### Dienste neu einrichten

Ändert sich `livekit.service` oder soll die Einrichtung repariert werden, das Setup aus dem
entpackten Release noch einmal ausführen. Es ist idempotent: Konfiguration, Secrets,
Einladungscodes und Datenbank bleiben erhalten. Bringt es eine neue LiveKit-Version mit, startet
LiveKit neu, laufende Calls brechen dabei ab.

```bash
sudo ./deploy/setup-server.sh --domain DEINE.DOMAIN --email DEINE@MAIL --binary ./voxely-linux-amd64
```

### Betriebssystem

```bash
sudo apt update && sudo apt upgrade
```

Nach einem Neustart des Servers starten PostgreSQL, LiveKit, Voxely (und nginx) automatisch.

---

## Backup

### Einmalig

```bash
sudo -u postgres pg_dump -Fc voxely > voxely-$(date +%F).dump
```

Die Konfiguration (enthält die LiveKit-Secrets, sicher aufbewahren):

```bash
sudo tar -czf voxely-config-$(date +%F).tar.gz /etc/voxely /etc/livekit $( [ -f /etc/nginx/sites-available/voxely ] && echo /etc/nginx/sites-available/voxely )
```

Backups gehören zusätzlich auf einen anderen Rechner, z. B. vom eigenen Rechner aus:

```bash
scp root@DEIN-SERVER:~/voxely-*.dump .
```

### Automatisch jede Nacht (14 Tage aufbewahren)

```bash
sudo install -d -m 0700 -o postgres -g postgres /var/backups/voxely
```
```bash
echo "30 3 * * * postgres pg_dump -Fc voxely > /var/backups/voxely/voxely-\$(date +\%F).dump && find /var/backups/voxely -name '*.dump' -mtime +14 -delete" | sudo tee /etc/cron.d/voxely-backup
```

Prüfen am nächsten Tag: `sudo ls -l /var/backups/voxely`

### Wiederherstellen

Ersetzt die aktuelle Datenbank vollständig durch das Backup:

```bash
sudo systemctl stop voxely
```
```bash
sudo -u postgres dropdb voxely && sudo -u postgres createdb -O voxely voxely
```
```bash
sudo -u postgres pg_restore --no-owner --role=voxely -d voxely < voxely-DATUM.dump
```
```bash
sudo systemctl start voxely
```

---

## Benutzer verwalten

| Aufgabe | Befehl |
|---|---|
| Benutzer auflisten | `sudo voxely-admin users list` |
| Datenauskunft (DSGVO Art. 15) | `sudo voxely-admin users export <name> export.json` |
| Benutzer löschen (DSGVO Art. 17) | `sudo voxely-admin users delete <name>` |
| Alle Sitzungen eines Benutzers beenden | `sudo voxely-admin users logout <name>` |
| Abgelaufene Sitzungen aufräumen | `sudo voxely-admin sessions purge` |

`users list` zeigt auch, wer Einladungen erstellen darf (`CAN INVITE`) und von wem ein Konto
eingeladen wurde (`INVITED BY`).

**Server-Einladungscode ändern:** in `/etc/voxely/voxely.env` die Zeile `INVITE_CODES=` anpassen
(kommagetrennt, leer = offene Registrierung), dann `sudo systemctl restart voxely`.

### Einladungen

Ausgewählte Nutzer können selbst Freunde einladen. Sie erzeugen dazu unter
*Einstellungen → Account → Invite friends* einen Code (bzw. Link). Jeder Code gilt genau
einmal, läuft nach `VOXELY_INVITE_TTL` ab (Standard 7 Tage), und wer sich damit registriert,
ist automatisch mit dem Einladenden befreundet. Ein Nutzer kann höchstens
`VOXELY_INVITE_MAX_OPEN` offene Codes gleichzeitig haben (Standard 5).

| Aufgabe | Befehl |
|---|---|
| Nutzer darf einladen | `sudo voxely-admin invites allow <name>` |
| Recht entziehen (offene Codes werden ungültig) | `sudo voxely-admin invites deny <name>` |
| Alle Codes: wer hat wen eingeladen | `sudo voxely-admin invites list` |
| Codes eines Nutzers | `sudo voxely-admin invites list <name>` |
| Einzelnen Code widerrufen | `sudo voxely-admin invites revoke <CODE>` |

Gültigkeit und Limit ändern: `VOXELY_INVITE_TTL=72h` bzw. `VOXELY_INVITE_MAX_OPEN=3` in
`/etc/voxely/voxely.env` eintragen, dann `sudo systemctl restart voxely`.

### Admin-Panel in der App

Freigeschaltete Nutzer sehen im Konto-Menü oben rechts den Eintrag **Admin** (`/admin`):

* **Jetzt:** Nutzer online, in Räumen, belegte Räume, klingelnde Anrufe, heute aktive Nutzer
* **Server:** CPU mit Load, Arbeitsspeicher, Swap, freier Platz auf `/`, Netzwerk ein/aus,
  dazu Arbeitsspeicher und CPU der Dienste Voxely, LiveKit und PostgreSQL. Verlauf der letzten Stunde.
* **Konten:** Anzahl, neue (7/30 Tage), aktive (24 h/7 Tage), Größe der Datenbank,
  Kontenzahl über die Zeit (aus den Registrierungsdaten der vorhandenen Konten)
* **Updates:** installierte und neueste Version, Update starten (siehe *Updates*)
* **Nutzerliste:** Name, registriert, zuletzt aktiv bzw. online, eingeladen von, Rechte.
  Keine IP-Adressen.
* **Aktionen pro Nutzer** („Manage“): Daten exportieren (DSGVO Art. 15, JSON),
  Einladungsrecht geben/entziehen, überall abmelden, Konto löschen. Zum Löschen muss der
  Name eingetippt und das **eigene** Passwort eingegeben werden.

Der Verlauf „Last hour“ (CPU, Speicher, Netzwerk, Nutzung) bekommt alle 10 Sekunden einen
Messpunkt und liegt nur im Arbeitsspeicher: Älteres als eine Stunde fällt heraus, ein Neustart
leert ihn. Gespeichert wird davon nichts.

Admins können im Panel weder sich selbst noch andere Admins ändern. Admin-Rechte werden nur
hier auf dem Server vergeben. Jede Aktion steht im Log (`journalctl -u voxely | grep "admin action"`).
Das Recht wird bei jeder Anfrage geprüft, Entziehen wirkt sofort.

| Aufgabe | Befehl |
|---|---|
| Admin-Panel freischalten | `sudo voxely-admin admins allow <name>` |
| Recht entziehen | `sudo voxely-admin admins deny <name>` |
| Wer hat das Recht | `sudo voxely-admin admins list` |

Die Server-Werte kommen aus `/proc` und den systemd-Cgroups. Auf Servern, die vor dieser Version
eingerichtet wurden, verbirgt die systemd-Unit `/proc` noch (`ProcSubset=pid`). Dann zeigt das
Panel „System values are not available“. Einmal die neue Unit einspielen (oder das Setup erneut
ausführen, siehe *LiveKit, Skripte und Dienste aktualisieren*):

```bash
sudo install -m 0644 deploy/systemd/voxely.service /etc/systemd/system/voxely.service
```

```bash
sudo systemctl daemon-reload && sudo systemctl restart voxely
```

---

## Zertifikat

* **Ohne nginx:** Voxely erneuert das Zertifikat selbst, nichts zu tun.
* **Hinter nginx:** certbot erneuert über `certbot.timer`. Prüfen:

```bash
sudo certbot certificates
```
```bash
sudo certbot renew --dry-run
```

---

## Firewall

```bash
sudo ufw status verbose
```

Voxely braucht: 80/tcp, 443/tcp, 443/udp, 7881/tcp (plus SSH). Ton und Bild laufen über 443/udp;
7881/tcp springt nur ein, wenn ein Netz kein UDP durchlässt.
Kommt bei Anrufen kein Bild/Ton zustande, zuerst prüfen, ob die UDP-Ports offen sind
(auch in einer Firewall des Hosters).

### Ältere Installationen auf UDP 443 umstellen

Bis v2.6.4 eingerichtete Server nutzen 50000–60000/udp. Das funktioniert weiter, Updates ändern
daran nichts. Umstellen (laufende Calls brechen ab; nginx darf kein HTTP/3 anbieten):

```bash
sudo sed -i -e '/^  port_range_end:/d' -e 's/^  port_range_start:.*/  udp_port: 443/' /etc/livekit/livekit.yaml
```

Danach das Setup aus dem entpackten Release noch einmal ausführen (siehe „Dienste neu einrichten“)
und LiveKit neu starten:

```bash
sudo systemctl restart livekit
```

Klappen Anrufe, die alten Ports schließen:

```bash
sudo ufw delete allow 50000:60000/udp
```

---

## Voxely komplett entfernen

**Löscht alle Konten unwiderruflich.** Vorher ein Backup machen (siehe oben).

```bash
sudo systemctl disable --now voxely livekit
```
```bash
sudo rm -f /etc/systemd/system/voxely.service /etc/systemd/system/livekit.service && sudo systemctl daemon-reload
```
```bash
sudo rm -f /usr/local/bin/voxely /usr/local/bin/voxely.prev /usr/local/bin/voxely-admin /usr/local/sbin/voxely-update /usr/local/bin/livekit-server
```
```bash
sudo rm -rf /etc/voxely /etc/livekit /var/lib/voxely /etc/cron.d/voxely-backup
```
```bash
sudo -u postgres dropdb voxely && sudo -u postgres dropuser voxely
```
```bash
sudo userdel voxely; sudo userdel livekit
```
```bash
sudo ufw delete allow 7881/tcp; sudo ufw delete allow 443/udp
```

Nur hinter nginx zusätzlich (Domain anpassen; die anderen Seiten bleiben):

```bash
sudo rm -f /etc/nginx/sites-enabled/voxely /etc/nginx/sites-available/voxely && sudo nginx -t && sudo systemctl reload nginx
```
```bash
sudo certbot delete --cert-name DEINE.DOMAIN
```

Ohne nginx werden 80/443 nicht mehr gebraucht: `sudo ufw delete allow 80/tcp; sudo ufw delete allow 443/tcp`.
PostgreSQL selbst nur entfernen, wenn nichts anderes es nutzt: `sudo apt purge postgresql`.

---

## Reste der alten Version (nach dem Umzug)

Erst löschen, wenn die neue Version ein paar Tage problemlos läuft.

```bash
sudo rm -rf /root/voxely-migration-*
```

Alter Datenbank-Container (Name ggf. anpassen, `docker ps -a` zeigt ihn) samt Volume:

```bash
docker inspect dc-postgres --format '{{range .Mounts}}{{.Name}} {{end}}'
```
```bash
docker rm dc-postgres
```
```bash
docker volume rm NAME-AUS-DEM-ERSTEN-BEFEHL
```

pm2 wird nicht mehr gebraucht, wenn sonst keine Node-App darüber läuft:

```bash
pm2 list
```
```bash
sudo npm uninstall -g pm2
```

---

## Abhängigkeiten

Bewusst wenige, alle in fester Version:

| Bereich | Abhängigkeiten |
|---|---|
| Server (Go) | 3 direkte Module: `pgx` (PostgreSQL), `coder/websocket`, `golang.org/x/crypto`; dazu 6 indirekte aus denselben Projekten bzw. dem Go-Team |
| Frontend (im Repo, Prüfsummen in `web/vendor/CHECKSUMS`) | 5 Pakete: `preact`, `livekit-client`, `@livekit/track-processors`, `@mediapipe/tasks-vision`, `@shiguredo/rnnoise-wasm` |
| Auf dem Server | PostgreSQL (Debian/Ubuntu-Paket), LiveKit (Version + SHA-256 in `deploy/versions.env`); hinter nginx zusätzlich nginx + certbot |
| Nur zum Bauen (CI) | Go, esbuild, Tailwind CSS, TypeScript (Typprüfung), staticcheck, govulncheck |

Go-Module und GitHub Actions prüft Dependabot (nur Pull Requests, kein Auto-Merge).
Frontend-Pakete und LiveKit werden von Hand aktualisiert (siehe README, „Frontend-Abhängigkeiten“).
