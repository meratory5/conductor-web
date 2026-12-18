// Conductor のウェブ版の画面。決まり: 開けば「次の一歩」が 1 つ大きく出る。常に出すものを増やさない（ほかは畳むか、別のタブ）。
import {
  blockRepeatLabel, buildAgenda, endHm, exifTaken, buildToday, countUntil, dailyRule, isAllDay, isRepeating, monthlyRule, ruleParts, weekIndex, weeklyRule, dayLabel, dayOf, describeQuick, elapsedMs, formatElapsed, hasTag, hm, isAudio, live, noteMatches, parsePhotos, parseQuick,
  parseTags, PHASE_LABEL, planDayOf, planGoing, planThread, Pomodoro, POMODORO_DEFAULT, POMODORO_IDLE, REPEAT_LABEL, routeOf, tagCounts, tagList, wantOf,
} from "./core.js?v=12";
import { connected, disconnect, finishAuth, loadConfig, LoginExpired, redirectUri, saveConfig, startAuth, Store } from "./store.js?v=12";
import { AI_MODEL_NOTE, AI_MODELS, AI_WHO, aiByLabel, aiPick, aiReady, aiWho, answerAsk, answerPlan, applyAsk, loadAi, saveAi } from "./ai.js?v=15";

const $ = (id) => document.getElementById(id);

/** 小さな DOM の組み立て。h("button", {class: "btn", onclick: f}, "文字") */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat(3)) if (kid != null && kid !== false) el.append(kid);
  return el;
}

/** 中身を入れ替える（入れ子の並びと、false・null を受け付ける） */
const fill = (el, ...kids) => el.replaceChildren(...kids.flat(3).filter((k) => k != null && k !== false));

const cfg = loadConfig();

// 画面を確かめるための入口（PC の上の dev-server.mjs だけ。本物の pCloud には行かない）
const local = ["localhost", "127.0.0.1"].includes(location.hostname);
if (local && new URLSearchParams(location.search).has("dev")) {
  Object.assign(cfg, { accessToken: "dev", apiBase: `${location.origin}/fake`, relayUrl: `${location.origin}/fake-relay`, folder: "/Applications/Conductor" });
  saveConfig(cfg);
}

const justConnected = finishAuth(cfg);
let store = null;
let statusBad = false;
let tab = "today";
const openFolds = new Set();

function setStatus(text, bad = false) {
  statusBad = bad;
  const el = $("status");
  el.textContent = text;
  el.className = bad ? "bad" : "";
}

// ---- 日付と時刻の欄 ----

const dayToInput = (day) => (day == null ? "" : new Date(day * 86400000).toISOString().slice(0, 10));
const inputToDay = (s) => (s ? Math.floor(Date.parse(`${s}T00:00:00Z`) / 86400000) : null);
const minToInput = (m) => (m == null ? "" : `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`);
const inputToMin = (s) => (s ? Number(s.slice(0, 2)) * 60 + Number(s.slice(3, 5)) : null);
const todayNow = () => dayOf(new Date());

// ---- つなぐ前の画面 ----

function renderSetup() {
  $("app").hidden = true;
  $("tabs").hidden = true;
  const box = $("setup");
  box.hidden = false;
  const id = h("input", { type: "text", value: cfg.clientId, autocapitalize: "off", autocorrect: "off", spellcheck: "false" });
  const relay = h("input", { type: "url", value: cfg.relayUrl, placeholder: "https://…workers.dev", autocapitalize: "off", autocorrect: "off" });
  const folder = h("input", { type: "text", value: cfg.folder, autocapitalize: "off", autocorrect: "off" });
  const go = () => {
    cfg.clientId = id.value.trim();
    cfg.relayUrl = relay.value.trim();
    cfg.folder = folder.value.trim() || "/";
    saveConfig(cfg);
    if (!cfg.clientId || !cfg.relayUrl) return setStatus("Client ID と中継の URL を入れてください", true);
    startAuth(cfg);
  };
  box.replaceChildren(
    h("div", { class: "card hero" },
      h("div", { class: "label" }, "Conductor"),
      h("h1", {}, "pCloud につなぐ"),
      h("div", { class: "sub" }, "つなぐと、PC と同じ中身が出ます。"),
      h("label", { class: "field" }, "Client ID", id),
      h("p", { class: "note" }, "pCloud の My Applications で Conductor のアプリを開くと出ている値です。"),
      h("div", { class: "row" }, h("button", { class: "btn main", onclick: go }, "pCloud につなぐ")),
      h("details", {},
        h("summary", {}, "くわしく"),
        h("label", { class: "field" }, "中継の URL", relay),
        h("label", { class: "field" }, "置き場のフォルダ", folder),
        h("p", { class: "note" }, "pCloud のアプリの Redirect URI に登録する URL: ", h("b", {}, redirectUri())),
      ),
    ),
  );
}

// ---- 変える ----

/** 変える操作を 1 つ行い、画面を出し直して、少しあとに置き場と合わせる。できたら true。
 *  label は下に出す 1 行（省くと「「…」を済みにしました」のように書いた中身から作る） */
function act(fn, label = null) {
  let ok = true;
  try {
    fn(store.actions);
    commitAndOffer(label);
    setStatus("");
  } catch (e) {
    ok = false;
    setStatus(e.message, true);
  }
  render();
  scheduleSync(1500);
  return ok;
}

/** 書いた 1 回ぶんを控え、画面の下に「… [元に戻す]」を 30 秒出す（PC の SharedStore.cs の Undo と同じ。2026-12-12〜） */
function commitAndOffer(label = null) {
  const was = store.lastUndo;
  store.commit();
  const step = store.lastUndo;
  if (!step || step === was) return;
  if (label) step.label = label;
  toast(step.label, true);
}

let toastTimer = null;
function toast(text, undoable = false) {
  const el = $("toast");
  clearTimeout(toastTimer);
  fill(el, h("span", {}, text), undoable && h("button", { class: "btn small", onclick: undoLast }, "元に戻す"));
  el.hidden = false;
  toastTimer = setTimeout(() => (el.hidden = true), undoable ? 30_000 : 6_000);
}

function undoLast() {
  if (!store) return;
  const msg = store.undo();
  render();
  scheduleSync(1500);
  if (!msg) return toast("戻すものがありません");
  const el = $("toast");
  clearTimeout(toastTimer);
  fill(el, h("span", {}, msg), h("button", { class: "btn small", onclick: redoLast }, "やり直す"));
  el.hidden = false;
  toastTimer = setTimeout(() => (el.hidden = true), 30_000);
}

function redoLast() {
  if (!store) return;
  const msg = store.redo();
  render();
  scheduleSync(1500);
  if (msg) toast(msg, true);
  else toast("やり直すものがありません");
}

// ---- 下から出る画面（直す・書く） ----

const sheet = () => $("sheet");
function openSheet(title, body) {
  const s = sheet();
  s.replaceChildren(h("div", { class: "sheet-head" }, h("b", {}, title), h("button", { class: "btn small", onclick: closeSheet }, "閉じる")), body);
  if (!s.open) s.showModal();
  s.scrollTop = 0;
}
function closeSheet() {
  if (sheet().open) sheet().close();
  sheet().replaceChildren();
}
const field = (label, input) => h("label", { class: "field" }, label, input);
const sheetError = (msg) => {
  const e = sheet().querySelector(".err");
  if (e) e.textContent = msg;
};
/** 保存のボタン。fn が例外を出したら、その画面の中に出す */
function saveRow(fn, more = []) {
  const go = () => {
    try {
      fn(store.actions);
      commitAndOffer();
    } catch (e) {
      return sheetError(e.message);
    }
    closeSheet();
    setStatus("");
    render();
    scheduleSync(1500);
  };
  return [h("p", { class: "err" }), h("div", { class: "row" }, h("button", { class: "btn main", onclick: go }, "保存"), more)];
}
const removeLink = (label, question, fn) =>
  h("button", { class: "link warn", onclick: () => { if (confirm(question)) { closeSheet(); act(fn); } } }, label);

// ---- やること ----

function editTask(id) {
  const t = store.state.tasks[id];
  if (!t || t.deleted) return;
  const title = h("input", { type: "text", value: t.title });
  const day = h("input", { type: "date", value: dayToInput(t.day) });
  const time = h("input", { type: "time", value: minToInput(t.dueMin) });
  const repeat = h("select", {}, [["", "なし"], ...Object.entries(REPEAT_LABEL)].map(([v, l]) => h("option", { value: v, selected: (t.repeat ?? "") === v }, l)));
  const note = h("textarea", { rows: "2" }, t.note ?? "");
  const remind = h("input", { type: "number", inputmode: "numeric", min: "0", max: "10080", value: t.remind ?? "", placeholder: "空なら鳴らさない" });
  const links = h("textarea", { rows: "2", placeholder: "https://…（1 行に 1 つ）", autocapitalize: "off", autocorrect: "off", spellcheck: "false" }, t.links ?? "");
  // 時刻の無かったやることに時刻を入れたら、通知は「0 分前」から（1 行で足したときと同じ）
  time.addEventListener("change", () => { if (time.value && t.dueMin == null && remind.value === "") remind.value = "0"; });
  const steps = live(store.state.tasks).filter((s) => s.parentId === id).sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  const more = h("textarea", { rows: "2", placeholder: "1 行に 1 つ" });
  const stepList = steps.length
    ? h("ul", { class: "steps" }, steps.map((s) =>
        h("li", { class: `item${s.doneAt != null ? " done" : ""}` },
          checkBtn(s.doneAt != null, () => { act((a) => a.setTaskDone(s.id, s.doneAt == null)); editTask(id); }, "一歩を済みにする"),
          h("span", { class: "title" }, s.title),
          h("button", { class: "link warn", onclick: () => { act((a) => a.deleteTask(s.id)); editTask(id); } }, "消す"),
        )))
    : null;
  openSheet("やること", h("div", {},
    field("やること", title),
    h("div", { class: "two" }, field("日（空なら、いつか）", day), field("時刻", time)),
    h("div", { class: "row tight" },
      h("button", { class: "btn small", onclick: () => (day.value = dayToInput(todayNow())) }, "今日"),
      h("button", { class: "btn small", onclick: () => (day.value = dayToInput(todayNow() + 1)) }, "明日"),
      h("button", { class: "btn small", onclick: () => (day.value = "") }, "いつか"),
    ),
    field("くり返し", repeat),
    field("メモ", note),
    h("details", { open: t.remind != null || !!t.links },
      h("summary", {}, "通知・開く先"),
      field("通知（何分前。時刻があるときだけ。鳴るのは PC と Android）", remind),
      field("開く先（通知を押したら開く。1 行に 1 つ https://）", links)),
    h("details", { open: steps.length > 0 }, h("summary", {}, `小さな一歩${steps.length ? ` ${steps.length}` : "に分ける"}`), stepList, field("足す一歩", more)),
    saveRow((a) => {
      const d = inputToDay(day.value);
      if (repeat.value && d == null) throw new Error("くり返すものは、日を入れてください");
      const r = remind.value.trim() === "" ? null : Number(remind.value);
      a.updateTask(id, { title: title.value, note: note.value, day: d, dueMin: inputToMin(time.value), repeat: repeat.value, remind: r, links: links.value });
      a.splitTask(id, more.value.split("\n"));
    }),
    removeLink("このやることを消す", `「${t.title}」を消しますか？`, (a) => a.deleteTask(id)),
  ));
}

