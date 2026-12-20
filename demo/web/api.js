// The API of the static demo: lambda/lambda_app.py as the page sees it, over
// the examples of seed/tiddlers.json. Files a visitor attaches stay in their
// browser.
(function () {
  "use strict";

  const { site, serve, ApiError, refuse, hex, files } = window.StaticDemo;

  const HOUR = 3600 * 1000;
  const TYPES = ["text/vnd.tiddlywiki", "text/markdown", "text/plain"];
  const TITLE_MAX = 250;
  const TEXT_MAX_BYTES = 300000;
  const TAGS_MAX = 50;
  const STORY_MAX = 200;
  const DRAFTS_MAX = 15;
  const FILE_MB = 25;

  // The messages of the Lambda: the Russian text is the key.
  const LANGUAGES = ["en", "fr", "it"];
  const MESSAGES = {
    "Не найдено": ["Not found", "Introuvable", "Non trovato"],
    "Тиддлер уже изменили или он уже есть. Обновите страницу и повторите.": ["The tiddler has changed or already exists. Reload the page and try again.", "Le tiddler a changé ou existe déjà. Rechargez la page et réessayez.", "Il tiddler è cambiato o esiste già. Ricarica la pagina e riprova."],
    "Тиддлера нет": ["No such tiddler", "Tiddler introuvable", "Tiddler inesistente"],
    "Неизвестный тип тиддлера": ["Unknown tiddler type", "Type de tiddler inconnu", "Tipo di tiddler sconosciuto"],
    "Тиддлер уже изменили. Обновите страницу и повторите.": ["The tiddler has changed. Reload the page and try again.", "Le tiddler a changé. Rechargez la page et réessayez.", "Il tiddler è cambiato. Ricarica la pagina e riprova."],
    "Тиддлер с таким названием уже есть": ["A tiddler with this title already exists", "Un tiddler portant ce titre existe déjà", "Esiste già un tiddler con questo titolo"],
    "Тиддлер уже удалили. Сохраните его как новый.": ["The tiddler has been deleted. Save it as a new one.", "Le tiddler a été supprimé. Enregistrez-le comme nouveau.", "Il tiddler è stato eliminato. Salvalo come nuovo."],
    "Файл должен быть не больше {mb} МБ": ["The file must be at most {mb} MB", "Le fichier ne doit pas dépasser {mb} Mo", "Il file non deve superare {mb} MB"],
    "Нужен список до {count} названий": ["A list of up to {count} titles is needed", "Une liste de {count} titres au plus est attendue", "Serve un elenco di al massimo {count} titoli"],
    "Нужен ключ черновика": ["A draft key is needed", "Une clé de brouillon est nécessaire", "Serve la chiave della bozza"],
    "Не больше {count} тегов": ["At most {count} tags", "{count} tags au maximum", "Al massimo {count} tag"],
    "Черновиков уже {count}. Сохраните или отмените часть правок.": ["There are already {count} drafts. Save or cancel some edits.", "Il y a déjà {count} brouillons. Enregistrez ou annulez certaines modifications.", "Ci sono già {count} bozze. Salva o annulla alcune modifiche."],
    "Нужен список файлов": ["A list of files is needed", "Une liste de fichiers est attendue", "Serve un elenco di file"],
    "Нужно название": ["A title is needed", "Un titre est nécessaire", "Serve un titolo"],
    "Название длиннее {count} символов": ["The title is longer than {count} characters", "Le titre dépasse {count} caractères", "Il titolo supera {count} caratteri"],
    "В названии нельзя использовать [ ] { } | и переводы строки": ["A title cannot contain [ ] { } | or line breaks", "Un titre ne peut pas contenir [ ] { } | ni de retour à la ligne", "Un titolo non può contenere [ ] { } | né a capo"],
    "Текст слишком длинный": ["The text is too long", "Le texte est trop long", "Il testo è troppo lungo"],
  };
  const word = (text) => {
    const index = LANGUAGES.indexOf(document.documentElement.lang);
    return index >= 0 && MESSAGES[text] ? MESSAGES[text][index] : text;
  };
  const fail = (status, text, values = {}) => {
    throw new ApiError(status, undefined, word(text).replace(/\{(\w+)\}/g, (match, key) => (key in values ? String(values[key]) : match)));
  };

  const now = () => new Date().toISOString();
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  const bytes = (text) => new TextEncoder().encode(text).length;
  const fold = (text) => String(text || "").toLowerCase().replace(/ё/g, "е");

  // Values ---------------------------------------------------------------------

  function cleanTitle(value) {
    const title = typeof value === "string" ? value.trim() : "";
    if (!title) fail(400, "Нужно название");
    if (title.length > TITLE_MAX) fail(400, "Название длиннее {count} символов", { count: TITLE_MAX });
    // eslint-disable-next-line no-control-regex
    if (/[\x00-\x1f\x7f[\]{}|]/.test(title)) fail(400, "В названии нельзя использовать [ ] { } | и переводы строки");
    return title;
  }

  function cleanText(value) {
    const text = String(value ?? "").replace(/\r\n/g, "\n");
    if (bytes(text) > TEXT_MAX_BYTES) fail(413, "Текст слишком длинный");
    return text;
  }

  // eslint-disable-next-line no-control-regex
  const cleanLine = (value) => (typeof value === "string" ? value.replace(/[\x00-\x1f\x7f]/g, "").trim().slice(0, TITLE_MAX) : "");

  function cleanTags(value) {
    const tags = [...new Set((value || []).map(cleanTitle))];
    if (tags.length > TAGS_MAX) fail(400, "Не больше {count} тегов", { count: TAGS_MAX });
    return tags;
  }

  // Tiddlers: data.tiddlers[title], and every save, rename and delete in
  // data.revisions[title], oldest first -------------------------------------------

  function makeTiddler(title, text, tags, type, created, creator, modified, modifier) {
    return {
      title, text, tags, type, created, creator, modified, modifier, etag: hex(16),
      links: [...window.WikiText.links(text, type)].sort(compare), size: bytes(text),
    };
  }

  const meta = ({ text, ...rest }) => rest;

  function remember(data, tiddler, action, at, extra = {}) {
    const { title } = tiddler;
    data.revisions[title] = data.revisions[title] || [];
    data.revisions[title].push({ ...tiddler, etag: "", action, at, by: site.email, ...extra });
    data.revisions[title] = data.revisions[title].slice(-100);
  }

  function putTiddler(data, body) {
    const title = cleanTitle(body.title);
    const text = cleanText(body.text);
    const tags = cleanTags(body.tags);
    const type = body.type || TYPES[0];
    if (!TYPES.includes(type)) fail(400, "Неизвестный тип тиддлера");
    const at = now();
    const me = site.email;
    const taken = data.tiddlers[title];
    if (body.from_title && body.from_title !== title) {
      const old = data.tiddlers[cleanTitle(body.from_title)];
      if (!old || old.etag !== body.etag) fail(409, "Тиддлер уже изменили. Обновите страницу и повторите.");
      if (taken) fail(409, "Тиддлер с таким названием уже есть");
      const renamed = makeTiddler(title, text, tags, type, old.created, old.creator, at, me);
      delete data.tiddlers[old.title];
      data.tiddlers[title] = renamed;
      remember(data, renamed, "rename", at, { from_title: old.title });
      remember(data, old, "rename", at, { to_title: title });
      return renamed;
    }
    if (body.etag && !taken) fail(409, "Тиддлер уже удалили. Сохраните его как новый.");
    if (!body.etag && taken) fail(409, "Тиддлер с таким названием уже есть");
    if (body.etag && taken.etag !== body.etag) fail(409, "Тиддлер уже изменили или он уже есть. Обновите страницу и повторите.");
    const saved = makeTiddler(title, text, tags, type, taken ? taken.created : at, taken ? taken.creator : me, at, me);
    data.tiddlers[title] = saved;
    remember(data, saved, taken ? "save" : "create", at);
    return saved;
  }

  function deleteTiddler(data, title, etag) {
    const old = data.tiddlers[cleanTitle(title)] || fail(404, "Тиддлера нет");
    if (old.etag !== etag) fail(409, "Тиддлер уже изменили. Обновите страницу и повторите.");
    delete data.tiddlers[old.title];
    remember(data, old, "delete", now());
    return { deleted: old.title };
  }

  function search(data, query) {
    const words = fold(query).split(/\s+/).filter(Boolean).slice(0, 8);
    const found = [[], []];
    if (words.length) {
      Object.values(data.tiddlers).forEach(({ title, tags, text }) => {
        const name = fold(title);
        const all = `${name} ${fold(tags.join(" "))} ${fold(text)}`;
        if (words.every((one) => all.includes(one))) found[words.every((one) => name.includes(one)) ? 0 : 1].push(title);
      });
    }
    return { items: found.flatMap((titles) => titles.sort(compare)).slice(0, 200) };
  }

  function openTasks(data, tag) {
    const groups = Object.values(data.tiddlers).filter((tiddler) => !tag || tiddler.tags.includes(tag)).map(({ title, type, text }) => ({
      title, type, tasks: window.WikiText.tasks(text, type).filter((task) => !task.done),
    }));
    return { items: groups.filter((group) => group.tasks.length).sort((a, b) => compare(a.title.toLowerCase(), b.title.toLowerCase())) };
  }

  // What the visitor has open ------------------------------------------------------

  function putStory(data, titles) {
    if (!Array.isArray(titles) || titles.length > STORY_MAX) fail(400, "Нужен список до {count} названий", { count: STORY_MAX });
    data.story = [...new Set(titles.map(cleanLine).filter(Boolean))];
    return { modified: now() };
  }

  function putDraft(data, body) {
    const key = cleanLine(body.key);
    if (!key) fail(400, "Нужен ключ черновика");
    if (!data.drafts[key] && Object.keys(data.drafts).length >= DRAFTS_MAX) {
      fail(400, "Черновиков уже {count}. Сохраните или отмените часть правок.", { count: DRAFTS_MAX });
    }
    const modified = now();
    data.drafts[key] = {
      key, title: cleanLine(body.title), text: cleanText(body.text), tags: (body.tags || []).map(cleanLine).filter(Boolean).slice(0, TAGS_MAX),
      type: TYPES.includes(body.type) ? body.type : TYPES[0], etag: String(body.etag || ""), original: cleanLine(body.original),
      fresh: Boolean(body.fresh), modified,
    };
    return { modified };
  }

  // Files ---------------------------------------------------------------------------

  function presign(body) {
    const name = String(body.name || "").trim().split(/[\\/]/).pop();
    const [, stem, ext] = name.match(/^(.*?)(?:\.([^.]*))?$/);
    const clean = (stem.replace(/[^A-Za-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "file") + (ext ? `.${ext.replace(/[^A-Za-z0-9]+/g, "").slice(0, 10).toLowerCase()}` : "");
    const size = Number(body.size) || 0;
    if (size < 1 || size > FILE_MB * 1024 * 1024) fail(400, "Файл должен быть не больше {mb} МБ", { mb: FILE_MB });
    const key = `files/${hex(8)}/${clean}`;
    return { post: { url: "/api/upload", fields: { key } }, path: `/${key}`, name: clean, content_type: body.content_type || "application/octet-stream" };
  }

  // Files that no tiddler or draft mentions, older than an hour.
  function orphans(data) {
    const used = [...Object.values(data.tiddlers), ...Object.values(data.drafts)].map((item) => item.text).join("\n");
    const items = Object.entries(data.files)
      .filter(([key, { modified }]) => !used.includes(`/${key}`) && Date.now() - Date.parse(modified) > HOUR)
      .map(([key, { size, modified }]) => ({ key, path: `/${key}`, size, modified }));
    return items.sort((a, b) => compare(a.modified, b.modified));
  }

  async function cleanup(data, keys) {
    if (!Array.isArray(keys)) fail(400, "Нужен список файлов");
    const gone = orphans(data).filter((item) => keys.includes(item.key));
    for (const { key } of gone) {
      delete data.files[key];
      await files.drop(key);
    }
    const deleted = gone.map((item) => item.key);
    return { deleted, skipped: keys.filter((key) => !deleted.includes(key)), bytes: gone.reduce((sum, item) => sum + item.size, 0) };
  }

  files.showUnder("files/");

  // The page uploads with XMLHttpRequest, for the progress.
  const { open, send } = XMLHttpRequest.prototype;
  XMLHttpRequest.prototype.open = function (method, url, ...rest) {
    this.toDemo = url === "/api/upload";
    open.call(this, method, url, ...rest);
  };
  XMLHttpRequest.prototype.send = function (body) {
    if (!this.toDemo) {
      send.call(this, body);
      return;
    }
    window.fetch("/api/upload", { method: "POST", body }).then((response) => {
      Object.defineProperty(this, "status", { value: response.status });
      this.dispatchEvent(new ProgressEvent("load"));
    });
  };

  // Users, to look at ------------------------------------------------------------------

  const users = () => [
    { email: site.email, status: "CONFIRMED", enabled: true, admin: true, mfa: false, self: true, days: 300 },
    { email: "anna@example.com", status: "CONFIRMED", enabled: true, admin: false, mfa: true, self: false, days: 210 },
    { email: "ben@example.com", status: "FORCE_CHANGE_PASSWORD", enabled: true, admin: false, mfa: false, self: false, days: 2 },
    { email: "former@example.com", status: "CONFIRMED", enabled: false, admin: false, mfa: false, self: false, days: 400 },
  ].map(({ days, ...user }) => ({ ...user, created: new Date(Date.now() - days * 24 * HOUR).toISOString() }));

  // The examples, written over the last days; a ticked task was ticked later ---------------

  async function seed(moment) {
    const data = { tiddlers: {}, revisions: {}, drafts: {}, story: null, files: {} };
    site.seed.forEach(({ title, text, tags, type }, index) => {
      const created = new Date(moment.getTime() - (site.seed.length - index) * 22 * HOUR).toISOString();
      const before = text.replace(/\[x\]/g, "[ ]");
      const first = makeTiddler(title, before, tags, type, created, site.email, created, site.email);
      data.tiddlers[title] = first;
      remember(data, first, "create", created);
      if (before === text) return;
      const modified = new Date(moment.getTime() - 5 * HOUR).toISOString();
      data.tiddlers[title] = makeTiddler(title, text, tags, type, created, site.email, modified, site.email);
      remember(data, data.tiddlers[title], "save", modified);
    });
    // Left behind by a tiddler that is gone: something for Settings → Files.
    const left = new Blob(["Paint the fence green.\nBuy a longer ladder.\n"], { type: "text/plain" });
    const key = `files/${hex(8)}/garden-notes.txt`;
    await files.put(key, left);
    data.files[key] = { size: left.size, modified: new Date(moment.getTime() - 50 * HOUR).toISOString() };
    return data;
  }

  // Requests -------------------------------------------------------------------------------

  async function handle({ method, path, parts, query, body }, data) {
    switch (`${method} ${path}`) {
      case "GET /me": return { email: site.email, admin: true };
      case "GET /version":
        return {
          version: site.version, repository: site.repository, url: `https://github.com/${site.repository}/releases`,
          latest: site.version, newer: [], checked_at: now(), error: null,
        };
      case "GET /tiddlers": return { items: Object.values(data.tiddlers).sort((a, b) => compare(a.title, b.title)).map(meta), next_cursor: null };
      case "POST /tiddlers/get": return { items: [...new Set(body.titles)].map((title) => data.tiddlers[title]).filter(Boolean) };
      case "GET /search": return search(data, query.get("q"));
      case "GET /tasks": return openTasks(data, query.get("tag"));
      case "GET /tiddler": return data.tiddlers[cleanTitle(query.get("title"))] || fail(404, "Тиддлера нет");
      case "PUT /tiddler": return putTiddler(data, body);
      case "DELETE /tiddler": return deleteTiddler(data, query.get("title"), query.get("etag"));
      case "GET /revisions": return { items: [...(data.revisions[cleanTitle(query.get("title"))] || [])].reverse() };
      case "POST /files": return presign(body);
      case "POST /upload": {
        const file = body.get("file");
        await files.put(body.get("key"), file);
        data.files[body.get("key")] = { size: file.size, modified: now() };
        return [201, {}];
      }
      case "GET /state": return { story: data.story, drafts: Object.values(data.drafts).sort((a, b) => compare(a.modified, b.modified)) };
      case "PUT /state/story": return putStory(data, body.titles);
      case "PUT /state/draft": return putDraft(data, body);
      case "DELETE /state/draft":
        delete data.drafts[cleanLine(query.get("key"))];
        return { deleted: query.get("key") };
      case "GET /admin/users": return { items: users() };
      case "GET /admin/files": {
        const items = orphans(data);
        return { items, bytes: items.reduce((sum, item) => sum + item.size, 0) };
      }
      case "POST /admin/files/cleanup": return cleanup(data, body.keys);
    }
    if (parts[0] === "admin") refuse();
    return fail(404, "Не найдено");
  }

  serve({ seed, handle });
})();
