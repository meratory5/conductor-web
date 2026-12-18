// 置き場（pCloud）との読み書きと、端末の中の控え。形式は docs/スマホ版との同期の形式.md。
//
// - 一覧（listfolder）と保存（uploadfile）は、ブラウザから pCloud に直接つなぐ
// - ファイルの中身を読むことだけは、pCloud がブラウザからの呼び出しを断る（7010 Invalid link referer。Lectra のスマホ版で確かめてある）
//   ので、自分用の中継（relay/worker.js）を通す
// - 書くのは自分の名前のフォルダ（changes/web-xxxxxxxx/）に、新しい番号のファイルを足すだけ
import { Actions, applyLine, emptyState, parseLines } from "./core.js?v=12"; // ?v= は app.js の読み込みと同じにする（違うと core.js が 2 つ読まれる）。中身を変えて置き直すときは 3 か所とも上げる

const CFG = "conductor.web.cfg";
const CACHE = "conductor.web.cache"; // 前の版の控え（localStorage）。いまは IndexedDB に置く。見つけたら消す
const PENDING = "conductor.web.pending";
const AUTH = "conductor.web.auth";
const STAMP = "conductor.web.stamp";

const load = (k, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(k)) ?? fallback;
  } catch {
    return fallback;
  }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

const DEFAULT_RELAY = "https://conductor-pcloud-relay.lx-apps-4827.workers.dev";

const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, "0")).join("");

export function loadConfig() {
  // 中継の URL は初めから入れておく（iPhone で長い URL を打たずに済むように）。秘密ではない: 呼べるのはこのページからだけで、鍵は pCloud のログインが別に要る
  const c = { clientId: "", relayUrl: DEFAULT_RELAY, folder: "/Applications/Conductor", accessToken: "", apiBase: "", dev: "", ...load(CFG, {}) };
  if (!c.dev) {
    c.dev = `web-${hex(4)}`;
    save(CFG, c);
  }
  return c;
}
export const saveConfig = (c) => save(CFG, c);
export const connected = (c) => c.accessToken !== "" && c.apiBase !== "";

/** ログインの戻り先 = いま開いているこのページ（pCloud のアプリの Redirect URI に、これを登録する） */
export const redirectUri = () => location.origin + location.pathname;

export function startAuth(c) {
  save(AUTH, { at: Date.now() });
  location.assign(
    `https://my.pcloud.com/oauth2/authorize?client_id=${encodeURIComponent(c.clientId)}&response_type=token&redirect_uri=${encodeURIComponent(redirectUri())}`,
  );
}

/** ログインから戻ってきたところなら、鍵を受け取って設定に入れる。受け取ったら true */
export function finishAuth(c) {
  if (!location.hash.includes("access_token=")) return false;
  const p = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, "", location.pathname + location.search);
  // 自分で始めたログインの戻りだけを受け取る（よそのページが鍵つきの URL でここを開かせても、入れ替わらない）
  const began = load(AUTH, null);
  localStorage.removeItem(AUTH);
  if (!began || Date.now() - began.at > 30 * 60_000) return false;
  const token = p.get("access_token") ?? "";
  if (!token) return false;
  const host = p.get("hostname") ?? (p.get("locationid") === "2" ? "eapi.pcloud.com" : "api.pcloud.com");
  if (!["api.pcloud.com", "eapi.pcloud.com"].includes(host)) return false;
  c.accessToken = token;
  c.apiBase = `https://${host}`;
  saveConfig(c);
  return true;
}

export function disconnect(c) {
  c.accessToken = "";
  c.apiBase = "";
  saveConfig(c);
}

class LoginExpired extends Error {}

async function api(c, method, params, init) {
  let r;
  try {
    r = await fetch(`${c.apiBase}/${method}?${new URLSearchParams({ ...params, access_token: c.accessToken })}`, { referrerPolicy: "no-referrer", ...init });
  } catch {
    throw new Error("pCloud につながりません（電波を確かめてください）");
  }
  const j = await r.json();
  if (j.result === 1000 || j.result === 2000 || j.result === 2094) throw new LoginExpired("pCloud へのログインが切れています。つなぎ直してください");
  if (j.result !== 0) {
    const e = new Error(`pCloud エラー ${j.result}: ${j.error ?? ""}`);
    e.result = j.result;
    throw e;
  }
  return j;
}

