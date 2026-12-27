/**
 * Модуль AniLiberty (API v1) для Shirox.
 *
 * Источник: https://aniliberty.top (публичный API v1).
 * Поддерживает поиск релизов, описание, список серий и HLS-потоки (1080p / 720p / 480p).
 *
 * Потоки возвращаются с явными HTTP-заголовками. Перед отдачей ссылки редиректы и
 * master-плейлисты разворачиваются до прямой media-ссылки, чтобы плеер и фоновый
 * загрузчик Shirox корректно работали с сегментами.
 */

// Базовые URL-адреса. Если основной домен недоступен, замените его на "https://anilibria.top".
const SITE_BASE = "https://aniliberty.top";
const API_BASE = `${SITE_BASE}/api/v1`;

// User-Agent в заголовках не задаём: fetchv2 подставит UA рантайма Shirox
// (стандартный браузерный или кастомный из настроек приложения) на любой платформе.

// Стандартные заголовки для запросов к JSON API
const DEFAULT_HEADERS = {
  "Accept": "application/json"
};

// Заголовки, которые передаются плееру и фоновому загрузчику Shirox
const STREAM_HEADERS = {
  "Referer": `${SITE_BASE}/`,
  "Origin": SITE_BASE,
  "Accept": "*/*"
};

/**
 * Выполняет HTTP GET-запрос через fetchv2 (рантайм Sora/Shirox) или стандартный fetch.
 *
 * @param {string} url - Целевой URL.
 * @param {object} headers - Заголовки запроса.
 * @returns {Promise<any>} Объект ответа или строка.
 */
async function httpGet(url, headers) {
  const fetcher = typeof fetchv2 === "function" ? fetchv2 : fetch;
  const response = await fetcher(url, headers || DEFAULT_HEADERS);

  if (!response) {
    throw new Error(`Пустой ответ от сервера: ${url}`);
  }

  return response;
}

/**
 * Выполняет HTTP GET-запрос и парсит JSON-ответ.
 *
 * @param {string} url - Адрес API-эндпоинта.
 * @returns {Promise<any>} Распарсенный JSON-объект.
 */
async function fetchJson(url) {
  const response = await httpGet(url, DEFAULT_HEADERS);
  const text = typeof response === "string" ? response : await response.text();
  return JSON.parse(text);
}

/**
 * Приводит относительный или протокол-зависимый путь к полному URL сайта.
 *
 * @param {string} path - Исходная ссылка или путь.
 * @returns {string} Полный URL или пустая строка.
 */
function resolveUrl(path) {
  if (!path || typeof path !== "string") return "";
  if (path.startsWith("http://") || path.startsWith("https://")) return path;
  if (path.startsWith("//")) return `https:${path}`;
  return `${SITE_BASE}${path.startsWith("/") ? "" : "/"}${path}`;
}

/**
 * Склеивает относительный URL из .m3u8 с базовым URL плейлиста (без использования Web API URL).
 *
 * @param {string} baseUrl - Полный URL плейлиста.
 * @param {string} target - Относительный или абсолютный путь из плейлиста.
 * @returns {string} Полный URL.
 */
