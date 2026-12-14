import { capture, pick, send, spaces } from "./lib.js";

const $ = (id) => document.getElementById(id), status = $("status");
const say = (text, err) => { status.textContent = text; status.className = err ? "err" : ""; };

// the destination, when the server has spaces (else the share goes to its default space)
spaces().then((s) => {
  if (!s) return;
  $("space").replaceChildren(...s.list.map(({ name, title }) => Object.assign(new Option(title || name, name), { selected: name === s.current })));
  $("space").hidden = false;
});

$("send").onclick = async () => {
  $("send").disabled = true;
  say("Envoi…");
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const { title, url, text } = await capture(tab.id, "page");
    const { space, queue } = await send({ title, url, text, note: $("note").value }, $("space").hidden ? undefined : $("space").value);
    status.className = "";
    status.replaceChildren(`Envoyé${space ? ` dans « ${space} »` : ""}. `, Object.assign(document.createElement("a"), { href: queue, target: "_blank", textContent: "File d'attente" }));
    $("note").value = "";
  } catch (e) { say(e.message, true); }
  $("send").disabled = false;
};

$("pick").onclick = async () => {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    await pick(tab.id);
    window.close(); // the picker works in the page
  } catch (e) { say(e.message, true); }
};
