import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_URL, SUPABASE_ANON_KEY, VAPID_PUBLIC_KEY } from "./config.js";

const sb = createClient(SUPABASE_URL, SUPABASE_ANON_KEY);
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];

const NAMES = { marco: "Marco", julia: "Julia", offen: "offen" };
const PRIO_ORDER = { high: 0, medium: 1, low: 2 };
let me = null;          // 'marco' | 'julia'
let tasks = [];
let tab = "board";
let who = "all";

// ---------- Hilfen ----------
const today = () => new Date().toLocaleDateString("sv"); // YYYY-MM-DD lokal
function toast(text) {
  const t = $("#toast"); t.textContent = text; t.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => (t.hidden = true), 2500);
}
function opts(values, current, labels = {}) {
  return values.map(([v, l]) => `<option value="${v}"${String(v) === String(current ?? "") ? " selected" : ""}>${labels[v] ?? l}</option>`).join("");
}
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ---------- Anmeldung ----------
$("#login-form").onsubmit = async (e) => {
  e.preventDefault();
  $("#login-msg").textContent = "Anmelden…";
  const { error } = await sb.auth.signInWithPassword({ email: e.target.email.value.trim().toLowerCase(), password: e.target.password.value });
  if (error) return ($("#login-msg").textContent = "E-Mail oder Passwort stimmt nicht.");
  $("#login-msg").textContent = "";
  start();
};
$("#pw-form").onsubmit = async (e) => {
  e.preventDefault();
  const { error } = await sb.auth.updateUser({ password: e.target.password.value });
  toast(error ? "Fehler: " + error.message : "Passwort geändert");
  if (!error) e.target.reset();
};
$("#logout").onclick = async () => { await sb.auth.signOut(); location.reload(); };

async function start() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) { $("#login").hidden = false; $("#app").hidden = true; return; }
  const { data: person } = await sb.rpc("my_person");
  if (!person) {
    $("#login").hidden = false;
    $("#login-msg").textContent = "Diese E-Mail-Adresse hat keinen Zugang.";
    await sb.auth.signOut();
    return;
  }
  me = person;
  $("#login").hidden = true; $("#app").hidden = false;
  $("#me-name").textContent = NAMES[me]; $("#me-email").textContent = session.user.email;
  await load();
  sb.channel("tasks").on("postgres_changes", { event: "*", schema: "public", table: "tasks" }, load).subscribe();
  document.addEventListener("visibilitychange", () => document.visibilityState === "visible" && load());
}

// ---------- Daten ----------
async function load() {
  const { data, error } = await sb.from("tasks").select("*");
  if (error) return toast("Laden fehlgeschlagen: " + error.message);
  tasks = data;
  render();
}
async function update(id, patch) {
  const t = tasks.find((x) => x.id === id);
  Object.assign(t, patch); render();
  const { error } = await sb.from("tasks").update(patch).eq("id", id);
  if (error) { toast("Speichern fehlgeschlagen: " + error.message); load(); }
}

// ---------- Anzeige ----------
function visible() {
  const done = (t) => t.status === "done";
  if (tab === "done") return tasks.filter(done).sort((a, b) => (b.done_at ?? "").localeCompare(a.done_at ?? ""));
  let list = tasks.filter((t) => !done(t) && (tab === "backlog" ? t.lead === "offen" : t.lead !== "offen"));
  if (tab === "board" && who !== "all") list = list.filter((t) => t.lead === who);
  return list.sort((a, b) =>
    (a.due ?? "9999").localeCompare(b.due ?? "9999") || // ohne Datum ganz unten
    PRIO_ORDER[a.prio] - PRIO_ORDER[b.prio] ||
    a.created_at.localeCompare(b.created_at));
}