function checkBtn(on, onclick, label) {
  return h("button", { class: `check${on ? " on" : ""}`, onclick, "aria-label": label, "aria-pressed": String(on) }, h("i"));
}

function taskItem(t, today, showDay = false) {
  const done = t.doneAt != null;
  const meta = [showDay && t.day != null ? dayLabel(t.day, today) : null, t.dueMin != null ? hm(t.dueMin) : null, REPEAT_LABEL[t.repeat] ?? null]
    .filter(Boolean)
    .join(" ");
  return h("li", { class: `item${done ? " done" : ""}` },
    checkBtn(done, () => act((a) => a.setTaskDone(t.id, !done)), done ? "完了を取り消す" : "完了にする"),
    h("button", { class: "title", onclick: () => editTask(t.id) }, t.title),
    meta && h("span", { class: "meta" }, meta),
  );
}

// ---- 予定 ----

const isCal = (b) => String(b.id).startsWith("cal-");

/** b が null なら新しく足す。occDay は、毎週の予定のうち画面で押した回の日 */
function editBlock(b, occDay = null) {
  if (b && isCal(b)) {
    return openSheet("カレンダーの予定", h("div", {},
      h("h3", {}, b.title),
      h("p", { class: "note" }, `${dayLabel(b.day, todayNow())} ${isAllDay(b) ? "終日" : `${hm(b.startMin)}–${endHm(b.endMin)}`}`),
      b.note && h("p", { class: "body" }, b.note),
      h("p", { class: "note" }, "Google カレンダーの予定です。直すのはカレンダーのほうで。"),
      b.doneAt == null && h("div", { class: "row" }, h("button", { class: "btn main", onclick: () => { closeSheet(); act((a) => a.setBlockDone(b.id, b.day)); } }, "済み")),
    ));
  }
  const now = new Date();
  const start0 = b ? b.startMin : Math.min(23 * 60, (now.getHours() + 1) * 60);
  const title = h("input", { type: "text", value: b?.title ?? "" });
  const day = h("input", { type: "date", value: dayToInput(occDay ?? b?.day ?? todayNow()) });
  const start = h("input", { type: "time", value: minToInput(start0) });
  const end = h("input", { type: "time", value: minToInput(b ? b.endMin : start0 + 60) }); // 0 時をまたぐ予定は「1:00」のように出て、始まりより前なら次の日
  const note = h("textarea", { rows: "2" }, b?.note ?? "");
  // くり返し: なし・毎週・毎月 N 日・毎月 第 N 曜日（2026-12-18 利用者「毎月何日 とか、毎月第二 第四日曜日 みたいなのに対応できる？」。core.js の monthlyRule）
  const W = "日月火水木金土";
  // 2026-12-18 夜: 毎日・N 日ごと・平日・毎年・祝日は休み・終わり（日付か回数）も（利用者「その案、全部実装しよう」）
  const rule0 = b && b.repeat === "monthly" ? monthlyRule(b) : null;
  const wrule0 = b && b.repeat === "weekly" ? weeklyRule(b) : null;
  const parts0 = b ? ruleParts(b) : { main: "", holidays: false };
  const daysN = h("input", { type: "number", min: "1", max: "99", inputmode: "numeric", value: String(b && b.repeat === "daily" ? dailyRule(b).every : 1) });
  const holidays = h("input", { type: "checkbox", checked: parts0.holidays });
  const holidayLine = h("label", { class: "checkline" }, holidays, "祝日は休み（日本の祝日の回は出さない）");
  const endKind = h("select", {}, h("option", { value: "" }, "ずっと"), h("option", { value: "date" }, "この日まで"), h("option", { value: "count" }, "回数"));
  const endDate = h("input", { type: "date", value: b?.until != null ? dayToInput(b.until) : "" });
  const endCount = h("input", { type: "number", min: "1", max: "999", value: "10", inputmode: "numeric" });
  endKind.value = b?.until != null ? "date" : "";
  const endBox = h("div", {});
  const dailyBox = h("div", {}, field("何日ごと（1 = 毎日）", daysN));
  let wdays = wrule0 && !wrule0.plain ? [...wrule0.days] : null; // null = 「日」の欄の曜日だけ
  const every = h("select", {}, [[1, "毎週"], [2, "隔週（2 週ごと）"], [3, "3 週ごと"], [4, "4 週ごと"]].map(([v, l]) => h("option", { value: String(v) }, l)));
  every.value = String(wrule0?.every ?? 1);
  const weekBox = h("div", {});
  // 終日（0:00〜24:00。利用者「日付だけ決める、『終日』機能はある？」）
  const allDay = h("input", { type: "checkbox", checked: !!b && isAllDay(b) });
  // 終わりが始まりと同じか前なら、次の日のその時刻まで（0 時をまたぐ予定。2026-12-19〜）
  const nextDayNote = h("p", { class: "note" });
  const drawNextDay = () => {
    const s = inputToMin(start.value), e = inputToMin(end.value);
    nextDayNote.textContent = s != null && e != null && e <= s ? `次の日の ${hm(e)} まで` : "";
  };
  start.oninput = end.oninput = drawNextDay;
  drawNextDay();
  const timesRow = h("div", {}, h("div", { class: "two" }, field("始まり", start), field("終わり", end)), nextDayNote);
  const drawAllDay = () => { timesRow.style.display = allDay.checked ? "none" : ""; };
  allDay.onchange = drawAllDay;
  drawAllDay();
  const dateOf = () => inputToDay(day.value) ?? occDay ?? todayNow();
  const dom = () => new Date(dateOf() * 86400000).getUTCDate();
  const nthOf = (x) => { const dt = new Date(x * 86400000); return [Math.floor((dt.getUTCDate() - 1) / 7) + 1, dt.getUTCDay()]; };
  let nth = rule0?.nth ? rule0.nth.map((p) => [...p]) : [nthOf(dateOf())];
  const repeat = h("select", {},
    h("option", { value: "" }, "なし"),
    h("option", { value: "daily" }, "毎日・何日ごと"),
    h("option", { value: "weekdays" }, "平日（月〜金）"),
    h("option", { value: "weekly" }, "毎週"),
    h("option", { value: "mdate" }, "毎月（日付）"),
    h("option", { value: "mnth" }, "毎月（第何・何曜日）"),
    h("option", { value: "yearly" }, "毎年"));
  repeat.value = !b || isCal(b) ? "" : b.repeat === "daily" ? "daily" : b.repeat === "yearly" ? "yearly"
    : b.repeat === "weekly" ? (parts0.main === "1,2,3,4,5" ? "weekdays" : "weekly") : rule0 ? (rule0.nth ? "mnth" : "mdate") : "";
  const dateNote = h("p", { class: "note" });
  const nthBox = h("div", {});
  const nSel = h("select", {}, [1, 2, 3, 4, 5, -1].map((n) => h("option", { value: String(n) }, n === -1 ? "最終" : `第 ${n}`)));
  const wSel = h("select", {}, [...W].map((c, i) => h("option", { value: String(i) }, `${c}曜`)));
  const drawRepeat = () => {
    weekBox.style.display = repeat.value === "weekly" ? "" : "none";
    const dw = new Date(dateOf() * 86400000).getUTCDay();
    const cur = wdays ?? [dw];
    fill(weekBox,
      h("div", { class: "row", style: "flex-wrap: wrap; gap: 6px" }, [...W].map((c, i) => h("button", { class: `btn small${cur.includes(i) ? " main" : ""}`, style: "padding: 6px 0; width: 40px", onclick: () => {
        const nx = cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i].sort((a, b) => a - b);
        wdays = nx.length ? nx : null;
        drawRepeat();
      } }, c))),
      field("間隔", every),
      h("p", { class: "note" }, "曜日ごとに時刻を変えるときは、時刻ごとに別の予定にする"));
    const md = new Date(dateOf() * 86400000);
    dateNote.textContent = repeat.value === "mdate" ? `毎月 ${dom()} 日（その日が無い月は飛ばす。日は「日」の欄で決まる）`
      : repeat.value === "yearly" ? `毎年 ${md.getUTCMonth() + 1}/${md.getUTCDate()}（日は「日」の欄で決まる。2/29 はうるう年だけ）` : "";
    dateNote.style.display = repeat.value === "mdate" || repeat.value === "yearly" ? "" : "none";
    dailyBox.style.display = repeat.value === "daily" ? "" : "none";
    holidayLine.style.display = repeat.value ? "" : "none";
    endBox.style.display = repeat.value ? "" : "none";
    fill(endBox, field("終わり", endKind), endKind.value === "date" && field("最後の回の日", endDate), endKind.value === "count" && field("何回で終わり", endCount));
    nthBox.style.display = repeat.value === "mnth" ? "" : "none";
    fill(nthBox,
      h("div", { class: "row", style: "flex-wrap: wrap; gap: 6px" }, nth.map(([n, w], i) => h("button", { class: "btn", onclick: () => { nth.splice(i, 1); drawRepeat(); } }, `${n === -1 ? "最終" : `第 ${n}`} ${W[w]}曜 ×`))),
      h("div", { class: "row" }, nSel, wSel, h("button", { class: "btn", onclick: () => {
        const p = [+nSel.value, +wSel.value];
        if (!nth.some(([n, w]) => n === p[0] && w === p[1])) nth.push(p);
        drawRepeat();
      } }, "足す")),
      h("p", { class: "note" }, "第 5 が無い月は飛ばす"));
  };
  repeat.onchange = drawRepeat;
  endKind.onchange = drawRepeat;
  day.addEventListener("change", drawRepeat);
  drawRepeat();
  /** 選んだくり返しを { repeat, rule } に */
  const repeatValue = () => {
    const rv = repeatMain();
    if (!rv.repeat) return rv;
    const out = { ...rv, rule: rv.rule + (holidays.checked ? "!h" : "") };
    if (endKind.value === "date") {
      const u = inputToDay(endDate.value);
      if (u == null) throw new Error("終わりの日を入れてください");
      out.until = u;
    } else if (endKind.value === "count") {
      const n = Math.floor(+endCount.value);
      if (!(n >= 1)) throw new Error("回数を入れてください");
      out.until = countUntil({ id: "new", day: dateOf(), ...out, until: null }, n);
      if (out.until == null) throw new Error("その回数の回が見つかりません");
    } else out.until = null;
    return out;
  };
  const repeatMain = () => {
    if (repeat.value === "daily") {
      const n = Math.floor(+daysN.value);
      if (!(n >= 1 && n <= 99)) throw new Error("何日ごとは 1〜99 で入れてください");
      return { repeat: "daily", rule: n === 1 ? "" : `/${n}:${dateOf() % n}` };
    }
    if (repeat.value === "weekdays") return { repeat: "weekly", rule: "1,2,3,4,5" };
    if (repeat.value === "yearly") { const md = new Date(dateOf() * 86400000); return { repeat: "yearly", rule: `${md.getUTCMonth() + 1}-${md.getUTCDate()}` }; }
    if (repeat.value === "weekly") {
      const n = +every.value;
      const dw = new Date(dateOf() * 86400000).getUTCDay();
      const ds = wdays ?? [dw];
      if (n === 1 && ds.length === 1 && ds[0] === dw) return { repeat: "weekly", rule: "" }; // 前からの形（古い版でも同じに見える）
      // 隔週などは「日」の欄の日の週を 1 回目にする
      return { repeat: "weekly", rule: ds.join(",") + (n > 1 ? `/${n}:${weekIndex(dateOf()) % n}` : "") };
    }
    if (repeat.value === "mdate") return { repeat: "monthly", rule: String(dom()) };
    if (repeat.value === "mnth") {
      if (!nth.length) throw new Error("第何・何曜日を 1 つ以上足してください");
      return { repeat: "monthly", rule: nth.map(([n, w]) => `${n}:${w}`).join(",") };
    }
    return { repeat: "", rule: "" };
  };
  // くり返す予定は、Google カレンダーと同じく「この予定」か「これ以降のすべての予定」かを選ぶ（2026-12-18 利用者の頼み。core.js の weeklyEdit）
  const occ = occDay ?? b?.day;
  const repeatNow = !!b && isRepeating(b);
  const scope = h("select", {}, h("option", { value: "this" }, "この予定"), h("option", { value: "following" }, "これ以降のすべての予定"));
  openSheet(b ? "予定" : "予定を足す", h("div", {},
    field("何をするか", title),
    field("日", day),
    h("label", { class: "checkline" }, allDay, "終日"),
    timesRow,
    !(b && isCal(b)) && field("くり返し", repeat),
    weekBox,
    dailyBox,
    dateNote,
    nthBox,
    holidayLine,
    endBox,
    field("メモ", note),
    repeatNow && field("変えるのは（くり返す予定）", scope),
    saveRow((a) => {
      const d = inputToDay(day.value);
      const s = allDay.checked ? 0 : inputToMin(start.value);
      let e = allDay.checked ? 1440 : inputToMin(end.value);
      if (d == null || s == null || e == null) throw new Error("日と時刻を入れてください");
      if (e <= s) e += 1440; // 終わりが始まりより前 → 次の日のその時刻まで
      const rv = b && isCal(b) ? {} : repeatValue();
      const v = { day: d, startMin: s, endMin: e, title: title.value, note: note.value, ...rv };
      if (!b) return a.createBlock(v);
      if (!repeatNow) return a.updateBlock(b.id, v);
      const vals = { day: d, startMin: s, endMin: e, title: title.value, note: note.value };
      if (scope.value === "this") return a.editWeekly(b.id, occ, "this", vals);
      // これ以降: くり返しを「なし」にしたなら、この回からはくり返さない 1 回きりにする
      if (rv.repeat) return a.editWeekly(b.id, occ, "following", { ...vals, ...rv });
      a.editWeekly(b.id, occ, "following", null);
      a.createBlock({ ...vals, repeat: "" });
    }, b && b.doneAt == null && h("button", { class: "btn", onclick: () => { closeSheet(); act((a) => a.setBlockDone(b.id, occDay ?? b.day)); } }, "済み")),
    b && !repeatNow && removeLink("この予定を消す", `「${b.title}」を消しますか？`, (a) => a.deleteBlock(b.id)),
    repeatNow && removeLink("この予定を消す", `「${b.title}」の ${dayLabel(occ, todayNow())} の回だけを消しますか？\n（ほかの回はそのまま）`, (a) => a.editWeekly(b.id, occ, "this", null)),
    repeatNow && removeLink("これ以降のすべての予定を消す", `「${b.title}」を ${dayLabel(occ, todayNow())} の回から先、ぜんぶ消しますか？`, (a) => a.editWeekly(b.id, occ, "following", null)),
  ));
}

