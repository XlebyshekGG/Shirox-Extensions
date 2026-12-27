/**
 * Модуль AnimeLib (семейство LibGroup) для Shirox.
 *
 * Источник: https://animelib.org (API LibGroup, Site-Id: 5).
 * Поддерживает поиск, описание, список серий и HLS-потоки.
 * Основной плеер у AnimeLib — Kodik: ссылки достаются по той же схеме,
 * что и в расширении AniYomi/LibGroup (страница плеера -> POST /ftor ->
 * декодирование токена скриптом player_single). Если у серии есть
 * нативный плеер "animelib", потоки берутся из /api/constants videoServers.
 *
 * Потоки возвращаются с явными HTTP-заголовками. Перед отдачей ссылки
 * редиректы и master-плейлисты разворачиваются до прямой media-ссылки.
 */

// Сайт-источник (используется в Referer для API и CDN).
const SITE_BASE = "https://animelib.org";

// Домены API LibGroup: основной и резервные (пробуются при ошибке).
const API_MIRRORS = [
  "https://hapi.hentaicdn.org",
  "https://api.cdnlibs.org",
  "https://api.mangalib.me",
  "https://api.cdnrulib.link",
  "https://api2.mangalib.me",
  "https://api.imglib.info"
];

// ID площадки AnimeLib в API LibGroup.
const SITE_ID = 5;

// Необязательная авторизация аккаунта AnimeLib (OAuth-токен).
// Пусто — публичный режим: API отдаёт только Kodik-плееры.
// С токеном API дополнительно отдаёт нативный плеер Animelib с качествами.
// Токен можно оставить только в этой копии модуля на своём устройстве;
// refresh-токен обновляет access-токен сам.
const ANIME_LIB_ACCESS_TOKEN = "";
const ANIME_LIB_REFRESH_TOKEN = "";

// User-Agent нигде не прописываем (в т.ч. для Kodik): fetchv2 подставит UA рантайма
// Shirox (стандартный браузерный или кастомный из настроек приложения) на любой платформе.
// Kodik при этом проверяет Referer страницы плеера — он задаётся в заголовках ниже.

// Заголовки запросов к API (зеркалят интерсептор AniYomi Animelib).
const API_HEADERS = {
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
  "Origin": SITE_BASE,
  "Site-Id": String(SITE_ID),
  "Referer": SITE_BASE + "/",
  "X-Requested-With": "XMLHttpRequest"
};

// Заголовки для нативных HLS-потоков Animelib (плеер и фоновый загрузчик Shirox).
const STREAM_HEADERS = {
  "Referer": SITE_BASE + "/",
  "Origin": SITE_BASE,
  "Accept": "*/*"
};

// Заголовки для Kodik-потоков: CDN сегментов проверяет Referer плеера Kodik.
const KODIK_STREAM_HEADERS = {
  "Referer": "https://kodikplayer.com/",
  "Accept": "*/*"
};

const KODIK_PAGE_HEADERS = {
  "Referer": SITE_BASE + "/",
  "Accept": "text/html,application/xhtml+xml,*/*;q=0.8"
};

// Запасной домен обложек, если API вернул относительный путь.
const COVER_FALLBACK_BASE = "https://cover.hentaicdn.org";

// Сколько студий каждого плеера разбирать за одно открытие серии.
// Shirox даёт extractStreamUrl бюджет 90 с — лимиты держат время влезшим.
const KODIK_MAX_TEAMS = 10;
const NATIVE_MAX_TEAMS = 12;

// Кэши на время жизни JS-контекста.
var cachedVideoServers = null;
var cachedVideoServersById = null;
var cachedVideoServerIndex = -1;
var nativeDebugLogged = false;
var cachedKodikScriptUrl = "";
var cachedKodikEncodeScript = "";

// Текущие токены (могут обновиться по refresh-токену в runtime).
var currentAccessToken = ANIME_LIB_ACCESS_TOKEN;
var currentRefreshToken = ANIME_LIB_REFRESH_TOKEN;
var tokenRefreshPromise = null;

// ==================== HTTP ====================

/**
 * Выполняет HTTP-запрос через fetchv2 (рантайм Shirox/Sora) или обычный fetch.
 * Возвращает единообразный результат {status, ok, url, text} независимо от того,
 * вернул хост строку или объект Response.
 */
