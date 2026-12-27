/**
 * Модуль MangaLib для Shirox (iOS / iPadOS / macOS, рантайм Sora/Luna).
 *
 * Возможности:
 *  - поиск тайтлов (русские, английские и romaji-запросы);
 *  - описание и жанры/теги;
 *  - список глав с выбором основной ветки перевода и пропуском платных глав;
 *  - список страниц главы с заголовками для CDN изображений.
 *
 * Важно: манга-мост Shirox (Luna-контракт) ждёт от функций ОБЫЧНЫЕ JS-значения
 * (массивы/объекты), а не JSON-строки. Хост сам делает JSON.stringify.
 *
 * API: https://api.cdnlibs.org (официальный API MangaLib / LibGroup).
 * Обязательные заголовки API: Site-Id: 1 и Referer: https://mangalib.me/.
 * CDN изображений (cover.cdnlibs.org, img3.cdnlibs.org) без Referer отдаёт 403.
 */

// ==================== НАСТРОЙКИ ====================

// Сайт-источник (используется в ссылках и заголовке Referer).
const SITE_BASE = "https://mangalib.me";

// Основной домен API. Дальше — резервные, которые пробуются при ошибке основного.
const API_BASE = "https://api.cdnlibs.org";
const API_MIRRORS = [
  API_BASE,
  "https://api.mangalib.me",
  "https://api.cdnrulib.link",
  "https://api2.mangalib.me",
  "https://hapi.hentaicdn.org",
  "https://api.imglib.info"
];

// Запасной сервер изображений (используется, если /api/constants не ответил).
const FALLBACK_IMAGE_BASE = "https://img3.cdnlibs.org";

// ID площадки MangaLib в API LibGroup. Менять не нужно.
const SITE_ID = 1;

// Язык глав в формате Luna-контракта.
const CHAPTER_LANGUAGE = "ru";

// Мобильный User-Agent Safari (меньше шансов попасть под фильтр).
const USER_AGENT =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

// Заголовки запросов к API.
const API_HEADERS = {
  "Accept": "application/json, text/plain, */*",
  "Accept-Language": "ru-RU,ru;q=0.9,en-US;q=0.8,en;q=0.7",
  "Origin": SITE_BASE,
  "Site-Id": String(SITE_ID),
  "Referer": SITE_BASE + "/",
  "Sec-Fetch-Dest": "empty",
  "Sec-Fetch-Mode": "cors",
  "Sec-Fetch-Site": "same-site",
  "User-Agent": USER_AGENT
};

// Заголовки для обложек и страниц глав (CDN проверяет Referer).
const IMAGE_HEADERS = {
  "Referer": SITE_BASE + "/",
  "Accept": "image/avif,image/webp,image/apng,image/svg+xml,image/*,*/*;q=0.8",
  "User-Agent": USER_AGENT
};

// Поля, которые запрашиваются у /api/manga/{slug}.
const DETAIL_FIELDS = [
  "eng_name",
  "otherNames",
  "summary",
  "rate",
  "genres",
  "tags",
  "teams",
  "authors",
  "publisher",
  "userRating",
  "manga_status_id",
  "status_id",
  "artists"
];

// Кэш списка серверов изображений на время жизни JS-контекста.
var cachedImageServers = null;

// ==================== HTTP ====================

/**
 * Убирает завершающие слэши у базового URL.
 *
 * @param {string} value - URL.
 * @returns {string} URL без завершающих слэшей.
 */
function trimTrailingSlash(value) {
  return String(value == null ? "" : value).replace(/\/+$/, "");
}

/**
 * Извлекает список тайтлов из разных форматов ответа API.
 * У разных зеркал LibGroup встречаются data[], data.items[], items[] и results[].
 */
function extractMangaItems(raw, depth) {
  if (Array.isArray(raw)) return raw;
  if (!raw || typeof raw !== "object" || (depth || 0) > 5) return [];

  // Some JavaScript bridges expose a JSON array as an object with numeric keys.
  var numericKeys = Object.keys(raw).filter(function (key) {
    return /^(0|[1-9]\d*)$/.test(key);
  }).sort(function (a, b) { return Number(a) - Number(b); });
  if (numericKeys.length) {
    return numericKeys.map(function (key) { return raw[key]; });
  }

  var preferred = ["data", "items", "results", "mangas", "list", "entries"];
  for (var i = 0; i < preferred.length; i++) {
    var value = raw[preferred[i]];
    var found = extractMangaItems(value, (depth || 0) + 1);
    if (found.length) return found;
  }

  // Last fallback for an unexpected pagination envelope.
  var keys = Object.keys(raw);
  for (var j = 0; j < keys.length; j++) {
    var nested = extractMangaItems(raw[keys[j]], (depth || 0) + 1);
    if (nested.length) return nested;
  }

  return [];
}