function renderPlan() {
  const today = todayNow();
  const days = buildAgenda(store.state, today).filter((d) => d.day === today || d.entries.length);
  fill($("plan"),
    h("div", { class: "row top" }, h("button", { class: "btn main", onclick: () => editBlock(null) }, "予定を足す")),
    days.map((d) => [
      h("h2", {}, dayLabel(d.day, today)),
      h("div", { class: "list" }, d.entries.length
        ? h("ul", {}, d.entries.map((e) => {
            if (e.block) {
              const b = e.block;
              const orig = store.state.blocks[b.id] ?? b;
              return h("li", { class: `item${b.doneAt != null ? " done" : ""}` },
                h("span", { class: "time" }, isAllDay(b) ? "終日" : hm(e.startMin)),
                h("button", { class: "title", onclick: () => editBlock(orig, b.day) }, b.title),
                h("span", { class: "meta" }, [isAllDay(b) ? null : e.carry ? `–${hm(e.endMin)} 前の日から` : `–${endHm(b.endMin)}`, blockRepeatLabel(b), isCal(b) ? "カレンダー" : null].filter(Boolean).join(" ")),
              );
            }
            const t = e.task;
            return h("li", { class: "item" },
              checkBtn(false, () => act((a) => a.setTaskDone(t.id, true)), "完了にする"),
              h("button", { class: "title", onclick: () => editTask(t.id) }, t.title),
              h("span", { class: "meta" }, e.overdue ? "残り" : t.dueMin != null ? hm(t.dueMin) : ""),
            );
          }))
        : h("div", { class: "empty" }, "予定は、ありません。")),
    ]),
    h("p", { class: "note center" }, "今日から 2 週間ぶんです。"),
  );
}

// ---- 今日 ----

const subOf = (idea) => {
  if (idea.kind === "block") return isAllDay(idea.block) ? "終日" : `${hm(idea.block.startMin)}–${endHm(idea.block.endMin)}`;
  if (idea.kind === "task") return idea.step?.title ?? (idea.task.dueMin != null ? hm(idea.task.dueMin) : "");
  const a = idea.activity;
  return a.nextNote ? `次はここから: ${a.nextNote}` : (a.firstStep ?? "");
};
const titleOf = (idea) => idea.block?.title ?? idea.task?.title ?? idea.activity?.name ?? "";
const startArgs = (idea) =>
  idea.kind === "block" ? { blockId: idea.block.id } : idea.kind === "task" ? { taskId: idea.task.id } : { activityId: idea.activity.id };

/** 始める。ポモドーロが動いていたら止める（同時に 2 つの時計を動かさない） */
function start(args) {
  if (pomo.phase !== "idle") setPomo(Pomodoro.stop(pomo));
  act((a) => a.startSession({ ...args, targetMin: 10 }));
}

/** 終える。やりたいことなら「次はここから」を聞く */
function finish(s) {
  if (s.taskId != null || s.blockId != null || s.activityId == null) return act((a) => a.completeSession(s.id));
  const next = h("input", { type: "text", value: store.state.activities[s.activityId]?.nextNote ?? "" });
  openSheet("終える", h("div", {},
    field("次はここから（書かなくても大丈夫）", next),
    saveRow((a) => a.completeSession(s.id, next.value)),
  ));
}

function pause(s) {
  const note = h("input", { type: "text", value: s.resumeNote ?? "" });
  openSheet("中断", h("div", {},
    field("次はここから（書かなくても大丈夫）", note),
    saveRow((a) => a.pauseSession(s.id, note.value)),
  ));
}

function renderHero(ctx) {
  const hero = $("hero");
  if (ctx.active) {
    const s = ctx.active;
    hero.replaceChildren(
      h("div", { class: "label" }, "いま"),
      h("h1", {}, s.title),
      h("div", { class: "sub" }, ctx.activeStep?.title ?? ""),
      h("div", { class: "clock", id: "clock" }, formatElapsed(elapsedMs(s, Date.now()))),
      h("div", { class: "row" },
        h("button", { class: "btn main", onclick: () => finish(s) }, "終える"),
        h("button", { class: "btn", onclick: () => pause(s) }, "中断"),
      ),
    );
    return;
  }
  const n = ctx.next;
  if (!n) {
    hero.replaceChildren(h("div", { class: "label" }, "次の一歩"), h("h1", {}, "いまは、ありません"), h("div", { class: "sub" }, "下の欄から足せます。"));
    return;
  }
  const second =
    n.kind === "block"
      ? h("button", { class: "btn", onclick: () => act((a) => a.setBlockDone(n.block.id, n.block.day)) }, "済み")
      : h("button", { class: "btn", onclick: () => act((a) => (n.kind === "task" ? a.deferTask(n.task.id) : a.deferActivity(n.activity.id))) }, "後回し");
  hero.replaceChildren(
    h("div", { class: "label" }, "次の一歩"),
    h("h1", {}, titleOf(n)),
    h("div", { class: "sub" }, subOf(n)),
    h("div", { class: "row" }, h("button", { class: "btn main", onclick: () => start(startArgs(n)) }, "まず 10 分だけ"), second),
  );
}

// 返事を待っている案があるとき（want に案の id）は、開いて出す。利用者が閉じたら、その案のあいだは閉じたまま
// （2026-12-18 利用者: 案が出ても iPhone のウェブ版にボタンが出ていない ← 畳んだ欄の中にあって見えなかった）
const shutFor = new Map();
function fold(key, label, count, body, want = null) {
  if (count === 0) return null;
  const open = openFolds.has(key) || (want != null && shutFor.get(key) !== want);
  const d = h("details", { open, "data-want": want ?? "" }, h("summary", { id: `sum-${key}` }, count == null ? label : `${label} ${count}`), body);
  d.addEventListener("toggle", () => {
    if (d.open) openFolds.add(key);
    else { openFolds.delete(key); if (want != null) shutFor.set(key, want); }
  });
  return d;
}

// ---- AI に頼む（PC の AI が案を返す。「実行」を押すまでは何も変わらない） ----

const lines = (text) => String(text ?? "").split("\n").filter((l) => l.trim() !== "").map((l) => h("div", {}, l));

function askCard(a) {
  const st = a.state;
  const btn = (label, fn, cls = "btn small") => h("button", { class: cls, onclick: () => act(fn) }, label);
  return h("div", { class: "ask" },
    h("div", { class: "ask-text" }, a.text),
    st === "open" && h("div", { class: "note" }, "待っています（PC が動いているときに返ります）"),
    st === "thinking" && h("div", { class: "note" }, "考えています…"),
    st === "approved" && h("div", { class: "note" }, "実行を待っています"),
    st === "undo" && h("div", { class: "note" }, "戻すのを待っています"),
    st === "cancelled" && h("div", { class: "note" }, "やめました"),
    a.reply && h("div", { class: "body" }, a.reply),
    a.aiBy && h("div", { class: "note" }, `答えた AI: ${aiByLabel(a.aiBy)}`),
    st === "proposed" && [h("div", { class: "note" }, "こう変えます。これでいいですか？（押すまで何も変わりません）"), h("div", { class: "changes" }, lines(a.changes))],
    st === "done" && a.changes && h("div", { class: "changes" }, lines(a.changes)),
    st === "undone" && h("div", { class: "note" }, a.undoNote || "元に戻しました"),
    h("div", { class: "row tight" },
      st === "proposed" && [h("button", { class: "btn small main", onclick: () => approve(a) }, "実行"), btn("やめる", (x) => x.cancelAsk(a.id))],
      st === "done" && a.aiFrom != null && btn("元に戻す", (x) => x.undoAsk(a.id)),
      !["open", "thinking", "approved", "undo", "proposed"].includes(st) && btn("消す", (x) => x.deleteAsk(a.id)),
      st === "open" && btn("取り消す", (x) => x.deleteAsk(a.id)),
    ),
  );
}