async function httpRequest(method, url, headers, body) {
  const fetcher =
    typeof fetchv2 === "function"
      ? fetchv2
      : (typeof fetch === "function" ? fetch : null);
  if (!fetcher) throw new Error("fetchv2/fetch недоступен в рантайме");

  var response;
  if (typeof fetchv2 === "function") {
    response = await fetchv2(url, headers || {}, method || "GET", body == null ? null : body, null);
  } else {
    response = await fetch(url, {
      method: method || "GET",
      headers: headers || {},
      body: body == null ? undefined : body
    });
  }

  // Shirox 1.0.6 поддерживает Safari-профиль в fetchv2: повторяем только
  // транзиентные отказы доступа, чтобы обычные 404/422 не меняли смысл.
  if (
    typeof fetchv2 === "function" &&
    (method || "GET") === "GET" &&
    response &&
    typeof response === "object" &&
    typeof response.status === "number" &&
    (response.status === 403 || response.status === 429 || response.status >= 500)
  ) {
    try {
      response = await fetchv2(url, headers || {}, "GET", null, { impersonate: "safari" });
    } catch (retryError) {
      // Оставляем первый ответ: вызывающий код получит его статус.
    }
  }

  if (!response) throw new Error("Пустой ответ от сервера: " + url);

  var text = "";
  var status = 200;
  var ok = true;
  var finalUrl = url;

  if (typeof response === "string") {
    text = response;
  } else {
    if (typeof response.status === "number") status = response.status;
    if (typeof response.ok === "boolean") ok = response.ok;
    else ok = status >= 200 && status < 300;
    if (typeof response.url === "string" && response.url) finalUrl = response.url;
    if (typeof response.text === "function") text = await response.text();
    else if (typeof response.body === "string") text = response.body;
  }

  return { status: status, ok: ok, url: finalUrl, text: text == null ? "" : String(text) };
}

/**
 * Заголовки API с необязательной авторизацией по токену
 * (Bearer-токен в заголовке Authorization).
 */
function buildApiHeaders() {
  var headers = {};
  for (var key in API_HEADERS) {
    if (Object.prototype.hasOwnProperty.call(API_HEADERS, key)) headers[key] = API_HEADERS[key];
  }
  if (currentAccessToken) headers["Authorization"] = "Bearer " + currentAccessToken;
  return headers;
}

/**
 * Обновляет access-токен по refresh-токену через OAuth-эндпоинт LibGroup
 * (POST /api/auth/oauth/token, grant_type=refresh_token).
 */
async function refreshAccessToken(base) {
  if (!currentRefreshToken) return false;
  if (tokenRefreshPromise) return tokenRefreshPromise;

  tokenRefreshPromise = (async function () {
    try {
      var payload = JSON.stringify({
        grant_type: "refresh_token",
        client_id: "1",
        refresh_token: currentRefreshToken,
        scope: ""
      });

      const res = await httpRequest(
        "POST",
        base + "/api/auth/oauth/token",
        {
          "Accept": "*/*",
          "Content-Type": "application/json",
          "Origin": SITE_BASE,
          "Referer": SITE_BASE + "/",
          "Site-Id": String(SITE_ID)
        },
        payload
      );
      if (!res.ok) return false;

      var data = JSON.parse(res.text);
      if (!data || !data.access_token) return false;

      currentAccessToken = String(data.access_token);
      if (data.refresh_token) currentRefreshToken = String(data.refresh_token);
      console.log("[AnimeLib] Токен авторизации обновлён");
      return true;
    } catch (error) {
      console.error("[AnimeLib] Не удалось обновить токен:", error);
      return false;
    } finally {
      tokenRefreshPromise = null;
    }
  })();

  return tokenRefreshPromise;
}

async function fetchJsonFrom(base, path) {
  const res = await httpRequest("GET", base + path, buildApiHeaders(), null);
  if (path.indexOf("/api/anime?") === 0) {
    var preview = String(res.text || "").replace(/\s+/g, " ").slice(0, 180);
    console.log("[AnimeLib][DEBUG] HTTP search status=" + res.status +
      " url=" + res.url + " body=" + preview);
  }
  if (!res.ok) {
    var httpError = new Error("HTTP " + res.status + " для " + res.url);
    httpError.status = res.status;
    throw httpError;
  }
  return JSON.parse(res.text);
}

/**
 * GET JSON с API LibGroup с перебором зеркал.
 * При 401 и заданном refresh-токене один раз обновляет access-токен и повторяет запрос.
 * @param {string} path - Путь, начинающийся с /api/...
 */