/**
 * Некоторые версии JavaScriptCore представляют JSON-массив API как обычный
 * объект. В таком случае ищем сами записи манги по стабильным полям API.
 */
function collectMangaObjects(raw, output, seen, depth) {
  if (!raw || typeof raw !== "object" || (depth || 0) > 7) return;
  if (seen.indexOf(raw) !== -1) return;
  seen.push(raw);

  if ((raw.slug_url || raw.slug) && (raw.name || raw.rus_name || raw.eng_name)) {
    output.push(raw);
    return;
  }

  var keys = Object.keys(raw);
  for (var i = 0; i < keys.length; i++) {
    collectMangaObjects(raw[keys[i]], output, seen, (depth || 0) + 1);
  }
}

/**
 * Выполняет HTTP GET через fetchv2 (рантайм Shirox/Sora) или обычный fetch.
 * Поддерживает ответ как строкой, так и объектом Response с методом .text().
 *
 * @param {string} url - Адрес запроса.
 * @param {object} headers - Заголовки запроса.
 * @returns {Promise<{status:number, ok:boolean, url:string, text:string}>}
 */
async function httpGet(url, headers) {
  const fetcher =
    typeof fetchv2 === "function"
      ? fetchv2
      : (typeof fetch === "function" ? fetch : null);

  if (!fetcher) {
    throw new Error("fetchv2/fetch недоступен в рантайме");
  }

  const requestHeaders = headers || API_HEADERS;
  var response = await fetcher(url, requestHeaders);

  // Shirox 1.0.6 supports a Safari impersonation profile in fetchv2. MangaLib's
  // API can reject a plain URLSession fingerprint even when the same request
  // works in Safari. Retry only transient access failures so ordinary 404/422
  // responses keep their original meaning.
  if (typeof fetchv2 === "function" && response && typeof response.status === "number" &&
      (response.status === 403 || response.status === 429 || response.status >= 500)) {
    try {
      response = await fetchv2(url, requestHeaders, "GET", null, { impersonate: "safari" });
    } catch (retryError) {
      // Keep the first response so httpGet can report its HTTP status.
    }
  }
  if (!response) {
    throw new Error("Пустой ответ от сервера: " + url);
  }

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

    if (typeof response.text === "function") {
      text = await response.text();
    } else if (typeof response.body === "string") {
      text = response.body;
    }
  }

  if (!ok) {
    var httpError = new Error("HTTP " + status + " для " + finalUrl);
    httpError.status = status;
    throw httpError;
  }

  if (url.indexOf("/api/manga?") !== -1) {
    var preview = (text == null ? "" : String(text)).replace(/\s+/g, " ").slice(0, 180);
    console.log("[MangaLib][DEBUG] HTTP search status=" + status +
      " bytes=" + String(text == null ? 0 : String(text).length) +
      " url=" + finalUrl + " body=" + preview);
  }

  return {
    status: status,
    ok: ok,
    url: finalUrl,
    text: text == null ? "" : String(text)
  };
}

/**
 * Выполняет GET-запрос и парсит JSON.
 *
 * @param {string} url - Адрес запроса.
 * @param {object} headers - Заголовки запроса.
 * @returns {Promise<any>} Распарсенный JSON.
 */
async function fetchJson(url, headers) {
  const res = await httpGet(url, headers || API_HEADERS);
  const text = (res.text || "").trim();
  if (!text) {
    throw new Error("Пустой JSON от " + url);
  }
  return JSON.parse(text);
}

/**
 * Запрос к API с автоматическим перебором зеркал.
 *
 * @param {string} path - Путь, начинающийся с /api/...
 * @returns {Promise<any>} Распарсенный JSON.
 */
async function fetchApiJson(path) {
  var lastError = null;
  var tried = {};

  for (var i = 0; i < API_MIRRORS.length; i++) {
    var base = trimTrailingSlash(API_MIRRORS[i]);
    if (!base || tried[base]) continue;
    tried[base] = true;

    try {
      return await fetchJson(base + path, API_HEADERS);
    } catch (error) {
      lastError = error;

      // 4xx вроде 404/422 означают, что проблема в самом запросе/тайтле:
      // другие зеркала вернут то же самое, поэтому не тратим на них время.
      var status = error && typeof error.status === "number" ? error.status : 0;
      var retryable =
        status === 0 ||
        status === 403 ||
        status === 408 ||
        status === 425 ||
        status === 429 ||
        status >= 500;

      if (!retryable) throw error;

      console.error("[MangaLib] Домен API " + base + " не ответил:", error);
    }
  }

  throw lastError || new Error("Нет доступного домена API MangaLib");
}

