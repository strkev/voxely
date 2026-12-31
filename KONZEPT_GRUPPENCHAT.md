# Konzept: dauerhafter, Ende-zu-Ende-verschlüsselter Gruppenchat

Status: **Schritt 1 umgesetzt.** Gruppen haben feste Mitglieder, Rollen und einen Raum, der
bestehen bleibt. Auf den **Kontoschlüsseln** (Abschnitt 1) baut jetzt der dauerhafte,
Ende-zu-Ende-verschlüsselte Gruppenchat auf: Epochen, Textnachrichten, Laden mit Seiten,
Live-Zustellung, im Gruppenraum statt des flüchtigen Chats. Details der Umsetzung:
ARCHITECTURE.md, „Dauerhafter Gruppenchat“. Offen sind die Schritte 2–5 unten.

## Ziele

1. Nachrichten einer Gruppe bleiben erhalten, bis die Gruppe gelöscht wird oder das letzte
   Mitglied austritt.
2. Ende-zu-Ende-verschlüsselt: Der Server speichert nur Chiffretext und sieht keinen Schlüssel.
3. Wer neu dazukommt, muss ältere Nachrichten **nicht** lesen können (ist sogar gewollt).
4. Wer entfernt wird, kann neue Nachrichten nicht mehr lesen.
5. Mitglieder lesen Nachrichten, die geschrieben wurden, während sie offline waren.
6. Auf jedem Gerät, auch nach gelöschtem Browserspeicher: Passwort reicht.

Ziel 5 ist der Kern des Problems: Heute wird der Raumschlüssel nur live an die Anwesenden
verteilt. Für einen dauerhaften Chat braucht es einen Schlüssel, den ein Mitglied auch später
noch bekommt, ohne dass der Schreiber online ist.

## Idee in einem Satz

Jede Gruppe hat einen **Chat-Schlüssel pro „Epoche“**. Er wird für den Kontoschlüssel jedes
Mitglieds einzeln verschlüsselt auf dem Server hinterlegt, und bei jeder Mitgliederänderung
beginnt eine neue Epoche mit neuem Schlüssel. Den Kontoschlüssel bekommt jedes Gerät über das
Passwort zurück.

## Bausteine

### 1. Kontoschlüssel (umgesetzt)

Das Passwort verlässt den Browser nicht mehr. Der Browser streckt es mit Argon2id und leitet
daraus einen **Login-Schlüssel** (geht an den Server) und einen **Wrap-Schlüssel** ab (bleibt im
Browser). Details: ARCHITECTURE.md, „Authentifizierung & Sitzungen“.

Jedes Konto hat:

* ein **ECDH-Schlüsselpaar** (P-256): andere verpacken Epochen-Schlüssel dafür,
* ein **ECDSA-Schlüsselpaar** (P-256): signiert später die eigenen Geräte und Nachrichten,
* einen **Tresorschlüssel** (AES-256): für eigene Daten wie gemerkte Sicherheitsnummern.

Die öffentlichen Schlüssel liegen im Klartext beim Server. Die privaten liegen dort nur
verschlüsselt mit dem Wrap-Schlüssel (`key_backup`). Beim Login holt jedes Gerät die Sicherung,
entschlüsselt sie und legt die Schlüssel als nicht exportierbare `CryptoKey` ab. Ein neues
Gerät oder ein geleerter Browser braucht also nur das Passwort. Bestehende Konten bekommen ihre
Schlüssel beim nächsten Login automatisch, ohne neues Passwort.

### 2. Epochen-Schlüssel

* Eine Epoche ist ein zufälliger 256-Bit-Schlüssel `K_e` mit fortlaufender Nummer `e`.
* `K_e` wird für den ECDH-Kontoschlüssel jedes aktuellen Mitglieds verpackt, mit demselben
  Verfahren wie heute der Raumschlüssel (ECDH zwischen dem Konto des Erzeugers und dem des
  Mitglieds → HKDF → AES-256-GCM, mit `info = "voxely/v1/chat-epoch|<gruppe>|<e>|<von>|<an>"`).
  Der Erzeuger signiert die Verpackung mit seinem ECDSA-Kontoschlüssel.