/** 前の形の頼みごと（kind が plan でないもの）。残っているときだけ出す。新しく頼むのは、いちばん上の欄から */
function askFold() {
  const asks = live(store.state.asks).filter((a) => a.kind !== "plan").sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0)).slice(0, 5);
  if (!asks.length) return null;
  // 返事を待っている案は別にして上に出す（renderToday）。ほかは「前に AI に頼んだこと」に畳む
  const waiting = asks.filter((a) => a.state === "proposed");
  const rest = asks.filter((a) => a.state !== "proposed");
  return [
    waiting.length && fold("askwait", `AI の案が ${waiting.length} 件（これでいいですか？）`, null, h("div", { class: "card" }, waiting.map(askCard)), waiting.map((a) => a.id).join(",")),
    rest.length && fold("ask", "前に AI に頼んだこと", null, h("div", { class: "card" }, rest.map(askCard))),
  ].filter(Boolean);
}

// ---- ポモドーロ（ページを開いているあいだだけ数える。通知は出ない） ----

const POMO = "conductor.web.pomo";
let pomo = (() => {
  try {
    return { ...POMODORO_IDLE, ...JSON.parse(localStorage.getItem(POMO)) };
  } catch {
    return { ...POMODORO_IDLE };
  }
})();
function setPomo(s) {
  pomo = s;
  localStorage.setItem(POMO, JSON.stringify(s));
}
let audio = null;
function beep() {
  try {
    const o = audio.createOscillator();
    const g = audio.createGain();
    o.connect(g).connect(audio.destination);
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.2, audio.currentTime);
    g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 1.2);
    o.start();
    o.stop(audio.currentTime + 1.2);
  } catch {
    // 音が出せない端末では、画面の表示だけ
  }
}
function pomoDo(fn) {
  try {
    audio ??= new (window.AudioContext ?? window.webkitAudioContext)(); // 押したときに作っておく（あとで鳴らせるように）
    audio.resume?.();
  } catch {
    // 音なしで続ける
  }
  const was = pomo.phase;
  setPomo(fn(pomo, POMODORO_DEFAULT, Date.now(), todayNow()));
  if (pomo.phase === "focus" && was !== "focus") act((a) => a.pauseRunningSessions());
  else render();
}
const pomoLabel = () =>
  pomo.phase === "idle" ? "ポモドーロ" : `ポモドーロ ${PHASE_LABEL[pomo.phase]} ${formatElapsed(Pomodoro.remainingMs(pomo, Date.now()))}${pomo.pausedLeftMs != null ? "（止めています）" : ""}`;

function hiddenFold(ctx) {
  const list = ctx.rows.filter((r) => hiddenIds.has(r.task.id));
  return fold("hidden", "隠したもの", list.length, h("div", { class: "list" }, h("ul", {}, list.map((r) =>
    h("li", { class: `item${r.task.doneAt != null ? " done" : ""}` },
      h("span", { class: "title pad" }, r.task.title),
      h("button", { class: "btn small", onclick: () => setHidden(r.task.id, false) }, "戻す"))))));
}

function pomoFold() {
  const idle = pomo.phase === "idle";
  const today = todayNow();
  const count = pomo.statDay === today ? pomo.completed : 0;
  return fold("pomo", pomoLabel(), null, h("div", { class: "card" },
    idle
      ? h("div", { class: "row tight" }, h("button", { class: "btn main", onclick: () => pomoDo((s, set, t, d) => Pomodoro.startFocus(s, set, t, d)) }, `集中を始める（${POMODORO_DEFAULT.focusMin} 分）`))
      : h("div", { class: "row tight" },
          h("button", { class: "btn", onclick: () => pomoDo((s, _, t) => Pomodoro.togglePause(s, t)) }, pomo.pausedLeftMs != null ? "再開" : "一時停止"),
          h("button", { class: "btn", onclick: () => pomoDo((s, set, t, d) => Pomodoro.skip(s, set, t, d)) }, "飛ばす"),
          h("button", { class: "btn", onclick: () => pomoDo((s) => Pomodoro.stop(s)) }, "止める"),
        ),
    h("p", { class: "note" }, `${count ? `今日 ${count} 回。` : ""}この画面を開いているあいだだけ数えます。`),
  ));
}

// ---- 左へずらして隠す（2026-12-18 利用者「おわったタスクを（終わってないタスクも）、左スライドで非表示にできるようにせよ」） ----
// 隠すのは今日の画面からだけで、やること自体は消さない。この端末の中（localStorage）にだけ覚える（ほかの端末・PC には出る）。
// 下の「隠したもの」から戻せる

const HIDE = "conductor.web.hidden";
let hiddenIds = (() => {
  try {
    return new Set(JSON.parse(localStorage.getItem(HIDE)) ?? []);
  } catch {
    return new Set();
  }
})();
function setHidden(id, on) {
  on ? hiddenIds.add(id) : hiddenIds.delete(id);
  localStorage.setItem(HIDE, JSON.stringify([...hiddenIds]));
  render();
}