/**
 * Возвращает упорядоченный список CDN изображений для нашего сайта.
 * Порядок как в Tachiyomi (LibGroup, режим "auto"): main, secondary,
 * compress, download. Дубли адресов убираются, запасным последним
 * всегда идёт FALLBACK_IMAGE_BASE.
 *
 * @returns {Promise<Array<string>>} Базовые URL серверов изображений.
 */
async function getImageServers() {
  if (cachedImageServers) return cachedImageServers;

  var byId = {};
  var fallback = null;

  try {
    const raw = await fetchApiJson("/api/constants?fields[]=imageServers");
    const data = (raw && raw.data) || raw || {};
    const servers = Array.isArray(data.imageServers) ? data.imageServers : [];

    for (var i = 0; i < servers.length; i++) {
      var server = servers[i];
      if (!server || !server.url) continue;

      var ids = [];
      var rawIds = server.site_ids;
      if (Array.isArray(rawIds)) {
        ids = rawIds;
      } else if (rawIds && typeof rawIds === "object") {
        var idKeys = Object.keys(rawIds);
        for (var k = 0; k < idKeys.length; k++) ids.push(rawIds[idKeys[k]]);
      }
      if (ids.length && ids.indexOf(SITE_ID) === -1 &&
          ids.indexOf(String(SITE_ID)) === -1) continue;

      var serverUrl = trimTrailingSlash(server.url);
      if (!byId[server.id]) byId[server.id] = serverUrl;
      if (!fallback) fallback = serverUrl;
    }
  } catch (error) {
    console.error("[MangaLib] Не удалось получить список серверов изображений:", error);
  }

  var result = [];
  var order = ["main", "secondary", "compress", "download"];
  for (var j = 0; j < order.length; j++) {
    var candidate = byId[order[j]];
    if (candidate && result.indexOf(candidate) === -1) result.push(candidate);
  }
  if (fallback && result.indexOf(fallback) === -1) result.push(fallback);
  if (result.indexOf(FALLBACK_IMAGE_BASE) === -1) result.push(FALLBACK_IMAGE_BASE);

  cachedImageServers = result;
  return result;
}

/**
 * HEAD-проверка доступности страницы на CDN.
 * Аналог checkImage() в Tachiyomi LibGroup: успешный HEAD и Content-Length > 600.
 * Заголовки те же, с которыми Shirox потом загрузит страницу в ридере.
 *
 * @param {string} url - Полный адрес страницы на проверяемом сервере.
 * @param {object} headers - Заголовки запроса.
 * @returns {Promise<{status:number, contentLength:number|null}>}
 */
async function httpHead(url, headers) {
  var result = { status: 0, contentLength: null };

  try {
    var response = null;
    if (typeof fetchv2 === "function") {
      response = await fetchv2(url, headers || IMAGE_HEADERS, "HEAD", null, null);
    } else if (typeof fetch === "function") {
      response = await fetch(url, { method: "HEAD", headers: headers || IMAGE_HEADERS });
    }
    if (!response || typeof response.status !== "number") return result;

    result.status = response.status;

    var contentLength = null;
    var h = response.headers;
    if (h) {
      if (typeof h.get === "function") {
        contentLength = h.get("content-length");
      } else if (typeof h === "object") {
        var keys = Object.keys(h);
        for (var i = 0; i < keys.length; i++) {
          if (String(keys[i]).toLowerCase() === "content-length") {
            contentLength = h[keys[i]];
            break;
          }
        }
      }
    }

    var parsed = contentLength == null ? null : Number(contentLength);
    result.contentLength = parsed != null && isFinite(parsed) ? parsed : null;
  } catch (error) {
    console.error("[MangaLib] HEAD-проверка не удалась для " + url + ":", error);
  }

  return result;
}

/**
 * Выбирает сервер изображений для главы: пробует HEAD-запросом первой
 * страницы кандидаты по порядку (main -> secondary -> compress) и берёт
 * первый рабочий — как режим "auto" в Tachiyomi. Если не прошёл ни один,
 * остаётся последний кандидат (compress / FALLBACK_IMAGE_BASE).
 *
 * @param {string} samplePath - Путь первой страницы главы (для пробы).
 * @returns {Promise<string>} Базовый URL выбранного сервера.
 */