* Der Server speichert pro Epoche und Mitglied nur diese Verpackung (`chat_epoch_keys`).
  Jedes Gerät des Mitglieds, auch ein neues, holt sie ab und entpackt sie lokal.

**Neue Epoche** bei jeder Mitgliederänderung:

| Ereignis | Folge |
|---|---|
| Mitglied entfernt / ausgetreten | neue Epoche ohne dessen Konto → liest ab jetzt nichts mehr mit |
| Mitglied hinzugefügt | neue Epoche → das neue Mitglied bekommt nur den neuen Schlüssel und kann ältere Nachrichten nicht lesen (Ziel 3) |
| neues Gerät eines Mitglieds | nichts zu tun: es kennt über das Passwort den Kontoschlüssel |

Wer ein Mitglied hinzufügt oder entfernt, ist in diesem Moment online; sein Browser erzeugt die
neue Epoche sofort. Wer selbst austritt, kann das nicht mehr (er ist kein Mitglied mehr); dann
erzeugt sie der Browser des nächsten Mitglieds, das schreibt. Bis dahin nimmt der Server keine
Nachrichten in der alten Epoche mehr an.

*Umsetzung:* Der Server speichert keinen „gültig“-Zustand, sondern prüft bei jeder Nachricht, ob
die Schlüsselinhaber der neuesten Epoche genau die Mitglieder mit Kontoschlüsseln sind. So macht
jede Mitgliederänderung (auch Kontolöschung oder ein altes Konto, das beim Login Kontoschlüssel
bekommt) die Epoche ungültig, ohne dass jeder Codepfad daran denken muss. Gleichzeitige Versuche,
eine Epoche anzulegen, entscheidet eine Sperre auf die Gruppe; der Verlierer lädt neu.

### 3. Nachrichten

```
nachricht = AES-256-GCM(K_e, klartext,
            aad = "voxely/v1/chat-msg|<gruppe>|<e>|<absender-konto>|<nachrichten-id>")
```

* Der Server speichert `gruppe, nachrichten-id, epoche, absender, zeit, chiffretext`.
* Umgesetzt ohne Absendergerät in der AAD: Die Schlüssel gehören dem Konto, nicht dem Gerät, und
  das Gerät ließe sich ohne Geräteschlüssel (Schritt 3) ohnehin nicht prüfen.
* Den Absender setzt der Server aus der Sitzung, nicht aus dem Inhalt. Weil der Absender auch in
  der AAD steckt, kann der Server eine Nachricht nicht unbemerkt einem anderen Mitglied
  zuschreiben: Sie ließe sich dann nicht mehr entschlüsseln.
* Reaktionen, Bearbeiten und Löschen sind eigene kleine, ebenso verschlüsselte Ereignisse.
* Beim Löschen der Gruppe löscht die Datenbank alle Nachrichten und Schlüssel mit
  (`ON DELETE CASCADE`). Der Server muss dafür nichts entschlüsseln.

### 4. Laden

Beim Öffnen der Gruppe lädt der Browser die letzten Nachrichten seitenweise (z. B. 50 Stück),
holt die Epochen-Schlüssel, die er dafür braucht, und entschlüsselt lokal. Neue Nachrichten
kommen live über den Echtzeit-Hub. Der Chat ist damit auch ohne laufenden Anruf nutzbar,
direkt vom Dashboard aus.

### 5. Neues Gerät, gelöschter Browser

Kein Sonderfall mehr: Anmelden, Kontoschlüssel aus der Sicherung holen, alle Epochen-Schlüssel
abholen, den ganzen Verlauf lesen (seit dem eigenen Beitritt zur Gruppe). Kein altes Gerät nötig.

## Sicherheit und Grenzen

* **Kompromittierter Server, falscher Kontoschlüssel:** Er könnte für ein Mitglied einen eigenen
  öffentlichen Kontoschlüssel ausliefern und bekäme dann ab der nächsten Epoche den Schlüssel.
  Dagegen hilft die Sicherheitsnummer, die künftig pro Konto statt pro Gerät gilt und sich damit
  nur einmal pro Person vergleichen lässt. Ein geänderter Kontoschlüssel eines verifizierten
  Mitglieds löst eine Warnung aus.