async function readFile(c, fileid, asBlob = false) {
  const relay = c.relayUrl.replace(/\/+$/, "");
  let r;
  try {
    r = await fetch(`${relay}/read?${new URLSearchParams({ host: new URL(c.apiBase).host, fileid: String(fileid) })}`, {
      headers: { "X-Pcloud-Token": c.accessToken },
      referrerPolicy: "no-referrer",
    });
  } catch {
    throw new Error("中継につながりません（中継の URL を確かめてください）");
  }
  if (!r.ok) throw new Error(`中継が読めませんでした（${r.status}）`);
  return asBlob ? r.blob() : r.text();
}

// ---- 端末の中の置き場（IndexedDB）。控え（読んだ中身）と、まだ上げていない写真・録音を置く。localStorage は 5MB までで、資料の本文が入ると足りなくなる ----

let dbp = null;
const db = () =>
  (dbp ??= new Promise((ok, ng) => {
    const r = indexedDB.open("conductor-web", 1);
    r.onupgradeneeded = () => r.result.createObjectStore("kv");
    r.onsuccess = () => ok(r.result);
    r.onerror = () => ng(r.error);
  }));
const tx = async (mode, fn) => {
  const d = await db();
  return new Promise((ok, ng) => {
    const t = d.transaction("kv", mode);
    const q = fn(t.objectStore("kv"));
    t.oncomplete = () => ok(q?.result);
    t.onerror = t.onabort = () => ng(t.error);
  });
};
const idbGet = (k) => tx("readonly", (s) => s.get(k));
const idbSet = (k, v) => tx("readwrite", (s) => s.put(v, k));
const idbDel = (k) => tx("readwrite", (s) => s.delete(k));
const idbClear = () => tx("readwrite", (s) => s.clear());

const seqOf = (name) => (/^\d+\.jsonl$/.test(name) ? Number(name.slice(0, -6)) : null);

/** 端末の中の控え（前に読んだ中身・どのファイルまで読んだか・まだ出していない行）と、置き場との合わせ */
export class Store {
  /** 端末の中の控えを読んで作る */
  static async open(config) {
    localStorage.removeItem(CACHE);
    let cache = null;
    try {
      cache = await idbGet("cache");
    } catch {
      // 端末の中の置き場が使えない（プライベートブラウズなど）ときは、毎回ぜんぶ読み直す
    }
    return new Store(config, cache);
  }

  constructor(config, cache = null) {
    this.c = config;
    // 控えは、つないだ相手（フォルダ）ごと。別のフォルダにつなぎ直したら、前の中身を残さない
    const mine = cache && cache.v === 2 && cache.folder === config.folder && cache.dev === config.dev ? cache : null;
    this.state = { ...emptyState(), ...(mine?.state ?? {}) };
    /** まだ上げていない写真・録音の道筋（中身は IndexedDB の media:<道筋>） */
    this.mediaWaiting = mine?.mediaWaiting ?? [];
    this.urls = new Map();
    this.saving = Promise.resolve();
    this.seen = mine?.seen ?? {};
    this.syncedAt = mine?.syncedAt ?? null;
    this.actions = new Actions(this.state, config.dev, () => Date.now(), Math.max(mine?.lastStamp ?? 0, load(STAMP, 0)));
    this.pending = load(PENDING, []);
    // 前の回に出しそびれた行は、控えの中身にも入れ直す
    for (const l of this.pending) applyLine(this.state, l);
    this.busy = null;
    this.madeDirs = new Set();
    /** 元に戻せる 1 回ぶんの並び（この画面を開いているあいだだけ。閉じると消える。PC と同じ） */
    this.undos = [];
    /** 元に戻したぶん（やり直せる。新しく書くと消える。PC と同じ） */
    this.redos = [];
  }

  get waiting() {
    return this.pending.length + this.actions.out.length + this.mediaWaiting.length;
  }

  /** 画面で変えたあとに呼ぶ。書いた行を「まだ出していない」に移して、端末に控える */
  commit() {
    const step = this.actions.takeStep();
    if (step) {
      this.undos.push(step);
      if (this.undos.length > 50) this.undos.shift();
      this.redos = [];
    }
    this.#flushOut();
  }