/** li を左へずらせるようにする。90px 以上ずらして離すと onGone */
function swipeable(li, onGone) {
  let x0 = null, y0 = 0, dx = 0, moved = false;
  li.classList.add("swipe");
  li.addEventListener("pointerdown", (e) => { x0 = e.clientX; y0 = e.clientY; dx = 0; moved = false; });
  li.addEventListener("pointermove", (e) => {
    if (x0 == null) return;
    dx = e.clientX - x0;
    if (!moved && Math.abs(e.clientY - y0) > 10 && Math.abs(e.clientY - y0) > Math.abs(dx)) { x0 = null; li.style.transform = ""; return; } // 縦のスクロール
    if (Math.abs(dx) > 10) moved = true;
    if (moved && dx < 0) { li.classList.add("swiping"); li.style.transform = `translateX(${dx}px)`; }
  });
  const end = () => {
    if (x0 == null) return;
    x0 = null;
    li.classList.remove("swiping");
    if (dx < -90) { li.classList.add("gone"); setTimeout(onGone, 200); } else li.style.transform = "";
  };
  li.addEventListener("pointerup", end);
  li.addEventListener("pointercancel", end);
  li.addEventListener("click", (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true); // ずらしたあとの指離れで、題を押したことにしない
  return li;
}

function renderToday() {
  const ctx = buildToday(store.state, new Date());
  renderHero(ctx);
  const items = [
    ...ctx.blocks.map((b) =>
      h("li", { class: `item${b.doneAt != null ? " done" : ""}` },
        h("span", { class: "time" }, isAllDay(b) ? "終日" : hm(b.startMin)),
        h("button", { class: "title", onclick: () => editBlock(store.state.blocks[b.id] ?? b, b.day) }, b.title),
        b.doneAt == null && h("button", { class: "btn small", onclick: () => act((a) => a.setBlockDone(b.id, b.day)) }, "済み"),
      ),
    ),
    ...ctx.rows.filter((r) => !hiddenIds.has(r.task.id)).map((r) => swipeable(taskItem(r.task, ctx.today), () => {
      setHidden(r.task.id, true);
      setStatus(`「${r.task.title}」を今日の画面から隠しました（下の「隠したもの」から戻せます）`);
    })),
  ];
  $("today").replaceChildren(items.length ? h("ul", {}, items) : h("div", { class: "empty" }, "今日の予定とやることは、ありません。"));
  // 返事（これでいいですか？）を待っている AI の案は、いちばん上の欄のすぐ下に出す（下のほうの畳んだ欄に置くと気づかない）
  const ai = [planFold(ctx.today), ...(askFold() ?? [])].filter(Boolean);
  const now = ai.filter((d) => d.dataset.want);
  $("asknow").replaceChildren(...now);
  $("folds").replaceChildren(
    ...[
      fold("paused", "中断している", ctx.paused.length,
        h("div", { class: "list" }, h("ul", {}, ctx.paused.map((s) =>
          h("li", { class: "item" },
            h("span", { class: "title pad" }, s.title, s.resumeNote ? h("div", { class: "note", style: "margin:0" }, `次はここから: ${s.resumeNote}`) : null),
            h("button", { class: "btn small", onclick: () => act((a) => a.resumeSession(s.id)) }, "再開"),
          ))))),
      fold("others", "ほかの候補", ctx.active ? 0 : ctx.others.length,
        h("div", { class: "list" }, h("ul", {}, ctx.others.map((o) =>
          h("li", { class: "item" },
            h("span", { class: "title pad" }, titleOf(o)),
            h("button", { class: "btn small", onclick: () => start(startArgs(o)) }, "これにする"),
          ))))),
      ...ai.filter((d) => !d.dataset.want),
      pomoFold(),
      hiddenFold(ctx),
    ].filter(Boolean),
  );
}

// ---- AI と話す（いちばん上の欄から送ったもの。PC の TodayCards.cs の PlanCard と同じ。「この予定にする」を押した案だけが入る） ----

let planNew = false; // 「新しい話にする」を押した（次に送るものを新しい話として始める）
const dayWord = (d, today) => (d === today ? "今日" : d === today + 1 ? "明日" : dayLabel(d, today));

function planTurn(a, isLast) {
  const st = a.state;
  const btn = (label, fn, cls = "btn small") => h("button", { class: cls, onclick: () => act(fn) }, label);
  const note = { proposed: isLast ? "これでいいですか？（押すまで予定表は変わりません）" : "", open: "考えています…（AI の返事を待っています）", thinking: "考えています…", approved: "予定表に入れています", undo: "元に戻しています", cancelled: "（この案は使っていません）", failed: "できませんでした" }[st]
    ?? (st === "done" && a.aiFrom != null ? "予定表に入れました" : st === "undone" ? (a.undoNote || "元に戻しました") : "");
  return [
    h("div", { class: "bubble me" }, a.text),
    h("div", { class: "bubble ai" },
      a.reply && h("div", { class: "body" }, a.reply),
      (isLast || st === "done") && ["proposed", "done"].includes(st) && a.changes && h("div", { class: "changes" }, lines(a.changes)),
      note && h("div", { class: "note" }, note),
      a.aiBy && a.reply && h("div", { class: "note" }, `答えた AI: ${aiByLabel(a.aiBy)}`),
      isLast && ["proposed", "open", "thinking"].includes(st) || (isLast && st === "done" && a.aiFrom != null)
        ? h("div", { class: "row tight" },
            st === "proposed" && [h("button", { class: "btn small main", onclick: () => approve(a) }, "この予定にする"), btn("やめる", (x) => x.cancelAsk(a.id))], // やめる: 2026-12-18 利用者「あ、やっぱやめた。ボタンが欲しい」
            st === "done" && btn("元に戻す", (x) => x.undoAsk(a.id)),
            (st === "open" || st === "thinking") && btn("取り消す", (x) => x.deleteAsk(a.id)))
        : null),
  ];
}

function planFold(today) {
  const going = planNew ? null : planGoing(store.state.asks, today, Date.now());
  const thread = going ? planThread(store.state.asks) : [];
  const last = thread[thread.length - 1];
  const head = !going ? "AI と話す"
    : `AI と話す（${dayWord(going.day ?? today, today)}の予定）${going.state === "proposed" ? "　案が出ています" : ["open", "thinking"].includes(going.state) ? "　考えています…" : ""}`;
  return fold("plan", head, null, h("div", { class: "card" },
    thread.slice(-8).map((a) => planTurn(a, a === last)),
    last && ["proposed", "done"].includes(last.state) && h("p", { class: "note" }, "直したいことは、いちばん上の欄に書いて送る（続きとして AI に届く）"),
    !thread.length && h("p", { class: "note" }, "いちばん上の欄に書いて送ると、ここで AI と話せます。例:「今日は研究を 3 時間とピアノ。19 時から飲み会」。" + (aiReady() ? "返事はこの端末の AI（Gemini）から来ます。" : aiPick() ? `返事は PC の ${AI_WHO[aiWho()]} から、PC が動いているあいだに来ます。` : "返事は、AI をつないである PC が動いているあいだに来ます（すべて → 設定 で、この端末から AI を呼べます）。")),
    thread.length > 0 && h("button", { class: "link", onclick: () => { planNew = true; render(); } }, "新しい話にする"),
  ), going ? `${going.id}:${going.state}` : null); // 続いている話（6 時間以内）は上に開いて出す（チャットのように上の欄から返す）。返事が来たら、畳んであっても開き直す
}

// ---- 日記 ----

let noteView = { files: false, tag: null, query: "", more: 30 };

/** 選んだ写真を縮めた写しにする（長い辺 1600px の JPEG。元の写真には触らない） */
async function shrink(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const scale = Math.min(1, 1600 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement("canvas");
    c.width = Math.round(img.naturalWidth * scale);
    c.height = Math.round(img.naturalHeight * scale);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok, ng) => c.toBlob((b) => (b ? ok(b) : ng(new Error("写真を読めませんでした"))), "image/jpeg", 0.85));
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 写真・録音を 1 つ出す。届いていなければ「まだ届いていません」 */
function mediaEl(p, small = false) {
  const audioFile = isAudio(p.file);
  const el = audioFile ? h("audio", { controls: true, preload: "none" }) : h("img", { class: small ? "thumb" : "photo", alt: p.name ?? "" });
  const wrap = h("div", { class: "media" }, el);
  store.mediaUrl(p.file).then((url) => {
    if (url) el.src = url;
    else wrap.replaceChildren(h("span", { class: "note" }, audioFile ? "録音は、まだ届いていません" : "写真は、まだ届いていません"));
  });
  return wrap;
}

// ---- 地図で場所を選ぶ（OpenStreetMap のタイルを自分で並べる。押した所に印。名前で探す・地名は Nominatim） ----

const TILE = 256;
const MAPV = "conductor.web.map";
const toPx = (lat, lon, z) => {
  const n = TILE * 2 ** z;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return [((lon + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
};
const fromPx = (x, y, z) => {
  const n = TILE * 2 ** z;
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI, lon: ((((x / n) * 360) % 360) + 360) % 360 - 180 };  // 2026-12-12 直し: 前は 180 度ずれていた（印が画面の外に出た）
};
// このページは referrer を出さない（index.html）。OpenStreetMap はタイルと Nominatim に referrer か名乗りを求めるので、ここだけ出どころ（ページの先頭）を出す
const OSM_REF = "strict-origin-when-cross-origin";
const osmJson = (url) => fetch(url, { referrerPolicy: OSM_REF, headers: { Accept: "application/json" } }).then((r) => {
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
});
function placeNameOf(r) {
  if (r?.name) return r.name;
  for (const k of ["amenity", "shop", "building", "road", "neighbourhood", "suburb", "city"]) if (r?.address?.[k]) return r.address[k];
  return "";
}

/** 地図の画面を上に重ねて開く。「ここにする」で done({ lat, lon, name }) */
/** spots を渡すと「日記の地図」（選ばない。青い印を押すとその日記を開く。PC の MapPicker.ShowSpots と同じ。2026-12-18〜） */
function pickPlace(init, done, spots = null) {
  const dlg = $("mapSheet");
  let view = { lat: 35.681, lon: 139.767, z: 12 }; // 初めは東京駅のあたり。前に見ていた所を覚える
  try {
    Object.assign(view, JSON.parse(localStorage.getItem(MAPV)) ?? {});
  } catch {
    // 覚えていなければ東京駅
  }
  let pin = init.lat != null ? { lat: init.lat, lon: init.lon } : null;
  if (pin) view = { lat: pin.lat, lon: pin.lon, z: Math.max(view.z, 16) };
  if (spots?.length) view = { lat: spots[0].lat, lon: spots[0].lon, z: Math.max(view.z, 13) }; // 新しいものから並んでいる
  const dots = (spots ?? []).map(() => h("div", { class: "pin spot" }));
  let found = "";
  const cache = new Map();
  const tiles = h("div", { class: "tiles" });
  const mark = h("div", { class: "pin" });
  const zbtn = (label, by) => h("button", { type: "button", onpointerdown: (e) => e.stopPropagation(), onclick: () => zoomAt(view.z + by, null) }, label);
  const box = h("div", { class: "map" }, tiles, mark, h("div", { class: "zoom" }, zbtn("＋", 1), zbtn("－", -1)), h("div", { class: "osm" }, "© OpenStreetMap"));
  if (spots) box.insertBefore(h("div", {}, ...dots), mark);
  const msg = h("p", { class: "note" }, spots ? `場所を付けた日記 ${spots.length} 件。青い印を押すと、その日記を開きます。` : pin ? "印の所が入っています。別の所を押すと付け直します。" : "地図を動かして、場所を押してください。");
  const q = h("input", { type: "search", placeholder: "名前で探す（駅・店など）", enterkeyhint: "search" });
  const ok = h("button", { class: "btn main", disabled: !pin, onclick: () => {
    localStorage.setItem(MAPV, JSON.stringify(view));
    dlg.close();
    done({ ...pin, name: found });
  } }, "ここにする");

  function draw() {
    const W = box.clientWidth;
    const H = box.clientHeight;
    const z = view.z;
    const n = 2 ** z;
    const [cx, cy] = toPx(view.lat, view.lon, z);
    const imgs = [];
    for (let x = Math.floor((cx - W / 2) / TILE); x <= Math.floor((cx + W / 2) / TILE); x++) {
      for (let y = Math.max(0, Math.floor((cy - H / 2) / TILE)); y <= Math.min(n - 1, Math.floor((cy + H / 2) / TILE)); y++) {
        const key = `${z}/${((x % n) + n) % n}/${y}`;
        let img = cache.get(key);
        if (!img) {
          img = h("img", { alt: "", draggable: "false", referrerpolicy: OSM_REF, src: `https://tile.openstreetmap.org/${key}.png` });
          if (cache.size > 300) cache.clear();
          cache.set(key, img);
        }
        img.style.transform = `translate(${Math.round(x * TILE - cx + W / 2)}px, ${Math.round(y * TILE - cy + H / 2)}px)`;
        imgs.push(img);
      }
    }
    tiles.replaceChildren(...imgs);
    (spots ?? []).forEach((sp, i) => {
      const [px, py] = toPx(sp.lat, sp.lon, z);
      dots[i].style.transform = `translate(${Math.round(px - cx + W / 2)}px, ${Math.round(py - cy + H / 2)}px)`;
    });
    mark.hidden = !pin;
    if (pin) {
      const [px, py] = toPx(pin.lat, pin.lon, z);
      mark.style.transform = `translate(${Math.round(px - cx + W / 2)}px, ${Math.round(py - cy + H / 2)}px)`;
    }
  }
  /** at（地図の中の点）が動かないように拡大・縮小する。at が null なら真ん中 */
  function zoomAt(z, at) {
    z = Math.max(3, Math.min(19, z));
    if (z === view.z) return;
    const W = box.clientWidth;
    const H = box.clientHeight;
    const p = at ?? [W / 2, H / 2];
    const [cx, cy] = toPx(view.lat, view.lon, view.z);
    const under = fromPx(cx + p[0] - W / 2, cy + p[1] - H / 2, view.z);
    const [ux, uy] = toPx(under.lat, under.lon, z);
    view = { ...fromPx(ux - (p[0] - W / 2), uy - (p[1] - H / 2), z), z };
    draw();
  }
  async function nameOfPin() {
    const at = pin;
    try {
      const r = await osmJson(`https://nominatim.openstreetmap.org/reverse?format=json&zoom=18&accept-language=ja&lat=${at.lat.toFixed(6)}&lon=${at.lon.toFixed(6)}`);
      if (pin !== at) return; // 待つあいだに付け直した
      found = placeNameOf(r);
      if (found) msg.textContent = `印を付けました（${found}）。「ここにする」で日記に入ります。`;
    } catch {
      // 地名が取れなくても、場所は入る
    }
  }
  function setPin(p, text) {
    pin = p;
    found = "";
    ok.disabled = false;
    msg.textContent = text;
    draw();
    nameOfPin();
  }
  async function search() {
    const text = q.value.trim();
    if (!text) return;
    msg.textContent = "探しています…";
    try {
      const r = await osmJson(`https://nominatim.openstreetmap.org/search?format=json&limit=1&accept-language=ja&q=${encodeURIComponent(text)}`);
      if (!r.length) return (msg.textContent = `「${text}」は見つかりませんでした。地図を動かして、押して選んでください。`);
      const p = { lat: Number(r[0].lat), lon: Number(r[0].lon) };
      view = { ...p, z: 17 };
      pin = p;
      found = text;
      ok.disabled = false;
      msg.textContent = "見つけた所に印を付けました。違えば、正しい所を押してください。";
      draw();
    } catch (e) {
      msg.textContent = `探せませんでした（${e.message}）。地図を動かして、押して選んでください。`;
    }
  }
  function here() {
    if (!navigator.geolocation) return (msg.textContent = "この端末では、いまの場所が取れません。");
    msg.textContent = "いまの場所を取っています…";
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const p = { lat: pos.coords.latitude, lon: pos.coords.longitude };
        view = { ...p, z: Math.max(view.z, 17) };
        setPin(p, "いまの場所に印を付けました。");
      },
      () => (msg.textContent = "いまの場所が取れませんでした（設定で、このページに位置情報を許してください）。"),
      { enableHighAccuracy: true, timeout: 15000 },
    );
  }

  // 動かす（1 本の指・マウス）、拡大（2 本の指・ホイール）、押す（動かさずに離した所に印）
  const pts = new Map();
  let drag = null;
  let pinch = null;
  const local = (e) => {
    const r = box.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };
  const spread = () => {
    const [a, b] = [...pts.values()];
    return [Math.hypot(a[0] - b[0], a[1] - b[1]), [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]];
  };
  box.addEventListener("pointerdown", (e) => {
    box.setPointerCapture(e.pointerId);
    pts.set(e.pointerId, local(e));
    if (pts.size === 1) drag = { from: local(e), c: toPx(view.lat, view.lon, view.z), moved: false };
    else if (pts.size === 2) {
      drag = null;
      pinch = { d: spread()[0], z: view.z };
    }
  });
  box.addEventListener("pointermove", (e) => {
    if (!pts.has(e.pointerId)) return;
    pts.set(e.pointerId, local(e));
    if (pinch && pts.size === 2) {
      const [d, mid] = spread();
      const z = pinch.z + Math.round(Math.log2(d / pinch.d));
      if (z !== view.z) zoomAt(z, mid);
      return;
    }
    if (!drag) return;
    const [x, y] = local(e);
    const dx = x - drag.from[0];
    const dy = y - drag.from[1];
    if (!drag.moved && Math.hypot(dx, dy) < 6) return;
    drag.moved = true;
    const p = fromPx(drag.c[0] - dx, drag.c[1] - dy, view.z);
    view = { ...view, lat: Math.max(-85, Math.min(85, p.lat)), lon: p.lon };
    draw();
  });
  const up = (e) => {
    if (!pts.has(e.pointerId)) return;
    if (drag && !drag.moved && pts.size === 1 && e.type === "pointerup" && spots) {
      // 押した所にいちばん近い印（22px 以内）の日記を開く
      const [x, y] = local(e);
      const [cx, cy] = toPx(view.lat, view.lon, view.z);
      let best = null;
      for (const sp of spots) {
        const [px, py] = toPx(sp.lat, sp.lon, view.z);
        const d = Math.hypot(px - cx + box.clientWidth / 2 - x, py - cy + box.clientHeight / 2 - y);
        if (d < 22 && (!best || d < best.d)) best = { d, sp };
      }
      if (best) {
        localStorage.setItem(MAPV, JSON.stringify(view));
        dlg.close();
        best.sp.open();
      } else msg.textContent = "青い印を押すと、その日記を開きます。";
    } else if (drag && !drag.moved && pts.size === 1 && e.type === "pointerup") {
      const [x, y] = local(e);
      const [cx, cy] = toPx(view.lat, view.lon, view.z);
      setPin(fromPx(cx + x - box.clientWidth / 2, cy + y - box.clientHeight / 2, view.z), "印を付けました。「ここにする」で日記に入ります（別の所を押せば付け直し）。");
    }
    pts.delete(e.pointerId);
    if (pts.size < 2) pinch = null;
    if (pts.size === 0) drag = null;
  };
  box.addEventListener("pointerup", up);
  box.addEventListener("pointercancel", up);
  box.addEventListener("wheel", (e) => {
    e.preventDefault();
    zoomAt(view.z + (e.deltaY < 0 ? 1 : -1), local(e));
  }, { passive: false });

  dlg.replaceChildren(
    h("div", { class: "sheet-head" }, h("b", {}, spots ? "日記の地図" : "地図で選ぶ"), h("button", { class: "btn small", onclick: () => dlg.close() }, "閉じる")),
    h("form", { class: "inline", autocomplete: "off", onsubmit: (e) => (e.preventDefault(), search()) }, q, h("button", { class: "btn small" }, "探す")),
    box,
    msg,
    ...(spots ? [] : [h("div", { class: "row" }, ok, h("button", { class: "btn", onclick: here }, "いまの場所"))]),
  );
  dlg.showModal();
  requestAnimationFrame(draw);
  const onResize = () => dlg.open && draw();
  window.addEventListener("resize", onResize);
  dlg.addEventListener("close", () => window.removeEventListener("resize", onResize), { once: true });
}

/** 場所を付けた日記を全部地図に載せる（新しいものから。印を押すとその日記を開く） */
function showDiaryMap(diary) {
  const spots = diary
    .filter((n) => n.lat != null && n.lon != null)
    .sort((a, b) => b.day - a.day || (b.timeMin ?? 1440) - (a.timeMin ?? 1440))
    .map((n) => ({ lat: n.lat, lon: n.lon, open: () => editNote(n) }));
  pickPlace({ lat: null, lon: null }, () => {}, spots);
}

/** n が null なら新しく書く */
function editNote(n, preset = {}) {
  const now = new Date();
  const today = dayOf(now);
  const day = h("input", { type: "date", value: dayToInput(n?.day ?? today) });
  const time = h("input", { type: "time", value: minToInput(n ? n.timeMin : now.getHours() * 60 + now.getMinutes()) });
  const title = h("input", { type: "text", value: n?.title ?? "" });
  const body = h("textarea", { rows: "7" }, n?.body ?? "");
  let photos = n ? parsePhotos(n.photos) : (preset.photos ?? []);
  let place = { name: n?.placeName ?? "", lat: n?.lat ?? null, lon: n?.lon ?? null };
  const tags = new Set(n ? tagList(n) : []);
  const newTags = h("input", { type: "text", placeholder: "ビール 外食", autocapitalize: "off" });
  const placeName = h("input", { type: "text", value: place.name });
  const photoBox = h("div", {});
  const placeBox = h("div", { class: "row tight" });
  const tagBox = h("div", { class: "chips" });

  // 写真の撮った日が日記の日と違うときだけ「撮った日（M/d）にする」を出す（PC・Android と同じ。2026-12-18〜）
  const takenBox = h("div", { class: "row tight" });
  const drawTaken = () => {
    const ms = photos.filter((p) => !isAudio(p.file) && p.taken != null).map((p) => p.taken).sort((x, y) => x - y)[0];
    const td = ms == null ? null : dayOf(new Date(ms));
    takenBox.replaceChildren(...(td == null || inputToDay(day.value) === td ? [] : [
      h("button", { class: "btn small", onclick: () => { day.value = dayToInput(td); drawTaken(); } }, `撮った日（${new Date(ms).getMonth() + 1}/${new Date(ms).getDate()}）にする`),
    ]));
  };
  day.addEventListener("change", () => drawTaken());
  const drawPhotos = () => {
    photoBox.replaceChildren(...photos.map((p) =>
      h("div", { class: "photo-row" }, mediaEl(p, true),
        h("button", { class: "link warn", onclick: () => { photos = photos.filter((x) => x !== p); drawPhotos(); } }, "外す"))));
    drawTaken();
  };
  // 緯度・経度は見せない。地図で押して選ぶ（PC の MapPicker.cs と同じ。2026-12-12〜）
  const drawPlace = () =>
    placeBox.replaceChildren(
      h("button", { class: "btn small", onclick: () => pickPlace(place, (p) => {
        place = { ...place, lat: p.lat, lon: p.lon };
        if (!placeName.value.trim() && p.name) placeName.value = p.name; // 場所の欄が空なら、押した所の地名を入れる
        drawPlace();
      }) }, place.lat == null ? "地図で選ぶ" : "地図で直す"),
      place.lat != null && h("button", { class: "btn small", onclick: () => { place = { ...place, lat: null, lon: null }; drawPlace(); } }, "位置を外す"));
  const known = tagCounts(live(store.state.notes).filter((x) => (x.source ?? "diary") === "diary")).map((x) => x[0]);
  const drawTags = () =>
    tagBox.replaceChildren(...[...new Set([...tags, ...known])].slice(0, 20).map((t) =>
      h("button", { class: `chip${tags.has(t) ? " on" : ""}`, onclick: () => { tags.has(t) ? tags.delete(t) : tags.add(t); drawTags(); } }, t)));
  const pick = h("input", { type: "file", accept: "image/*", multiple: true, hidden: true, onchange: async () => {
    sheetError("写真を入れています…");
    try {
      for (const f of [...pick.files].slice(0, 20 - photos.length)) {
        const taken = exifTaken(await f.slice(0, 256 * 1024).arrayBuffer()); // 縮めた写しには EXIF が残らないので、元のファイルから読む
        const rel = await store.addMedia(await shrink(f), "jpg");
        photos = [...photos, { file: rel, taken, name: f.name }];
      }
      sheetError("");
    } catch (e) {
      sheetError(e.message || "写真を読めませんでした");
    }
    pick.value = "";
    drawPhotos();
  } });
  drawPhotos(); drawPlace(); drawTags();

  openSheet(n ? "メモ" : "書く", h("div", {},
    h("div", { class: "two" }, field("日", day), field("時刻（空でもよい）", time)),
    !n && h("div", { class: "row tight" },
      h("button", { class: "btn small", onclick: () => (day.value = dayToInput(today)) }, "今日"),
      h("button", { class: "btn small", onclick: () => (day.value = dayToInput(today - 1)) }, "昨日")),
    field("題（任意）", title),
    field("あったこと・思ったこと", body),
    photoBox,
    takenBox,
    h("div", { class: "row tight" }, h("button", { class: "btn small", onclick: () => pick.click() }, "写真を足す"), pick),
    field("場所（店の名前など。任意）", placeName),
    placeBox,
    h("div", { class: "field" }, "タグ"), tagBox,
    field("新しいタグ（空白で区切る）", newTags),
    saveRow((a) => {
      const d = inputToDay(day.value);
      if (d == null) throw new Error("日を入れてください");
      const v = {
        day: d, timeMin: inputToMin(time.value), title: title.value, body: body.value, tags: [...tags, ...parseTags(newTags.value)],
        photos, placeName: placeName.value, lat: place.lat, lon: place.lon,
      };
      if (n) a.updateNote(n.id, v);
      else a.createNote(v);
    }),
    n && removeLink("このメモを消す", "このメモを消しますか？", (a) => a.deleteNote(n.id)),
  ));
}

/** 資料（PC が既存のフォルダから作った索引）を読む。直せない */
function viewFile(n) {
  const openFile = async (btn) => {
    btn.disabled = true;
    sheetError("pCloud から取っています…");
    const url = await store.fileUrl(n.path);
    btn.disabled = false;
    if (!url) return sheetError("開けませんでした（pCloud のアプリ登録が「All folders」のときだけ開けます）");
    sheetError("");
    btn.replaceWith(h("a", { class: "btn main", href: url, target: "_blank", rel: "noopener", download: n.path.split("/").pop() }, "開く"));
  };
  openSheet("資料", h("div", {},
    h("h3", {}, n.title || n.path?.split("/").pop() || ""),
    h("p", { class: "note" }, tagList(n).join("  ")),
    n.body && h("p", { class: "body" }, n.body),
    parsePhotos(n.photos).map((p) => mediaEl(p)),
    h("p", { class: "err" }),
    n.path && h("div", { class: "row" }, h("button", { class: "btn", onclick: (e) => openFile(e.currentTarget) }, "ファイルを取ってくる")),
    n.path && h("p", { class: "note" }, n.path),
  ));
}

function noteItem(n) {
  const ph = parsePhotos(n.photos);
  const first = (n.body ?? "").split("\n").find((l) => l.trim()) ?? "";
  const pics = ph.filter((p) => !isAudio(p.file));
  const extra = [n.placeName, pics.length ? `写真 ${pics.length}` : null, ph.length > pics.length ? "録音" : null, tagList(n).join(" ")].filter(Boolean).join(" ・ ");
  return h("li", { class: "item note-item" },
    h("span", { class: "time" }, n.timeMin != null ? hm(n.timeMin) : ""),
    h("button", { class: "title", onclick: () => ((n.source ?? "diary") === "diary" ? editNote(n) : viewFile(n)) },
      h("div", {}, n.title || first || (pics.length ? "写真" : n.placeName || "")),
      n.title && first ? h("div", { class: "note clip" }, first) : null,
      extra ? h("div", { class: "note clip" }, extra) : null),
  );
}

// 録音（ページを開いているあいだだけ。画面を消すと止まる）
let rec = null;
async function toggleRecord() {
  if (rec) return rec.recorder.stop();
  const type = ["audio/mp4", "audio/mp4;codecs=mp4a.40.2"].find((t) => window.MediaRecorder?.isTypeSupported?.(t));
  if (!type || !navigator.mediaDevices?.getUserMedia) return setStatus("このブラウザでは録音できません", true);
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  } catch {
    return setStatus("マイクが使えませんでした（設定で、このページにマイクを許してください）", true);
  }
  const recorder = new MediaRecorder(stream, { mimeType: type, audioBitsPerSecond: 48000 });
  const chunks = [];
  const startedAt = Date.now();
  let lock = null;
  navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => {});
  recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  recorder.onstop = async () => {
    stream.getTracks().forEach((t) => t.stop());
    lock?.release().catch(() => {});
    rec = null;
    const secs = Math.round((Date.now() - startedAt) / 1000);
    try {
      const rel = await store.addMedia(new Blob(chunks, { type: "audio/mp4" }), "m4a");
      const at = new Date(startedAt);
      act((a) => a.createNote({
        day: dayOf(at), timeMin: at.getHours() * 60 + at.getMinutes(), title: "録音", tags: ["録音"],
        photos: [{ file: rel, taken: startedAt, name: `録音 ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, "0")}` }],
      }));
    } catch (e) {
      setStatus(`録音を残せませんでした: ${e.message}`, true);
      render();
    }
  };
  recorder.start(10_000);
  rec = { recorder, startedAt };
  render();
}