* **Offline-Raten des Passworts:** Der Server hat die verschlüsselte Sicherung und könnte
  Passwörter durchprobieren. Dagegen helfen das teure Argon2id im Browser (64 MiB) und die
  Pflicht zu mittelstarken Passwörtern bei neuen Passwörtern. Ältere schwache Passwörter bleiben
  das schwächste Glied; ein optionaler **Wiederherstellungsschlüssel** (24 Wörter) kann sie
  später ersetzen.
* **Passwort vergessen:** Ohne Passwort (oder Wiederherstellungsschlüssel) sind die
  Kontoschlüssel und damit der Verlauf verloren. Das ist der Preis dafür, dass der Server
  nichts entschlüsseln kann.
* **Der Server liefert die App aus:** Eine manipulierte App könnte das Passwort abgreifen. Das
  gilt für jede Verschlüsselung im Browser und ist nicht neu.
* **Entfernte Mitglieder** behalten, was sie schon entschlüsselt haben. Neue Nachrichten lesen
  sie nicht mehr.
* **Metadaten** sieht der Server weiterhin: wer wann wie viele Nachrichten in welche Gruppe
  schreibt, und wie groß sie sind. Nicht aber den Inhalt.
* **Keine Vorwärtssicherheit innerhalb einer Epoche:** Wer einen Epochen-Schlüssel stiehlt, liest
  alle Nachrichten dieser Epoche. Wer mehr will, kann den Schlüssel zusätzlich zeitbasiert
  rotieren lassen (z. B. wöchentlich) oder später auf MLS (RFC 9420) umstellen, das genau dieses
  Problem für Gruppen löst, aber deutlich aufwendiger ist.
* **Browserdaten gelöscht** ist kein Problem mehr: Nach dem nächsten Login sind die Schlüssel
  wieder da.

## Nachtrag: Zero Knowledge

Pro Chat lässt sich einstellen, dass der Server Nachrichten nur bis zur Zustellung an alle
verschlüsselt aufbewahrt. Verfahren und Grenzen stehen in
[ARCHITECTURE.md](ARCHITECTURE.md) unter „1:1-Chats und Zero Knowledge“.

## Datenmodell (neu)

| Tabelle | Inhalt |
|---|---|
| `users` (umgesetzt) | öffentliche Kontoschlüssel, KDF-Parameter, verschlüsselte Sicherung der privaten Kontoschlüssel |
| `chat_epochs` (umgesetzt) | Gruppe, Epochen-Nummer, angelegt von (Konto) mit dessen öffentlichen Kontoschlüsseln, angelegt am |
| `chat_epoch_keys` (umgesetzt) | Gruppe, Epoche, Zielkonto, verpackter Schlüssel, Signatur (verpackt hat immer der Erzeuger der Epoche) |
| `chat_messages` (umgesetzt) | Gruppe, laufende Nummer, Nachrichten-ID, Epoche, Absender, Zeit, Chiffretext (max. 16 KiB) |

Alles hängt per `ON DELETE CASCADE` an der Gruppe. Optional pro Gruppe eine Aufbewahrungsdauer
(„Nachrichten nach 90 Tagen löschen“), die der Server ohne Entschlüsselung durchsetzen kann.

## Umsetzung in Schritten

0. ~~Kontoschlüssel, Passwort nur noch im Browser, stille Umstellung alter Konten,
   Passwortstärke~~ (umgesetzt).
1. ~~Epochen, Textnachrichten, Laden mit Seiten, Live-Zustellung. Gruppen-Chat im Raum ersetzt dort
   den flüchtigen Chat.~~ (umgesetzt; Dateien gehen in Gruppen weiter nur live)
2. Chat direkt vom Dashboard öffnen (ohne Anruf), Push „Neue Nachricht in …“ ohne Inhalt.
3. ~~Sicherheitsnummern pro Freund~~ (umgesetzt, pro Gerät); offen: über alle Geräte synchronisieren.
4. Optionaler Wiederherstellungsschlüssel.
5. ~~Reaktionen, Bearbeiten, Löschen, Aufbewahrungsdauer~~ (umgesetzt); danach Dateien.