async function chooseImageBase(samplePath) {
  var servers = await getImageServers();

  if (samplePath) {
    for (var i = 0; i < servers.length; i++) {
      var probeUrl = resolvePageUrl(samplePath, servers[i]);
      if (!probeUrl) continue;

      var head = await httpHead(probeUrl, IMAGE_HEADERS);
      var ok = head.status >= 200 && head.status < 300 &&
        (head.contentLength === null || head.contentLength > 600);
      console.log("[MangaLib] Сервер " + servers[i] + ": HEAD " + head.status +
        " len=" + head.contentLength + (ok ? " — выбран" : ""));
      if (ok) return servers[i];
    }
  }

  var fallbackBase = servers.length ? servers[servers.length - 1] : FALLBACK_IMAGE_BASE;
  console.log("[MangaLib] Сервер страниц: " + fallbackBase + " (HEAD-проверка не пройдена)");
  return fallbackBase;
}

// ==================== ВСПОМОГАТЕЛЬНЫЕ ФУНКЦИИ ====================

/**
 * Безопасно декодирует компонент URL.
 *
 * @param {string} value - Закодированная строка.
 * @returns {string} Декодированная строка.
 */
function safeDecode(value) {
  var s = String(value == null ? "" : value);
  try {
    return decodeURIComponent(s);
  } catch (error) {
    return s;
  }
}

/**
 * Нормализует текст: убирает лишние пробелы и переводы строк.
 *
 * @param {any} value - Исходное значение.
 * @returns {string} Очищенный текст.
 */
function cleanText(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/\s+/g, " ").trim();
}

/**
 * Приводит ссылку к http(s), если это возможно.
 *
 * @param {any} value - Ссылка.
 * @returns {string} Полный URL или пустая строка.
 */