function renderNotes() {
  const all = live(store.state.notes);
  const diary = all.filter((n) => (n.source ?? "diary") === "diary");
  const files = all.filter((n) => (n.source ?? "diary") !== "diary");
  const v = noteView;
  const pool = v.files ? files : diary;
  const chip = (label, on, fn) => h("button", { class: `chip${on ? " on" : ""}`, onclick: () => { fn(); v.more = 30; render(); } }, label);
  const search = h("input", { type: "search", id: "noteQuery", value: v.query, placeholder: "探す（題・本文・タグ）", enterkeyhint: "search" });
  search.addEventListener("change", () => { v.query = search.value; v.more = 30; render(); });
  const tags = tagCounts(pool);
  const hit = pool
    .filter((n) => (v.tag == null || hasTag(n, v.tag)) && noteMatches(n, v.query))
    .sort((a, b) => b.day - a.day || (b.timeMin ?? 1440) - (a.timeMin ?? 1440) || (b.createdAt ?? 0) - (a.createdAt ?? 0));
  const today = todayNow();
  let listing;
  if (v.files && v.tag == null && !v.query.trim()) {
    // 資料は、開いたときはタグ（フォルダ）と件数だけ。選ぶか探したときにだけファイルを出す
    listing = [
      h("div", { class: "list" }, h("ul", {}, tags.map(([t, c]) =>
        h("li", { class: "item" }, h("button", { class: "title pad", onclick: () => { v.tag = t; v.more = 30; render(); } }, t), h("span", { class: "meta" }, `${c} 件`))))),
      h("p", { class: "note center" }, "タグを選ぶか、上の欄で探すと、ファイルが出ます。"),
    ];
  } else if (!hit.length) {
    listing = h("p", { class: "note center" }, pool.length ? "当てはまるものがありません。" : "まだ何もありません。「書く」から、今日あったこと・思ったことを 1 行でも。写真だけでも。");
  } else {
    const shown = hit.slice(0, v.more);
    const byDay = new Map();
    for (const n of shown) byDay.set(n.day, [...(byDay.get(n.day) ?? []), n]);
    listing = [
      [...byDay].map(([d, ns]) => [h("h2", {}, dayLabel(d, today)), h("div", { class: "list" }, h("ul", {}, ns.map(noteItem)))]),
      hit.length > shown.length && h("div", { class: "row" }, h("button", { class: "btn", onclick: () => { v.more += 30; render(); } }, `もっと見る（あと ${hit.length - shown.length} 件）`)),
    ];
  }
  fill($("notes"),
    rec
      ? h("div", { class: "card" }, h("div", { id: "recClock", class: "clock" }, "録音中 0:00"), h("p", { class: "note" }, "この画面を開いているあいだ録ります。止めると日記に入ります。"),
          h("div", { class: "row" }, h("button", { class: "btn main", onclick: toggleRecord }, "止める")))
      : h("div", { class: "row top" }, h("button", { class: "btn main", onclick: () => editNote(null) }, "書く"), h("button", { class: "btn", onclick: toggleRecord }, "録音"),
          diary.some((n) => n.lat != null && n.lon != null) && h("button", { class: "btn", onclick: () => showDiaryMap(diary) }, "地図")),
    (files.length > 0 || v.files) && h("div", { class: "chips" },
      chip(`日記 ${diary.length}`, !v.files, () => Object.assign(v, { files: false, tag: null, query: "" })),
      chip(`資料 ${files.length}`, v.files, () => Object.assign(v, { files: true, tag: null, query: "" }))),
    (pool.length > 5 || v.query) && search,
    !v.files && tags.length > 0 && h("div", { class: "chips" }, tags.slice(0, 12).map(([t, c]) => chip(`${t} ${c}`, v.tag === t, () => (v.tag = v.tag === t ? null : t)))),
    v.files && (v.tag != null || v.query.trim()) && h("div", { class: "chips" },
      v.tag != null && chip(`${v.tag} ${hit.length}`, true, () => (v.tag = null)),
      chip("タグの一覧へ戻る", false, () => Object.assign(v, { tag: null, query: "" }))),
    listing,
  );
}

