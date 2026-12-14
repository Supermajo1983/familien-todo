// Verschickt Web-Push-Nachrichten. Wird nur von der Datenbank aufgerufen (x-hook-secret).
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const NAMES: Record<string, string> = { marco: "Marco", julia: "Julia" };

async function secrets() {
  const { data, error } = await db.from("app_secrets").select("key,value");
  if (error) throw error;
  return Object.fromEntries(data.map((r) => [r.key, r.value]));
}

type Sub = { endpoint: string; person: string; sub: webpush.PushSubscription; notify_new: boolean; notify_assigned: boolean; notify_due: boolean };
type Msg = { sub: Sub; title: string; body: string };

async function send(msgs: Msg[]) {
  await Promise.all(msgs.map(async ({ sub, title, body }) => {
    try {
      await webpush.sendNotification(sub.sub, JSON.stringify({ title, body }));
    } catch (e) {
      // Abo abgelaufen oder vom Gerät entfernt: aufräumen.
      if (e?.statusCode === 404 || e?.statusCode === 410) await db.from("push_subs").delete().eq("endpoint", sub.endpoint);
      else console.error("push failed", e?.statusCode, e?.body);
    }
  }));
}

Deno.serve(async (req) => {
  const s = await secrets();
  if (!s.hook_secret || req.headers.get("x-hook-secret") !== s.hook_secret) return new Response("forbidden", { status: 403 });
  webpush.setVapidDetails("mailto:noreply@example.com", s.vapid_public, s.vapid_private);

  const payload = await req.json();
  if (payload.type === "cleanup") {
    // Ordner = Aufgaben-ID; Ordner ohne Aufgabe (gelöscht/abgelaufen) leeren.
    const bucket = db.storage.from("attachments");
    const { data: dirs } = await bucket.list("", { limit: 1000 });
    const { data: ids } = await db.from("tasks").select("id");
    const alive = new Set(ids!.map((t) => t.id));
    let removed = 0;
    for (const d of dirs ?? []) {
      if (alive.has(d.name)) continue;
      const { data: fs } = await bucket.list(d.name, { limit: 1000 });
      if (fs?.length) { await bucket.remove(fs.map((f) => `${d.name}/${f.name}`)); removed += fs.length; }
    }
    return Response.json({ removed });
  }
  const { data: subs, error } = await db.from("push_subs").select("*");
  if (error) throw error;
  const msgs: Msg[] = [];

  if (payload.type === "new" || payload.type === "assigned") {
    const t = payload.task;
    const actor = payload.type === "new" ? t.created_by : t.updated_by;
    for (const sub of subs as Sub[]) {
      if (sub.person === actor) continue; // eigene Änderungen nicht melden
      const by = NAMES[actor] ?? "Jemand";
      if (t.lead === sub.person && sub.notify_assigned) msgs.push({ sub, title: `${by} hat dir eine Aufgabe gegeben`, body: t.title });
      else if (payload.type === "new" && sub.notify_new) msgs.push({ sub, title: `Neue Aufgabe von ${by}`, body: t.title });
    }
  } else if (payload.type === "due") {
    const today = new Date().toISOString().slice(0, 10);
    const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);
    const { data: tasks, error: e2 } = await db.from("tasks").select("title,lead,due")
      .neq("status", "done").gte("due", today).lte("due", tomorrow);
    if (e2) throw e2;
    for (const sub of subs as Sub[]) {
      if (!sub.notify_due) continue;
      for (const t of tasks!) {
        if (t.lead !== sub.person && t.lead !== "offen") continue;
        msgs.push({ sub, title: t.due === today ? "Heute fällig" : "Morgen fällig", body: t.title });
      }
    }
  }

  await send(msgs);
  return Response.json({ sent: msgs.length });
});
