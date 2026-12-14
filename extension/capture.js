// Injected in the tab (after vendor/Readability.js and vendor/turndown.js): reads what the browser displays.
(() => {
  const toMarkdown = (html) => {
    const td = new TurndownService({ headingStyle: "atx", codeBlockStyle: "fenced" });
    td.remove(["script", "style", "noscript", "template"]);
    return td.turndown(html).replace(/\*{4}/g, "**").replace(/\n{3,}/g, "\n\n").trim(); // nested <strong> (LinkedIn) gives ****
  };
  // absolute links and images; inline (data:) images are dropped, they would weigh the source down
  const absolute = (root) => {
    for (const [sel, attr] of [["a[href]", "href"], ["img[src]", "src"]]) for (const e of root.querySelectorAll(sel)) {
      try {
        let u = new URL(e.getAttribute(attr), document.baseURI);
        // LinkedIn's outbound redirect (safety/go?url=…, plus a long token): the real target
        if (/(^|\.)linkedin\.com$/.test(u.hostname) && u.pathname.startsWith("/safety/go") && u.searchParams.get("url")) u = new URL(u.searchParams.get("url"));
        e.setAttribute(attr, u.href);
      } catch {}
    }
    for (const e of root.querySelectorAll('img[src^="data:"]')) e.remove();
  };
  // links of a block, in document order, for lib.js `permalink`: its anchors ({href, time}) and the post ids the page carries as attributes
  // (LinkedIn data-urn, Reddit permalink); `time` is true when the anchor wraps a <time>
  const LI_URN = /^urn:li:(?:activity|share|ugcPost):\d+$/;
  const linksOf = (root, el) => {
    const out = [];
    // LinkedIn's post id is often on the post container (data-urn, data-id) around the picked block, not in a link
    for (let n = el; n; n = n.parentElement) {
      const urn = [n.getAttribute?.("data-urn"), n.getAttribute?.("data-id")].find((v) => v && LI_URN.test(v));
      if (urn) { out.push({ href: `https://www.linkedin.com/feed/update/${urn}/`, time: false }); break; }
    }
    for (const n of root.querySelectorAll("a[href],[data-urn],[data-id],[permalink]")) {
      const urn = [n.getAttribute("data-urn"), n.getAttribute("data-id")].find((v) => v && LI_URN.test(v)), perm = n.getAttribute("permalink");
      if (urn) out.push({ href: `https://www.linkedin.com/feed/update/${urn}/`, time: false });
      if (perm) try { out.push({ href: new URL(perm, document.baseURI).href, time: false }); } catch {}
      if (n.matches("a[href]")) out.push({ href: n.getAttribute("href"), time: !!n.querySelector("time") });
    }
    return out.slice(0, 200);
  };
  // title of a picked block: its first heading, else its first sentence-like line (4 words at least: names, "Suivre", counters and dates are skipped),
  // cut on a word boundary near 80 characters; "" when there is none (the page's title of a feed is the same for every post)
  const GENERIC = /^(post du fil d.actualité|feed post|fil d.actualité)$|^\d[\d\s.,kKM]*\s*(commentaires?|partages?|réactions?|j.aime|likes?|reposts?|vues?|comments?|shares?|views?)\b/i;
  const titleOf = (text) => {
    const lines = text.split("\n").map((l) => [/^#+\s/.test(l), l.replace(/\(https?:[^)]*\)|^#+\s|[>*_`\[\]]/g, "").replace(/\s+/g, " ").trim()])
      .filter(([, l]) => l && !GENERIC.test(l) && l !== document.title.trim());
    const first = (lines.find(([h]) => h) ?? lines.find(([, l]) => l.split(" ").length >= 4))?.[1] ?? "";
    if (first.length <= 80) return first;
    const cut = first.slice(0, 80), sp = cut.lastIndexOf(" ");
    return `${(sp > 40 ? cut.slice(0, sp) : cut).replace(/[,;:.\s]+$/, "")}…`;
  };
  const SOCIAL = /(^|\.)(linkedin\.com|x\.com|twitter\.com|bsky\.app|reddit\.com|facebook\.com|instagram\.com|threads\.net)$/;
  const ok = (text) => ({ title: document.title.trim(), url: location.href, text });

  globalThis.__cortex = {
    titleOf,
    // Readability on a clone (it mutates its input); a page that is not an article (a feed, an app) falls back to its whole body
    page() {
      const article = new Readability(document.cloneNode(true)).parse();
      let html = article?.content, title = article?.title;
      if (!html || (article.textContent || "").trim().length < 250) {
        const body = document.body.cloneNode(true);
        absolute(body);
        html = body.innerHTML; title = "";
      }
      const holder = document.createElement("div");
      holder.innerHTML = html;
      absolute(holder);
      const text = toMarkdown(holder.innerHTML);
      return text ? { ...ok(text), title: (title || document.title).trim() } : { error: "Rien à envoyer : la page n'a pas de texte lisible." };
    },
    // one block picked by the user (picker.js): Markdown without the controls, plus its links to find its permalink
    element(el) {
      const holder = document.createElement("div");
      holder.append(el.cloneNode(true));
      absolute(holder);
      const links = linksOf(holder, el);
      for (const e of holder.querySelectorAll("svg,button,input,select,textarea,[hidden],.visually-hidden")) e.remove();
      // avatars and profile photos (author, commenters, reactions): noise in the source; then links left without text
      const AVATAR = /avatar|profil|profile|photo de|entityphoto|actor/i;
      for (const e of holder.querySelectorAll("img")) {
        const small = Math.max(+e.getAttribute("width") || 0, +e.getAttribute("height") || 0);
        if (AVATAR.test(`${e.alt} ${e.className}`) || (small && small <= 64)) e.remove();
      }
      for (const a of holder.querySelectorAll("a")) if (!a.textContent.trim() && !a.querySelector("img")) a.remove();
      if (el.localName === "li") holder.innerHTML = holder.firstElementChild?.innerHTML ?? ""; // a bare <li> would come out as a bullet
      let text = toMarkdown(holder.innerHTML);
      if (!text) return { error: "Ce bloc n'a pas de texte." };
      // the author, looked for in the whole post even when only its text was picked
      const post = el.closest('[data-urn],article,[role=article],[role=listitem],[data-testid=tweet],shreddit-post,shreddit-comment') || el;
      const author = (post.getAttribute("author") || [...post.querySelectorAll('a[href*="/in/"],a[href*="/company/"],[data-testid=User-Name] a')]
        .filter((a) => el.contains(post) || !el.contains(a)) // picked text only: a profile linked in it is a mention, not the author
        .map((a) => (a.querySelector('[aria-hidden="true"]')?.textContent.trim() || a.textContent.trim()).split(/\n|•/)[0].trim()).find(Boolean) || "").slice(0, 80);
      if (author && !text.startsWith(author)) text = `Auteur : ${author}\n\n${text}`;
      const title = titleOf(text.replace(/^Auteur : .*\n\n/, ""));
      return { ...ok(text), title, links };
    },
    selection() {
      const sel = getSelection(), holder = document.createElement("div");
      for (let i = 0; i < (sel?.rangeCount ?? 0); i++) holder.append(sel.getRangeAt(i).cloneContents());
      absolute(holder);
      const text = toMarkdown(holder.innerHTML);
      if (!text) return { error: "Aucune sélection de texte." };
      const title = SOCIAL.test(location.hostname) && titleOf(text); // on a feed the tab's title is the same for every post
      return { ...ok(text), ...(title && { title }) };
    },
  };
})();