function rowHtml(t) {
  const overdue = t.due && t.due < today() && t.status !== "done";
  const n = t.attachments?.length || 0;
  const clip = `<button data-act="files">📎 ${n || "Anhang"}</button>`;
  let meta = "";
  if (t.status === "done") {
    const left = Math.max(0, 14 - Math.floor((Date.now() - new Date(t.done_at)) / 864e5));
    meta = `<div class="meta"><span>Erledigt am ${new Date(t.done_at).toLocaleDateString("de")} · wird in ${left} ${left === 1 ? "Tag" : "Tagen"} gelöscht</span>
      <span>${clip} <button data-act="reopen">Wieder öffnen</button> <button data-act="delete">Löschen</button></span></div>`;
  } else {
    meta = `<div class="meta"><span>von ${NAMES[t.created_by] ?? "?"}</span><span>${clip} <button data-act="delete">Löschen</button></span></div>`;
  }
  return `<div class="row lead-${t.lead} prio-${t.prio}" data-id="${t.id}">
    <div class="cell cell-title"><span class="lbl">Aufgabe</span><textarea class="title" data-f="title" rows="1">${esc(t.title)}</textarea></div>
    <div class="cell"><span class="lbl">Lead</span><select data-f="lead" class="lead-${t.lead}">${opts([["marco", "Marco"], ["julia", "Julia"], ["offen", "offen"]], t.lead)}</select></div>
    <div class="cell"><span class="lbl">Prio</span><select data-f="prio" class="prio-${t.prio}">${opts([["high", "high"], ["medium", "medium"], ["low", "low"]], t.prio)}</select></div>
    <div class="cell"><span class="lbl">Zeit</span><select data-f="effort">${opts([["", "–"], [5, "5"], [15, "15"], [30, "30"], [45, "45"], [60, "60+"]], t.effort)}</select></div>
    <div class="cell"><span class="lbl">Status</span><select data-f="status">${opts([["offen", "offen"], ["doing", "doing"], ["review", "Review"], ["done", "Done"]], t.status)}</select></div>
    <div class="cell"><span class="lbl">Fällig</span><input type="date" data-f="due" value="${t.due ?? ""}" class="${overdue ? "overdue" : ""}"></div>
    <div class="cell cell-comment"><span class="lbl">Kommentar</span><textarea data-f="comment" rows="1" placeholder="Kommentar…">${esc(t.comment)}</textarea></div>
    ${meta}
  </div>`;
}

function render() {
  const counts = {
    board: tasks.filter((t) => t.status !== "done" && t.lead !== "offen").length,
    backlog: tasks.filter((t) => t.status !== "done" && t.lead === "offen").length,
    done: tasks.filter((t) => t.status === "done").length,
  };
  $$(".tabs button").forEach((b) => { b.classList.toggle("active", b.dataset.tab === tab); const c = $(".count", b); if (c) c.textContent = counts[b.dataset.tab] || ""; });
  $$("#filters button").forEach((b) => b.classList.toggle("active", b.dataset.who === who));
  $("#filters").hidden = tab !== "board";
  $("#settings").hidden = tab !== "settings";
  $("#list").hidden = tab === "settings";
  $("#head-row").hidden = tab === "settings" || tab === "overview";
  $("#add").hidden = tab === "settings" || tab === "done";
  if (tab === "settings") return;
  // Nicht neu zeichnen, während jemand tippt (sonst springt der Cursor).
  if (document.activeElement?.closest?.("#list textarea, #list input")) return;
  if (tab === "overview") return renderOverview();
  const list = visible();
  const empty = { board: "Keine vergebenen Aufgaben. 🎉", backlog: "Backlog ist leer.", done: "Noch nichts erledigt." }[tab];
  $("#list").innerHTML = list.length ? list.map(rowHtml).join("") : `<p class="empty">${empty}</p>`;
}