// ---- すべて ----

const WANT = { future: "のばす", desire: "あそぶ" };

function editActivity(a) {
  const name = h("input", { type: "text", value: a?.name ?? "", placeholder: "自分の言葉でどうぞ" });
  const first = h("input", { type: "text", value: a?.firstStep ?? "", placeholder: "始めるときにまずやる、いちばん小さいこと" });
  const want = h("select", {}, [["", "決めていない"], ["future", "のばす（将来のため）"], ["desire", "あそぶ（楽しみ）"]].map(([v, l]) => h("option", { value: v, selected: (a?.want ?? "") === v }, l)));
  const goals = live(store.state.goals).filter((g) => !g.archived);
  const goal = h("select", {}, [h("option", { value: "" }, "なし"), ...goals.map((g) => h("option", { value: g.id, selected: a?.goalId === g.id }, g.title))]);
  openSheet(a ? "やりたいこと" : "やりたいことを足す", h("div", {},
    field("名前", name),
    field("最初の一歩（任意）", first),
    field("どういう「やりたい」か", want),
    goals.length > 0 && field("めざすこと", goal),
    saveRow((x) => {
      const v = { name: name.value, firstStep: first.value, want: want.value, goalId: goal.value || null };
      if (a) x.updateActivity(a.id, v);
      else x.createActivity(v);
    }, a && h("button", { class: "btn", onclick: () => { closeSheet(); start({ activityId: a.id }); tab = "today"; render(); } }, "始める")),
    a && removeLink("一覧から外す", `「${a.name}」を一覧から外しますか？`, (x) => x.archiveActivity(a.id)),
  ));
}

function editGoal(g) {
  const title = h("input", { type: "text", value: g?.title ?? "" });
  const note = h("textarea", { rows: "3" }, g?.note ?? "");
  openSheet(g ? "めざすこと" : "めざすことを足す", h("div", {},
    field("めざすこと", title),
    field("メモ（任意）", note),
    saveRow((x) => (g ? x.updateGoal(g.id, { title: title.value, note: note.value }) : x.createGoal({ title: title.value, note: note.value }))),
    g && removeLink("一覧から外す", `「${g.title}」を一覧から外しますか？`, (x) => x.archiveGoal(g.id)),
  ));
}

function renderAll() {
  const ctx = buildToday(store.state, new Date());
  const acts = live(store.state.activities).filter((a) => !a.archived).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const goals = live(store.state.goals).filter((g) => !g.archived).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const memList = live(store.state.memory ?? {}).sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
  const syncedAt = store.syncedAt ? new Date(store.syncedAt) : null;
  const syncLine = syncedAt
    ? `${dayOf(syncedAt) === ctx.today ? "" : `${syncedAt.getMonth() + 1}/${syncedAt.getDate()} `}${hm(syncedAt.getHours() * 60 + syncedAt.getMinutes())} に合わせました`
    : "まだ合わせていません";
  // 空で、足す口も無い欄は出さない（先の日・いつかやる）
  const section = (title, list, empty, addLabel, add) => (!list.length && !addLabel) ? null : [
    h("h2", {}, title),
    h("div", { class: "list" }, list.length ? h("ul", {}, list) : h("div", { class: "empty" }, empty)),
    addLabel && h("div", { class: "row tight" }, h("button", { class: "btn small", onclick: add }, addLabel)),
  ];
  fill($("all"),
    section("先の日", ctx.later.map((t) => taskItem(t, ctx.today, true)), "ありません。"),
    section("いつかやる", ctx.someday.map((t) => taskItem(t, ctx.today)), "ありません。"),
    section("やりたいこと", acts.map((a) =>
      h("li", { class: "item" }, h("button", { class: "title pad", onclick: () => editActivity(a) }, a.name), h("span", { class: "meta" }, WANT[a.want] ?? ""))),
      "ありません。", "やりたいことを足す", () => editActivity(null)),
    section("めざすこと", goals.map((g) => h("li", { class: "item" }, h("button", { class: "title pad", onclick: () => editGoal(g) }, g.title))),
      "ありません。", "めざすことを足す", () => editGoal(null)),
    h("h2", {}, "設定"),
    h("div", { class: "card" },
      h("div", {}, aiPick() ? `AI: PC の ${AI_WHO[aiWho()]}` : aiReady() ? `AI: Gemini をこの端末から呼ぶ（${loadAi().model}）` : "AI: Gemini を PC で呼ぶ（この端末ではキー未設定）"),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: openAiSettings }, "AI の設定")),
    ),
    h("h2", {}, "AI が覚えていること"),
    h("div", { class: "card" },
      memList.length ? h("ul", { class: "list" }, memList.map((m) => h("li", { class: "item" }, h("span", { class: "title pad" }, m.text),
        h("button", { class: "btn small", onclick: () => act((x) => x.putRow("memory", { ...m, deleted: true }), "忘れさせました") }, "忘れさせる"))))
        : h("p", { class: "note" }, "まだありません。AI に「それはもう終わった」のように言うと、覚える案が出ます（「実行」で覚えます）。"),
    ),
    h("h2", {}, "同期"),
    h("div", { class: "card" },
      h("div", {}, syncLine),
      store.waiting > 0 && h("div", { class: "note" }, `まだ送っていない変更が ${store.waiting} 件あります（電波が戻ると送ります）`),
      h("div", { class: "row" }, h("button", { class: "btn", onclick: () => syncNow(true) }, "いま合わせる")),
      h("div", { class: "row" }, h("button", { class: "btn warn", onclick: unlink }, "つなぎを外す")),
    ),
  );
}

// ---- AI をこの端末から呼ぶ（ai.js。2026-12-17〜。キーが無ければ、これまでどおり PC の serve-asks に任せる） ----

const aiRunning = new Set();

/** 頼みごと 1 件を AI に渡して、返事を書き込む（画面の「元に戻す」には積まない） */
// iPhone で待っているあいだに Safari を離れる・画面が消えると、通信が「Load failed」で切れる（2026-12-18 利用者の画面に出た）。
// そのときは PC に回さず「考えています」のまま置き、ページに戻ったときにもう一度聞く
let hiddenTick = 0;
document.addEventListener("visibilitychange", () => {
  if (document.hidden) hiddenTick++;
  else if (store) resumeAi();
});
const netFail = (r) => /Load failed|Failed to fetch|NetworkError|network connection was lost/i.test(r.reply ?? "");

