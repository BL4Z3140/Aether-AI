const MODEL = "gemini-3.5-flash-lite";
const $ = id => document.getElementById(id);

// Storage (stays only in this browser)
const load = (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } };
const save = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} };
let contacts = load("contacts", []);
let history = [];
let busy = false;

// ---- APPS: add a new app by adding one entry here ----
const enc = encodeURIComponent;
const digits = p => String(p || "").replace(/\D/g, "");
const findContact = name => contacts.find(c => c.name.toLowerCase().includes(String(name || "").toLowerCase().trim()) && name);
const APPS = {
  whatsapp: { label: "Open WhatsApp", fields: "contact, text",
    url: a => `https://wa.me/${digits(findContact(a.contact)?.phone)}?text=${enc(a.text || "")}` },
  call: { label: "Call", fields: "contact",
    url: a => findContact(a.contact) && `tel:${findContact(a.contact).phone}` },
  calendar: { label: "Add to Google Calendar", fields: "title, start, end (format YYYYMMDDTHHMMSS)",
    url: a => `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${enc(a.title || "Event")}` +
      (a.start && a.end ? `&dates=${enc(a.start)}/${enc(a.end)}` : "") },
  email: { label: "Write email", fields: "to, subject, body",
    url: a => `mailto:${enc(a.to || "")}?subject=${enc(a.subject || "")}&body=${enc(a.body || "")}` },
  maps: { label: "Open Maps", fields: "query",
    url: a => `https://www.google.com/maps/search/?api=1&query=${enc(a.query || "")}` },
  youtube: { label: "Search YouTube", fields: "query",
    url: a => `https://www.youtube.com/results?search_query=${enc(a.query || "")}` }
};

// Your own apps, added from Settings
let myApps = load("apps", []);
let tasks = load("tasks", []);
function registerApp(a) {
  APPS[a.id] = { label: `Open ${a.name}`, name: a.name, fields: "query", custom: true,
    url: x => a.url.replace("{query}", enc(x.query || "")) };
}
myApps.forEach(registerApp);
APPS.task = { fields: "title", internal: true };

function renderApps() {
  $("apps").replaceChildren(...Object.entries(APPS).filter(([, a]) => !a.internal).map(([id, a]) => {
    const b = document.createElement("button");
    b.textContent = a.name || id[0].toUpperCase() + id.slice(1);
    b.onclick = () => { $("text").value = `Use ${b.textContent}: `; $("text").focus(); };
    return b;
  }));
}
function renderTasks() {
  $("tasks").replaceChildren(...(tasks.length ? tasks : ["No tasks yet. Say “add a task”."]).map((t, i) => {
    const li = document.createElement("li");
    li.textContent = t;
    if (tasks.length) {
      const b = document.createElement("button");
      b.textContent = "Done";
      b.onclick = () => { tasks.splice(i, 1); save("tasks", tasks); renderTasks(); };
      li.appendChild(b);
    }
    return li;
  }));
}

function add(text, cls = "") {
  const d = document.createElement("div");
  d.className = "msg " + cls;
  d.textContent = text;
  $("log").appendChild(d);
  $("log").scrollTop = $("log").scrollHeight;
  return d;
}
function setState(text, working = false) {
  $("status").textContent = text;
  $("orb").classList.toggle("busy", working);
}
function speak(text) {
  if (!window.speechSynthesis) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = "en-IN";
  speechSynthesis.speak(u);
}
function showAction(action) {
  const app = action && APPS[action.app];
  if (!app) return;
  if (action.app === "task") {
    if (action.title) { tasks.push(action.title); save("tasks", tasks); renderTasks(); }
    return;
  }
  const url = app.url(action);
  if (!url) return add("I couldn't find that contact. Add it in Settings.");
  const link = document.createElement("a");
  link.className = "action";
  link.textContent = app.label;
  link.href = url;
  link.target = "_blank";
  link.rel = "noopener";
  $("log").appendChild(link);
  $("log").scrollTop = $("log").scrollHeight;
}