// Übersicht: alle offenen Aufgaben, gruppiert nach Prio, darin nach Fälligkeit.
function renderOverview() {
  const open = tasks.filter((t) => t.status !== "done");
  const groups = ["high", "medium", "low"].map((p) => {
    const items = open.filter((t) => t.prio === p).sort((a, b) =>
      (a.due ?? "9999").localeCompare(b.due ?? "9999") ||   // Fälligkeit, ohne Datum zuletzt
      (a.lead === "offen") - (b.lead === "offen") ||          // bei Gleichstand: zugeteilte zuerst
      a.created_at.localeCompare(b.created_at));
    if (!items.length) return "";
    const lis = items.map((t) => `<li class="prio-${p}"><span class="who ${t.lead}">${t.lead !== "offen" ? NAMES[t.lead] : ""}</span><span class="ov-title">${esc(t.title)}</span><span class="ov-due${t.due && t.due < today() ? " overdue" : ""}">${t.due ? new Date(t.due + "T00:00").toLocaleDateString("de", { day: "2-digit", month: "2-digit" }) : ""}</span></li>`).join("");
    return `<h3 class="ov-head prio-${p}">${p}</h3><ul class="overview">${lis}</ul>`;
  }).join("");
  $("#list").innerHTML = groups || `<p class="empty">Keine offenen Aufgaben. 🎉</p>`;
}

// Änderungen direkt in der Liste speichern
$("#list").addEventListener("change", (e) => {
  const f = e.target.dataset.f; if (!f) return;
  const id = e.target.closest(".row").dataset.id;
  let v = e.target.value;
  if (f === "effort") v = v ? Number(v) : null;
  if (f === "due" || f === "comment") v = v || null;
  if (f === "title" && !v.trim()) return load();
  update(id, { [f]: v });
  if (f === "status" && v === "done") toast("Erledigt ✓ (unter „Erledigt“)");
  if (f === "lead" && tab === "backlog" && v !== "offen") toast(`An ${NAMES[v]} vergeben`);
});
$("#list").addEventListener("focusout", () => setTimeout(render, 0));
$("#list").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey && e.target.matches("textarea.title")) { e.preventDefault(); e.target.blur(); }
});
$("#list").addEventListener("click", async (e) => {
  const act = e.target.dataset.act; if (!act) return;
  const id = e.target.closest(".row").dataset.id;
  if (act === "reopen") update(id, { status: "offen" });
  if (act === "files") openFiles(id);
  if (act === "delete" && confirm("Aufgabe wirklich löschen?")) {
    const paths = (tasks.find((t) => t.id === id).attachments || []).map((a) => a.path);
    if (paths.length) await files.remove(paths);
    tasks = tasks.filter((t) => t.id !== id); render();
    const { error } = await sb.from("tasks").delete().eq("id", id);
    if (error) { toast("Löschen fehlgeschlagen"); load(); }
  }
});

$$(".tabs button").forEach((b) => (b.onclick = () => { tab = b.dataset.tab; render(); if (tab === "settings") showPush(); }));
$$("#filters button").forEach((b) => (b.onclick = () => { who = b.dataset.who; render(); }));

// Neue Aufgabe
$("#add").onclick = () => {
  const f = $("#new-form"); f.reset();
  f.lead.value = tab === "board" ? (who === "all" ? me : who) : "offen";
  $("#new-task").showModal(); f.title.focus();
};
$("#new-task").addEventListener("close", async () => {
  if ($("#new-task").returnValue !== "save") return;
  const f = $("#new-form");
  const row = {
    title: f.title.value.trim(), lead: f.lead.value, prio: f.prio.value,
    effort: f.effort.value ? Number(f.effort.value) : null,
    due: f.due.value || null, comment: f.comment.value.trim() || null, created_by: me,
  };
  if (!row.title) return;
  const { error } = await sb.from("tasks").insert(row);
  if (error) return toast("Speichern fehlgeschlagen: " + error.message);
  toast(row.lead === "offen" ? "Im Backlog gespeichert" : `Für ${NAMES[row.lead]} gespeichert`);
  load();
});

