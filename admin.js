/* NODE & CO · 오늘의 못산템 핫딜 — 관리자 대시보드 (admin.js)
   - PIN 잠금 → deals.json 읽기 → 점검/수정/사진/설정 → 저장(깃허브 커밋 또는 내려받기)
   - index.html 은 이 파일을 모르고, 이 화면에서만 deals.json을 다룹니다. */
(function () {
  "use strict";

  /* ─────────────────────────── 설정 ─────────────────────────── */
  var CFG = window.ADMIN_CONFIG || {};
  var PASS_HASH = String(CFG.PASS_HASH || "");
  var OWNER = CFG.OWNER || "qordnsehd";
  var REPO = CFG.REPO || "today-hotdeal";
  var BRANCH = CFG.BRANCH || "main";
  var DATA_PATH = CFG.DATA_PATH || "deals.json";
  var IMG_DIR = CFG.IMAGES_DIR || "images";
  var PUBLIC_URL = CFG.PUBLIC_URL || ("https://" + OWNER + ".github.io/" + REPO + "/");
  var IMG_SIZE = Number(CFG.IMAGE_SIZE) || 900;
  var IMG_QUALITY = Number(CFG.IMAGE_QUALITY) || 0.82;
  var FRESH_DAYS = Number(CFG.FRESH_DAYS) || 7;
  var STALE_DAYS = Number(CFG.STALE_DAYS) || 30;
  var OFF_TOL = CFG.OFF_TOLERANCE == null ? 3 : Number(CFG.OFF_TOLERANCE);

  var API = "https://api.github.com";
  var LS_DRAFT = "today-hotdeal-admin-draft-v1";
  var LS_TOKEN = "today-hotdeal-admin-token-v1";
  var SS_UNLOCK = "today-hotdeal-admin-unlocked-v1";
  var LS_KEY = "today-hotdeal-admin-key-v1";
  var DAY = 86400000;

  var ITEM_KEYS = ["id", "rank", "title", "brand", "store", "category", "badge", "price", "originalPrice", "off", "rating", "reviews", "priceNote", "desc", "ship", "image", "links", "tags"];
  var DEFAULT_ITEM = { id: "", rank: null, title: "", brand: "", store: "", category: "", badge: "", price: null, originalPrice: null, off: null, rating: null, reviews: null, priceNote: "", desc: "", ship: "", image: "", links: [], tags: [] };

  var LEVEL_LABEL = { error: "오류", warn: "주의", info: "안내" };
  var LEVEL_ORDER = { error: 0, warn: 1, info: 2 };

  var GROUPS = [
    { name: "가격", codes: ["price-empty", "price-toss", "price-zero", "price-nan"] },
    { name: "할인율·정가", codes: ["off-mismatch", "off-no-orig", "orig-low", "off-nan", "orig-nan"] },
    { name: "링크", codes: ["link-none", "link-no-primary", "link-multi-primary", "link-empty-url", "link-empty-both", "link-not-http", "link-no-label"] },
    { name: "이미지", codes: ["image-empty", "image-path", "image-missing", "image-list-fail"] },
    { name: "중복·분류", codes: ["dup-id", "dup-rank", "rank-range", "category", "id-format", "title-empty"] },
    { name: "스포트라이트·설정", codes: ["spot-missing", "spot-empty", "cat-empty", "cat-dup", "cat-orig"] },
    { name: "가격 신선도", codes: ["fresh-none", "fresh-7", "fresh-30", "updated-old"] },
    { name: "초안·깃허브", codes: ["remote-newer", "served-stale", "img-upload-pending"] }
  ];
  var GROUP_OF = {};
  GROUPS.forEach(function (g) { g.codes.forEach(function (c) { GROUP_OF[c] = g.name; }); });

  /* ─────────────────────────── 상태 ─────────────────────────── */
  var S = {
    ready: false, view: "check",
    data: null, baseDoc: null, baseSha: null, remoteSha: null, remoteError: null,
    remoteText: null, localBlobSha: null, servedStale: false,
    fetchedAt: null, fetchError: null,
    dirty: false, draftRestored: false, draftSavedAt: null, draftQuotaError: false,
    token: null, repoInfo: null, repoError: null, tokenBusy: false, tokenMsg: null,
    commits: null, commitsError: null, commitsLoading: true,
    imageIndex: null, imageError: null, imageLoading: true,
    openUid: null, filter: "",
    busy: false, saveStatus: "", saveError: null, lastResult: null,
    uidSeq: 1, modal: null,
    metaLoading: false, metaError: null
  };
  var draftTimer = null;
  var toastTimer = null;
  var photoBusy = false;

  /* ─────────────────────────── 유틸 ─────────────────────────── */
  function $(id) { return document.getElementById(id); }
  function esc(v) {
    return String(v == null ? "" : v).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
  function pad2(n) { return (Number(n) < 10 ? "0" : "") + Number(n); }
  function won(n) { var x = Number(n); return isFinite(x) ? x.toLocaleString("ko-KR") : "—"; }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function byUid(uid) {
    if (!S.data) return null;
    for (var i = 0; i < S.data.items.length; i++) if (S.data.items[i]._uid === uid) return S.data.items[i];
    return null;
  }
  function kstParts(d) {
    d = d || new Date();
    var f = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false });
    var o = {};
    f.formatToParts(d).forEach(function (p) { if (p.type !== "literal") o[p.type] = p.value; });
    if (o.hour === "24") o.hour = "00";
    return o;
  }
  function todayKST() { var p = kstParts(); return p.year + "-" + p.month + "-" + p.day; }
  function nowKSTString() { var p = kstParts(); return p.year + "-" + p.month + "-" + p.day + " " + p.hour + ":" + p.minute + " KST"; }
  function nowKSTShort() { var p = kstParts(); return p.hour + ":" + p.minute + ":" + p.second; }
  function fmtKST(v) {
    var d = (v instanceof Date) ? v : new Date(v);
    if (isNaN(d.getTime())) return "—";
    var p = kstParts(d);
    return p.year + "-" + p.month + "-" + p.day + " " + p.hour + ":" + p.minute + " KST";
  }
  function agoText(v) {
    var d = (v instanceof Date) ? v : new Date(v);
    if (isNaN(d.getTime())) return "";
    var sec = Math.round((Date.now() - d.getTime()) / 1000);
    if (sec < 0) return "방금";
    if (sec < 60) return sec + "초 전";
    if (sec < 3600) return Math.floor(sec / 60) + "분 전";
    if (sec < 86400) return Math.floor(sec / 3600) + "시간 전";
    return Math.floor(sec / 86400) + "일 전";
  }
  function fmtBytes(n) {
    n = Number(n) || 0;
    if (n < 1024) return n + "B";
    if (n < 1048576) return Math.round(n / 1024) + "KB";
    return (n / 1048576).toFixed(1) + "MB";
  }
  function parseCheckedAt(s) {
    s = String(s || "").trim();
    if (!s) return null;
    var m = s.match(/(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[ T](\d{1,2}):(\d{2}))?/);
    if (!m) return null;
    var iso = m[1] + "-" + pad2(m[2]) + "-" + pad2(m[3]) + "T" + pad2(m[4] || 0) + ":" + (m[5] || "00") + ":00+09:00";
    var d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }
  function toast(msg) {
    var el = $("toast");
    el.textContent = msg;
    el.classList.add("on");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { el.classList.remove("on"); }, 2600);
  }

  /* ─────────────────────────── 데이터 형태 ─────────────────────────── */
  function normalizeItem(it) {
    it = it || {};
    var o = {};
    // 원본 파일에 있던 키 목록과 순서를 기억해 둔다 (없던 키를 함부로 새로 만들지 않기 위해)
    o._keys = Array.isArray(it._keys) ? it._keys.slice() : Object.keys(it).filter(function (k) { return k.charAt(0) !== "_"; });
    ITEM_KEYS.forEach(function (k) {
      if (k === "links") o.links = Array.isArray(it.links) ? it.links.map(function (l) { l = l || {}; return { label: l.label == null ? "" : String(l.label), url: l.url == null ? "" : String(l.url), primary: !!l.primary }; }) : [];
      else if (k === "tags") o.tags = Array.isArray(it.tags) ? it.tags.slice() : [];
      else o[k] = (it[k] === undefined) ? clone(DEFAULT_ITEM[k]) : it[k];
    });
    Object.keys(it).forEach(function (k) { if (!(k in o)) o[k] = it[k]; });
    return o;
  }
  function normalizeDoc(doc) {
    doc = doc || {};
    var d = {};
    d.updated = doc.updated == null ? "" : String(doc.updated);
    d.checkedAt = doc.checkedAt == null ? "" : String(doc.checkedAt);
    d.siteTitle = doc.siteTitle == null ? "" : String(doc.siteTitle);
    var c = doc.curator || {};
    d.curator = { name: c.name == null ? "" : String(c.name), role: c.role == null ? "" : String(c.role), avatar: c.avatar == null ? "" : String(c.avatar) };
    d.categories = Array.isArray(doc.categories) ? doc.categories.map(String) : ["전체"];
    var sp = doc.spotlight || {};
    d.spotlight = { id: sp.id == null ? "" : String(sp.id), kicker: sp.kicker == null ? "" : String(sp.kicker), headline: sp.headline == null ? "" : String(sp.headline), sub: sp.sub == null ? "" : String(sp.sub) };
    d.items = (Array.isArray(doc.items) ? doc.items : []).map(normalizeItem);
    d.notes = Array.isArray(doc.notes) ? doc.notes.map(String) : [];
    Object.keys(doc).forEach(function (k) { if (!(k in d) && k.charAt(0) !== "_") d[k] = doc[k]; });
    return d;
  }
  function exportNotes(notes) {
    return (notes || []).map(function (s) { return String(s).trim(); }).filter(Boolean);
  }
  function isNonEmptyVal(v) {
    if (v === undefined || v === null) return false;
    if (typeof v === "string") return v.trim() !== "";
    if (Array.isArray(v)) return v.length > 0;
    return true;
  }
  function exportItemField(it, k) {
    var v = it[k];
    if (k === "links") {
      return (it.links || []).filter(function (l) { return (l && ((l.label || "").trim() || (l.url || "").trim() || l.primary)); }).map(function (l) {
        var x = { label: String(l.label || "").trim(), url: String(l.url || "").trim() };
        if (l.primary) x.primary = true;
        return x;
      });
    }
    if (k === "tags") return (it.tags || []).map(function (s) { return String(s).trim(); }).filter(Boolean);
    if (k === "rank" || k === "price" || k === "originalPrice" || k === "off" || k === "rating") {
      return (v === "" || v === undefined || v === null || (typeof v === "number" && isNaN(v))) ? null : v;
    }
    if (k === "reviews") {
      return (v === undefined || v === null || String(v).trim() === "") ? null : String(v);
    }
    return (v === undefined) ? "" : v;
  }
  function exportItem(it) {
    var o = {};
    var keys = (Array.isArray(it._keys) && it._keys.length) ? it._keys.slice() : ITEM_KEYS.slice();
    // 원본에 없던 필드라도 사용자가 값을 채웠으면 내보낸다
    ITEM_KEYS.forEach(function (k) { if (keys.indexOf(k) < 0 && isNonEmptyVal(it[k])) keys.push(k); });
    keys.forEach(function (k) {
      if (k.charAt(0) === "_" || k === "hidden") return;
      if (ITEM_KEYS.indexOf(k) >= 0) o[k] = exportItemField(it, k);
      else if (it[k] !== undefined) o[k] = it[k];
    });
    return o;
  }
  function buildDeals(doc) {
    doc = doc || S.data;
    var d = {};
    d.updated = doc.updated || "";
    d.checkedAt = doc.checkedAt || "";
    d.siteTitle = doc.siteTitle || "";
    d.curator = { name: (doc.curator && doc.curator.name) || "", role: (doc.curator && doc.curator.role) || "", avatar: (doc.curator && doc.curator.avatar) || "" };
    d.categories = (doc.categories || []).slice();
    d.spotlight = { id: (doc.spotlight && doc.spotlight.id) || "", kicker: (doc.spotlight && doc.spotlight.kicker) || "", headline: (doc.spotlight && doc.spotlight.headline) || "", sub: (doc.spotlight && doc.spotlight.sub) || "" };
    d.items = (doc.items || []).filter(function (it) { return !it.hidden; }).map(exportItem);
    d.notes = exportNotes(doc.notes);
    Object.keys(doc).forEach(function (k) { if (!(k in d) && k.charAt(0) !== "_") d[k] = doc[k]; });
    return d;
  }
  function hasPending() { return !!(S.data && S.data.items.some(function (it) { return !!it._pendingImage; })); }
  function computeDirty() {
    if (!S.baseDoc) return true;
    var a = JSON.stringify(buildDeals(S.data));
    var b = JSON.stringify(buildDeals(S.baseDoc));
    return a !== b || hasPending();
  }
  function assignUids(items) {
    items.forEach(function (it) {
      if (!it._uid) it._uid = "u" + (S.uidSeq++);
      else { var n = parseInt(String(it._uid).replace(/[^0-9]/g, ""), 10); if (n >= S.uidSeq) S.uidSeq = n + 1; }
    });
  }
  function changeSummary() {
    if (!S.baseDoc) return null;
    var base = S.baseDoc, cur = S.data;
    var baseById = {}; base.items.forEach(function (i) { if (i.id) baseById[i.id] = i; });
    var added = 0, modified = 0, hidden = 0, removed = 0, photos = 0;
    var curIds = {};
    cur.items.forEach(function (it) {
      if (it.id) curIds[it.id] = true;
      var b = baseById[it.id];
      if (it.hidden) { if (b) hidden++; return; }
      if (it._pendingImage) photos++;
      if (!b) { added++; return; }
      if (JSON.stringify(exportItem(it)) !== JSON.stringify(exportItem(b))) modified++;
    });
    base.items.forEach(function (b) { if (b.id && !curIds[b.id]) removed++; });
    var settings = 0;
    ["updated", "checkedAt", "siteTitle"].forEach(function (k) { if ((cur[k] || "") !== (base[k] || "")) settings++; });
    if (JSON.stringify(cur.categories) !== JSON.stringify(base.categories)) settings++;
    if (JSON.stringify(cur.spotlight) !== JSON.stringify(base.spotlight)) settings++;
    if (JSON.stringify(cur.curator) !== JSON.stringify(base.curator)) settings++;
    if (JSON.stringify(exportNotes(cur.notes)) !== JSON.stringify(exportNotes(base.notes))) settings++;
    var parts = [];
    if (added) parts.push("상품 추가 " + added);
    if (modified) parts.push("상품 수정 " + modified);
    if (hidden) parts.push("숨김 " + hidden);
    if (removed) parts.push("초안에서 뺌 " + removed);
    if (photos) parts.push("새 사진 " + photos + "장");
    if (settings) parts.push("사이트 설정 " + settings);
    return { parts: parts, total: added + modified + hidden + removed + settings + photos };
  }

  /* ─────────────────────────── 점검 규칙 ─────────────────────────── */
  function runChecks() {
    var out = [];
    var d = S.data;
    if (!d) return out;
    var vis = d.items.filter(function (it) { return !it.hidden; });
    var cats = (d.categories || []).filter(function (c) { return c !== "전체"; });
    function label(it) {
      var t = String(it.title || "").trim();
      if (!t) t = it.id || "(제목 없음)";
      return t.length > 20 ? t.slice(0, 20) + "…" : t;
    }
    function add(level, code, uid, itemLabel, msg, hint) {
      out.push({ level: level, code: code, group: GROUP_OF[code] || "기타", uid: uid || null, itemLabel: itemLabel || "", msg: msg, hint: hint || "" });
    }
    function isNum(x) { return typeof x === "number" && isFinite(x); }

    /* 문서 단위 */
    if (!Array.isArray(d.categories) || d.categories.indexOf("전체") < 0) add("warn", "cat-orig", null, "", 'categories 맨 앞에 "전체"가 없어요 — 상단 필터의 "전체" 칩이 빠져요');
    var seenCat = {};
    (d.categories || []).forEach(function (c) { if (seenCat[c]) add("warn", "cat-dup", null, "", '카테고리 "' + c + '"가 두 번 들어 있어요'); seenCat[c] = true; });
    var sp = d.spotlight || {};
    if (!sp.id) add("warn", "spot-empty", null, "", "스포트라이트 상품이 비어 있어요 — 상단 배너가 숨겨져요");
    else if (!vis.some(function (it) { return it.id === sp.id; })) add("error", "spot-missing", null, "", '스포트라이트 "' + sp.id + '"를 표시 중인 상품에서 찾을 수 없어요 — 상단 배너가 안 보여요');

    /* 중복 */
    var idMap = {}, rankMap = {};
    vis.forEach(function (it) {
      if (it.id) (idMap[it.id] = idMap[it.id] || []).push(it);
      if (it.rank != null && it.rank !== "") (rankMap[String(it.rank)] = rankMap[String(it.rank)] || []).push(it);
    });
    Object.keys(idMap).forEach(function (k) {
      var arr = idMap[k];
      if (arr.length > 1) arr.forEach(function (it) { add("error", "dup-id", it._uid, label(it), 'ID "' + k + '"가 ' + arr.length + "개 상품에 겹쳐요 — 하나를 바꿔 주세요"); });
    });
    Object.keys(rankMap).forEach(function (k) {
      var arr = rankMap[k];
      if (arr.length > 1) arr.forEach(function (it) { add("warn", "dup-rank", it._uid, label(it), "인기 번호(rank) " + k + "가 " + arr.length + "개 상품에 겹쳐요"); });
    });

    /* 상품 단위 */
    vis.forEach(function (it) {
      var uid = it._uid, lb = label(it);
      if (!it.id || !/^[a-z0-9][a-z0-9-]*$/.test(String(it.id))) add("error", "id-format", uid, lb, 'ID는 영문 소문자·숫자·하이픈으로만 쓰고 비울 수 없어요 (지금: "' + (it.id || "") + '")');
      if (!String(it.title || "").trim()) add("error", "title-empty", uid, lb, "제목이 비어 있어요");

      /* 가격 */
      var p = it.price;
      if (p === null || p === undefined || p === "") {
        var tossish = /토스/.test(String(it.store || "")) && /앱|확인/.test(String(it.priceNote || ""));
        if (tossish) add("warn", "price-toss", uid, lb, '가격이 비어 있어요 — 토스쇼핑은 앱에서만 가격이 보이면 그대로 둬도 돼요 (카드에 "가격은 토스 앱에서"로 표시)');
        else add("error", "price-empty", uid, lb, "가격이 비어 있어요 — 판매가를 넣어 주세요");
      } else if (!isNum(p) && isNaN(Number(p))) {
        add("error", "price-nan", uid, lb, "가격이 숫자가 아니에요");
      } else if (Number(p) <= 0) {
        add("error", "price-zero", uid, lb, "가격이 " + (Number(p) === 0 ? "0원" : "0보다 작거나 같게") + " 적혀 있어요 — 판매 페이지 가격을 확인해 주세요");
      }

      /* 정가·할인율 */
      var op = it.originalPrice, off = it.off;
      var opNum = (op === null || op === undefined || op === "") ? null : Number(op);
      var offNum = (off === null || off === undefined || off === "") ? null : Number(off);
      if (op !== null && op !== undefined && op !== "" && isNaN(opNum)) add("error", "orig-nan", uid, lb, "정가가 숫자가 아니에요");
      if (off !== null && off !== undefined && off !== "" && isNaN(offNum)) add("error", "off-nan", uid, lb, "할인율이 숫자가 아니에요");
      if (opNum !== null && !isNaN(opNum) && opNum > 0 && p !== null && p !== "" && Number(p) > 0) {
        var calc = Math.round((1 - Number(p) / opNum) * 100);
        if (offNum !== null && !isNaN(offNum) && Math.abs(calc - offNum) >= OFF_TOL) {
          add("error", "off-mismatch", uid, lb, "할인율이 안 맞아요 — 정가 " + won(opNum) + "원·판매가 " + won(p) + "원이면 " + calc + "%인데 " + offNum + "%로 적혀 있어요 (차이 " + Math.abs(calc - offNum) + "%p)");
        }
      }
      if (offNum !== null && !isNaN(offNum) && (opNum === null || opNum <= 0)) add("warn", "off-no-orig", uid, lb, "할인율 " + offNum + "%가 적혀 있는데 정가가 비어 있어 계산을 확인할 수 없어요");
      if (opNum !== null && !isNaN(opNum) && Number(p) > 0 && opNum <= Number(p)) add("warn", "orig-low", uid, lb, "정가(" + won(opNum) + "원)가 판매가(" + won(p) + "원)보다 낮거나 같아요 — 취소선이 이상하게 보여요");

      /* 링크 */
      var links = Array.isArray(it.links) ? it.links : [];
      if (!links.length) {
        add("error", "link-none", uid, lb, "링크가 하나도 없어요 — 상품 버튼이 작동하지 않아요");
      } else {
        var prim = links.filter(function (l) { return l && l.primary; });
        if (!prim.length) add("error", "link-no-primary", uid, lb, "대표 링크(primary)가 없어요 — 첫 버튼이 대표로 쓰이니 '대표'를 골라 주세요");
        if (prim.length > 1) add("warn", "link-multi-primary", uid, lb, "대표 링크가 " + prim.length + "개예요 — 첫 번째만 대표 버튼으로 쓰여요");
        links.forEach(function (l, i) {
          l = l || {};
          var lLabel = String(l.label || "").trim(), url = String(l.url || "").trim(), n = i + 1;
          if (!url && lLabel) add("error", "link-empty-url", uid, lb, '링크 ' + n + ' "' + lLabel + '"의 주소(URL)가 비어 있어요');
          else if (!url && !lLabel) add("error", "link-empty-both", uid, lb, "링크 " + n + "이 비어 있어요 — 주소를 넣거나 링크를 지워 주세요");
          else if (!/^https?:\/\/\S+$/i.test(url)) add("error", "link-not-http", uid, lb, "링크 " + n + " 주소가 http:// 또는 https://로 시작하지 않아요 (" + url.slice(0, 40) + ")");
          if (url && !lLabel) add("warn", "link-no-label", uid, lb, "링크 " + n + "에 버튼 라벨이 없어요");
        });
      }

      /* 이미지 */
      var img = String(it.image || "").trim();
      if (!img) add("error", "image-empty", uid, lb, "이미지 경로가 비어 있어요");
      else if (/^https?:\/\//i.test(img)) { /* 외부 이미지 주소 — images/ 파일 대조는 건너뜀 */ }
      else if (!/^images\/[A-Za-z0-9._-]+$/.test(img)) add("warn", "image-path", uid, lb, "이미지 경로가 images/ 폴더 안 파일이 아니에요 (" + img + ")");
      else {
        var pendingHere = it._pendingImage && img === "images/" + it._pendingImage.filename;
        if (pendingHere) add("info", "img-upload-pending", uid, lb, "새 사진 " + it._pendingImage.filename + "은 저장할 때 images/로 올라가요 (" + fmtBytes(it._pendingImage.bytes) + ")");
        else if (S.imageIndex) {
          var bn = img.slice(7).toLowerCase();
          if (!S.imageIndex.names.has(bn)) add("error", "image-missing", uid, lb, 'images/ 폴더에 "' + img.slice(7) + '" 파일이 없어요 — 저장해도 사진이 깨져 보여요');
        }
      }

      /* 카테고리 */
      if (!String(it.category || "").trim()) add("error", "category", uid, lb, "카테고리가 비어 있어요");
      else if (cats.indexOf(it.category) < 0) add("error", "category", uid, lb, '카테고리 "' + it.category + '"가 categories 목록에 없어요 — 상단 필터에서 빠지고 "전체"에만 보여요');

      /* rank 범위 */
      if (it.rank !== null && it.rank !== undefined && it.rank !== "") {
        var rn = Number(it.rank);
        if (!isFinite(rn) || Math.floor(rn) !== rn || rn < 1 || rn > 5) add("warn", "rank-range", uid, lb, "인기 번호(rank)는 1~5 사이 정수만 쓰는 값이에요 (지금: " + it.rank + ")");
      }
    });

    if (S.imageError) add("warn", "image-list-fail", null, "", "이미지 목록을 불러오지 못해 images/ 파일 존재 확인을 하지 못했어요");

    /* 가격 신선도 */
    var chk = parseCheckedAt(d.checkedAt || "");
    if (!chk) add("warn", "fresh-none", null, "", "checkedAt을 읽을 수 없어요 — 예: 2026-12-20 17:00 KST");
    else {
      var over7 = 0, over30 = 0;
      vis.forEach(function (it) {
        var t = parseCheckedAt(it.checkedAt || "") || chk;
        var age = Date.now() - t.getTime();
        if (age > STALE_DAYS * DAY) over30++;
        if (age > FRESH_DAYS * DAY) over7++;
      });
      var days = Math.floor((Date.now() - chk.getTime()) / DAY);
      if (over30 > 0) add("warn", "fresh-30", null, "", "가격 확인 시점이 30일 넘은 상품이 " + over30 + "개예요 (" + days + "일 지남) — 가격을 다시 확인한 뒤 \"오늘로 갱신\"을 눌러 주세요");
      else if (over7 > 0) add("warn", "fresh-7", null, "", "가격 확인 시점이 7일 넘은 상품이 " + over7 + "개예요 (" + days + "일 지남) — 가격을 다시 확인하고 \"오늘로 갱신\"을 눌러 주세요");
    }
    if (d.updated !== todayKST()) add("info", "updated-old", null, "", "updated 날짜가 오늘이 아니에요 (" + (d.updated || "없음") + ') — "오늘로 갱신" 버튼으로 바꿀 수 있어요');

    /* 원격이 더 새로움 / 지금 불러온 파일이 저장소 최신본과 다름 */
    if (S.remoteSha && S.baseSha && S.remoteSha !== S.baseSha) add("warn", "remote-newer", null, "", '사이트 deals.json이 초안의 기준 버전보다 새로워요 — 다른 곳에서 수정됐을 수 있어요. 저장 전에 "사이트 원본 다시 불러오기"로 확인해 주세요');
    if (S.servedStale) add("warn", "served-stale", null, "", "불러온 deals.json이 지금 깃허브 저장소의 최신 파일과 달라요 — GitHub Pages 반영이 1~2분 늦거나 오래된 복사본이에요. '사이트 원본 다시 불러오기'로 깃허브 최신본을 불러온 뒤 저장하세요");

    return out;
  }
  function counts(list) {
    var c = { error: 0, warn: 0, info: 0 };
    list.forEach(function (x) { c[x.level] = (c[x.level] || 0) + 1; });
    return c;
  }

  /* ─────────────────────────── 잠금 ─────────────────────────── */
  function sha256Hex(s) {
    return crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)).then(function (buf) {
      var out = "";
      new Uint8Array(buf).forEach(function (b) { out += b.toString(16).padStart(2, "0"); });
      return out;
    });
  }
  function initLock() {
    var form = $("lockForm"), inp = $("pinInput"), forget = $("forgetKey");
    inp.addEventListener("input", function () { $("pinErr").textContent = ""; });
    form.addEventListener("submit", function (ev) {
      ev.preventDefault();
      var v = inp.value.trim();
      if (!v) { $("pinErr").textContent = "열쇠 문구를 입력해 주세요."; inp.focus(); return; }
      sha256Hex(v).then(function (h) {
        if (h === PASS_HASH) {
          inp.value = ""; $("pinErr").textContent = "";
          try { localStorage.setItem(LS_KEY, PASS_HASH); } catch (e) {}
          unlock();
        } else {
          $("pinErr").textContent = "열쇠 문구가 맞지 않아요. 다시 입력해 주세요.";
          inp.value = ""; inp.focus();
        }
      }).catch(function () { $("pinErr").textContent = "이 브라우저에서는 잠금 확인을 할 수 없어요."; });
    });
    if (forget) forget.addEventListener("click", function () {
      try { localStorage.removeItem(LS_KEY); } catch (e) {}
      $("pinErr").textContent = "";
      $("pinNote").textContent = "이 기기에 기억된 열쇠를 지웠어요.";
      inp.value = ""; inp.focus();
    });
    var unlocked = false;
    try { unlocked = sessionStorage.getItem(SS_UNLOCK) === "1" || localStorage.getItem(LS_KEY) === PASS_HASH; } catch (e) {}
    if (unlocked) unlock();
    else { $("lockScreen").hidden = false; $("app").hidden = true; inp.focus(); }
  }
  function unlock() {
    try { sessionStorage.setItem(SS_UNLOCK, "1"); } catch (e) {}
    try { localStorage.setItem(LS_KEY, PASS_HASH); } catch (e) {}
    $("lockScreen").hidden = true;
    $("app").hidden = false;
    if (!S.ready) bootApp();
    else { renderTabs(); renderView(); }
  }
  function lockNow() {
    try { sessionStorage.removeItem(SS_UNLOCK); } catch (e) {}
    closeModal();
    $("app").hidden = true;
    $("lockScreen").hidden = false;
    var inp = $("pinInput"); inp.value = ""; inp.focus();
  }

  /* ─────────────────────────── 불러오기 ─────────────────────────── */
  function loadDraftFromLS() {
    try {
      var raw = localStorage.getItem(LS_DRAFT);
      if (!raw) return null;
      var d = JSON.parse(raw);
      if (!d || d.v !== 1 || !d.data || !Array.isArray(d.data.items)) return null;
      return d;
    } catch (e) { return null; }
  }
  function fetchDealsLocal() {
    return fetch(DATA_PATH + "?t=" + Date.now(), { cache: "no-store" }).then(function (r) {
      if (!r.ok) throw new Error("HTTP " + r.status);
      return r.text();
    }).then(function (txt) {
      var doc = JSON.parse(txt);
      if (!doc || !Array.isArray(doc.items)) throw new Error("deals.json 형식이 아니에요");
      return { doc: doc, text: txt };
    });
  }
  /* 방금 불러온 deals.json 텍스트가 GitHub 저장소의 deals.json(같은 sha)인지 대조하기 위한 git blob sha 계산 */
  function gitBlobSha(text) {
    if (!(window.crypto && window.crypto.subtle && window.crypto.subtle.digest)) return Promise.resolve(null);
    try {
      var bytes = new TextEncoder().encode(text);
      var header = new TextEncoder().encode("blob " + bytes.length + "\u0000");
      var buf = new Uint8Array(header.length + bytes.length);
      buf.set(header, 0); buf.set(bytes, header.length);
      return window.crypto.subtle.digest("SHA-1", buf).then(function (h) {
        var arr = new Uint8Array(h), s = "";
        for (var i = 0; i < arr.length; i++) s += (arr[i] < 16 ? "0" : "") + arr[i].toString(16);
        return s;
      }).catch(function () { return null; });
    } catch (e) { return Promise.resolve(null); }
  }
  function b64ToText(b64) {
    try {
      var bin = atob(String(b64 || "").replace(/\s+/g, ""));
      var bytes = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder("utf-8").decode(bytes);
    } catch (e) { return null; }
  }
  function bootApp() {
    if (S.ready) return;
    S.ready = true;
    bindEvents();
    try { S.token = localStorage.getItem(LS_TOKEN); } catch (e) { S.token = null; }
    renderTabs();
    $("view").innerHTML = '<div class="card"><p class="muted center">사이트 데이터를 불러오는 중…</p></div>';
    loadAll();
  }
  function loadAll() {
    S.fetchError = null;
    var draft = loadDraftFromLS();
    fetchDealsLocal().then(function (res) {
      var doc = res.doc;
      return gitBlobSha(res.text).then(function (blobSha) {
        S.localBlobSha = blobSha;
        S.fetchedAt = Date.now();
        S.baseDoc = normalizeDoc(clone(doc));
        if (draft) {
          S.data = normalizeDoc(draft.data);
          S.baseSha = draft.baseSha || null;
          S.draftRestored = true;
          S.draftSavedAt = draft.savedAt || null;
        } else {
          S.data = normalizeDoc(clone(doc));
          S.baseSha = null;
          S.draftRestored = false;
          S.draftSavedAt = null;
        }
        assignUids(S.data.items);
        S.dirty = computeDirty();
        renderTabs(); renderView();
        loadGitHubMeta();
      });
    }).catch(function (err) {
      if (draft) {
        S.data = normalizeDoc(draft.data); assignUids(S.data.items);
        S.draftRestored = true; S.draftSavedAt = draft.savedAt || null; S.baseSha = draft.baseSha || null;
        S.fetchError = "사이트 원본(deals.json)을 불러오지 못했어요. 초안으로 계속 볼 수 있지만, 원본 비교·저장은 안 될 수 있어요.";
        S.dirty = computeDirty();
        renderTabs(); renderView();
        loadGitHubMeta();
      } else {
        S.fetchError = "사이트 데이터(deals.json)를 불러오지 못했어요 (" + (err && err.message ? err.message : "오류") + "). 인터넷 연결을 확인하고 다시 시도해 주세요.";
        renderTabs(); renderView();
      }
    });
  }

  /* ─────────────────────────── 깃허브 API ─────────────────────────── */
  function ghErr(kind, message, detail) {
    var e = new Error(message || kind);
    e.ghKind = kind; e.detail = detail;
    return e;
  }
  function ghRequest(method, path, opts) {
    opts = opts || {};
    var headers = { "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
    if (S.token) headers["Authorization"] = "Bearer " + S.token;
    if (opts.body) headers["Content-Type"] = "application/json";
    return fetch(API + path, { method: method, headers: headers, body: opts.body ? JSON.stringify(opts.body) : undefined, cache: "no-store" })
      .then(function (r) {
        return r.text().then(function (txt) {
          var data = null;
          try { data = txt ? JSON.parse(txt) : null; } catch (e) {}
          if (r.ok) return { status: r.status, data: data, headers: r.headers };
          var msg = (data && data.message) || ("HTTP " + r.status);
          var kind = "http";
          if (r.status === 401) kind = "auth";
          else if (r.status === 403) {
            if (/rate limit/i.test(msg) || r.headers.get("x-ratelimit-remaining") === "0") kind = "rate";
            else kind = "permission";
          } else if (r.status === 404) kind = "notfound";
          else if (r.status === 409) kind = "conflict";
          else if (r.status === 422) kind = "validation";
          else if (r.status === 429) kind = "rate";
          throw ghErr(kind, msg, msg);
        });
      }, function () { throw ghErr("network", "network"); });
  }
  function explainGhError(e) {
    var k = e && e.ghKind;
    if (k === "network") return { short: "연결 실패", message: "인터넷에 연결하지 못했어요. 연결을 확인하고 다시 시도해 주세요.", hint: "초안은 이 브라우저에 그대로 남아 있어요.", detail: "" };
    if (k === "auth") return { short: "토큰 문제", message: "토큰이 만료됐거나 잘못됐어요. 새 토큰을 만들어 다시 붙여넣어 주세요.", hint: "Fine-grained token의 만료일과 저장소 선택(qordnsehd/today-hotdeal)을 확인해 주세요.", detail: "" };
    if (k === "permission") return { short: "권한 없음", message: "이 토큰에 이 저장소의 쓰기 권한이 없어요.", hint: "GitHub 토큰 설정 → Repository permissions → Contents를 Read and write로 바꿔 주세요. Contents 하나만 있으면 돼요.", detail: e && e.detail ? e.detail : "" };
    if (k === "rate") return { short: "요청 한도", message: "GitHub 요청 한도를 넘었어요. 잠시 뒤(보통 1시간 안) 다시 시도해 주세요.", hint: "토큰을 넣으면 요청 한도가 훨씬 넉넉해져요.", detail: "" };
    if (k === "notfound") return { short: "찾을 수 없음", message: "저장소나 deals.json을 찾지 못했어요.", hint: "토큰의 저장소 선택이 qordnsehd/today-hotdeal 인지 확인해 주세요.", detail: e && e.detail ? e.detail : "" };
    if (k === "conflict") return { short: "충돌", message: "그 사이에 사이트 데이터(deals.json)가 바뀌었어요(sha 충돌). 다른 곳에서 수정됐을 수 있어요.", hint: '"사이트 원본 다시 불러오기"로 새 내용을 확인한 뒤 다시 수정해 주세요. 지금 초안은 그대로 남아 있어요.', detail: "" };
    if (k === "stale") return { short: "원본이 오래됨", message: "지금 불러온 deals.json이 GitHub 저장소의 최신 파일과 달라요 (GitHub Pages 반영이 1~2분 늦을 수 있어요).", hint: '"사이트 원본 다시 불러오기"를 눌러 깃허브 최신본을 불러온 뒤 다시 저장해 주세요. 지금 초안은 그대로 남아 있어요.', detail: "" };
    if (k === "validation") return { short: "요청 거부", message: "GitHub가 요청을 거부했어요. 같은 이름의 파일이 이미 있거나 내용이 너무 클 수 있어요.", hint: "사진을 다시 고르거나 잠시 뒤 다시 시도해 주세요. 초안은 그대로 남아 있어요.", detail: e && e.detail ? e.detail : "" };
    return { short: "GitHub 오류", message: "GitHub가 요청을 거부했어요. 잠시 뒤 다시 시도해 주세요.", hint: "초안은 이 브라우저에 그대로 남아 있어요.", detail: e && e.detail ? e.detail : "" };
  }
  function b64utf8(str) {
    var bytes = new TextEncoder().encode(str);
    var bin = "", chunk = 0x8000;
    for (var i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function loadGitHubMeta() {
    S.commitsLoading = true; S.imageLoading = true; S.metaLoading = true;
    var jobs = [loadCommits(), loadImageIndex(), loadRemoteSha()];
    if (S.token && !S.repoInfo) jobs.push(verifyStoredToken());
    return Promise.all(jobs.map(function (p) { return p.catch(function () {}); })).then(function () {
      S.commitsLoading = false; S.imageLoading = false; S.metaLoading = false;
      afterMetaLoaded();
    });
  }
  function afterMetaLoaded() {
    if (!S.ready || !S.data) return;
    renderTabs();
    var ae = document.activeElement;
    var typing = ae && ae !== document.body && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName);
    if (S.view === "check") renderCheck();
    else if (!typing && !S.modal) renderView();
  }
  function refreshMeta() {
    if (S.metaLoading) return;
    S.commitsLoading = true; S.imageLoading = true;
    if (S.view === "check") renderCheck();
    toast("깃허브 상태를 새로 불러오는 중…");
    loadGitHubMeta().then(function () { toast("새로 불러왔어요"); });
  }
  function loadCommits() {
    return ghRequest("GET", "/repos/" + OWNER + "/" + REPO + "/commits?sha=" + encodeURIComponent(BRANCH) + "&per_page=1").then(function (r) {
      var c = (r.data && r.data[0]) || null;
      if (!c) throw ghErr("empty", "커밋이 없어요");
      var cm = c.commit || {};
      S.commits = {
        sha: c.sha || "", short: String(c.sha || "").slice(0, 7),
        message: String(cm.message || "").split("\n")[0],
        date: (cm.committer && cm.committer.date) || (cm.author && cm.author.date) || "",
        author: (cm.author && cm.author.name) || (c.author && c.author.login) || "",
        url: c.html_url || ""
      };
      S.commitsError = null;
    }).catch(function (e) {
      S.commits = null;
      S.commitsError = explainGhError(e);
    });
  }
  function loadRemoteSha() {
    return ghRequest("GET", "/repos/" + OWNER + "/" + REPO + "/contents/" + encodeURIComponent(DATA_PATH) + "?ref=" + encodeURIComponent(BRANCH)).then(function (r) {
      var data = r.data || {};
      S.remoteSha = data.sha || null;
      S.remoteError = null;
      S.remoteText = (data.encoding === "base64" && data.content) ? b64ToText(data.content) : null;
      if (S.localBlobSha && S.remoteSha) S.servedStale = (S.localBlobSha !== S.remoteSha);
      if (!S.draftRestored && S.data) {
        if (S.localBlobSha && S.remoteSha && S.localBlobSha !== S.remoteSha) {
          S.servedStale = true; S.baseSha = null;
        } else {
          S.baseSha = S.remoteSha; S.servedStale = false;
        }
      }
    }).catch(function (e) {
      S.remoteSha = null; S.remoteText = null;
      S.remoteError = explainGhError(e);
    });
  }
  function checkImageByHead(path) {
    return fetch(path, { method: "HEAD", cache: "no-store" }).then(function (r) {
      if (r.ok) return true;
      if (r.status === 405 || r.status === 501) return fetch(path, { cache: "no-store" }).then(function (r2) { return r2.ok; });
      return false;
    }).catch(function () {
      return fetch(path, { cache: "no-store" }).then(function (r2) { return r2.ok; }).catch(function () { return false; });
    });
  }
  function loadImageIndex() {
    S.imageError = null;
    return ghRequest("GET", "/repos/" + OWNER + "/" + REPO + "/contents/" + encodeURIComponent(IMG_DIR) + "?ref=" + encodeURIComponent(BRANCH)).then(function (r) {
      var names = new Set();
      (r.data || []).forEach(function (f) { if (f && f.type === "file" && f.name) names.add(String(f.name).toLowerCase()); });
      S.imageIndex = { source: "api", names: names };
    }).catch(function (e1) {
      var paths = {};
      (S.data ? S.data.items : []).forEach(function (it) {
        var p = String(it.image || "").trim();
        if (/^images\/[A-Za-z0-9._-]+$/.test(p)) paths[p] = true;
      });
      var arr = Object.keys(paths);
      return Promise.all(arr.map(function (p) {
        return checkImageByHead(p).then(function (ok) { return ok ? p : null; });
      })).then(function (res) {
        var names = new Set();
        res.forEach(function (p) { if (p) names.add(p.slice(7).toLowerCase()); });
        S.imageIndex = { source: "head", names: names };
        S.imageError = null;
      }).catch(function () {
        S.imageIndex = null;
        S.imageError = explainGhError(e1);
      });
    });
  }
  function verifyStoredToken() {
    return ghRequest("GET", "/repos/" + OWNER + "/" + REPO).then(function (r) {
      var perm = (r.data && r.data.permissions) || {};
      S.repoInfo = { full_name: (r.data && r.data.full_name) || (OWNER + "/" + REPO), push: !!perm.push, admin: !!perm.admin, private: !!(r.data && r.data.private) };
      S.repoError = null;
    }).catch(function (e) {
      S.repoInfo = null;
      S.repoError = explainGhError(e);
    });
  }
  function verifyToken(t, store) {
    S.tokenBusy = true; S.tokenMsg = null;
    if (S.view === "save") renderView();
    var old = S.token;
    S.token = t;
    ghRequest("GET", "/repos/" + OWNER + "/" + REPO).then(function (r) {
      var perm = (r.data && r.data.permissions) || {};
      S.repoInfo = { full_name: (r.data && r.data.full_name) || (OWNER + "/" + REPO), push: !!perm.push, admin: !!perm.admin, private: !!(r.data && r.data.private) };
      S.repoError = null;
      S.tokenBusy = false;
      if (store) {
        S.token = t;
        try { localStorage.setItem(LS_TOKEN, t); } catch (e) {}
        toast(S.repoInfo.push ? "토큰 확인됨 — 쓰기 권한 있음" : "토큰 확인됨 — 쓰기 권한이 없어요");
        loadCommits(); loadImageIndex(); loadRemoteSha();
      }
      renderTabs();
      if (S.view === "save") renderView();
    }).catch(function (e) {
      S.token = old;
      S.repoInfo = null;
      var info = explainGhError(e);
      S.repoError = info;
      S.tokenBusy = false;
      if (store) S.tokenMsg = info.message + (info.hint ? " " + info.hint : "");
      else toast(info.short + " — " + info.message);
      if (S.view === "save") renderView();
    });
  }
  function doSaveToken() {
    var inp = $("tokenInput");
    var v = inp ? inp.value.trim() : "";
    S.tokenMsg = null;
    if (!v) { S.tokenMsg = "토큰을 붙여넣어 주세요."; renderView(); return; }
    if (/\s/.test(v)) { S.tokenMsg = "토큰에 줄바꿈·공백이 들어 있지 않은지 확인해 주세요."; renderView(); return; }
    verifyToken(v, true);
  }
  function confirmClearToken() {
    openModal({
      title: "토큰을 지울까요?",
      html: "<p>이 브라우저에 저장된 깃허브 토큰만 지워요. 깃허브 계정의 토큰 자체는 그대로 남아 있으니, 필요 없으면 GitHub 설정에서도 지워 주세요.</p>",
      okLabel: "토큰 지우기", okClass: "accent",
      onOk: function () {
        try { localStorage.removeItem(LS_TOKEN); } catch (e) {}
        S.token = null; S.repoInfo = null; S.repoError = null; S.tokenMsg = null;
        renderTabs(); renderView();
        toast("저장된 토큰을 지웠어요");
      }
    });
  }

  /* ─────────────────────────── 초안 저장 ─────────────────────────── */
  function saveDraftNow() {
    if (!S.data) return;
    S.dirty = computeDirty();
    if (S.dirty) {
      S.draftSavedAt = Date.now();
      try {
        localStorage.setItem(LS_DRAFT, JSON.stringify({ v: 1, savedAt: S.draftSavedAt, baseSha: S.baseSha, data: S.data }));
        S.draftQuotaError = false;
      } catch (e) {
        S.draftQuotaError = true;
      }
    } else {
      S.draftSavedAt = null;
      try { localStorage.removeItem(LS_DRAFT); } catch (e) {}
    }
    renderTabs();
  }
  function scheduleDraftSave() {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(saveDraftNow, 300);
  }
  function markDirty() {
    S.dirty = computeDirty();
    scheduleDraftSave();
    renderTabs();
  }
  function confirmDiscard() {
    if (!S.dirty && !S.draftRestored && !S.draftSavedAt) { toast("버릴 초안이 없어요"); return; }
    openModal({
      title: "초안을 버릴까요?",
      html: "<p>저장하지 않은 수정 내용" + (hasPending() ? "과 고른 사진" : "") + "이 모두 사라지고, 사이트 원본(deals.json) 상태로 돌아가요.</p>",
      okLabel: "초안 버리기", okClass: "accent",
      onOk: discardDraft
    });
  }
  function discardDraft() {
    try { localStorage.removeItem(LS_DRAFT); } catch (e) {}
    S.draftRestored = false; S.draftSavedAt = null; S.draftQuotaError = false;
    if (S.baseDoc) {
      S.data = normalizeDoc(clone(S.baseDoc));
      assignUids(S.data.items);
      S.openUid = null; S.filter = "";
      if (S.localBlobSha && S.remoteSha) {
        S.servedStale = (S.localBlobSha !== S.remoteSha);
        S.baseSha = S.servedStale ? null : S.remoteSha;
      } else {
        S.servedStale = false;
        S.baseSha = S.remoteSha || S.baseSha || null;
      }
      S.dirty = computeDirty();
      renderTabs(); renderView();
      toast("초안을 버렸어요");
    } else {
      loadAll();
    }
  }
  function confirmReloadOriginal() {
    if (!S.dirty && !hasPending()) { fetchOriginal(); return; }
    openModal({
      title: "사이트 원본을 다시 불러올까요?",
      html: "<p>지금 초안의 수정 내용이 사라지고, 사이트에 올라가 있는 deals.json으로 되돌아가요.</p>",
      okLabel: "원본 다시 불러오기", okClass: "accent",
      onOk: fetchOriginal
    });
  }
  function fetchOriginal() {
    var fromRemote = !!(S.remoteText && S.remoteSha);
    var p = fromRemote ? Promise.resolve(S.remoteText)
      : fetch(DATA_PATH + "?t=" + Date.now(), { cache: "no-store" }).then(function (r) { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); });
    p.then(function (txt) {
      var doc = JSON.parse(txt);
      if (!doc || !Array.isArray(doc.items)) throw new Error("형식이 아니에요");
      S.baseDoc = normalizeDoc(clone(doc));
      S.data = normalizeDoc(clone(doc));
      assignUids(S.data.items);
      S.draftRestored = false; S.draftSavedAt = null; S.dirty = false; S.openUid = null; S.filter = "";
      try { localStorage.removeItem(LS_DRAFT); } catch (e) {}
      if (fromRemote) { S.baseSha = S.remoteSha; S.servedStale = false; }
      renderTabs(); renderView();
      toast(fromRemote ? "깃허브의 최신 deals.json을 불러왔어요" : "사이트 원본을 다시 불러왔어요");
      if (!fromRemote) loadRemoteSha();
    }).catch(function () {
      toast("원본을 불러오지 못했어요 — 연결을 확인해 주세요");
    });
  }

  /* ─────────────────────────── 렌더: 상단 탭 ─────────────────────────── */
  function renderTabs() {
    if (!$("tabs")) return;
    var f = S.data ? runChecks() : null;
    var c = f ? counts(f) : { error: 0, warn: 0, info: 0 };
    var vis = S.data ? S.data.items.filter(function (i) { return !i.hidden; }).length : 0;
    var hid = S.data ? S.data.items.length - vis : 0;
    var defs = [
      { id: "check", label: "점검" },
      { id: "items", label: "상품" },
      { id: "settings", label: "설정" },
      { id: "save", label: "저장" }
    ];
    var nav = $("tabs");
    // 버튼 DOM 은 한 번만 만들고, 숫자·선택 상태만 바꾼다 (입력 중 포커스가 빠지며 발생하는 blur 뒤에도 탭 클릭이 씹히지 않게)
    if (!nav.getAttribute("data-built")) {
      nav.innerHTML = defs.map(function (t) {
        return '<button type="button" class="tab" role="tab" data-act="tab" data-tab="' + t.id + '"><span class="tlabel">' + t.label + '</span><i class="tslot-empty" id="tslot-' + t.id + '"></i></button>';
      }).join("");
      nav.setAttribute("data-built", "1");
    }
    defs.forEach(function (t) {
      var btn = nav.querySelector('button[data-tab="' + t.id + '"]');
      if (btn) btn.setAttribute("aria-selected", S.view === t.id ? "true" : "false");
    });
    var sCheck = $("tslot-check");
    if (sCheck) {
      if (!f) { sCheck.className = "tslot-empty"; sCheck.textContent = ""; }
      else if (c.error) { sCheck.className = "tbadge err"; sCheck.textContent = String(c.error); }
      else if (c.warn) { sCheck.className = "tbadge warn"; sCheck.textContent = String(c.warn); }
      else { sCheck.className = "tslot-empty"; sCheck.textContent = ""; }
    }
    var sItems = $("tslot-items");
    if (sItems) { sItems.className = "tnum"; sItems.textContent = S.data ? (vis + (hid ? "+" + hid + "숨김" : "")) : ""; }
    var sSave = $("tslot-save");
    if (sSave) {
      if (S.dirty || hasPending()) { sSave.className = "tdot"; sSave.textContent = ""; sSave.setAttribute("aria-label", "초안 있음"); }
      else { sSave.className = "tslot-empty"; sSave.textContent = ""; sSave.removeAttribute("aria-label"); }
    }
    var pill = $("checkPill");
    if (pill) {
      if (!f) pill.textContent = "…";
      else if (c.error) pill.innerHTML = "오류 <b>" + c.error + "</b>" + (c.warn ? " · 주의 " + c.warn : "");
      else if (c.warn) pill.innerHTML = "주의 <b>" + c.warn + "</b>";
      else pill.innerHTML = "점검 통과";
      pill.className = "pill-btn" + (c.error ? " hot" : "");
    }
  }

  function renderView() {
    if (!S.data) {
      if (S.fetchError) {
        $("view").innerHTML = '<div class="card"><h2 class="h-big">불러오기 실패</h2><p class="lead">' + esc(S.fetchError) + '</p><button type="button" class="btn primary block" data-act="reload-all" style="margin-top:12px">다시 시도</button></div>';
      }
      return;
    }
    if (S.view === "check") renderCheck();
    else if (S.view === "items") renderItems();
    else if (S.view === "settings") renderSettings();
    else renderSave();
  }
  function setView(tab) {
    if (!S.data) return;
    S.view = tab;
    renderTabs(); renderView();
    window.scrollTo(0, 0);
  }

  /* ─────────────────────────── 렌더: 점검 화면 ─────────────────────────── */
  function renderCheck() {
    if (!S.data) return;
    var f = runChecks();
    var c = counts(f);
    var html = "";

    if (S.draftRestored && S.dirty) html += '<p class="banner">이 브라우저에 저장된 초안을 이어서 불러왔어요. 아직 사이트에는 반영되지 않았어요.</p>';
    if (S.fetchError) html += '<div class="alert"><b>원본을 불러오지 못했어요</b><p>' + esc(S.fetchError) + '</p></div>';

    html += '<section class="card hero-card">'
      + '<p class="kicker">들어가서 확인하는 화면</p>'
      + '<h2 class="h-big">저장 전 자동 점검</h2>'
      + '<p class="lead">아래 항목을 자동으로 확인했어요. 줄을 누르면 그 상품 편집으로 바로 이동해요.</p>'
      + '<div class="tally">'
      + '<div class="tally-cell' + (c.error ? " on-err" : "") + '"><b>' + c.error + '</b><span>오류</span></div>'
      + '<div class="tally-cell' + (c.warn ? " on-warn" : "") + '"><b>' + c.warn + '</b><span>주의</span></div>'
      + '<div class="tally-cell"><b>' + c.info + '</b><span>안내</span></div>'
      + '</div>'
      + (c.error + c.warn === 0 ? '<p class="pass">✔ 문제 없이 통과했어요.</p>' : '')
      + '</section>';

    /* 점검 결과 목록 */
    html += '<section class="card"><h3 class="sec-title">점검 결과 <small>오류 → 주의 → 안내 순</small></h3>';
    if (!f.length) {
      html += '<p class="pass" style="margin-top:0">걸린 항목이 없어요.</p>';
    } else {
      GROUPS.forEach(function (g) {
        var list = f.filter(function (x) { return x.group === g.name; }).sort(function (a, b) { return LEVEL_ORDER[a.level] - LEVEL_ORDER[b.level]; });
        if (!list.length) return;
        html += '<div class="fgroup"><h4 class="fgroup-t">' + esc(g.name) + '<small>' + list.length + '</small></h4>';
        list.forEach(function (x) {
          var tag = '<span class="lv ' + x.level + '">' + LEVEL_LABEL[x.level] + '</span>';
          var body = '<span class="finding-msg">' + esc(x.msg) + '</span>' + (x.hint ? '<span class="finding-hint">' + esc(x.hint) + '</span>' : '');
          if (x.uid) {
            html += '<button type="button" class="finding" data-act="goto-item" data-uid="' + esc(x.uid) + '">' + tag
              + '<span class="finding-body">' + (x.itemLabel ? '<b class="finding-item">' + esc(x.itemLabel) + '</b>' : '') + body + '</span>'
              + '<span class="finding-go">고치기 →</span></button>';
          } else {
            html += '<div class="finding static">' + tag + '<span class="finding-body">' + body + '</span></div>';
          }
        });
        html += '</div>';
      });
    }
    html += '</section>';

    html += freshnessHTML();
    html += githubStatusHTML();
    html += draftCardHTML();

    $("view").innerHTML = html;
  }

  function freshnessHTML() {
    var d = S.data;
    var chk = parseCheckedAt(d.checkedAt || "");
    var age = chk ? Math.floor((Date.now() - chk.getTime()) / DAY) : null;
    var vis = d.items.filter(function (i) { return !i.hidden; });
    var over7 = 0, over30 = 0;
    if (chk) {
      vis.forEach(function (it) {
        var t = parseCheckedAt(it.checkedAt || "") || chk;
        var a = Date.now() - t.getTime();
        if (a > STALE_DAYS * DAY) over30++;
        if (a > FRESH_DAYS * DAY) over7++;
      });
    }
    var lv = age == null ? "warn" : (age > STALE_DAYS ? "warn" : (age > FRESH_DAYS ? "warn" : "info"));
    return '<section class="card"><h3 class="sec-title">가격 신선도 <small>checkedAt</small></h3>'
      + '<p class="fresh-line"><b>' + esc(d.checkedAt || "—") + '</b>'
      + (age != null ? '<span class="lv ' + lv + '">' + (age <= 0 ? "오늘 확인" : age + "일 지남") + '</span>' : '<span class="lv warn">읽을 수 없음</span>') + '</p>'
      + '<p class="muted small">updated <b>' + esc(d.updated || "—") + '</b> · 7일 넘은 상품 <b>' + over7 + '</b>개 · 30일 넘은 상품 <b>' + over30 + '</b>개 <span class="muted">(표시 중 ' + vis.length + '개 기준)</span></p>'
      + '<p class="hint">가격은 수시로 바뀌어요. 판매 페이지에서 다시 확인한 뒤 "오늘로 갱신"을 누르면 updated·checkedAt이 오늘로 찍혀요.</p>'
      + '<button type="button" class="btn primary" data-act="set-today">updated·checkedAt 오늘로 갱신</button>'
      + '</section>';
  }

  function githubStatusHTML() {
    var h = '<section class="card"><h3 class="sec-title">깃허브 상태 <button type="button" class="btn sm ghost" data-act="refresh-meta">새로고침</button></h3>';
    h += '<div class="kv"><span>저장소</span><b>' + esc(OWNER + "/" + REPO) + ' · ' + esc(BRANCH) + '</b></div>';
    if (S.commitsLoading) {
      h += '<div class="kv"><span>최근 커밋</span><b class="muted">불러오는 중…</b></div>';
    } else if (S.commits) {
      h += '<div class="kv"><span>최근 커밋</span><b>' + esc(S.commits.short) + ' · ' + esc(S.commits.message) + '</b></div>';
      h += '<div class="kv"><span>커밋 시각</span><b>' + esc(fmtKST(S.commits.date)) + ' <small class="muted">(' + esc(agoText(S.commits.date)) + ')</small></b></div>';
      if (S.commits.author) h += '<div class="kv"><span>작성자</span><b>' + esc(S.commits.author) + '</b></div>';
      if (S.commits.url) h += '<p class="hint"><a class="lnk" href="' + esc(S.commits.url) + '" target="_blank" rel="noopener">깃허브에서 커밋 보기 ↗</a></p>';
    } else {
      h += '<div class="kv"><span>최근 커밋</span><b class="muted">확인하지 못했어요</b></div>';
      if (S.commitsError) h += '<p class="hint err">' + esc(S.commitsError.message) + '</p>' + (S.commitsError.hint ? '<p class="hint">' + esc(S.commitsError.hint) + '</p>' : '');
    }
    h += '<p class="hint">' + (S.token ? "토큰으로 깃허브에 물어본 정보예요." : "토큰 없이 공개 정보로 확인했어요(요청 횟수 제한이 있어요). 토큰을 넣으면 더 안정적으로 확인돼요.") + '</p>';
    h += '<div class="kv"><span>사이트 deals.json</span>';
    if (S.remoteSha) {
      var same = S.baseSha && S.remoteSha === S.baseSha;
      h += '<b>' + esc(String(S.remoteSha).slice(0, 7)) + (S.baseSha ? (same ? ' · 초안과 같은 버전' : ' · 초안 기준보다 새 버전!') : ' · 현재 사이트 버전') + '</b>';
    } else if (S.remoteError) {
      h += '<b class="muted">확인하지 못했어요</b>';
    } else {
      h += '<b class="muted">확인 중…</b>';
    }
    h += '</div>';
    if (S.servedStale) h += '<p class="hint err">불러온 deals.json이 지금 깃허브 저장소의 최신본과 달라요 — GitHub Pages 반영이 늦거나 오래된 복사본일 수 있어요. "사이트 원본 다시 불러오기"로 최신본을 불러오세요.</p>';
    if (S.remoteSha && S.baseSha && S.remoteSha !== S.baseSha) h += '<p class="hint err">사이트의 deals.json이 초안을 만든 뒤에 바뀌었어요. 저장하면 충돌로 멈추니, "사이트 원본 다시 불러오기"로 확인해 주세요.</p>';
    h += '</section>';
    return h;
  }

  function draftCardHTML() {
    var sum = changeSummary();
    var chips = (sum && sum.parts.length) ? '<div class="chips">' + sum.parts.map(function (p) { return '<span class="chip">' + esc(p) + '</span>'; }).join("") + '</div>' : '';
    var line;
    if (S.dirty) {
      line = '<b>초안 있음</b> · ' + (S.draftSavedAt ? esc(fmtKST(S.draftSavedAt)) : "저장 중…") + (S.draftRestored ? ' · 새로고침 전에 이어서 불러옴' : '') + ' <span class="muted">(이 브라우저에만 저장됨)</span>';
    } else if (S.draftSavedAt) {
      line = '<b>초안 저장됨</b> · ' + esc(fmtKST(S.draftSavedAt));
    } else {
      line = '초안 없음 — 화면이 사이트 원본 그대로예요';
    }
    return '<section class="card"><h3 class="sec-title">초안</h3>'
      + '<p class="draft-line">' + line + '</p>'
      + chips
      + (S.draftQuotaError ? '<p class="hint err">브라우저 저장 공간이 부족해 초안을 저장하지 못했어요. 사진 수를 줄이거나 초안을 정리해 주세요.</p>' : '')
      + '<div class="btn-row">'
      + '<button type="button" class="btn sm ghost" data-act="reload-original">사이트 원본 다시 불러오기</button>'
      + '<button type="button" class="btn sm ghost" data-act="discard-draft"' + ((S.dirty || S.draftRestored || S.draftSavedAt) ? '' : ' disabled') + '>초안 버리기</button>'
      + '</div>'
      + '<p class="hint">초안은 이 브라우저(localStorage)에만 저장되고 새로고침해도 남아요. 저장에 성공하면 초안은 비워져요. 숨긴 상품은 저장할 때 deals.json에서 빠져요.</p>'
      + '</section>';
  }

  /* ─────────────────────────── 렌더: 상품 화면 ─────────────────────────── */
  function renderItems() {
    var vis = S.data.items.filter(function (i) { return !i.hidden; }).length;
    var hid = S.data.items.length - vis;
    $("view").innerHTML = '<div class="toolbar">'
      + '<div class="tb-row"><span class="tb-count">표시 <b>' + vis + '</b>개' + (hid ? ' · 숨김 <b>' + hid + '</b>개' : '') + '</span>'
      + '<button type="button" class="btn sm primary" data-act="add-item">+ 상품 추가</button></div>'
      + '<label class="sr" for="itemFilter">상품 검색</label>'
      + '<input id="itemFilter" type="search" placeholder="제목·ID·브랜드로 찾기" autocomplete="off" value="' + esc(S.filter) + '">'
      + '</div><div id="itemsList"></div>';
    renderItemsList();
  }

  function itemPriceText(it) {
    var p = it.price;
    if (p === null || p === undefined || p === "" || isNaN(Number(p))) return "가격 없음";
    var s = won(p) + "원";
    if (it.originalPrice !== null && it.originalPrice !== undefined && it.originalPrice !== "" && !isNaN(Number(it.originalPrice))) s += " <s>" + won(it.originalPrice) + "원</s>";
    return s;
  }

  function renderItemsList() {
    var host = $("itemsList");
    if (!host) return;
    var f = runChecks();
    var byUidMap = {};
    f.forEach(function (x) { if (x.uid) (byUidMap[x.uid] = byUidMap[x.uid] || []).push(x); });
    var q = S.filter.trim().toLowerCase();
    var list = S.data.items.filter(function (it) {
      if (!q) return true;
      return [it.title, it.id, it.brand, it.store, it.category].join(" ").toLowerCase().indexOf(q) >= 0;
    });
    var shown = list.filter(function (i) { return !i.hidden; }).concat(list.filter(function (i) { return i.hidden; }));
    var html = "";
    if (!shown.length) html = '<p class="empty">' + (q ? "검색 결과가 없어요." : '상품이 없어요. "+ 상품 추가"로 시작해 보세요.') + '</p>';
    shown.forEach(function (it) { html += itemCardHTML(it, byUidMap[it._uid] || []); });
    html += '<p class="hint foot-hint">↑ ↓로 순서를 바꾸면 상위 5개 상품에 인기 번호(01~05, rank)가 다시 붙어요. 숨긴 상품은 저장할 때 deals.json에서 빠지고, 복원하면 다시 들어가요.</p>';
    host.innerHTML = html;
  }

  function itemCardHTML(it, findings) {
    var open = S.openUid === it._uid;
    var errN = findings.filter(function (x) { return x.level === "error"; }).length;
    var warnN = findings.filter(function (x) { return x.level === "warn"; }).length;
    var imgSrc = it._pendingImage ? it._pendingImage.dataUrl : (it.image || "");
    var flags = "";
    if (it.hidden) flags += '<span class="flag hid">숨김</span>';
    if (it._pendingImage) flags += '<span class="flag pend">사진 업로드 예정</span>';
    if (errN) flags += '<span class="flag err">오류 ' + errN + '</span>';
    if (warnN) flags += '<span class="flag warn">주의 ' + warnN + '</span>';
    var rankHTML = (it.rank !== null && it.rank !== undefined && it.rank !== "") ? '<span class="rank">' + esc(pad2(it.rank)) + '</span> ' : '';
    return '<section class="item' + (open ? " open" : "") + (it.hidden ? " off" : "") + '" id="item-' + esc(it._uid) + '" data-uid="' + esc(it._uid) + '">'
      + '<div class="item-top">'
      + (imgSrc ? '<img class="thumb" src="' + esc(imgSrc) + '" alt="" loading="lazy" onerror="this.classList.add(\'bad\');this.removeAttribute(\'src\')">' : '<div class="thumb empty">사진</div>')
      + '<div class="meta">'
      + '<div class="it-title">' + rankHTML + esc(it.title || "(제목 없음)") + '</div>'
      + '<div class="it-sub">' + esc(it.store || "판매처 없음") + (it.category ? " · " + esc(it.category) : "") + ' · ' + itemPriceText(it) + '</div>'
      + (flags ? '<div class="it-flags">' + flags + '</div>' : '')
      + '</div></div>'
      + '<div class="item-actions">'
      + '<button type="button" class="btn sm' + (open ? "" : " primary") + '" data-act="toggle" data-uid="' + esc(it._uid) + '">' + (open ? "접기" : "펼쳐서 수정") + '</button>'
      + '<button type="button" class="btn sm ghost" data-act="up" data-uid="' + esc(it._uid) + '" aria-label="위로 옮기기">↑ 위로</button>'
      + '<button type="button" class="btn sm ghost" data-act="down" data-uid="' + esc(it._uid) + '" aria-label="아래로 옮기기">↓ 아래로</button>'
      + '<button type="button" class="btn sm ghost" data-act="hide" data-uid="' + esc(it._uid) + '">' + (it.hidden ? "복원" : "숨김") + '</button>'
      + (it._new ? '<button type="button" class="btn sm ghost" data-act="remove-new" data-uid="' + esc(it._uid) + '">초안에서 빼기</button>' : '')
      + '</div>'
      + (open ? editorHTML(it, findings) : '')
      + '</section>';
  }

  function offHint(it) {
    var off = it.off;
    if (off === null || off === undefined || off === "") return "비워 둠 · 정가와 판매가를 넣으면 계산과 맞는지 알려드려요";
    if (isNaN(Number(off))) return "할인율이 숫자가 아니에요";
    var p = Number(it.price), o = Number(it.originalPrice);
    if (!(p > 0) || !(o > 0)) return "정가·판매가를 넣으면 계산과 맞는지 알려드려요";
    var calc = Math.round((1 - p / o) * 100);
    var diff = Math.abs(calc - Number(off));
    return "정가 대비 계산 " + calc + "% · 적은 값 " + off + "% · 차이 " + diff + "%p" + (diff >= OFF_TOL ? " (3%p 이상 차이!)" : " ✓");
  }
  function photoStatusText(it) {
    var p = it._pendingImage;
    if (p && it.image === "images/" + p.filename) {
      return "업로드 예정 · " + IMG_SIZE + "×" + IMG_SIZE + " JPEG · " + fmtBytes(p.bytes) + " → 저장하면 images/" + p.filename + " 로 올라가요";
    }
    if (!it.image) return "이미지 경로가 비어 있어요";
    if (/^https?:\/\//i.test(it.image)) return "외부 이미지 주소예요 (images/ 파일 대조는 건너뜀)";
    if (!/^images\//.test(it.image)) return "images/ 폴더 밖 경로예요";
    if (S.imageLoading && !S.imageIndex) return "images/에 있는 파일인지 확인 중…";
    if (S.imageIndex) {
      var bn = it.image.slice(7).toLowerCase();
      return S.imageIndex.names.has(bn) ? "✓ images/" + it.image.slice(7) + " 있음" : "✗ images/에 " + it.image.slice(7) + " 파일이 없어요 — 저장해도 사진이 깨져 보여요";
    }
    return "이미지 목록을 확인하지 못했어요";
  }

  function editorHTML(it, findings) {
    var uid = it._uid;
    var cats = (S.data.categories || []).filter(function (c) { return c !== "전체"; });
    var opts = '<option value=""' + (it.category ? "" : " selected") + '>— 고르세요 —</option>';
    cats.forEach(function (c) { opts += '<option value="' + esc(c) + '"' + (it.category === c ? " selected" : "") + '>' + esc(c) + '</option>'; });
    if (it.category && cats.indexOf(it.category) < 0) opts = '<option value="' + esc(it.category) + '" selected>' + esc(it.category) + ' (목록에 없는 카테고리)</option>' + opts;
    var v = function (k) { var x = it[k]; if (x === null || x === undefined) return ""; return String(x); };
    var imgSrc = it._pendingImage ? it._pendingImage.dataUrl : (it.image || "");
    var showWarn = findings.filter(function (x) { return x.level !== "info"; });
    var warnHTML = "";
    if (showWarn.length) {
      warnHTML = '<div class="ed-warn">' + showWarn.map(function (x) { return '<p><span class="lv ' + x.level + '">' + LEVEL_LABEL[x.level] + '</span>' + esc(x.msg) + '</p>'; }).join("") + '</div>';
    }
    var links = (it.links || []).map(function (l, i) {
      return '<div class="linkrow" data-link-row="' + i + '">'
        + '<div class="lr-head"><span>링크 ' + (i + 1) + (l.primary ? " · 대표" : "") + '</span>'
        + '<label class="primary-check"><input type="radio" name="prim-' + esc(uid) + '" value="' + i + '" data-role="primary-radio"' + (l.primary ? " checked" : "") + '> 대표</label>'
        + '<button type="button" class="btn sm ghost" data-act="del-link" data-link="' + i + '">삭제</button></div>'
        + '<div class="f"><label>버튼 라벨</label><input data-link-field="label" data-link="' + i + '" value="' + esc(l.label || "") + '" placeholder="예: 쿠팡에서 11,900원에 보기"></div>'
        + '<div class="f"><label>주소(URL)</label><input data-link-field="url" data-link="' + i + '" value="' + esc(l.url || "") + '" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://..."></div>'
        + '</div>';
    }).join("");
    if (!links) links = '<p class="hint" style="margin:0 0 8px">링크가 없어요. "+ 링크 추가"를 눌러 주세요.</p>';

    return '<div class="editor" data-uid="' + esc(uid) + '">'
      + warnHTML
      + '<div class="f"><label for="f-' + uid + '-id">ID <span class="muted">(영문 소문자·숫자·하이픈)</span></label><input id="f-' + uid + '-id" data-field="id" value="' + esc(v("id")) + '" autocapitalize="off" spellcheck="false" autocorrect="off"></div>'
      + '<div class="f"><label for="f-' + uid + '-title">제목</label><textarea id="f-' + uid + '-title" data-field="title" rows="2">' + esc(v("title")) + '</textarea></div>'
      + '<div class="row2">'
      + '<div class="f"><label for="f-' + uid + '-brand">브랜드</label><input id="f-' + uid + '-brand" data-field="brand" value="' + esc(v("brand")) + '"></div>'
      + '<div class="f"><label for="f-' + uid + '-store">판매처</label><input id="f-' + uid + '-store" data-field="store" list="storeList" value="' + esc(v("store")) + '"></div>'
      + '</div>'
      + '<div class="row2">'
      + '<div class="f"><label for="f-' + uid + '-cat">카테고리</label><select id="f-' + uid + '-cat" data-field="category">' + opts + '</select></div>'
      + '<div class="f"><label for="f-' + uid + '-badge">배지</label><input id="f-' + uid + '-badge" data-field="badge" value="' + esc(v("badge")) + '"></div>'
      + '</div>'
      + '<div class="row2">'
      + '<div class="f"><label for="f-' + uid + '-price">가격(원)</label><input id="f-' + uid + '-price" data-field="price" inputmode="numeric" value="' + esc(v("price")) + '" placeholder="예: 11900"></div>'
      + '<div class="f"><label for="f-' + uid + '-orig">정가(원)</label><input id="f-' + uid + '-orig" data-field="originalPrice" inputmode="numeric" value="' + esc(v("originalPrice")) + '" placeholder="모르면 비움"></div>'
      + '</div>'
      + '<div class="row2">'
      + '<div class="f"><label for="f-' + uid + '-off">할인율(%)</label><input id="f-' + uid + '-off" data-field="off" inputmode="numeric" value="' + esc(v("off")) + '" placeholder="모르면 비움"><div class="hint' + (offHint(it).indexOf("3%p 이상") >= 0 ? " err" : "") + '" data-offhint>' + esc(offHint(it)) + '</div></div>'
      + '<div class="f"><label for="f-' + uid + '-rank">인기 번호 rank</label><input id="f-' + uid + '-rank" data-field="rank" inputmode="numeric" value="' + esc(v("rank")) + '" placeholder="1~5 또는 비움"></div>'
      + '</div>'
      + '<div class="row2">'
      + '<div class="f"><label for="f-' + uid + '-rating">평점</label><input id="f-' + uid + '-rating" data-field="rating" inputmode="decimal" value="' + esc(v("rating")) + '" placeholder="예: 4.86"></div>'
      + '<div class="f"><label for="f-' + uid + '-reviews">리뷰 수</label><input id="f-' + uid + '-reviews" data-field="reviews" value="' + esc(v("reviews")) + '" placeholder="예: 1,308"></div>'
      + '</div>'
      + '<div class="f"><label for="f-' + uid + '-pnote">가격 메모</label><input id="f-' + uid + '-pnote" data-field="priceNote" value="' + esc(v("priceNote")) + '" placeholder="예: 쿠폰 적용 시 · 2일 남음"></div>'
      + '<div class="f"><label for="f-' + uid + '-desc">한 줄 소개</label><textarea id="f-' + uid + '-desc" data-field="desc" rows="2">' + esc(v("desc")) + '</textarea></div>'
      + '<div class="f"><label for="f-' + uid + '-ship">배송 문구</label><input id="f-' + uid + '-ship" data-field="ship" value="' + esc(v("ship")) + '" placeholder="예: 무료배송 · 내일 도착"><div class="hint">\'·\'로 구분해 최대 2개 배지로 표시돼요</div></div>'
      + '<div class="f"><label>상품 사진</label>'
      + '<div class="photo">'
      + '<div class="photo-box">' + (imgSrc ? '<img class="ed-photo-img" src="' + esc(imgSrc) + '" alt="상품 사진 미리보기" onerror="this.classList.add(\'bad\')">' : '<span class="photo-none">사진 없음</span>') + '</div>'
      + '<div class="photo-side">'
      + '<label class="btn sm accent photo-pick"><span>폰에서 사진 고르기</span><input type="file" accept="image/*" data-photo></label>'
      + '<button type="button" class="btn sm ghost" data-act="clear-photo">사진 비우기</button>'
      + '</div></div>'
      + '<p class="hint" data-photostat>' + esc(photoStatusText(it)) + '</p>'
      + '<div class="f-inner"><label for="f-' + uid + '-image">이미지 경로</label><input id="f-' + uid + '-image" data-field="image" value="' + esc(v("image")) + '" placeholder="images/파일명.jpg" autocapitalize="off" spellcheck="false"></div>'
      + '</div>'
      + '<div class="f"><label>링크 <span class="muted">(첫 대표 버튼 + 보조 버튼)</span></label>' + links
      + '<button type="button" class="btn sm" data-act="add-link">+ 링크 추가</button></div>'
      + '<div class="f"><label for="f-' + uid + '-inpock">인포크 링크 <span class="muted">(inpock · 선택)</span></label><input id="f-' + uid + '-inpock" data-field="inpock" value="' + esc(it.inpock || "") + '" inputmode="url" autocapitalize="off" spellcheck="false" placeholder="https://link.inpock.co.kr/to0719 — 비우면 버튼 숨김"></div>'
      + '<div class="f"><label for="f-' + uid + '-tags">태그 <span class="muted">(쉼표로 구분)</span></label><input id="f-' + uid + '-tags" data-field="tags" value="' + esc((it.tags || []).join(", ")) + '" placeholder="예: 겨울, 방한, 무료배송"></div>'
      + '<div class="editor-foot"><button type="button" class="btn sm ghost" data-act="toggle" data-uid="' + esc(uid) + '">접기</button></div>'
      + '</div>';
  }

  /* ─────────────────────────── 렌더: 설정 화면 ─────────────────────────── */
  function renderSettings() {
    var d = S.data;
    var cats = d.categories || [];
    var catUsed = {};
    d.items.forEach(function (it) { if (!it.hidden && it.category) catUsed[it.category] = (catUsed[it.category] || 0) + 1; });
    var catRows = cats.map(function (c, i) {
      var fixed = c === "전체";
      return '<div class="catrow">'
        + '<input data-cat="' + i + '" value="' + esc(c) + '"' + (fixed ? " readonly" : "") + ' aria-label="카테고리 ' + (i + 1) + '">'
        + (fixed ? '<span class="cat-fix">고정</span>' : '<button type="button" class="btn sm ghost" data-act="del-cat" data-idx="' + i + '" aria-label="' + esc(c) + ' 삭제">삭제</button>')
        + '</div>';
    }).join("");
    var vis = d.items.filter(function (i) { return !i.hidden; });
    var spOpts = vis.map(function (it) { return '<option value="' + esc(it.id) + '"' + (d.spotlight.id === it.id ? " selected" : "") + '>' + esc(String(it.title || it.id).slice(0, 36)) + '</option>'; }).join("");
    if (d.spotlight.id && !vis.some(function (i) { return i.id === d.spotlight.id; })) spOpts = '<option value="' + esc(d.spotlight.id) + '" selected>' + esc(d.spotlight.id) + ' (목록에 없는 상품)</option>' + spOpts;
    spOpts = '<option value=""' + (d.spotlight.id ? "" : " selected") + '>— 없음 —</option>' + spOpts;
    var usedLine = Object.keys(catUsed).map(function (k) { return esc(k) + " " + catUsed[k] + "개"; }).join(" · ") || "쓰는 카테고리 없음";
    var missingCats = {};
    d.items.forEach(function (it) { if (!it.hidden && it.category && cats.indexOf(it.category) < 0) missingCats[it.category] = (missingCats[it.category] || 0) + 1; });
    var missCatHTML = "";
    if (Object.keys(missingCats).length) {
      missCatHTML = '<p class="hint err" style="margin-top:8px">상품이 쓰는데 categories 목록에 없는 카테고리예요 — 상단 필터에서 빠져요.</p>'
        + Object.keys(missingCats).map(function (k) {
          return '<div class="catrow"><input readonly value="' + esc(k) + '" aria-label="목록에 없는 카테고리"><span class="cat-fix">상품 ' + missingCats[k] + '개</span><button type="button" class="btn sm" data-act="add-cat-name" data-name="' + esc(k) + '">+ 목록에 추가</button></div>';
        }).join("");
    }

    $("view").innerHTML = ''
      + '<section class="card"><h3 class="sec-title"><span class="no">01</span> 사이트</h3>'
      + '<div class="row2">'
      + '<div class="f"><label for="s-updated">updated (업데이트 날짜)</label><input id="s-updated" type="date" data-set="updated" value="' + esc(d.updated || "") + '"></div>'
      + '<div class="f"><label for="s-checked">checkedAt (가격 확인 시각)</label><input id="s-checked" data-set="checkedAt" value="' + esc(d.checkedAt || "") + '" placeholder="2026-12-20 17:00 KST"></div>'
      + '</div>'
      + '<div class="f"><label for="s-title">siteTitle</label><input id="s-title" data-set="siteTitle" value="' + esc(d.siteTitle || "") + '"></div>'
      + '<button type="button" class="btn primary" data-act="set-today">updated·checkedAt 오늘로 갱신</button>'
      + '</section>'

      + '<section class="card"><h3 class="sec-title"><span class="no">02</span> 카테고리 <small>상단 필터 순서</small></h3>'
      + catRows
      + missCatHTML
      + '<div class="addcat"><input id="newCat" placeholder="새 카테고리 이름" aria-label="새 카테고리 이름"><button type="button" class="btn sm" data-act="add-cat">추가</button></div>'
      + '<p class="hint">이름을 바꾸면 그 카테고리를 쓰는 상품도 함께 바뀌어요. 지금: ' + usedLine + '</p>'
      + '</section>'

      + '<section class="card"><h3 class="sec-title"><span class="no">03</span> 스포트라이트 <small>맨 위 대형 배너</small></h3>'
      + '<div class="f"><label for="s-sp-id">배너에 올릴 상품</label><select id="s-sp-id" data-set="spotlight.id">' + spOpts + '</select></div>'
      + '<div class="f"><label for="s-sp-kicker">kicker</label><input id="s-sp-kicker" data-set="spotlight.kicker" value="' + esc(d.spotlight.kicker || "") + '"></div>'
      + '<div class="f"><label for="s-sp-head">headline</label><input id="s-sp-head" data-set="spotlight.headline" value="' + esc(d.spotlight.headline || "") + '"></div>'
      + '<div class="f"><label for="s-sp-sub">sub</label><input id="s-sp-sub" data-set="spotlight.sub" value="' + esc(d.spotlight.sub || "") + '"></div>'
      + '<p class="spot-preview">' + esc(d.spotlight.kicker || "") + ' · ' + esc(d.spotlight.headline || "") + ' · ' + esc(d.spotlight.sub || "") + '</p>'
      + '</section>'

      + '<section class="card"><h3 class="sec-title"><span class="no">04</span> 큐레이터</h3>'
      + '<div class="row2">'
      + '<div class="f"><label for="s-cur-name">이름</label><input id="s-cur-name" data-set="curator.name" value="' + esc(d.curator.name || "") + '"></div>'
      + '<div class="f"><label for="s-cur-role">역할</label><input id="s-cur-role" data-set="curator.role" value="' + esc(d.curator.role || "") + '"></div>'
      + '</div>'
      + '<div class="f"><label for="s-cur-avatar">아바타 경로</label><input id="s-cur-avatar" data-set="curator.avatar" value="' + esc(d.curator.avatar || "") + '" placeholder="images/파일명.jpg"></div>'
      + '</section>'

      + '<section class="card"><h3 class="sec-title"><span class="no">05</span> 하단 안내문 <small>한 줄에 한 문장</small></h3>'
      + '<div class="f"><label for="s-notes">notes</label><textarea id="s-notes" data-notes rows="5">' + esc((d.notes || []).join("\n")) + '</textarea></div>'
      + '</section>';
  }

  /* ─────────────────────────── 렌더: 저장 화면 ─────────────────────────── */
  function repoStatusHTML() {
    if (S.repoError && S.repoError.message) return '<p class="hint err">토큰 확인 실패: ' + esc(S.repoError.message) + '</p>';
    if (!S.repoInfo) return S.tokenBusy ? '<p class="hint">토큰 확인 중…</p>' : '';
    return '<p class="repo-line">저장소 <b>' + esc(S.repoInfo.full_name) + '</b> · ' + (S.repoInfo.push ? '<b>쓰기 권한 있음 ✓</b>' : '<b class="err">쓰기 권한 없음 — Contents를 Read and write로 바꿔 주세요</b>') + '</p>';
  }
  function renderSave() {
    var d = S.data;
    var html = "";

    /* 01 토큰 */
    html += '<section class="card"><h3 class="sec-title"><span class="no">01</span> 깃허브 토큰</h3>';
    if (S.token) {
      html += '<p class="token-line">토큰 저장됨 · <b class="mono">••••••••' + esc(String(S.token).slice(-4)) + '</b></p>';
      html += repoStatusHTML();
      html += '<div class="btn-row">'
        + '<button type="button" class="btn sm ghost" data-act="verify-token"' + (S.tokenBusy ? " disabled" : "") + '>' + (S.tokenBusy ? "확인 중…" : "다시 확인") + '</button>'
        + '<button type="button" class="btn sm ghost" data-act="clear-token">토큰 지우기</button>'
        + '</div>';
      html += '<p class="hint">토큰은 이 브라우저(localStorage)에만 저장되고 화면에는 마지막 4자리만 보여요. 다른 기기·사람과 공유되지 않아요.</p>';
    } else {
      html += '<div class="guide"><b>GitHub에서 fine-grained token 하나만 만들면 돼요.</b>'
        + '<ol>'
        + '<li>github.com 로그인 → 오른쪽 위 프로필 → <b>Settings</b></li>'
        + '<li>왼쪽 맨 아래 <b>Developer settings</b> → <b>Personal access tokens</b> → <b>Fine-grained tokens</b> → <b>Generate new token</b></li>'
        + '<li><b>Repository access</b> → Only select repositories → <code>' + esc(OWNER + "/" + REPO) + '</code> 만 선택</li>'
        + '<li><b>Permissions</b> → Repository permissions → <b>Contents: Read and write</b> (Metadata는 자동 Read-only)</li>'
        + '<li>만료일을 정하고 <b>Generate token</b> → <code>github_pat_…</code> 복사해서 아래에 붙여넣기</li>'
        + '</ol>'
        + '<p class="warnline">필요한 권한은 이 저장소의 Contents 읽기·쓰기 하나뿐이에요. 다른 저장소·다른 권한은 주지 마세요.</p>'
        + '</div>';
      html += '<label class="sr" for="tokenInput">깃허브 토큰</label>'
        + '<input id="tokenInput" type="password" autocomplete="off" spellcheck="false" autocapitalize="off" placeholder="github_pat_... 붙여넣기">'
        + '<button type="button" class="btn primary block" data-act="save-token"' + (S.tokenBusy ? " disabled" : "") + '>' + (S.tokenBusy ? "확인 중…" : "토큰 저장하고 확인") + '</button>';
      if (S.tokenMsg) html += '<p class="hint err">' + esc(S.tokenMsg) + '</p>';
    }
    html += '</section>';

    /* 02 저장 방법 */
    html += '<section class="card"><h3 class="sec-title"><span class="no">02</span> 저장 방법 — 둘 중 하나</h3>'
      + '<div class="ways">'
      + '<div class="way">'
      + '<div class="way-head"><h4>사이트에 바로 반영</h4><span class="way-tag">토큰 필요</span></div>'
      + '<p class="way-desc">GitHub에 커밋해서 진짜 사이트를 바꿔요. 커밋 번호·시각이 남고 GitHub Pages는 보통 1~2분 뒤 반영돼요.</p>'
      + '<button type="button" class="btn accent block" data-act="save-github"' + (S.busy ? " disabled" : "") + '>' + (S.busy ? "저장 중…" : "지금 반영") + '</button>'
      + '</div>'
      + '<div class="way">'
      + '<div class="way-head"><h4>파일 내려받기</h4><span class="way-tag">토큰 없이</span></div>'
      + '<p class="way-desc">완성된 deals.json 파일만 받아요. 받은 파일은 피클에게 보내면 대신 올려 줘요.</p>'
      + '<button type="button" class="btn block" data-act="download-json">deals.json 받기</button>'
      + '</div>'
      + '</div>'
      + '<dl class="diff">'
      + '<dt>사이트에 바로 반영</dt><dd>이 화면에서 deals.json과 새 사진을 깃허브에 커밋해요. 토큰이 있어야 하고 깃허브에 기록이 남아요. 중간에 실패해도 초안은 그대로 남아요.</dd>'
      + '<dt>파일 내려받기</dt><dd>인터넷·토큰 없이 브라우저에서 파일로 저장해요. 사이트는 아직 안 바뀌고, 피클(또는 GitHub 웹)이 대신 올려야 반영돼요.</dd>'
      + '</dl>'
      + (S.saveStatus ? '<p class="save-status" id="saveStatusText">' + esc(S.saveStatus) + '</p>' : '')
      + (S.saveError ? '<div class="alert"><b>저장하지 못했어요</b><p>' + esc(S.saveError.message) + '</p>'
        + (S.saveError.hint ? '<p class="hint">' + esc(S.saveError.hint) + '</p>' : '')
        + (S.saveError.uploaded && S.saveError.uploaded.length ? '<p class="hint">사진 ' + S.saveError.uploaded.length + '장(' + esc(S.saveError.uploaded.join(", ")) + ')은 이미 깃허브에 올라갔어요. 다시 시도하면 사진은 건너뛰고 deals.json만 다시 저장해요.</p>' : '')
        + (S.saveError.detail ? '<p class="hint">GitHub: ' + esc(S.saveError.detail) + '</p>' : '')
        + '</div>' : '')
      + '</section>';

    /* 결과 / 초안 번호 */
    var no = 3;
    if (S.lastResult) {
      var r = S.lastResult;
      html += '<section class="card done"><h3 class="sec-title"><span class="no">' + (no++) + '</span> 저장 결과</h3>'
        + '<p class="done-line">✔ 사이트에 반영했어요</p>'
        + '<div class="kv"><span>커밋</span><b class="mono">' + esc(r.short) + '</b></div>'
        + '<div class="kv"><span>시각</span><b>' + esc(fmtKST(r.at)) + '</b></div>'
        + '<div class="kv"><span>메시지</span><b>' + esc(r.message) + '</b></div>'
        + (r.uploaded && r.uploaded.length ? '<div class="kv"><span>올린 사진</span><b>' + esc(r.uploaded.join(", ")) + '</b></div>' : '')
        + '<p class="pages-note">GitHub Pages는 보통 1~2분 뒤 반영됩니다. <a class="lnk" href="' + esc(PUBLIC_URL) + '" target="_blank" rel="noopener">사이트 보기 ↗</a></p>'
        + (r.url ? '<p class="hint"><a class="lnk" href="' + esc(r.url) + '" target="_blank" rel="noopener">깃허브 커밋 보기 ↗</a></p>' : '')
        + '</section>';
    }

    /* 초안 */
    var sum = changeSummary();
    var chips = (sum && sum.parts.length) ? '<div class="chips">' + sum.parts.map(function (p) { return '<span class="chip">' + esc(p) + '</span>'; }).join("") + '</div>' : '';
    html += '<section class="card"><h3 class="sec-title"><span class="no">' + no + '</span> 초안</h3>'
      + '<p class="draft-line">' + (S.dirty ? '<b>초안 있음</b> · ' + (S.draftSavedAt ? esc(fmtKST(S.draftSavedAt)) : "저장 중…") + (S.draftRestored ? ' · 새로고침 전에 이어서 불러옴' : '') : (S.draftSavedAt ? '<b>초안 저장됨</b> · ' + esc(fmtKST(S.draftSavedAt)) : '초안 없음 — 화면이 사이트 원본 그대로예요')) + '</p>'
      + chips
      + (S.draftQuotaError ? '<p class="hint err">브라우저 저장 공간이 부족해 초안을 저장하지 못했어요.</p>' : '')
      + '<div class="btn-row">'
      + '<button type="button" class="btn sm ghost" data-act="reload-original">사이트 원본 다시 불러오기</button>'
      + '<button type="button" class="btn sm ghost" data-act="discard-draft"' + ((S.dirty || S.draftRestored || S.draftSavedAt) ? '' : ' disabled') + '>초안 버리기</button>'
      + '</div>'
      + '<p class="hint">초안은 이 브라우저(localStorage)에만 저장되고 새로고침해도 남아요. 숨긴 상품은 저장할 때 deals.json에서 빠져요.</p>'
      + '</section>';

    $("view").innerHTML = html;
  }

  /* ─────────────────────────── 모달 ─────────────────────────── */
  function openModal(opts) {
    S.modal = opts;
    var t = $("toast"); if (t) t.classList.remove("on");
    $("modalTitle").textContent = opts.title || "";
    $("modalBody").innerHTML = opts.html || "";
    $("modalOk").textContent = opts.okLabel || "확인";
    $("modalOk").className = "btn " + (opts.okClass || "accent");
    $("modalCancel").textContent = opts.cancelLabel || "취소";
    $("modalCancel").style.display = (opts.cancelLabel === null) ? "none" : "";
    $("modal").hidden = false;
  }
  function closeModal() { S.modal = null; $("modal").hidden = true; }

  /* ─────────────────────────── 상품 동작 ─────────────────────────── */
  function toggleOpen(uid) {
    S.openUid = (S.openUid === uid) ? null : uid;
    renderItemsList();
    if (S.openUid) {
      var el = document.getElementById("item-" + uid);
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
    }
  }
  function gotoItem(uid) {
    S.view = "items"; S.filter = ""; S.openUid = uid;
    renderTabs(); renderView();
    setTimeout(function () {
      var el = document.getElementById("item-" + uid);
      if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    }, 40);
  }
  function recalcRanks() {
    S.data.items.forEach(function (it, idx) { it.rank = idx < 5 ? (idx + 1) : null; });
  }
  function moveItem(uid, dir) {
    var arr = S.data.items;
    var i = -1;
    for (var k = 0; k < arr.length; k++) if (arr[k]._uid === uid) { i = k; break; }
    var j = i + dir;
    if (i < 0 || j < 0 || j >= arr.length) { toast(dir < 0 ? "맨 위예요" : "맨 아래예요"); return; }
    var tmp = arr[i]; arr[i] = arr[j]; arr[j] = tmp;
    recalcRanks();
    markDirty(); renderItemsList();
    var el = document.getElementById("item-" + uid);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "nearest" });
  }
  function toggleHide(uid) {
    var it = byUid(uid); if (!it) return;
    it.hidden = !it.hidden;
    if (it.hidden && S.openUid === uid) S.openUid = null;
    markDirty(); renderItemsList();
    toast(it.hidden ? "숨김 — 저장하면 사이트에서 빠져요" : "다시 표시해요");
  }
  function confirmRemoveNew(uid) {
    var it = byUid(uid); if (!it) return;
    openModal({
      title: "초안에서 뺄까요?",
      html: "<p>이 상품은 아직 사이트에 올라가 있지 않은 새 상품이에요. 초안에서 완전히 빼면 사라져요.</p>",
      okLabel: "빼기", okClass: "accent",
      onOk: function () {
        var i = S.data.items.findIndex(function (x) { return x._uid === uid; });
        if (i >= 0) S.data.items.splice(i, 1);
        if (S.openUid === uid) S.openUid = null;
        markDirty(); renderItemsList();
        toast("초안에서 뺐어요");
      }
    });
  }
  function addItem() {
    var cats = (S.data.categories || []).filter(function (c) { return c !== "전체"; });
    var ids = {}; S.data.items.forEach(function (i) { ids[i.id] = true; });
    var n = 1, id;
    do { id = "new-deal-" + n; n++; } while (ids[id]);
    var it = normalizeItem(Object.assign(clone(DEFAULT_ITEM), { id: id, category: cats[0] || "", links: [{ label: "", url: "", primary: true }] }));
    it._new = true;
    it._uid = "u" + (S.uidSeq++);
    S.data.items.push(it);
    S.openUid = it._uid; S.filter = "";
    markDirty(); renderItems();
    var el = document.getElementById("item-" + it._uid);
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "start" });
    var ti = document.getElementById("f-" + it._uid + "-title");
    if (ti) ti.focus();
    toast("새 상품을 추가했어요 — 목록 맨 아래에 있어요");
  }
  function addLink(uid) {
    var it = byUid(uid); if (!it) return;
    it.links = it.links || [];
    it.links.push({ label: "", url: "", primary: it.links.filter(function (l) { return l.primary; }).length === 0 });
    markDirty(); renderItemsList();
  }
  function delLink(uid, idx) {
    var it = byUid(uid); if (!it) return;
    var wasPrimary = it.links[idx] && it.links[idx].primary;
    it.links.splice(idx, 1);
    if (wasPrimary && it.links.length && !it.links.some(function (l) { return l.primary; })) it.links[0].primary = true;
    markDirty(); renderItemsList();
  }
  function clearPhoto(uid) {
    var it = byUid(uid); if (!it) return;
    it.image = ""; delete it._pendingImage;
    markDirty(); renderItemsList();
    toast("사진을 비웠어요");
  }
  function applyFieldInput(it, field, raw) {
    switch (field) {
      case "price": case "originalPrice": case "off": case "rank": case "rating": {
        var s = String(raw).replace(/,/g, "").trim();
        if (s === "") it[field] = null;
        else { var n = Number(s); it[field] = isNaN(n) ? NaN : n; }
        break;
      }
      case "tags":
        it.tags = String(raw).split(",").map(function (x) { return x.trim(); }).filter(Boolean);
        break;
      case "inpock":
        if (String(raw).trim()) it.inpock = String(raw).trim(); else delete it.inpock;
        break;
      case "image":
        it.image = String(raw).trim();
        if (it._pendingImage && it.image !== "images/" + it._pendingImage.filename) delete it._pendingImage;
        break;
      default:
        it[field] = raw;
    }
  }
  function setPath(obj, path, value) {
    var parts = String(path).split(".");
    var cur = obj;
    for (var i = 0; i < parts.length - 1; i++) { if (cur[parts[i]] == null) cur[parts[i]] = {}; cur = cur[parts[i]]; }
    cur[parts[parts.length - 1]] = value;
  }
  function refreshEditorWarn(it) {
    var sec = document.querySelector('.item[data-uid="' + it._uid + '"]');
    if (!sec) return;
    var ed = sec.querySelector(".editor");
    if (!ed) return;
    var list = runChecks().filter(function (x) { return x.uid === it._uid && x.level !== "info"; });
    var box = ed.querySelector(".ed-warn");
    if (!list.length) { if (box) box.remove(); return; }
    var html = list.map(function (x) { return '<p><span class="lv ' + x.level + '">' + LEVEL_LABEL[x.level] + '</span>' + esc(x.msg) + '</p>'; }).join("");
    if (!box) { box = document.createElement("div"); box.className = "ed-warn"; ed.insertBefore(box, ed.firstChild); }
    box.innerHTML = html;
  }
  function updateOffHint(it) {
    var sec = document.querySelector('.item[data-uid="' + it._uid + '"]');
    if (!sec) return;
    var h = sec.querySelector("[data-offhint]");
    if (!h) return;
    var txt = offHint(it);
    h.textContent = txt;
    h.className = "hint" + (txt.indexOf("3%p 이상") >= 0 ? " err" : "");
  }
  function updateRowSummary(it) {
    var sec = document.querySelector('.item[data-uid="' + it._uid + '"]');
    if (!sec) return;
    var tt = sec.querySelector(".it-title");
    if (tt) {
      var rankHTML = (it.rank !== null && it.rank !== undefined && it.rank !== "") ? '<span class="rank">' + esc(pad2(it.rank)) + '</span> ' : '';
      tt.innerHTML = rankHTML + esc(it.title || "(제목 없음)");
    }
    var sub = sec.querySelector(".it-sub");
    if (sub) sub.innerHTML = esc(it.store || "판매처 없음") + (it.category ? " · " + esc(it.category) : "") + " · " + itemPriceText(it);
  }
  function updatePhotoUI(it) {
    var sec = document.querySelector('.item[data-uid="' + it._uid + '"]');
    if (!sec) return;
    var imgInput = sec.querySelector('input[data-field="image"]');
    if (imgInput && imgInput.value !== (it.image || "")) imgInput.value = it.image || "";
    var src = it._pendingImage ? it._pendingImage.dataUrl : (it.image || "");
    var box = sec.querySelector(".photo-box");
    if (box) {
      var edImg = box.querySelector(".ed-photo-img");
      if (src) {
        if (!edImg) box.innerHTML = '<img class="ed-photo-img" src="' + esc(src) + '" alt="상품 사진 미리보기" onerror="this.classList.add(\'bad\')">';
        else { edImg.classList.remove("bad"); edImg.src = src; }
      } else if (edImg) {
        box.innerHTML = '<span class="photo-none">사진 없음</span>';
      }
    }
    var stat = sec.querySelector("[data-photostat]");
    if (stat) stat.textContent = photoStatusText(it);
    var thumb = sec.querySelector(".item-top .thumb");
    if (thumb && thumb.tagName === "IMG" && src) { thumb.classList.remove("bad"); thumb.src = src; }
  }
  function setToday() {
    S.data.updated = todayKST();
    S.data.checkedAt = nowKSTString();
    markDirty();
    renderTabs(); renderView();
    toast("updated·checkedAt을 오늘(" + S.data.updated + ")로 바꿨어요");
  }
  function addCategory() {
    var inp = $("newCat");
    var v = inp ? inp.value.trim() : "";
    if (!v) { toast("추가할 카테고리 이름을 적어 주세요"); if (inp) inp.focus(); return; }
    if (S.data.categories.indexOf(v) >= 0) { toast("이미 있는 카테고리예요"); return; }
    S.data.categories.push(v);
    markDirty(); renderSettings();
    toast('카테고리 "' + v + '" 추가');
  }
  function delCategory(idx) {
    var name = S.data.categories[idx];
    if (name === "전체" || idx === 0) return;
    var used = S.data.items.filter(function (it) { return !it.hidden && it.category === name; }).length;
    if (used) { toast("이 카테고리를 쓰는 상품이 " + used + "개 있어 지울 수 없어요 — 먼저 상품 카테고리를 바꿔 주세요"); return; }
    S.data.categories.splice(idx, 1);
    markDirty(); renderSettings();
    toast('카테고리 "' + name + '" 삭제');
  }

  /* ─────────────────────────── 사진 ─────────────────────────── */
  function slugify(s) {
    return String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  }
  function uniqueImageName(base) {
    var used = {};
    if (S.imageIndex && S.imageIndex.names) S.imageIndex.names.forEach(function (n) { used[String(n).toLowerCase()] = true; });
    S.data.items.forEach(function (it) {
      if (it.image && it.image.indexOf("images/") === 0) used[it.image.slice(7).toLowerCase()] = true;
      if (it._pendingImage) used[it._pendingImage.filename.toLowerCase()] = true;
    });
    var slug = slugify(base) || "deal";
    var name = slug + ".jpg", n = 2;
    while (used[name.toLowerCase()]) { name = slug + "-" + n + ".jpg"; n++; }
    return name;
  }
  function processPhotoFile(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        try {
          var S1 = IMG_SIZE;
          var cv = document.createElement("canvas");
          cv.width = S1; cv.height = S1;
          var ctx = cv.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, S1, S1);
          var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
          var scale = Math.max(S1 / iw, S1 / ih);
          var w = iw * scale, h = ih * scale;
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(img, (S1 - w) / 2, (S1 - h) / 2, w, h);
          var dataUrl = cv.toDataURL("image/jpeg", IMG_QUALITY);
          URL.revokeObjectURL(url);
          if (dataUrl.indexOf("data:image/jpeg") !== 0) { reject(new Error("JPEG로 바꾸지 못했어요")); return; }
          var b64 = dataUrl.split(",")[1] || "";
          var bytes = Math.round(b64.length * 3 / 4);
          resolve({ dataUrl: dataUrl, bytes: bytes, width: S1, height: S1 });
        } catch (e) { URL.revokeObjectURL(url); reject(e); }
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("사진을 읽지 못했어요")); };
      img.src = url;
    });
  }
  function handlePhotoFile(input) {
    var sec = input.closest("[data-uid]");
    var uid = sec && sec.getAttribute("data-uid");
    var it = uid && byUid(uid);
    var file = input.files && input.files[0];
    if (!it || !file) return;
    if (photoBusy) { input.value = ""; return; }
    if (!/^image\//.test(file.type || "")) { toast("이미지 파일만 고를 수 있어요"); input.value = ""; return; }
    photoBusy = true;
    var stat = sec.querySelector("[data-photostat]");
    if (stat) stat.textContent = "사진 줄이는 중… (" + IMG_SIZE + "×" + IMG_SIZE + " JPEG)";
    processPhotoFile(file).then(function (res) {
      var name = uniqueImageName(it.id || it.title || "deal");
      it._pendingImage = { filename: name, dataUrl: res.dataUrl, bytes: res.bytes };
      it.image = "images/" + name;
      photoBusy = false;
      markDirty();
      updatePhotoUI(it);
      saveDraftNow();
      toast("사진을 " + IMG_SIZE + "×" + IMG_SIZE + " JPEG(" + fmtBytes(res.bytes) + ")로 줄였어요 · 저장하면 images/" + name + " 로 올라가요");
    }).catch(function (err) {
      photoBusy = false;
      updatePhotoUI(it);
      toast("사진을 처리하지 못했어요 — " + (err && err.message ? err.message : "다른 사진으로 다시 시도해 주세요"));
    }).then(function () { input.value = ""; });
  }

  /* ─────────────────────────── 저장: 내려받기 ─────────────────────────── */
  function doDownload() {
    var json = JSON.stringify(buildDeals(S.data), null, 2);
    try {
      var blob = new Blob([json], { type: "application/json;charset=utf-8" });
      var url = URL.createObjectURL(blob);
      var a = document.createElement("a");
      a.href = url; a.download = "deals.json";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 3000);
      toast("deals.json 내려받기 시작 · 다시 올리는 건 피클에게 맡기세요");
    } catch (e) {
      toast("내려받기에 실패했어요 — " + (e && e.message ? e.message : "다시 시도해 주세요"));
    }
  }

  /* ─────────────────────────── 저장: 깃허브 커밋 ─────────────────────────── */
  function confirmBeforeSave(mode) {
    if (S.busy) return;
    var proceed = function () { if (mode === "github") performSaveToGitHub(); else doDownload(); };
    if (mode === "github" && !S.token) {
      toast("먼저 01 깃허브 토큰을 넣어 주세요");
      var ti = $("tokenInput");
      if (ti) { ti.scrollIntoView({ block: "center" }); ti.focus(); }
      return;
    }
    var f = runChecks();
    var bad = f.filter(function (x) { return x.level === "error" || x.level === "warn"; });
    if (!bad.length) { proceed(); return; }
    var errs = bad.filter(function (x) { return x.level === "error"; }).length;
    var warns = bad.length - errs;
    var rows = bad.slice(0, 8).map(function (x) {
      return '<li><span class="lv ' + x.level + '">' + LEVEL_LABEL[x.level] + '</span><span>' + (x.itemLabel ? '<b>' + esc(x.itemLabel) + '</b> ' : '') + esc(x.msg) + '</span></li>';
    }).join("");
    var more = bad.length - 8;
    openModal({
      title: "저장 전 점검 — 오류 " + errs + " · 주의 " + warns,
      html: '<p class="hint">아래 항목이 걸렸어요. 그대로 저장해도 되면 "' + (mode === "github" ? "그래도 반영" : "그래도 내려받기") + '"을 눌러 주세요.</p>'
        + '<ul class="modal-list">' + rows + (more > 0 ? '<li class="more">…외 ' + more + '건 — 점검 탭에서 모두 볼 수 있어요</li>' : '') + '</ul>',
      okLabel: mode === "github" ? "그래도 반영" : "그래도 내려받기",
      cancelLabel: "점검 탭에서 고치기",
      onOk: proceed,
      onCancel: function () { setView("check"); }
    });
  }
  function buildCommitMessage() {
    var sum = changeSummary();
    var parts = sum && sum.parts.length ? sum.parts.join(" · ") : "관리자에서 저장";
    return "관리자 저장: " + parts + " (" + nowKSTString() + ")";
  }
  function setSaveStatus(msg) {
    S.saveStatus = msg || "";
    var el = $("saveStatusText");
    if (el) el.textContent = S.saveStatus;
  }
  function performSaveToGitHub() {
    if (S.busy) return;
    if (!S.token) { toast("먼저 깃허브 토큰을 넣어 주세요"); return; }
    S.busy = true;
    S.saveError = null;
    S.lastResult = null;
    S.saveStatus = "저장 준비 중…";
    renderTabs(); renderSave();
    var uploaded = [];
    var basePath = "/repos/" + OWNER + "/" + REPO + "/contents/";

    (async function () {
      try {
        /* 0) 지금 불러온 파일이 저장소 최신본인지 확인 */
        if (S.servedStale) throw ghErr("stale", "served-stale");
        /* 1) deals.json 현재 sha 확인 (충돌 먼저 검사) */
        setSaveStatus("deals.json 현재 버전 확인 중…");
        var meta = await ghRequest("GET", basePath + encodeURIComponent(DATA_PATH) + "?ref=" + encodeURIComponent(BRANCH));
        var sha = meta && meta.data && meta.data.sha;
        if (!sha) throw ghErr("notfound", "deals.json을 저장소에서 찾지 못했어요.");
        if (S.baseSha && sha !== S.baseSha) {
          throw ghErr("conflict", "그 사이에 사이트 데이터(deals.json)가 바뀌었어요.");
        }

        /* 2) 새 사진 올리기 (하나씩 PUT) */
        var pend = S.data.items.filter(function (it) { return !!it._pendingImage; });
        for (var i = 0; i < pend.length; i++) {
          var it = pend[i], p = it._pendingImage;
          setSaveStatus("사진 올리는 중… (" + (i + 1) + "/" + pend.length + ") " + p.filename);
          var b64 = String(p.dataUrl).split(",")[1] || "";
          var imgPath = basePath + encodeURIComponent(IMG_DIR) + "/" + encodeURIComponent(p.filename);
          var imgSha = null;
          try {
            var g = await ghRequest("GET", imgPath + "?ref=" + encodeURIComponent(BRANCH));
            imgSha = g && g.data && g.data.sha || null;
          } catch (ge) {
            if (ge.ghKind !== "notfound") throw ge;
          }
          var body = { message: "관리자: 사진 추가 " + p.filename + " (" + (it.id || it.title || "상품") + ")", content: b64, branch: BRANCH };
          if (imgSha) body.sha = imgSha;
          await ghRequest("PUT", imgPath, { body: body });
          delete it._pendingImage;
          uploaded.push(p.filename);
          if (S.imageIndex && S.imageIndex.names) S.imageIndex.names.add(String(p.filename).toLowerCase());
          saveDraftNow();
        }

        /* 3) deals.json 커밋 */
        setSaveStatus("deals.json 커밋 중…");
        var json = JSON.stringify(buildDeals(S.data), null, 2);
        var msg = buildCommitMessage();
        var put = await ghRequest("PUT", basePath + encodeURIComponent(DATA_PATH), {
          body: { message: msg, content: b64utf8(json), sha: sha, branch: BRANCH }
        });
        var cm = (put.data && put.data.commit) || {};
        var savedAt = (cm.committer && cm.committer.date) || (cm.author && cm.author.date) || new Date().toISOString();
        S.lastResult = {
          sha: cm.sha || "", short: String(cm.sha || "").slice(0, 7),
          at: savedAt,
          message: String(cm.message || msg).split("\n")[0],
          url: cm.html_url || "",
          uploaded: uploaded.slice()
        };
        S.baseDoc = normalizeDoc(JSON.parse(json));
        S.data = normalizeDoc(JSON.parse(json));
        assignUids(S.data.items);
        S.baseSha = (put.data && put.data.content && put.data.content.sha) || sha;
        S.remoteSha = S.baseSha;
        S.dirty = false; S.draftSavedAt = null; S.draftRestored = false; S.openUid = null; S.filter = "";
        try { localStorage.removeItem(LS_DRAFT); } catch (e) {}
        S.saveStatus = ""; S.saveError = null;
        S.busy = false;
        renderTabs(); renderSave();
        toast("사이트에 반영했어요 · 커밋 " + S.lastResult.short);
        loadCommits();
      } catch (e) {
        S.busy = false;
        var info = explainGhError(e);
        S.saveStatus = "";
        S.saveError = { message: info.message, hint: info.hint, detail: info.detail || "", uploaded: uploaded.slice() };
        renderTabs(); renderSave();
        toast("저장 실패 — " + info.short);
      }
    })();
  }

  /* ─────────────────────────── 이벤트 ─────────────────────────── */
  function onClick(ev) {
    var t = ev.target;
    var el = t && t.closest ? t.closest("[data-act]") : null;
    if (!el) return;
    var act = el.getAttribute("data-act");
    var uid = el.getAttribute("data-uid");
    switch (act) {
      case "tab": setView(el.getAttribute("data-tab")); break;
      case "lock": lockNow(); break;
      case "reload-all": loadAll(); break;
      case "toggle": toggleOpen(uid); break;
      case "up": moveItem(uid, -1); break;
      case "down": moveItem(uid, 1); break;
      case "hide": toggleHide(uid); break;
      case "remove-new": confirmRemoveNew(uid); break;
      case "add-item": addItem(); break;
      case "add-link": addLink(uid || (el.closest("[data-uid]") && el.closest("[data-uid]").getAttribute("data-uid"))); break;
      case "del-link": delLink(uid || (el.closest("[data-uid]") && el.closest("[data-uid]").getAttribute("data-uid")), Number(el.getAttribute("data-link"))); break;
      case "clear-photo": clearPhoto(uid || (el.closest("[data-uid]") && el.closest("[data-uid]").getAttribute("data-uid"))); break;
      case "goto-item": gotoItem(uid); break;
      case "set-today": setToday(); break;
      case "refresh-meta": refreshMeta(); break;
      case "save-token": doSaveToken(); break;
      case "verify-token": if (S.token) verifyToken(S.token, false); break;
      case "clear-token": confirmClearToken(); break;
      case "save-github": confirmBeforeSave("github"); break;
      case "download-json": confirmBeforeSave("download"); break;
      case "discard-draft": confirmDiscard(); break;
      case "reload-original": confirmReloadOriginal(); break;
      case "add-cat": addCategory(); break;
      case "add-cat-name": {
        var nm = el.getAttribute("data-name");
        if (nm && S.data.categories.indexOf(nm) < 0) {
          S.data.categories.push(nm);
          markDirty(); renderSettings();
          toast('카테고리 "' + nm + '"를 목록에 추가했어요');
        }
        break;
      }
      case "del-cat": delCategory(Number(el.getAttribute("data-idx"))); break;
    }
  }
  function onInput(ev) {
    var t = ev.target;
    if (!t || !t.dataset) return;
    if (t.id === "itemFilter") { S.filter = t.value; renderItemsList(); return; }
    if (t.dataset.field) {
      var sec = t.closest("[data-uid]");
      var it = sec && byUid(sec.getAttribute("data-uid"));
      if (!it) return;
      var field = t.dataset.field;
      applyFieldInput(it, field, t.value);
      markDirty();
      refreshEditorWarn(it);
      if (field === "price" || field === "originalPrice" || field === "off") { updateOffHint(it); updateRowSummary(it); }
      else if (field === "title" || field === "rank") updateRowSummary(it);
      else if (field === "image") updatePhotoUI(it);
      return;
    }
    if (t.dataset.linkField) {
      var sec2 = t.closest("[data-uid]");
      var it2 = sec2 && byUid(sec2.getAttribute("data-uid"));
      if (!it2) return;
      var lk = it2.links[Number(t.dataset.link)];
      if (!lk) return;
      lk[t.dataset.linkField] = t.value;
      markDirty();
      refreshEditorWarn(it2);
      return;
    }
    if (t.dataset.set !== undefined) {
      setPath(S.data, t.dataset.set, t.value);
      markDirty();
      if (t.dataset.set.indexOf("spotlight.") === 0) {
        var spv = document.querySelector(".spot-preview");
        if (spv && S.data.spotlight) spv.textContent = (S.data.spotlight.kicker || "") + " · " + (S.data.spotlight.headline || "") + " · " + (S.data.spotlight.sub || "");
      }
      return;
    }
    if (t.dataset.notes !== undefined) {
      S.data.notes = t.value.split("\n");
      markDirty();
      return;
    }
  }
  function onChange(ev) {
    var t = ev.target;
    if (!t || !t.dataset && !t.matches) return;
    if (t.matches && t.matches('input[type="file"][data-photo]')) { handlePhotoFile(t); return; }
    if (t.dataset.role === "primary-radio") {
      var sec = t.closest("[data-uid]");
      var it = sec && byUid(sec.getAttribute("data-uid"));
      if (!it) return;
      var idx = Number(t.value);
      (it.links || []).forEach(function (l, i) { l.primary = (i === idx); });
      markDirty(); renderItemsList();
      return;
    }
    if (t.dataset.cat !== undefined) {
      var i2 = Number(t.dataset.cat);
      var old = S.data.categories[i2];
      var nv = String(t.value).trim();
      if (!nv) { t.value = old; return; }
      if (nv === old) return;
      if (S.data.categories.some(function (c, ci) { return ci !== i2 && c === nv; })) { toast("이미 있는 카테고리 이름이에요"); t.value = old; return; }
      S.data.categories[i2] = nv;
      var n = 0;
      S.data.items.forEach(function (it2) { if (it2.category === old) { it2.category = nv; n++; } });
      markDirty(); renderSettings();
      toast(n ? "카테고리 이름을 바꿨어요 — 상품 " + n + "개도 함께 바뀜" : "카테고리 이름을 바꿨어요");
      return;
    }
    if (t.dataset.field || t.dataset.linkField || t.dataset.set !== undefined || t.dataset.notes !== undefined) {
      onInput(ev);
    }
  }
  function bindEvents() {
    var root = $("app");
    root.addEventListener("click", onClick);
    root.addEventListener("input", onInput);
    root.addEventListener("change", onChange);
    $("modalOk").addEventListener("click", function () { var m = S.modal; closeModal(); if (m && m.onOk) m.onOk(); });
    $("modalCancel").addEventListener("click", function () { var m = S.modal; closeModal(); if (m && m.onCancel) m.onCancel(); });
    $("modal").addEventListener("click", function (ev) { if (ev.target === $("modal")) closeModal(); });
    document.addEventListener("keydown", function (ev) {
      if (ev.key === "Escape" && S.modal) closeModal();
    });
  }

  /* ─────────────────────────── 시작 ─────────────────────────── */
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", initLock);
  else initLock();

  /* 테스트·확인용 (읽기 전용 느낌의 최소 노출) */
  window.__adminDebug = {
    state: function () { return S; },
    buildDeals: function () { return buildDeals(S.data); },
    runChecks: function () { return runChecks(); },
    serialize: function () { return JSON.stringify(buildDeals(S.data), null, 2); }
  };
})();