async function ask(q) {
  q = q.trim();
  if (!q || busy) return;
  const key = load("key", "");
  if (!key) { $("settings").open = true; return setState("Save your Gemini API key first"); }
  busy = true;
  $("text").value = "";
  add(q, "user");
  setState("Thinking…", true);
  history.push({ role: "user", parts: [{ text: q }] });
  const rules = `You are Aether, a friendly voice assistant. Reply in short, plain English.
Current date and time: ${new Date().toString()}.
Open tasks: ${tasks.join("; ") || "none"}.
Saved contacts: ${contacts.map(c => c.name).join(", ") || "none"}.
Always answer with JSON: {"reply": string, "action": null or {"app": string, ...fields}}.
Apps and fields: ${Object.entries(APPS).map(([n, a]) => `${n} (${a.fields})`).join("; ")}.
The user taps a button to finish each action, so never claim it is already sent or saved. Tasks are saved automatically.`;
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": key },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: rules }] },
        contents: history.slice(-9),
        generationConfig: { responseMimeType: "application/json" }
      })
    });
    if (!res.ok) throw new Error(res.status);
    const data = await res.json();
    const raw = data.candidates[0].content.parts.map(p => p.text || "").join("");
    const out = JSON.parse(raw);
    history.push({ role: "model", parts: [{ text: raw }] });
    add(out.reply);
    speak(out.reply);
    showAction(out.action);
    setState("Tap the orb and speak");
  } catch (e) {
    history.pop();
    $("text").value = q;
    setState(e.message === "429" ? "Free limit reached. Try again later." : `Request failed (${e.message}). Check your key.`);
  }
  busy = false;
}

// Voice input
const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
let rec = null;
$("orb").onclick = () => {
  if (rec) return rec.stop();
  if (!SR) return setState("Voice isn't supported here. Please type.");
  window.speechSynthesis?.cancel();
  rec = new SR();
  rec.lang = "en-IN";
  rec.onresult = e => ask(e.results[0][0].transcript);
  rec.onerror = () => setState("Couldn't hear you. Check mic permission.");
  rec.onend = () => { rec = null; $("orb").classList.toggle("busy", busy); };
  rec.start();
  setState("Listening…", true);
};
$("send").onclick = () => ask($("text").value);
$("text").onkeydown = e => { if (e.key === "Enter") ask($("text").value); };

// Settings and contacts
$("saveKey").onclick = () => {
  save("key", $("key").value.trim());
  $("key").value = "";
  setState("Key saved");
};
function renderContacts() {
  $("contacts").replaceChildren(...contacts.map((c, i) => {
    const li = document.createElement("li");
    li.textContent = `${c.name}: ${c.phone} `;
    const b = document.createElement("button");
    b.textContent = "Remove";
    b.onclick = () => { contacts.splice(i, 1); save("contacts", contacts); renderContacts(); };
    li.appendChild(b);
    return li;
  }));
}
function addContact(name, phone) {
  if (!name || !phone) return;
  contacts.push({ name: name.trim(), phone: phone.trim() });
  save("contacts", contacts);
  renderContacts();
}
$("addContact").onclick = () => {
  addContact($("cname").value, $("cphone").value);
  $("cname").value = $("cphone").value = "";
};
if (navigator.contacts?.select) {
  $("pick").onclick = async () => {
    const picked = await navigator.contacts.select(["name", "tel"], { multiple: true });
    picked.forEach(c => addContact(c.name?.[0], c.tel?.[0]));
  };
} else $("pick").hidden = true;

$("addApp").onclick = () => {
  const name = $("aname").value.trim(), url = $("aurl").value.trim();
  if (!name || !url.startsWith("https://")) return setState("Enter a name and an https:// link");
  const app = { id: "my_" + name.toLowerCase().replace(/\W+/g, "_"), name, url };
  myApps = myApps.filter(a => a.id !== app.id).concat(app);
  save("apps", myApps);
  registerApp(app);
  renderApps();
  $("aname").value = $("aurl").value = "";
  setState(`${name} connected`);
};
document.querySelectorAll("[data-cmd]").forEach(b => b.onclick = () => ask(b.dataset.cmd));
const tick = () => $("clock").textContent = new Date().toLocaleString("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
tick();
setInterval(tick, 10000);
renderApps();
renderTasks();
renderContacts();
add("Hello, I'm Aether. How can I help?");