function toHttpUrl(value) {
  var s = cleanText(value);
  if (!s) return "";
  if (s.indexOf("//") === 0) return "https:" + s;
  if (/^https?:\/\//i.test(s)) return s;
  return "";
}

/**
 * Извлекает slug_url тайтла из ссылки модуля (сайт, API или просто slug).
 *
 * @param {string} value - Ссылка на тайтл.
 * @returns {string} slug_url, например "4464--jujutsu-kaisen".
 */
function extractSlug(value) {
  var s = cleanText(value);
  if (!s) return "";

  s = s.replace(/[?#].*$/, "");

  var match = s.match(/\/manga\/([^\/]+)\/?$/);
  if (match && match[1]) return safeDecode(match[1]);

  if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(s)) return s;

  return "";
}

/**
 * Собирает ссылку на главу в формате сайта MangaLib.
 * Внутри неё зашифрованы slug, том, номер и ветка перевода (bid).
 *
 * @param {string} slug - slug_url тайтла.
 * @param {string} volume - Том.
 * @param {string} number - Номер главы.
 * @param {string} branchId - ID ветки перевода (может быть пустым).
 * @returns {string} Ссылка на главу.
 */
function buildChapterHref(slug, volume, number, branchId) {
  var url =
    trimTrailingSlash(SITE_BASE) +
    "/ru/" +
    encodeURIComponent(slug) +
    "/read/v" +
    encodeURIComponent(volume) +
    "/c" +
    encodeURIComponent(number);

  if (branchId !== null && branchId !== undefined && String(branchId) !== "") {
    url += "?bid=" + encodeURIComponent(String(branchId));
  }

  return url;
}

/**
 * Разбирает ссылку на главу, созданную buildChapterHref.
 *
 * @param {string} href - Ссылка на главу.
 * @returns {{slug:string, volume:string, number:string, branchId:string}|null}
 */
function parseChapterHref(href) {
  var s = cleanText(href);
  if (!s) return null;

  var match = s.match(/\/ru\/([^\/]+)\/read\/v([^\/]*)\/c([^\/?#]*)/);
  if (!match) return null;

  var branchId = "";
  var query = s.match(/[?&]bid=([^&#]*)/);
  if (query && query[1]) branchId = safeDecode(query[1]);

  var result = {
    slug: safeDecode(match[1]),
    volume: safeDecode(match[2]),
    number: safeDecode(match[3]),
    branchId: branchId
  };

  if (!result.slug || !result.number) return null;
  return result;
}

/**
 * Выбирает название тайтла для карточки поиска.
 * Для кириллических запросов — русское название, для латиницы/другого —
 * оригинальное (обычно romaji), чтобы лучше совпадать с AniList.
 *
 * @param {object} item - Элемент из /api/manga.
 * @param {boolean} preferRussian - Предпочитать русское название.
 * @returns {string} Название.
 */
function pickTitle(item, preferRussian) {
  var ru = cleanText(item.rus_name);
  var en = cleanText(item.eng_name);
  var original = cleanText(item.name);

  if (preferRussian) return ru || original || en || "Без названия";
  return original || en || ru || "Без названия";
}

/**
 * Достаёт лучший URL обложки.
 *
 * @param {object} cover - Объект cover из API.
 * @returns {string} URL обложки или пустая строка.
 */
function pickCover(cover) {
  if (!cover) return "";
  var candidates = [cover.default, cover.md, cover.thumbnail];
  for (var i = 0; i < candidates.length; i++) {
    var url = toHttpUrl(candidates[i]);
    if (url) return url;
  }
  return "";
}

/**
 * Убирает HTML-теги из строки описания.
 *
 * @param {string} html - HTML-строка.
 * @returns {string} Текст.
 */
function stripHtml(html) {
  return String(html == null ? "" : html)
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6]|blockquote)>/gi, "\n")
    .replace(/<[^>]*>/g, "");
}

/**
 * Рекурсивно извлекает текст из узла ProseMirror-документа (summary в API).
 *
 * @param {any} node - Узел документа.
 * @returns {string} Текст.
 */
function nodeToText(node) {
  if (node === null || node === undefined) return "";
  if (typeof node === "string") return node;
  if (typeof node === "number" || typeof node === "boolean") return String(node);

  if (Array.isArray(node)) {
    var arrayParts = [];
    for (var i = 0; i < node.length; i++) {
      arrayParts.push(nodeToText(node[i]));
    }
    return arrayParts.join("");
  }

  if (typeof node === "object") {
    if (node.type === "hardBreak" || node.type === "hard_break") return "\n";

    var out = "";

    if (node.type === "text" && typeof node.text === "string") {
      out = node.text;
    } else if (Array.isArray(node.content)) {
      var parts = [];
      for (var j = 0; j < node.content.length; j++) {
        parts.push(nodeToText(node.content[j]));
      }
      out = parts.join("");
    } else if (typeof node.text === "string") {
      out = node.text;
    }

    if (node.type === "paragraph" || node.type === "heading" || node.type === "listItem") {
      out += "\n";
    }

    return out;
  }

  return "";
}

/**
 * Преобразует summary (ProseMirror-объект или HTML-строку) в обычный текст.
 *
 * @param {any} summary - Поле summary из API.
 * @returns {string} Текст описания.
 */
function summaryToText(summary) {
  if (summary === null || summary === undefined) return "";

  var raw = typeof summary === "string" ? stripHtml(summary) : nodeToText(summary);

  return raw
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Собирает теги для карточки тайтла: тип, возраст, статус, год, жанры и часть тегов.
 *
 * @param {object} data - Объект data из /api/manga/{slug}.
 * @returns {string[]} Список тегов.
 */
function collectTags(data) {
  var tags = [];
  var seen = {};

  function add(value) {
    var text = cleanText(value);
    if (!text) return false;
    var key = text.toLowerCase();
    if (seen[key]) return false;
    seen[key] = true;
    tags.push(text);
    return true;
  }

  if (data.type && data.type.label) add(data.type.label);
  if (data.ageRestriction && data.ageRestriction.label) add(data.ageRestriction.label);
  if (data.status && data.status.label) add(data.status.label);
  if (data.scanlateStatus && data.scanlateStatus.label) add(data.scanlateStatus.label);
  if (data.releaseDateString) add(data.releaseDateString);

  if (Array.isArray(data.genres)) {
    for (var i = 0; i < data.genres.length; i++) {
      if (data.genres[i] && data.genres[i].name) add(data.genres[i].name);
    }
  }

  if (Array.isArray(data.tags)) {
    var added = 0;
    for (var j = 0; j < data.tags.length && added < 15; j++) {
      if (data.tags[j] && data.tags[j].name && add(data.tags[j].name)) added++;
    }
  }

  return tags;
}

/**
 * Проверяет, открыта ли глава в выбранной ветке (не платная/не ограниченная).
 *
 * @param {object|null} branch - Ветка главы из API.
 * @returns {boolean} true, если глава доступна.
 */
function isBranchOpen(branch) {
  if (!branch) return true;
  var restricted = branch.restricted_view;
  if (restricted === null || restricted === undefined) return true;
  if (typeof restricted === "boolean") return restricted;
  var isOpen = restricted.is_open;
  if (isOpen === null || isOpen === undefined) return true;
  return isOpen !== false && isOpen !== 0 && isOpen !== "0" && isOpen !== "false";
}

/**
 * Разбирает номер главы в число. Возвращает null, если номер нечисловой.
 *
 * @param {string} value - Номер главы.
 * @returns {number|null} Число или null.
 */
function parseNumericChapter(value) {
  var s = String(value == null ? "" : value).replace(",", ".").trim();
  if (!s) return null;

  var number = Number(s);
  if (isFinite(number)) return number;

  s = s.replace(/[^0-9.\-]/g, "");
  if (!s) return null;

  number = Number(s);
  if (isFinite(number)) return number;

  number = parseFloat(s);
  return isFinite(number) ? number : null;
}

/**
 * Получает ID основной ветки перевода тайтла (первая ветка из /api/branches/{id}).
 *
 * @param {string} slug - slug_url тайтла.
 * @returns {Promise<number|null>} ID ветки или null.
 */
async function fetchDefaultBranchId(slug) {
  var titleId = String(slug || "").split("-")[0];
  if (!/^\d+$/.test(titleId)) return null;

  try {
    const raw = await fetchApiJson("/api/branches/" + titleId);
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.data) ? raw.data : []);
    if (list.length && list[0] && list[0].id !== null && list[0].id !== undefined) {
      var id = Number(list[0].id);
      return isFinite(id) ? id : null;
    }
  } catch (error) {
    console.error("[MangaLib] Не удалось получить ветки перевода:", error);
  }

  return null;
}

/**
 * Приводит URL страницы главы к полному адресу на сервере изображений.
 *
 * @param {string} rawUrl - URL из поля pages[].url (обычно "//manga/...").
 * @param {string} imageBase - Базовый URL сервера изображений.
 * @returns {string} Полный URL или пустая строка.
 */
function resolvePageUrl(rawUrl, imageBase) {
  var url = cleanText(rawUrl);
  if (!url) return "";

  if (/^https?:\/\//i.test(url)) return url;

  if (url.indexOf("//") === 0) {
    var rest = url.slice(2);
    var slash = rest.indexOf("/");
    var firstSegment = slash === -1 ? rest : rest.slice(0, slash);

    // "//cdn.example.com/..." — протокол-относительный адрес,
    // а "//manga/..." у MangaLib — просто путь от корня CDN.
    if (firstSegment.indexOf(".") !== -1) return "https:" + url;

    url = rest;
  }

  url = url.replace(/^\/+/, "");
  return trimTrailingSlash(imageBase) + "/" + url;
}

// ==================== ФУНКЦИИ МОДУЛЯ ====================

/**
 * 1. Поиск манги по ключевому слову.
 *
 * @param {string} keyword - Поисковый запрос.
 * @returns {Promise<Array<{title:string, image:string, imageURL:string, href:string, id:string, imageHeaders:object}>>}
 */
async function searchResults(keyword) {
  try {
    const query = cleanText(keyword);
    if (!query) return [];

    console.log("[MangaLib] searchResults: " + query);

    // Site-Id is already sent as a header. Omitting the bracketed query
    // parameter avoids a different interpretation by URLSession/proxies.
    const path =
      "/api/manga?page=1&q=" +
      encodeURIComponent(query);

    const raw = await fetchApiJson(path);
    var rawData = raw && raw.data;
    var rawDataType = rawData === null ? "null" : typeof rawData;
    var rawDataKeys = "";
    var rawDataSample = "";
    if (rawData && typeof rawData === "object") {
      try { rawDataKeys = Object.keys(rawData).slice(0, 20).join(","); } catch (dataKeysError) {}
      try { rawDataSample = JSON.stringify(rawData).slice(0, 260); } catch (dataSampleError) {}
    }
    console.log("[MangaLib][DEBUG] raw.data type=" + rawDataType +
      " array=" + Array.isArray(rawData) +
      " keys=" + rawDataKeys + " sample=" + rawDataSample);

    var items = extractMangaItems(raw);
    if (!items.length) {
      var recovered = [];
      collectMangaObjects(raw, recovered, [], 0);
      items = recovered;
    }

    var firstKeys = "";
    var rawKeys = "";
    if (raw && typeof raw === "object" && !Array.isArray(raw)) {
      try { rawKeys = Object.keys(raw).join(","); } catch (keyError) {}
    }
    if (items.length && items[0] && typeof items[0] === "object") {
      try { firstKeys = Object.keys(items[0]).join(","); } catch (keyError) {}
    }
    console.log("[MangaLib] searchResults: записей " + items.length +
      (rawKeys ? "; ответ " + rawKeys : "") +
      (firstKeys ? "; поля " + firstKeys : ""));

    // Если запрос на кириллице — показываем русские названия,
    // если на латинице (в т.ч. из карточки AniList) — оригинальные/romaji.
    const preferRussian = /[\u0400-\u04FF]/.test(query);

    const results = [];

    var skipped = {};
    for (var i = 0; i < items.length; i++) {
      var item = items[i];
      if (!item) {
        skipped.empty = (skipped.empty || 0) + 1;
        continue;
      }

      // API versions use slug_url; some mirrors expose the shorter slug.
      var itemSlug = item.slug_url || item.slug || item.url;
      if (!itemSlug) {
        skipped.noSlug = (skipped.noSlug || 0) + 1;
        if (skipped.example === undefined) {
          try { skipped.example = JSON.stringify(item).slice(0, 220); } catch (itemError) {}
        }
        continue;
      }

      var title = pickTitle(item, preferRussian);
      var image = pickCover(item.cover);
      var href = trimTrailingSlash(SITE_BASE) + "/ru/manga/" + encodeURIComponent(itemSlug);

      results.push({
        title: title,
        image: image,
        imageURL: image,
        href: href,
        id: href,
        imageHeaders: IMAGE_HEADERS
      });
    }

    console.log("[MangaLib] searchResults: найдено " + results.length);
    console.log("[MangaLib][DEBUG] results=" + results.length +
      " skipped=" + JSON.stringify(skipped));
    return results;
  } catch (error) {
    console.error("[MangaLib] Ошибка в searchResults:", error);
    return [];
  }
}

/**
 * 2. Получение описания и тегов тайтла.
 *
 * @param {string} url - Ссылка на тайтл из searchResults.
 * @returns {Promise<{description:string, tags:string[]}>}
 */
async function extractDetails(url) {
  try {
    const slug = extractSlug(url);
    if (!slug) return { description: "", tags: [] };

    const path =
      "/api/manga/" +
      encodeURIComponent(slug) +
      "?fields[]=" +
      DETAIL_FIELDS.join("&fields[]=");

    const raw = await fetchApiJson(path);
    const data = (raw && raw.data) || raw || {};

    var summary = data.summary;
    if (summary === null || summary === undefined) summary = data.description;

    return {
      description: summaryToText(summary),
      tags: collectTags(data)
    };
  } catch (error) {
    console.error("[MangaLib] Ошибка в extractDetails:", error);
    return { description: "", tags: [] };
  }
}

/**
 * 3. Получение списка глав тайтла в формате Luna-контракта:
 *    { "ru": [ [label, [ { id, title, chapter, scanlation_group } ] ], ... ] }
 *
 * @param {string} url - Ссылка на тайтл из searchResults.
 * @returns {Promise<object>} Словарь языков со списком глав.
 */
async function extractChapters(url) {
  var empty = {};
  empty[CHAPTER_LANGUAGE] = [];

  try {
    const slug = extractSlug(url);
    if (!slug) return empty;

    const raw = await fetchApiJson("/api/manga/" + encodeURIComponent(slug) + "/chapters");
    const list = Array.isArray(raw) ? raw : (raw && Array.isArray(raw.data) ? raw.data : []);

    var needsDefaultBranch = false;
    for (var i = 0; i < list.length; i++) {
      var candidate = list[i];
      if (candidate && Array.isArray(candidate.branches) && candidate.branches.length > 1) {
        needsDefaultBranch = true;
        break;
      }
    }

    var defaultBranchId = needsDefaultBranch ? await fetchDefaultBranchId(slug) : null;
    var entries = [];

    for (var j = 0; j < list.length; j++) {
      var chapter = list[j];
      if (!chapter || typeof chapter !== "object") continue;

      var branches = Array.isArray(chapter.branches) ? chapter.branches : [];
      var branch = null;

      // Если у главы несколько переводов — берём основную ветку тайтла,
      // иначе первую доступную.
      if (branches.length > 1 && defaultBranchId !== null) {
        for (var k = 0; k < branches.length; k++) {
          var b = branches[k];
          if (b && b.branch_id !== null && b.branch_id !== undefined &&
              Number(b.branch_id) === defaultBranchId) {
            branch = b;
            break;
          }
        }
      }
      if (!branch) branch = branches[0] || null;

      // Платные/закрытые главы пропускаем (как расширение LibGroup по умолчанию).
      if (!isBranchOpen(branch)) continue;

      var numberRaw;
      if (chapter.number !== null && chapter.number !== undefined && String(chapter.number) !== "") {
        numberRaw = String(chapter.number);
      } else if (chapter.item_number !== null && chapter.item_number !== undefined) {
        numberRaw = String(chapter.item_number);
      } else {
        numberRaw = String(entries.length + 1);
      }

      var volumeRaw =
        chapter.volume !== null && chapter.volume !== undefined ? String(chapter.volume) : "";

      var branchId = "";
      if (branch && branch.branch_id !== null && branch.branch_id !== undefined &&
          String(branch.branch_id) !== "") {
        branchId = String(branch.branch_id);
      }

      var name = cleanText(chapter.name);
      var baseLabel = (volumeRaw ? "Том " + volumeRaw + ". " : "") + "Глава " + numberRaw;
      var displayName = name ? baseLabel + " — " + name : baseLabel;

      var group = "";
      if (branch) {
        if (Array.isArray(branch.teams) && branch.teams[0] && branch.teams[0].name) {
          group = cleanText(branch.teams[0].name);
        }
        if (!group && branch.user && branch.user.username) {
          group = cleanText(branch.user.username);
        }
      }

      var version = {
        id: buildChapterHref(slug, volumeRaw, numberRaw, branchId),
        scanlation_group: group
      };

      if (displayName) version.title = displayName;

      var numeric = parseNumericChapter(numberRaw);
      if (numeric !== null) version.chapter = numeric;

      entries.push([numberRaw, [version]]);
    }

    var result = {};
    result[CHAPTER_LANGUAGE] = entries;
    return result;
  } catch (error) {
    console.error("[MangaLib] Ошибка в extractChapters:", error);
    return empty;
  }
}

/**
 * 4. Получение списка страниц главы.
 * Возвращает массив объектов { url, headers }, чтобы Shirox передал Referer
 * при загрузке изображений с CDN.
 *
 * @param {string} url - Ссылка на главу из extractChapters.
 * @returns {Promise<Array<{url:string, headers:object}>>}
 */
async function extractImages(url) {
  try {
    const target = parseChapterHref(url);
    if (!target) return [];

    var path =
      "/api/manga/" +
      encodeURIComponent(target.slug) +
      "/chapter?volume=" +
      encodeURIComponent(target.volume) +
      "&number=" +
      encodeURIComponent(target.number);

    if (target.branchId !== "") {
      path += "&branch_id=" + encodeURIComponent(target.branchId);
    }

    const raw = await fetchApiJson(path);

    const chapter = (raw && raw.data) || raw || {};
    const rawPages = Array.isArray(chapter.pages) ? chapter.pages : [];

    // Сервер выбирается HEAD-пробой первой страницы (main -> secondary -> compress),
    // как режим "auto" в Tachiyomi; см. chooseImageBase.
    var samplePath = "";
    for (var s = 0; s < rawPages.length; s++) {
      if (rawPages[s] && rawPages[s].url) { samplePath = rawPages[s].url; break; }
    }
    const imageBase = await chooseImageBase(samplePath);

    // Сортируем по номеру страницы (slug/index), сохраняя исходный порядок при равенстве.
    var decorated = [];
    for (var i = 0; i < rawPages.length; i++) {
      var page = rawPages[i];
      var orderValue = i;

      if (page) {
        var rawOrder = page.slug !== null && page.slug !== undefined ? page.slug : page.index;
        if (rawOrder !== null && rawOrder !== undefined && rawOrder !== "") {
          var parsedOrder = Number(rawOrder);
          if (isFinite(parsedOrder)) orderValue = parsedOrder;
        }
      }

      decorated.push({ page: page, index: i, order: orderValue });
    }

    decorated.sort(function (a, b) {
      if (a.order !== b.order) return a.order - b.order;
      return a.index - b.index;
    });

    var pages = [];
    for (var j = 0; j < decorated.length; j++) {
      var entry = decorated[j].page;
      var pageUrl = resolvePageUrl(entry && entry.url, imageBase);
      if (!pageUrl) continue;

      pages.push({
        url: pageUrl,
        headers: IMAGE_HEADERS
      });
    }

    return pages;
  } catch (error) {
    console.error("[MangaLib] Ошибка в extractImages:", error);
    return [];
  }
}