async function fetchApiJson(path) {
  var lastError = null;
  var tried = {};

  for (var i = 0; i < API_MIRRORS.length; i++) {
    var base = API_MIRRORS[i].replace(/\/+$/, "");
    if (!base || tried[base]) continue;
    tried[base] = true;

    try {
      return await fetchJsonFrom(base, path);
    } catch (error) {
      lastError = error;

      if (error && error.status === 401 && currentRefreshToken) {
        var refreshed = false;
        try { refreshed = await refreshAccessToken(base); } catch (e) { refreshed = false; }
        if (refreshed) {
          try {
            return await fetchJsonFrom(base, path);
          } catch (retryError) {
            lastError = retryError;
            error = retryError;
          }
        }
      }

      var status = error && typeof error.status === "number" ? error.status : 0;
      var retryable =
        status === 0 || status === 401 || status === 403 || status === 408 ||
        status === 425 || status === 429 || status >= 500;
      if (!retryable) throw error;
      console.error("[AnimeLib] Домен API " + base + " не ответил:", error);
    }
  }

  throw lastError || new Error("Нет доступного домена API AnimeLib");
}

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================

function cleanText(value) {
  return value == null ? "" : String(value).replace(/\s+/g, " ").trim();
}

function trimTrailingSlash(value) {
  return String(value == null ? "" : value).replace(/\/+$/, "");
}

function safeDecode(value) {
  var s = String(value == null ? "" : value);
  try { return decodeURIComponent(s); } catch (e) { return s; }
}

/**
 * Некоторые версии JavaScriptCore представляют JSON-массив API как обычный
 * объект с числовыми ключами — собираем такой объект обратно в массив.
 */
function extractList(data) {
  if (Array.isArray(data)) return data;
  if (data && typeof data === "object") {
    var keys = Object.keys(data)
      .filter(function (key) { return /^(0|[1-9]\d*)$/.test(key); })
      .sort(function (a, b) { return Number(a) - Number(b); });
    if (keys.length) {
      return keys.map(function (key) { return data[key]; });
    }
  }
  return [];
}

/**
 * Склеивает относительный путь с базовым URL (аналог UrlUtils.fixUrl в AniYomi):
 * абсолютные адреса не трогает, "//host" дополняет https:, "/path" — от корня
 * базового хоста, остальные — от базового адреса.
 */