  /** 画面の「元に戻す」に積まずに出す（AI の返事を書き込むときなど） */
  commitQuiet() {
    this.actions.takeStep();
    this.#flushOut();
  }

  /** 最後の 1 回ぶん（無ければ null） */
  get lastUndo() {
    return this.undos[this.undos.length - 1] ?? null;
  }

  /** 最後の 1 回ぶんを戻す。「元に戻しました: …」の 1 行を返す（無ければ null） */
  undo() {
    const step = this.undos.pop();
    if (!step) return null;
    const { skipped, back } = this.actions.reverse(step);
    if (back) this.redos.push(back);
    this.#flushOut();
    return `元に戻しました: ${step.label}${skipped ? `（ほかの端末で直してあった ${skipped} か所は、そのまま）` : ""}`;
  }

  /** 最後に戻したもの（無ければ null） */
  get lastRedo() {
    return this.redos[this.redos.length - 1] ?? null;
  }

  /** 最後に戻した 1 回ぶんを、もう一度やる。「やり直しました: …」の 1 行を返す（無ければ null） */
  redo() {
    const step = this.redos.pop();
    if (!step) return null;
    const { skipped, back } = this.actions.reverse(step);
    if (back) this.undos.push(back);
    this.#flushOut();
    return `やり直しました: ${step.label}${skipped ? `（ほかの端末で直してあった ${skipped} か所は、そのまま）` : ""}`;
  }