function resolveRelativeUrl(baseUrl, target) {
  const cleanTarget = (target || "").trim();
  if (!cleanTarget) return baseUrl;
  if (cleanTarget.startsWith("http://") || cleanTarget.startsWith("https://")) {
    return cleanTarget;
  }
  if (cleanTarget.startsWith("//")) {
    return `https:${cleanTarget}`;
  }

  const withoutQuery = baseUrl.split(/[?#]/)[0];
  const originMatch = withoutQuery.match(/^(https?:\/\/[^/]+)/);
  const origin = originMatch ? originMatch[1] : SITE_BASE;

  if (cleanTarget.startsWith("/")) {
    return `${origin}${cleanTarget}`;
  }

  const baseDir = withoutQuery.replace(/\/[^/]*$/, "/");
  return `${baseDir}${cleanTarget}`;
}

/**
 * Пробует заранее пройти редирект и развернуть master-плейлист до прямой ссылки на media .m3u8.
 * Если что-то идёт не так, безопасно возвращает исходный URL.
 *
 * @param {string} rawUrl - Исходный HLS URL из API AniLiberty.
 * @returns {Promise<string>} Итоговый URL плейлиста.
 */
async function resolveHlsUrl(rawUrl) {
  const initialUrl = resolveUrl(rawUrl);
  if (!initialUrl) return "";

  try {
    const response = await httpGet(initialUrl, STREAM_HEADERS);
    let finalUrl = initialUrl;

    // Если рантайм вернул конечный URL после 302-редиректа, берём его
    if (
      response &&
      typeof response === "object" &&
      typeof response.url === "string" &&
      (response.url.startsWith("http://") || response.url.startsWith("https://"))
    ) {
      finalUrl = response.url;
    }

    const text = typeof response === "string" ? response : await response.text();
    if (!text || text.indexOf("#EXT-X-STREAM-INF") === -1) {
      // Это уже конечный media-плейлист с сегментами
      return finalUrl;
    }

    // Если это master-плейлист, выбираем вариант с максимальным BANDWIDTH
    const lines = text.split(/\r?\n/);
    let bestBandwidth = -1;
    let bestVariant = "";

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].trim();
      if (line.startsWith("#EXT-X-STREAM-INF")) {
        const bwMatch = line.match(/BANDWIDTH=(\d+)/);
        const bw = bwMatch ? parseInt(bwMatch[1], 10) : 0;

        // Ищем следующую непустую строку без комментария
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

    if (bestVariant) {
      return resolveRelativeUrl(finalUrl, bestVariant);
    }

    return finalUrl;
  } catch (error) {
    console.error("[AniLiberty] Не удалось предварительно развернуть HLS URL:", error);
    return initialUrl;
  }
}

/**
 * Приводит ответ API к массиву: некоторые мосты JavaScriptCore отдают
 * JSON-массив объектом с числовыми ключами (та же история, что у MangaLib).
 */
function toList(value) {
  if (Array.isArray(value)) return value;
  if (value && typeof value === "object") {
    if (Array.isArray(value.data)) return value.data;
    const keys = Object.keys(value)
      .filter((key) => /^(0|[1-9]\d*)$/.test(key))
      .sort((a, b) => Number(a) - Number(b));
    if (keys.length) return keys.map((key) => value[key]);
    if (value.data && typeof value.data === "object") return toList(value.data);
  }
  return [];
}

/**
 * Извлекает наиболее подходящий URL постера из объекта релиза AniLiberty.
 *
 * @param {object} poster - Объект poster из ответа API.
 * @returns {string} Полный URL изображения постера.
 */
function resolvePoster(poster) {
  if (!poster) return "";
  const rawPath =
    poster.src ||
    (poster.optimized && (poster.optimized.src || poster.optimized.preview)) ||
    poster.preview ||
    "";
  return resolveUrl(rawPath);
}

/**
 * 1. Поиск аниме по ключевому слову.
 *
 * @param {string} keyword - Поисковый запрос.
 * @returns {Promise<string>} JSON-строка с массивом найденных релизов.
 */
async function searchResults(keyword) {
  try {
    const query = (keyword || "").trim();
    if (!query) {
      return JSON.stringify([]);
    }

    let data = await fetchJson(
      `${API_BASE}/app/search/releases?query=${encodeURIComponent(query)}`
    );
    let items = toList(data);

    if (items.length === 0) {
      data = await fetchJson(
        `${API_BASE}/anime/catalog/releases?f[search]=${encodeURIComponent(query)}&limit=15`
      );
      items = toList(data);
    }

    const results = items.map((item) => {
      const title =
        (item.name && (item.name.main || item.name.english)) ||
        item.alias ||
        "Без названия";

      return {
        title,
        image: resolvePoster(item.poster),
        href: `${API_BASE}/anime/releases/${item.id}`
      };
    });

    return JSON.stringify(results);
  } catch (error) {
    console.error("[AniLiberty] Ошибка в searchResults:", error);
    return JSON.stringify([]);
  }
}

/**
 * 2. Получение подробной информации о релизе.
 *
 * @param {string} url - URL карточки релиза из searchResults.
 * @returns {Promise<string>} JSON-строка с массивом из одного объекта деталей.
 */
async function extractDetails(url) {
  try {
    const raw = await fetchJson(url);
    const release = raw.data || raw;

    const description = (release.description || "Описание отсутствует")
      .replace(/<[^>]+>/g, "")
      .trim();

    const aliasesList = [];
    if (release.name && release.name.english) {
      aliasesList.push(release.name.english);
    }
    if (release.name && release.name.alternative) {
      aliasesList.push(release.name.alternative);
    }

    const airParts = [];
    if (release.season && release.season.description) {
      airParts.push(release.season.description);
    }
    if (release.year) {
      airParts.push(String(release.year));
    }

    return JSON.stringify([
      {
        description,
        aliases: aliasesList.join(", ") || "N/A",
        airdate: airParts.join(" ") || "N/A"
      }
    ]);
  } catch (error) {
    console.error("[AniLiberty] Ошибка в extractDetails:", error);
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
 * 3. Получение списка эпизодов для выбранного релиза.
 *
 * @param {string} url - URL карточки релиза.
 * @returns {Promise<string>} JSON-строка с отсортированным массивом серий.
 */
async function extractEpisodes(url) {
  try {
    const raw = await fetchJson(url);
    const release = raw.data || raw;
    const list = toList(release.episodes);

    const episodes = list
      .map((ep, index) => ({
        href: `${API_BASE}/anime/releases/episodes/${ep.id}`,
        number: Number(ep.ordinal) || index + 1
      }))
      .sort((a, b) => a.number - b.number);

    return JSON.stringify(episodes);
  } catch (error) {
    console.error("[AniLiberty] Ошибка в extractEpisodes:", error);
    return JSON.stringify([]);
  }
}

/**
 * 4. Получение прямых HLS-потоков для конкретного эпизода с заголовками и разрешёнными URL.
 *
 * @param {string} url - URL эпизода из extractEpisodes.
 * @returns {Promise<string>} JSON-строка с объектом streams.
 */
async function extractStreamUrl(url) {
  try {
    const raw = await fetchJson(url);
    const episode = raw.data || raw;
    const streams = [];

    const candidates = [
      { label: "AniLiberty 1080p", rawUrl: episode.hls_1080 },
      { label: "AniLiberty 720p", rawUrl: episode.hls_720 },
      { label: "AniLiberty 480p", rawUrl: episode.hls_480 }
    ];

    for (let i = 0; i < candidates.length; i++) {
      const item = candidates[i];
      if (!item.rawUrl) continue;

      const resolved = await resolveHlsUrl(item.rawUrl);
      if (resolved) {
        streams.push({
          title: item.label,
          streamUrl: resolved,
          headers: STREAM_HEADERS
        });
      }
    }

    return JSON.stringify({ streams });
  } catch (error) {
    console.error("[AniLiberty] Ошибка в extractStreamUrl:", error);
    return JSON.stringify({ streams: [] });
  }
}