function fixUrl(href, base) {
  var u = cleanText(href);
  if (!u) return "";
  if (/^https?:\/\//i.test(u)) return encodeUrlString(u);
  if (u.indexOf("//") === 0) return encodeUrlString("https:" + u);

  var b = trimTrailingSlash(base || "");
  if (!b) return encodeUrlString(u);

  // База — префикс, а не origin: у главного видеосервера путь с сегментом
  // (/.аs/), и относительные href'ы лежат именно под этим префиксом.
  // Склейка через origin отрезала префикс и давала 404.
  return encodeUrlString(b + "/" + u.replace(/^\/+/, ""));
}

function encodeUrlString(s) {
  // Главный видеосервер в constants содержит кириллическую «а» в пути (/.аs/):
  // Swift URL(string:) такие адреса может не принять, поэтому не-ASCII
  // в собранном URL обязательно percent-encode'им.
  try { return encodeURI(s); } catch (e) { return s; }
}

/**
 * Склеивает относительный URL из .m3u8 с базовым URL плейлиста.
 */
function resolveRelativeUrl(baseUrl, target) {
  const cleanTarget = (target || "").trim();
  if (!cleanTarget) return baseUrl;
  if (cleanTarget.startsWith("http://") || cleanTarget.startsWith("https://")) return cleanTarget;
  if (cleanTarget.startsWith("//")) return "https:" + cleanTarget;

  const withoutQuery = baseUrl.split(/[?#]/)[0];
  const originMatch = withoutQuery.match(/^(https?:\/\/[^/]+)/);
  const origin = originMatch ? originMatch[1] : SITE_BASE;

  if (cleanTarget.startsWith("/")) return origin + cleanTarget;

  const baseDir = withoutQuery.replace(/\/[^/]*$/, "/");
  return baseDir + cleanTarget;
}

/**
 * Пробует развернуть HLS-ссылку до прямой media-ссылки: проходит редиректы,
 * в master-плейлисте выбирает вариант с максимальным BANDWIDTH.
 * Возвращает пустую строку, если плейлист не отдался.
 */
async function resolveHlsUrl(rawUrl, headers) {
  const initialUrl = fixUrl(rawUrl, "");
  if (!initialUrl) return "";

  try {
    const res = await httpRequest("GET", initialUrl, headers || STREAM_HEADERS, null);
    if (!res.ok) return "";

    const finalUrl = res.url || initialUrl;
    const text = res.text || "";
    if (text.indexOf("#EXT-X-STREAM-INF") === -1) return finalUrl;

    const lines = text.split(/\r?\n/);
    let bestBandwidth = -1;
    let bestVariant = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.startsWith("#EXT-X-STREAM-INF")) {
        const bwMatch = line.match(/BANDWIDTH=(\d+)/);
        const bw = bwMatch ? parseInt(bwMatch[1], 10) : 0;

        for (let j = i + 1; j < lines.length; j++) {
          const nextLine = lines[j].trim();
          if (!nextLine) continue;
          if (nextLine.startsWith("#")) continue;
          if (bw >= bestBandwidth) {
            bestBandwidth = bw;
            bestVariant = nextLine;
          }
          break;
        }
      }
    }

    if (bestVariant) return resolveRelativeUrl(finalUrl, bestVariant);
    return finalUrl;
  } catch (error) {
    console.error("[AnimeLib] Не удалось развернуть HLS URL:", error);
    return "";
  }
}

/**
 * Достаёт slug_url тайтла из href/search-ссылки или готовой ссылки сайта.
 */
function parseSlug(url) {
  var clean = cleanText(url).split(/[?#]/)[0];
  var parts = clean.split("/").filter(function (p) { return p.length > 0; });
  return parts.length ? parts[parts.length - 1] : "";
}

/**
 * Достаёт числовой ID из href эпизода (последний сегмент пути).
 */
function parseEpisodeId(url) {
  var segment = parseSlug(url);
  return /^\d+$/.test(segment) ? segment : "";
}

/**
 * Нормализует обложку к полному URL (аналог normalizeCoverUrl в AniYomi).
 */
function normalizeCover(cover) {
  var raw = "";
  if (typeof cover === "string") raw = cover;
  else if (cover && typeof cover === "object") raw = cover.default || cover.md || cover.thumbnail || "";

  raw = cleanText(raw);
  if (!raw) return "";
  return fixUrl(raw, COVER_FALLBACK_BASE);
}

/**
 * Превращает summary (строку или ProseMirror-документ) в обычный текст.
 */
function summaryToText(summary) {
  if (summary == null) return "";
  if (typeof summary === "string") {
    return summary.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
  }

  var parts = [];

  function walk(node) {
    if (node == null) return;
    if (typeof node === "string") { parts.push(node); return; }
    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) walk(node[i]);
      parts.push(" ");
      return;
    }
    if (typeof node === "object") {
      if (typeof node.text === "string") parts.push(node.text);
      if (node.content) walk(node.content);
    }
  }

  walk(summary);
  return parts.join("").replace(/\s+/g, " ").trim();
}

/**
 * Декодирует base64 в строку (без Buffer/atob, которых может не быть в рантайме).
 */
function base64DecodeToString(b64) {
  var alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  var lookup = {};
  for (var i = 0; i < alphabet.length; i++) lookup[alphabet.charAt(i)] = i;

  var clean = String(b64 || "").replace(/[^A-Za-z0-9+/=]/g, "").replace(/=+$/, "");
  var bytes = [];
  var bits = 0;
  var value = 0;
  for (var j = 0; j < clean.length; j++) {
    var idx = lookup[clean.charAt(j)];
    if (idx === undefined) continue;
    value = (value << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }

  var result = "";
  for (var k = 0; k < bytes.length; k += 8192) {
    result += String.fromCharCode.apply(null, bytes.slice(k, k + 8192));
  }
  return result;
}

function formEncode(fields) {
  var pairs = [];
  for (var key in fields) {
    if (!Object.prototype.hasOwnProperty.call(fields, key)) continue;
    pairs.push(encodeURIComponent(key) + "=" + encodeURIComponent(fields[key] == null ? "" : fields[key]));
  }
  return pairs.join("&");
}

// ==================== ВИДЕОСЕРВЕРЫ (нативный плеер) ====================

async function getVideoServers() {
  if (cachedVideoServers) return cachedVideoServers;

  var servers = [];
  var byId = {};
  try {
    const raw = await fetchApiJson("/api/constants?fields[]=videoServers");
    const list = raw && raw.data && Array.isArray(raw.data.videoServers) ? raw.data.videoServers : [];
    for (var i = 0; i < list.length; i++) {
      var url = trimTrailingSlash(list[i] && list[i].url);
      if (url) {
        servers.push(url);
        if (list[i].id) byId[String(list[i].id)] = url;
      }
    }
  } catch (error) {
    console.error("[AnimeLib] Не удалось получить список видеосерверов:", error);
  }

  cachedVideoServers = servers;
  cachedVideoServersById = byId;
  return servers;
}

/**
 * Ранговый префикс качества для названий потоков: Shirox сортирует список
 * потоков лексикографически по title, поэтому без префикса порядок выходит
 * «1080p < 2160p < 360p < 720p». С рангами ①–⑤ лучшее качество — сверху.
 */
function qualityBucket(quality) {
  var n = Number(quality);
  if (n >= 2160) return 0;
  if (n >= 1080) return 1;
  if (n >= 720) return 2;
  if (n >= 480) return 3;
  return 4;
}

var QUALITY_RANKS = ["①", "②", "③", "④", "⑤"];

// rankMap: корзина → позиция среди фактически присутствующих в серии
// (лучшее доступное качество получает ①, даже если это 1080p у фильма).
function qualityRank(quality, rankMap) {
  var bucket = qualityBucket(quality);
  if (rankMap && rankMap[bucket] != null) return QUALITY_RANKS[rankMap[bucket]] || "⑤";
  return QUALITY_RANKS[bucket];
}

/**
 * Заголовки нативных потоков: Referer/Origin сайта + Bearer-токен аккаунта,
 * если задан (нативному CDN может требоваться авторизация, как и API).
 */
function buildNativeStreamHeaders() {
  var headers = {
    "Referer": SITE_BASE + "/",
    "Origin": SITE_BASE,
    "Accept": "*/*"
  };
  if (currentAccessToken) headers["Authorization"] = "Bearer " + currentAccessToken;
  return headers;
}

/**
 * Строит потоки нативного плеера Animelib без сетевых проб: сервер выбирается
 * по video_domain плеера (или кэш/первый из constants). Сетевой перебор
 * серверов здесь съедал весь 90-секундный бюджет extractStreamUrl.
 */
function nativePlayerStreams(player, rankMap) {
  var teamName = player.team && player.team.name ? String(player.team.name) : "Animelib";
  var servers = cachedVideoServers || [];

  var serverUrl = "";
  if (player.video_domain && cachedVideoServersById && cachedVideoServersById[player.video_domain]) {
    serverUrl = cachedVideoServersById[player.video_domain];
  } else if (cachedVideoServerIndex >= 0 && servers[cachedVideoServerIndex]) {
    serverUrl = servers[cachedVideoServerIndex];
  } else if (servers.length) {
    serverUrl = servers[0];
  }

  var subtitles = [];
  if (Array.isArray(player.subtitles)) {
    for (var s = 0; s < player.subtitles.length; s++) {
      var sub = player.subtitles[s];
      var subUrl = fixUrl(sub.src, serverUrl);
      if (!subUrl) continue;
      var label = teamName + " (" + (sub.format || "subs") + ")";
      subtitles.push({ url: subUrl, lang: label, label: label });
    }
  }

  var streams = [];
  var qualities = player.video && Array.isArray(player.video.quality) ? player.video.quality : [];
  for (var q = 0; q < qualities.length; q++) {
    var href = cleanText(qualities[q].href);
    if (!href) continue;
    var url = fixUrl(href, serverUrl);
    if (!url) continue;
    streams.push({
      title: qualityRank(qualities[q].quality, rankMap) + " " + qualities[q].quality + "p · Animelib · " + teamName,
      streamUrl: url,
      headers: buildNativeStreamHeaders()
    });
  }

  if (streams.length && !nativeDebugLogged) {
    nativeDebugLogged = true;
    var parts = streams[0].streamUrl.replace(/^https?:\/\//, "").split("/");
    console.log("[AnimeLib] native sample: " + parts[0] + "/" + (parts[1] || "") + "/" + String(parts[2] || "").slice(0, 40));
  }

  return { streams: streams, subtitles: subtitles };
}

// ==================== KODIK ====================

/**
 * Достаёт из JS плеера Kodik выражение декодирования токена.
 * Повторяет логику AniYomi: от "atob(" со скобочным балансом захватывается
 * всё выражение до закрывающей скобки вызова atob.
 */
async function getKodikEncodeScript(scriptUrl) {
  if (cachedKodikEncodeScript && cachedKodikScriptUrl === scriptUrl) {
    return cachedKodikEncodeScript;
  }
  if (!scriptUrl) return cachedKodikEncodeScript || "";

  try {
    const res = await httpRequest("GET", scriptUrl, {}, null);
    if (!res.ok) return "";

    const js = res.text || "";
    const match = js.match(/atob\([^"]/);
    if (!match) return "";

    const start = match.index + match[0].length - 1;
    const deque = ["("];
    var script = "";

    for (var i = start; i < js.length; i++) {
      var ch = js.charAt(i);
      if (ch === "(" || ch === "{") deque.unshift(ch);
      else if (ch === ")" || ch === "}") deque.shift();
      if (deque.length) script += ch;
      else break;
    }

    if (script) {
      cachedKodikScriptUrl = scriptUrl;
      cachedKodikEncodeScript = script;
    }
    return script;
  } catch (error) {
    console.error("[AnimeLib] Не удалось загрузить скрипт Kodik:", error);
    return "";
  }
}

async function kodikDecodeToken(token, scriptUrl) {
  var script = await getKodikEncodeScript(scriptUrl);
  if (!script) return "";

  var decodedB64;
  try {
    // Выражение из player_single обращается к переменной t с токеном.
    decodedB64 = eval("t = " + JSON.stringify(token) + ";\n" + script);
  } catch (error) {
    console.error("[AnimeLib] Не удалось декодировать токен Kodik:", error);
    return "";
  }

  if (typeof decodedB64 !== "string" || !decodedB64) return "";
  return fixUrl(base64DecodeToString(decodedB64), "");
}

/**
 * Строит один HLS-поток из Kodik-плеера студии (как kodikVideoLinks в AniYomi,
 * но без QuickJS: декодирование выполняется прямо в JS-рантайме Shirox).
 */
async function kodikStream(player, rankMap) {
  var teamName = player.team && player.team.name ? String(player.team.name) : "Kodik";
  var pageUrl = fixUrl(player.src, "");
  if (!pageUrl) return null;

  const page = await httpRequest("GET", pageUrl, KODIK_PAGE_HEADERS, null);
  if (!page.ok) {
    console.error("[AnimeLib] Kodik страница не открылась (" + page.status + "): " + pageUrl);
    return null;
  }
  const html = page.text || "";

  const formMatch = html.match(/urlParams\s*=\s*'([^']*)'/);
  if (!formMatch) {
    console.error("[AnimeLib] Kodik: не найден urlParams у студии " + teamName);
    return null;
  }

  var form;
  try { form = JSON.parse(formMatch[1]); } catch (e) { return null; }
  if (!form || !form.d_sign || !form.pd) return null;

  const scriptMatch = html.match(/<script[^>]+src="([^"]*player_single[^"]*)"/i);
  const scriptUrl = scriptMatch ? resolveRelativeUrl(pageUrl, scriptMatch[1]) : "";

  // Сегменты без фильтрации пустых: в "https://host/seria/..." и в "//host/seria/..."
  // после "seria" всегда идут type/id/hash подряд (как split в AniYomi).
  var segments = pageUrl.split("/");
  var seriaIndex = segments.indexOf("seria");
  if (seriaIndex === -1) return null;

  var body = formEncode({
    d: form.d || "",
    d_sign: safeDecode(form.d_sign),
    pd: form.pd,
    pd_sign: safeDecode(form.pd_sign || ""),
    ref: safeDecode(form.ref || ""),
    ref_sign: safeDecode(form.ref_sign || ""),
    type: segments[seriaIndex] || "",
    id: segments[seriaIndex + 1] || "",
    hash: segments[seriaIndex + 2] || ""
  });

  const post = await httpRequest(
    "POST",
    "https://" + form.pd + "/ftor",
    {
      "Referer": SITE_BASE + "/",
      "Origin": SITE_BASE,
      "Accept": "application/json",
      "Content-Type": "application/x-www-form-urlencoded"
    },
    body
  );
  if (!post.ok) return null;

  var data;
  try { data = JSON.parse(post.text); } catch (e) { return null; }
  var links = data && data.links;
  if (!links) {
    console.error("[AnimeLib] Kodik /ftor без links у студии " + teamName + ": " + String(post.text).slice(0, 160));
    return null;
  }

  var qualityKeys = [["720", "good"], ["480", "bad"], ["360", "ugly"]];
  for (var q = 0; q < qualityKeys.length; q++) {
    var entry = links[qualityKeys[q][0]] || links[qualityKeys[q][1]];
    if (!entry || !entry[0] || !entry[0].src) continue;

    var hlsUrl = await kodikDecodeToken(String(entry[0].src), scriptUrl);
    if (!hlsUrl) continue;

    var resolved = await resolveHlsUrl(hlsUrl, KODIK_STREAM_HEADERS);
    if (resolved) {
      return {
        title: qualityRank(qualityKeys[q][0], rankMap) + " " + qualityKeys[q][0] + "p · Kodik · " + teamName,
        streamUrl: resolved,
        headers: KODIK_STREAM_HEADERS
      };
    }
  }

  return null;
}

// ==================== ФУНКЦИИ МОДУЛЯ ====================

/**
 * 1. Поиск аниме по ключевому слову.
 *
 * @param {string} keyword - Поисковый запрос.
 * @returns {Promise<string>} JSON-строка с массивом {title, image, href}.
 */
async function searchResults(keyword) {
  try {
    const query = (keyword || "").trim();
    if (!query) return JSON.stringify([]);

    console.log("[AnimeLib] searchResults: " + query);

    // Без site_id[]/links[] в URL: площадка уже указана заголовком Site-Id,
    // а скобочные параметры на iOS-рантайме ломали поиск по кириллице в 0 результатов.
    const raw = await fetchApiJson(
      "/api/anime?page=1&q=" + encodeURIComponent(query)
    );
    const items = extractList(raw && raw.data);

    const results = [];
    for (var i = 0; i < items.length; i++) {
      const item = items[i];
      if (!item || typeof item !== "object") continue;
      const slug = cleanText(item.slug_url);
      if (!slug) continue;

      results.push({
        title: cleanText(item.rus_name || item.eng_name || item.name) || slug,
        image: normalizeCover(item.cover),
        href: slug
      });
    }

    console.log("[AnimeLib] searchResults: найдено " + results.length);
    return JSON.stringify(results);
  } catch (error) {
    console.error("[AnimeLib] Ошибка в searchResults:", error);
    return JSON.stringify([]);
  }
}

/**
 * 2. Получение подробной информации о тайтле.
 *
 * @param {string} url - href из searchResults (slug_url или ссылка сайта).
 * @returns {Promise<string>} JSON-строка с массивом из одного объекта деталей.
 */
async function extractDetails(url) {
  try {
    const slug = parseSlug(url);
    if (!slug) throw new Error("Не удалось определить slug тайтла");

    const fields = ["genres", "summary", "authors", "publisher", "otherNames", "anime_status_id"];
    const query = fields.map(function (f) { return "fields[]=" + f; }).join("&");
    const raw = await fetchApiJson("/api/anime/" + encodeURIComponent(slug) + "?" + query);
    const data = (raw && raw.data) || raw || {};

    const description = summaryToText(data.summary) || "Описание отсутствует";

    // Ромадзи (name) — первым: по нему трекеры (AniList/Simkl) находят тайтл,
    // русский rus_name в поиске по трекерам обычно пустой.
    const aliasesList = [];
    function pushAlias(value) {
      var t = cleanText(value);
      if (t && aliasesList.indexOf(t) === -1) aliasesList.push(t);
    }
    pushAlias(data.name);
    pushAlias(data.eng_name);
    if (Array.isArray(data.otherNames)) {
      for (var i = 0; i < data.otherNames.length; i++) {
        if (typeof data.otherNames[i] === "string") pushAlias(data.otherNames[i]);
      }
    } else if (typeof data.otherNames === "string" && data.otherNames) {
      pushAlias(data.otherNames);
    }

    const airdate = cleanText(data.releaseDateString || data.releaseDate) || "N/A";

    return JSON.stringify([
      {
        description: description,
        aliases: aliasesList.join(", ") || "N/A",
        airdate: airdate
      }
    ]);
  } catch (error) {
    console.error("[AnimeLib] Ошибка в extractDetails:", error);
    return JSON.stringify([
      {
        description: "Не удалось загрузить описание",
        aliases: "N/A",
        airdate: "N/A"
      }
    ]);
  }
}

/**
 * 3. Получение списка серий тайтла.
 *
 * @param {string} url - href из searchResults.
 * @returns {Promise<string>} JSON-строка с массивом {href, number} по возрастанию.
 */
async function extractEpisodes(url) {
  try {
    const slug = parseSlug(url);
    if (!slug) return JSON.stringify([]);

    const raw = await fetchApiJson("/api/episodes?anime_id=" + encodeURIComponent(slug));
    const items = extractList(raw && raw.data);

    const decorated = [];
    for (var i = 0; i < items.length; i++) {
      const ep = items[i];
      if (!ep || ep.id == null) continue;

      const number = parseFloat(ep.number);
      const season = parseFloat(ep.season);
      decorated.push({
        href: "episodes/" + ep.id,
        number: isFinite(number) ? number : i + 1,
        season: isFinite(season) ? season : 1,
        index: i
      });
    }

    decorated.sort(function (a, b) {
      if (a.season !== b.season) return a.season - b.season;
      if (a.number !== b.number) return a.number - b.number;
      return a.index - b.index;
    });

    const episodes = decorated.map(function (ep) {
      return { href: ep.href, number: ep.number };
    });

    return JSON.stringify(episodes);
  } catch (error) {
    console.error("[AnimeLib] Ошибка в extractEpisodes:", error);
    return JSON.stringify([]);
  }
}

/**
 * 4. Получение HLS-потоков серии (нативный плеер Animelib и/или Kodik).
 *
 * @param {string} url - href эпизода из extractEpisodes.
 * @returns {Promise<string>} JSON-строка с объектом {streams, subtitles?}.
 */
async function extractStreamUrl(url) {
  try {
    const episodeId = parseEpisodeId(url);
    if (!episodeId) return JSON.stringify({ streams: [] });

    const raw = await fetchApiJson("/api/episodes/" + encodeURIComponent(episodeId));
    const data = (raw && raw.data) || raw || {};
    const players = Array.isArray(data.players) ? data.players : [];
    if (!players.length) return JSON.stringify({ streams: [] });

    // AniYomi по умолчанию игнорирует субтитры (translation_type id == 1),
    // но если других плееров нет — используем всё, что есть.
    const dubbed = players.filter(function (p) {
      return !p.translation_type || p.translation_type.id !== 1;
    });
    const usable = dubbed.length ? dubbed : players;

    const streams = [];
    var subtitles = [];

    var nativePlayersAll = usable.filter(function (p) {
      return p.player && String(p.player).toLowerCase() === "animelib" && p.video && Array.isArray(p.video.quality);
    });
    var kodikPlayersAll = usable.filter(function (p) {
      return p.player && String(p.player).toLowerCase() === "kodik" && p.src;
    });

    console.log("[AnimeLib] extractStreamUrl: плееров animelib=" + nativePlayersAll.length +
      ", kodik=" + kodikPlayersAll.length);

    // Нативный плеер Animelib: сервер — по video_domain плеера, без сетевых проб
    // и с лимитом студий, иначе перебор съедает весь бюджет вызова (90 с в Shirox).
    var seenNative = {};
    var nativeLimited = [];
    for (var n = 0; n < nativePlayersAll.length && nativeLimited.length < NATIVE_MAX_TEAMS; n++) {
      var nKey = nativePlayersAll[n].team && nativePlayersAll[n].team.name
        ? String(nativePlayersAll[n].team.name)
        : String(nativePlayersAll[n].id || n);
      if (seenNative[nKey]) continue;
      seenNative[nKey] = true;
      nativeLimited.push(nativePlayersAll[n]);
    }

    var seenTeams = {};
    var kodikLimited = [];
    for (var k = 0; k < kodikPlayersAll.length && kodikLimited.length < KODIK_MAX_TEAMS; k++) {
      const teamKey = kodikPlayersAll[k].team && kodikPlayersAll[k].team.name
        ? String(kodikPlayersAll[k].team.name)
        : String(kodikPlayersAll[k].src);
      if (seenTeams[teamKey]) continue;
      seenTeams[teamKey] = true;
      kodikLimited.push(kodikPlayersAll[k]);
    }

    // Ранги относительные: лучшее доступное в этой серии качество — ①.
    var presentBuckets = {};
    for (var pb = 0; pb < nativeLimited.length; pb++) {
      var quals = nativeLimited[pb].video && Array.isArray(nativeLimited[pb].video.quality)
        ? nativeLimited[pb].video.quality : [];
      for (var pq = 0; pq < quals.length; pq++) presentBuckets[qualityBucket(quals[pq].quality)] = true;
    }
    if (kodikLimited.length) {
      presentBuckets[2] = true;
      presentBuckets[3] = true;
      presentBuckets[4] = true;
    }
    var sortedBuckets = Object.keys(presentBuckets).map(Number).sort(function (a, b) { return a - b; });
    var rankMap = {};
    for (var rb = 0; rb < sortedBuckets.length; rb++) rankMap[sortedBuckets[rb]] = rb;

    if (nativeLimited.length) {
      await getVideoServers();
      for (var np = 0; np < nativeLimited.length; np++) {
        var nativeResult = nativePlayerStreams(nativeLimited[np], rankMap);
        for (var ns = 0; ns < nativeResult.streams.length; ns++) streams.push(nativeResult.streams[ns]);
        if (!subtitles.length && nativeResult.subtitles.length) subtitles = nativeResult.subtitles;
      }
    }

    // Kodik: разбираем первые KODIK_MAX_TEAMS студий параллельно.

    // Пачками по 4: разом все 10 потоков Kodik пробивали лимиты/CDN
    // и часть студий отваливалась по сети.
    var kodikResults = [];
    for (var kb = 0; kb < kodikLimited.length; kb += 4) {
      var batch = kodikLimited.slice(kb, kb + 4);
      var batchResults = await Promise.all(
        batch.map(async function (player) {
          try {
            return await kodikStream(player, rankMap);
          } catch (error) {
            const name = player.team && player.team.name ? player.team.name : "?";
            const message = error && error.message ? error.message : String(error);
            console.error("[AnimeLib] Kodik не разобрался для студии " + name + ": " + message);
            return null;
          }
        })
      );
      kodikResults = kodikResults.concat(batchResults);
    }

    for (var r = 0; r < kodikResults.length; r++) {
      if (kodikResults[r]) streams.push(kodikResults[r]);
    }

    console.log("[AnimeLib] extractStreamUrl: потоков " + streams.length);
    const result = { streams: streams };
    if (subtitles.length) result.subtitles = subtitles;
    return JSON.stringify(result);
  } catch (error) {
    console.error("[AnimeLib] Ошибка в extractStreamUrl:", error);
    return JSON.stringify({ streams: [] });
  }
}