async function runAi(id) {
  if (aiRunning.has(id) || !aiReady()) return;
  aiRunning.add(id);
  const tick0 = hiddenTick;
  try {
    const ask = store.state.asks[id];
    if (!ask || ask.deleted || ask.state !== "thinking") return;
    let rows = ask.kind === "plan" ? await answerPlan(store.state, ask) : [await answerAsk(store.state, ask)];
    if ((hiddenTick !== tick0 || document.hidden) && rows.some((r) => r.id === id && r.state === "failed" && netFail(r))) return;
    // Gemini がだめなら、PC に回す（PC は Gemini → ローカルの AI の順に試す。2026-12-17 利用者「ダメだった時の手段としてローカルaiを使えばいい」）
    rows = rows.map((r) => (r.id === id && r.state === "failed"
      ? { ...r, state: "open", reply: `この端末の AI では答えられなかったので、PC に回しました。${r.reply.replace(/^AI から読める返事が来ませんでした/, "")}`, answeredAt: null }
      : r));
    const now = store.state.asks[id];
    if (!now || now.deleted || now.state !== "thinking") return; // 待っているあいだに取り消された
    for (const r of rows) store.actions.putRow("asks", r);
    store.commitQuiet();
    if (!typing()) render();
    scheduleSync(500);
  } finally {
    aiRunning.delete(id);
  }
}

/** 開いたとき: この端末が考えている途中で閉じた頼みごとを、もう一度回す（キーを消してあれば PC に渡す） */
function resumeAi() {
  const mine = live(store.state.asks).filter((a) => a.state === "thinking" && a.dev === cfg.dev);
  if (!mine.length) return;
  if (aiReady()) return mine.forEach((a) => runAi(a.id));
  for (const a of mine) store.actions.putRow("asks", { ...a, state: "open" });
  store.commitQuiet();
  render();
  scheduleSync(1500);
}

/** 「実行」「この予定にする」: この端末で当てはめる（PC が止まっていても入る。キーは要らない） */
function approve(a) {
  act((x) => {
    const cur = x.state.asks[a.id];
    if (!cur || cur.deleted || cur.state !== "proposed") throw new Error("実行を待っている案ではありません");
    x.putRow("asks", applyAsk(x.state, (t, row) => x.putRow(t, row), cur, cfg.dev));
  }, a.kind === "plan" ? "予定表に入れました" : "実行しました");
}

function openAiSettings() {
  const c = loadAi();
  const key = h("input", { type: "password", value: c.key, autocomplete: "off", autocapitalize: "off", autocorrect: "off", spellcheck: "false", placeholder: "AIza…" });
  const model = h("select", {}, [...new Set([c.model, ...AI_MODELS])].map((m) => h("option", { value: m, selected: m === c.model }, AI_MODEL_NOTE[m] ? `${m}（${AI_MODEL_NOTE[m]}）` : m)));
  const who = h("select", {}, Object.entries(AI_WHO).map(([k, v]) => h("option", { value: k, selected: k === aiWho(c) }, v)));
  const save = () => {
    saveAi({ key: key.value, model: model.value, who: who.value });
    closeSheet();
    setStatus(aiPick() ? `次に送るものから、PC の ${AI_WHO[aiWho()]} が答えます` : aiReady() ? "AI の設定を保存しました。次に送るものから、この端末が Gemini を呼びます" : "キーを空にしました。Gemini は PC が呼びます");
    render();
  };
  openSheet("AI の設定", h("div", {},
    field("答える AI", who),
    h("p", { class: "note" }, "Gemini: 書いたことと Conductor の中身（14 日分の予定・やること・やりたいこと・めざすこと）だけを見ます。だめなときは PC に回しますが、PC でも Claude の記憶は使いません。"),
    h("p", { class: "note" }, "Claude: PC の Claude Code が答えます（PC が動いているときだけ）。「記憶も使う」にすると、Claude Code が Conductor の作業で覚えていること（作り方の決まりなど）も一緒に読みます。どちらでも、PC の Claude 全体の決まり（CLAUDE.md）は入ります。"),
    field("Gemini のキー", key),
    h("p", { class: "note" }, "Google AI Studio（aistudio.google.com/apikey）で作ったキーを貼ります。キーはこの端末の中だけに置き、pCloud や PC には送りません。"),
    field("モデル", model),
    h("p", { class: "note" }, "よく考えるモデルは答えまで 30 秒〜数分かかります。待っているあいだに Safari を離れると切れることがあります（戻ったら、もう一度聞きます）。"),
    h("p", { class: "note" }, "無料枠では、送った中身（予定・やることの一覧と頼んだ文）を Google が製品の改善に使うことがあります。キーを空にすると、これまでどおり PC が答えます。"),
    h("div", { class: "row" }, h("button", { class: "btn main", onclick: save }, "保存")),
  ));
}

// ---- 全体 ----

const TABS = [["today", "今日"], ["plan", "予定"], ["notes", "日記"], ["all", "すべて"]];

function render() {
  if (!store) return;
  $("setup").hidden = true;
  $("app").hidden = false;
  $("tabs").hidden = false;
  for (const [k] of TABS) $(`tab-${k}`).hidden = k !== tab;
  $("tabs").replaceChildren(...TABS.map(([k, label]) =>
    h("button", { class: k === tab ? "on" : "", "aria-current": k === tab ? "page" : null, onclick: () => { tab = k; render(); window.scrollTo(0, 0); } }, label)));
  if (tab === "today") renderToday();
  else if (tab === "plan") renderPlan();
  else if (tab === "notes") renderNotes();
  else renderAll();
}

async function unlink() {
  const lose = store.waiting > 0 ? `\nまだ送っていない変更 ${store.waiting} 件は消えます。` : "";
  if (!confirm(`この端末から pCloud のつなぎを外しますか？\nPC や pCloud の中身は消えません。${lose}`)) return;
  disconnect(cfg);
  await Store.forget();
  store = null;
  setStatus("");
  renderSetup();
}

// 1 秒ごと: 進行中の時計・録音の時計・ポモドーロは、画面を作り直さずに数字だけ動かす
setInterval(() => {
  if (!store) return;
  const clock = $("clock");
  if (clock) {
    const s = Object.values(store.state.sessions).find((x) => !x.deleted && x.state === "RUNNING");
    if (s) clock.textContent = formatElapsed(elapsedMs(s, Date.now()));
  }
  if (rec && $("recClock")) $("recClock").textContent = `録音中 ${formatElapsed(Date.now() - rec.startedAt)}`;
  if (pomo.phase !== "idle") {
    const [next, ev] = Pomodoro.advance(pomo, POMODORO_DEFAULT, Date.now(), todayNow());
    if (ev) {
      setPomo(next);
      beep();
      setStatus(
        ev.late ? "ポモドーロは、時間が過ぎていたので止めました"
          : ev.from === "focus" ? `集中おわり（今日 ${ev.completed} 回め）。${PHASE_LABEL[ev.to]}です`
          : "休憩おわり。次の集中は「ポモドーロ」から",
      );
      if (!sheet().open) render();
    } else if ($("sum-pomo")) $("sum-pomo").textContent = pomoLabel();
  }
}, 1000);

// ---- 何でも頼める欄（いちばん上。行き先は下の 2 つのボタンで決める） ----

// 行き先は利用者がボタンで決める（2026-12-18 利用者「ボタンによって明示的に、やることに加えるのか、AIに頼むのか、はっきりせよ」）。
// 前は文から行き先を当てていた（routeOf）。いまは「やりたいこと」の書き方（wantOf）だけを、足すボタンの中で見分ける

function showBoxHint() {
  const text = $("boxText").value.trim();
  if (!text) {
    $("boxBtns").replaceChildren();
    return $("boxHint").replaceChildren();
  }
  const today = todayNow();
  const w = wantOf(text);
  const q = w ? null : parseQuick(text, new Date());
  const going = store && !planNew && planGoing(store.state.asks, today, Date.now());
  $("boxBtns").replaceChildren(
    h("button", { type: "button", class: "btn", onclick: () => sendBox("add") }, w ? "やりたいことに足す" : "やることに足す"),
    h("button", { type: "button", class: "btn main", onclick: () => sendBox("ask") }, going ? "AI に返す" : "AI に頼む"),
  );
  fill($("boxHint"), w ? `足すと: やりたいこと（${WANT[w.want]}）「${w.name}」` : `足すと: 「${q.title}」 ${describeQuick(q, today) || "いつかやる"}`,
    going ? "　AI に返すと、上の案への返事として届きます" : "");
}

function sendBox(route) {
  const text = $("boxText").value.trim();
  if (!text || !store) return;
  const now = new Date();
  const today = dayOf(now);
  let ok;
  if (route === "add" && wantOf(text)) {
    const w = wantOf(text);
    ok = act((a) => a.createActivity({ name: w.name, want: w.want }), `やりたいこと（${WANT[w.want]}）に「${w.name}」を足しました`);
  } else if (route === "add") {
    const q = parseQuick(text, now); // 日が無ければ「いつかやる」（PC と同じ）
    ok = act((a) => a.createTask(q), `「${q.title}」を${q.day == null ? "いつかやる" : dayWord(q.day, today)}に足しました`);
  } else {
    // AI に回すものは、ぜんぶ「AI と話す」の会話に入る（続いている話があれば、その続き）
    const going = planNew ? null : planGoing(store.state.asks, today, Date.now());
    let id = null;
    const pick = aiPick();
    ok = act((a) => {
      id = a.createPlanAsk(text, going ? (going.day ?? today) : planDayOf(text, today), going?.id ?? null, aiReady() ? "thinking" : "open");
      if (pick) a.putRow("asks", { ...a.state.asks[id], ai: pick }); // PC の Claude に答えさせる（planner.py pick_chain）
    }, "AI に送りました");
    if (ok && id && aiReady()) runAi(id);
    if (ok) {
      planNew = false;
      tab = "today";
      shutFor.delete("plan");
      render();
      requestAnimationFrame(() => [...$("asknow").querySelectorAll(".bubble")].pop()?.scrollIntoView({ block: "center", behavior: "smooth" })); // 送った返事が見えるところへ
    }
  }
  if (!ok) return;
  $("boxText").value = "";
  showBoxHint();
  growBox();
}

const growBox = () => {
  const t = $("boxText");
  t.style.height = "auto";
  t.style.height = `${t.scrollHeight + 2}px`;
};
$("boxText").addEventListener("input", () => { showBoxHint(); growBox(); });
$("box").addEventListener("submit", (e) => e.preventDefault());

// ---- 置き場と合わせる ----

let timer = null;
function scheduleSync(ms) {
  clearTimeout(timer);
  timer = setTimeout(() => syncNow(false), ms);
}

/** 打っている途中の欄があるあいだは、画面を作り直さない（打った文字が消えるので） */
const typing = () => sheet().open || ["INPUT", "TEXTAREA", "SELECT"].includes(document.activeElement?.tagName);

async function syncNow(loud) {
  if (!store) return;
  if (loud) setStatus("合わせています…");
  try {
    const changed = await store.sync();
    if (loud || statusBad) setStatus("");
    if ((changed || loud) && (!typing() || loud)) render();
  } catch (e) {
    if (e instanceof LoginExpired) {
      disconnect(cfg);
      store = null;
      closeSheet();
      renderSetup();
    }
    setStatus(e.message, true);
  }
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && store) {
    if (!typing()) render();
    syncNow(false);
  }
});
setInterval(() => {
  if (document.visibilityState === "visible" && store) {
    if (!typing()) render(); // 時刻が進むと「次の一歩」が替わることがある（予定の時刻になった、など）
    syncNow(false);
  }
}, 60_000);

if (connected(cfg)) {
  store = await Store.open(cfg);
  render();
  resumeAi();
  syncNow(justConnected || !store.syncedAt);
} else {
  renderSetup();
}