  #flushOut() {
    if (this.actions.out.length) {
      this.pending.push(...this.actions.out);
      this.actions.out.length = 0;
      save(PENDING, this.pending);
      save(STAMP, this.actions.lastStamp);
    }
    this.#saveCache();
  }

  /** 控えを端末に書く（順番に 1 つずつ。失敗しても止めない: 次に開いたとき読み直すだけ） */
  #saveCache() {
    const snap = {
      v: 2, folder: this.c.folder, dev: this.c.dev, state: this.state, seen: this.seen, syncedAt: this.syncedAt,
      lastStamp: this.actions.lastStamp, mediaWaiting: this.mediaWaiting,
    };
    this.saving = this.saving.then(() => idbSet("cache", snap)).catch(() => {});
    return this.saving;
  }

  static forget() {
    localStorage.removeItem(CACHE);
    localStorage.removeItem(PENDING);
    return idbClear().catch(() => {});
  }

  // ---- 写真・録音（置き場の media/<年>/<月>/<id>.<種類>。一度置いたら書き換えない） ----

  /** 新しい写真・録音を端末に置き、上げる列に入れる。→ 道筋 */
  async addMedia(blob, ext) {
    const d = new Date();
    const rel = `media/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${crypto.randomUUID ? crypto.randomUUID() : hex(16)}.${ext}`;
    await idbSet(`media:${rel}`, blob);
    this.mediaWaiting.push(rel);
    this.urls.set(rel, URL.createObjectURL(blob));
    await this.#saveCache();
    return rel;
  }

  /** 画面に出すための URL。まだ届いていない（相手が上げ終えていない）ものは null */
  async mediaUrl(rel) {
    if (this.urls.has(rel)) return this.urls.get(rel);
    let blob = await idbGet(`media:${rel}`).catch(() => null);
    if (!blob) {
      try {
        const st = await api(this.c, "stat", { path: `${this.c.folder.replace(/\/+$/, "")}/${rel}` });
        if (!st.metadata?.fileid) return null;
        blob = await readFile(this.c, st.metadata.fileid, true);
      } catch {
        return null;
      }
    }
    const type = rel.endsWith(".jpg") ? "image/jpeg" : rel.endsWith(".m4a") || rel.endsWith(".mp4") ? "audio/mp4" : "";
    const url = URL.createObjectURL(type ? new Blob([blob], { type }) : blob);
    this.urls.set(rel, url);
    return url;
  }

  /** 資料のファイル（pCloud の根からの道筋）を取ってきて、開くための URL にする。取れなければ null（アプリ登録が All folders のときだけ取れる） */
  async fileUrl(path) {
    try {
      const st = await api(this.c, "stat", { path: `/${String(path).replace(/^\/+/, "")}` });
      if (!st.metadata?.fileid) return null;
      const blob = await readFile(this.c, st.metadata.fileid, true);
      const ext = String(path).split(".").pop().toLowerCase();
      const type = { pdf: "application/pdf", txt: "text/plain;charset=utf-8", md: "text/plain;charset=utf-8", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", m4a: "audio/mp4", mp3: "audio/mpeg" }[ext];
      return URL.createObjectURL(type ? new Blob([blob], { type }) : blob);
    } catch {
      return null;
    }
  }

  async #sendMedia() {
    const base = this.c.folder.replace(/\/+$/, "");
    for (const rel of this.mediaWaiting.slice()) {
      const blob = await idbGet(`media:${rel}`);
      if (blob) {
        const parts = rel.split("/");
        const name = parts.pop();
        let dir = base;
        for (const p of parts) {
          dir = `${dir}/${p}`;
          if (!this.madeDirs.has(dir)) {
            await api(this.c, "createfolderifnotexists", { path: dir });
            this.madeDirs.add(dir);
          }
        }
        await api(this.c, "uploadfile", { path: dir, filename: name, nopartial: "1" }, { method: "PUT", body: blob });
      }
      this.mediaWaiting = this.mediaWaiting.filter((x) => x !== rel);
      await this.#saveCache();
      await idbDel(`media:${rel}`).catch(() => {});
    }
  }

  /** 受け取ってから送る。同時には 1 回だけ。→ 受け取って中身が変わったら true */
  sync() {
    this.busy ??= this.#sync().finally(() => (this.busy = null));
    return this.busy;
  }

  async #sync() {
    const c = this.c;
    const root = `${c.folder.replace(/\/+$/, "")}/changes`;
    let folders = [];
    try {
      folders = (await api(c, "listfolder", { path: root, recursive: "1" })).metadata.contents ?? [];
    } catch (e) {
      if (e.result !== 2005) throw e; // 2005 = フォルダがまだ無い（まだ誰も書いていない）
    }

    let changed = false;
    let mySeq = 0;
    for (const dir of folders) {
      if (!dir.isfolder) continue;
      const files = (dir.contents ?? [])
        .map((f) => ({ ...f, seq: seqOf(f.name) }))
        .filter((f) => !f.isfolder && f.seq !== null)
        .sort((a, b) => a.seq - b.seq);
      if (dir.name === c.dev) {
        mySeq = files.at(-1)?.seq ?? 0;
        continue;
      }
      for (const f of files) {
        const key = `${dir.name}/${f.name}`;
        const mark = String(f.hash ?? `${f.size}-${f.modified}`);
        if (this.seen[key] === mark) continue;
        let lines;
        try {
          lines = parseLines(await readFile(c, f.fileid));
        } catch (e) {
          if (e instanceof SyntaxError) break; // 届きかけのファイル。この書き手のぶんはここで止めて、次の回に読む
          throw e;
        }
        for (const l of lines) if (applyLine(this.state, l)) changed = true;
        this.seen[key] = mark;
      }
    }

    // 写真・録音を先に上げる（行が指す先が、行より先に置き場にあるように）
    if (this.mediaWaiting.length) await this.#sendMedia();

    const sending = this.pending.slice();
    if (sending.length) {
      const dir = `${root}/${c.dev}`;
      if (mySeq === 0) {
        if (!folders.length) await api(c, "createfolderifnotexists", { path: root });
        await api(c, "createfolderifnotexists", { path: dir });
      }
      const name = `${String(mySeq + 1).padStart(8, "0")}.jsonl`;
      const text = sending.map((l) => JSON.stringify(l)).join("\n") + "\n";
      // 種類（Content-Type）を付けない。付けるとブラウザの事前確認で pCloud に断られる
      await api(c, "uploadfile", { path: dir, filename: name, nopartial: "1" }, { method: "PUT", body: new Blob([text]) });
      this.pending = this.pending.slice(sending.length);
      save(PENDING, this.pending);
    }
    this.syncedAt = Date.now();
    await this.#saveCache();
    return changed;
  }
}

export { LoginExpired };
