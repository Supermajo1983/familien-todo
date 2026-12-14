# Familien-To-dos

Gemeinsame Aufgabenliste für Marco und Julia. Web-App (PWA) auf GitHub Pages, Daten in Supabase.

- `index.html`, `app.js`, `style.css`: die App (kein Build-Schritt)
- `supabase/schema.sql`: Tabellen, Zugriffsregeln (nur die Adressen in `members`), tägliche Löschung erledigter Aufgaben nach 14 Tagen, Push-Auslöser
- `supabase/functions/notify`: verschickt die Push-Nachrichten

Installieren: Seite im Handy-Browser öffnen, dann „Zum Home-Bildschirm hinzufügen“.