// ---------- Anhänge ----------
const files = sb.storage.from("attachments");
let filesTask = null;
async function openFiles(id) {
  filesTask = id;
  await renderFiles();
  $("#files-dlg").showModal();
}
async function renderFiles() {
  const t = tasks.find((x) => x.id === filesTask);
  $("#files-title").textContent = t.title;
  const list = t.attachments || [];
  if (!list.length) return ($("#files-list").innerHTML = '<p class="msg">Noch keine Anhänge.</p>');
  const { data: urls } = await files.createSignedUrls(list.map((a) => a.path), 3600);
  $("#files-list").innerHTML = list.map((a, i) => {
    const url = urls?.[i]?.signedUrl ?? "#";
    const preview = a.type?.startsWith("image/") ? `<img src="${url}" alt="">` : `<span class="fileicon">📄</span>`;
    return `<div class="file"><a href="${url}" target="_blank" rel="noopener">${preview}<span>${esc(a.name)}</span></a>
      <button type="button" data-path="${esc(a.path)}" aria-label="Anhang löschen">✕</button></div>`;
  }).join("");
}
$("#files-input").onchange = async (e) => {
  const t = tasks.find((x) => x.id === filesTask);
  const added = [];
  toast("Lade hoch…");
  for (const f of e.target.files) {
    const path = `${t.id}/${Date.now()}-${f.name.replace(/[^\w.-]+/g, "_")}`;
    const { error } = await files.upload(path, f, { contentType: f.type });
    if (error) { toast("Hochladen fehlgeschlagen: " + error.message); continue; }
    added.push({ path, name: f.name, type: f.type });
  }
  e.target.value = "";
  if (added.length) { await update(t.id, { attachments: [...(t.attachments || []), ...added] }); toast("Angehängt ✓"); }
  renderFiles();
};
$("#files-list").addEventListener("click", async (e) => {
  const path = e.target.dataset.path; if (!path || !confirm("Anhang löschen?")) return;
  const t = tasks.find((x) => x.id === filesTask);
  await files.remove([path]);
  await update(t.id, { attachments: t.attachments.filter((a) => a.path !== path) });
  renderFiles();
});

// ---------- Push ----------
const isIos = /iphone|ipad|ipod/i.test(navigator.userAgent);
const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone;

async function currentSub() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window)) return null;
  const reg = await navigator.serviceWorker.ready;
  return reg.pushManager.getSubscription();
}
async function showPush() {
  const hint = $("#push-hint");
  if (isIos && !standalone) {
    hint.textContent = "Auf dem iPhone geht Push nur, wenn die App auf dem Home-Bildschirm liegt: in Safari auf „Teilen“ → „Zum Home-Bildschirm“ tippen und die App von dort öffnen.";
    $("#push-enable").hidden = true; $("#push-prefs").hidden = true; return;
  }
  if (!("PushManager" in window)) { hint.textContent = "Dieser Browser unterstützt keine Push-Nachrichten."; $("#push-enable").hidden = true; return; }
  const sub = await currentSub();
  const row = sub && (await sb.from("push_subs").select("*").eq("endpoint", sub.endpoint).maybeSingle()).data;
  $("#push-enable").hidden = !!row; $("#push-prefs").hidden = !row;
  hint.textContent = row ? "Push ist auf diesem Gerät aktiv. Wähle, wofür du benachrichtigt wirst:" : "Push ist auf diesem Gerät aus.";
  if (row) for (const k of ["notify_new", "notify_assigned", "notify_due"]) $(`#push-prefs [name=${k}]`).checked = row[k];
}
$("#push-enable").onclick = async () => {
  if ((await Notification.requestPermission()) !== "granted") return toast("Benachrichtigungen wurden nicht erlaubt.");
  const reg = await navigator.serviceWorker.ready;
  const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: VAPID_PUBLIC_KEY });
  const { error } = await sb.from("push_subs").upsert({ endpoint: sub.endpoint, person: me, sub: sub.toJSON() });
  if (error) return toast("Fehler: " + error.message);
  toast("Push aktiviert"); showPush();
};
$("#push-prefs").addEventListener("change", async (e) => {
  const sub = await currentSub(); if (!sub) return;
  const { error } = await sb.from("push_subs").update({ [e.target.name]: e.target.checked }).eq("endpoint", sub.endpoint);
  toast(error ? "Fehler: " + error.message : "Gespeichert");
});
$("#push-disable").onclick = async () => {
  const sub = await currentSub();
  if (sub) { await sb.from("push_subs").delete().eq("endpoint", sub.endpoint); await sub.unsubscribe(); }
  toast("Push ausgeschaltet"); showPush();
};

if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
start();
