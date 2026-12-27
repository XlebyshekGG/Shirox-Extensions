# MangaLib для Shirox

Модуль чтения манги с MangaLib для Shirox (iOS / iPadOS / macOS, рантайм Sora/Luna).

## Файлы

- `MangaLib_Shirox_Module.js` — код модуля.
- `MangaLib_Shirox_Manifest.json` — манифест (`"type": "manga"`).

## Установка

По ссылке на манифест:

```text
https://raw.githubusercontent.com/XlebyshekGG/Shirox-Extensions/main/MangaLib/MangaLib_Shirox_Manifest.json
```

Или локально из файлов:

1. Откройте Shirox → **Настройки → Модули → Добавить модуль**.
2. Выберите `.js`-скрипт и `.json`-манифест из этой папки.
3. Убедитесь, что активным выбран модуль **MangaLib** (тип «манга»), и ищите тайтлы
   на русском или латиницей.

После выбора строка MangaLib должна оставаться отмеченной галочкой. Если в журнале
нет строк `[MangaLib] searchResults`, поиск выполняется через AniList, потому что
модуль не выбран активным.

Для локальной установки без хостинга можно также вставить содержимое `.js` во встроенный
редактор и заполнить поля вручную: тип — `manga`, язык — `Russian`, базовый URL — `https://mangalib.me`.

## Что поддерживается

- Поиск по русским, английским и romaji-названиям (через `GET /api/manga`).
- Описание (ProseMirror `summary` → обычный текст) и теги: тип, возраст, статус, год, жанры, часть тегов.
- Список глав: основная ветка перевода из `/api/branches/{id}`, пропуск платных/закрытых глав.
- Страницы главы: основной сервер `main` из `/api/constants`; актуальный Shirox с
  fallback-ридером автоматически пробует `secondary` и `compress`, если CDN отвечает ошибкой.
- Обложкам и страницам передаётся `Referer: https://mangalib.me/` — без него CDN отдаёт 403.

## Настройки в начале `.js`

| Константа | Назначение |
| --- | --- |
| `SITE_BASE` | Домен сайта для ссылок и `Referer` (`https://mangalib.me`). |
| `API_BASE` | Основной домен API (`https://api.cdnlibs.org`). |
| `API_MIRRORS` | Список резервных доменов API на случай недоступности основного. |
| `FALLBACK_IMAGE_BASE` | Сервер изображений, если `/api/constants` не ответил. |
| `SITE_ID` | ID MangaLib в LibGroup API (`1`), менять не нужно. |
| `USER_AGENT` | User-Agent для запросов. |

## Ограничения

- Показывается первая страница выдачи поиска (до 60 тайтлов) — без пагинации.
- Платные/закрытые главы пропускаются; авторизация в MangaLib не используется.
- При недоступности `/api/constants` используется `FALLBACK_IMAGE_BASE`.
- При ответе API `403`, `429` или `5xx` Shirox повторяет запрос через Safari-профиль
  `fetchv2`, доступный в версии 1.0.6 (129).

## Особенности контракта Shirox

- Манга-модули в Shirox используют **Luna-контракт** и возвращают обычные JS-массивы/объекты,
  а не JSON-строки (в отличие от видео-модулей Sora). Хост сам сериализует результат.
- `extractDetails(url)` возвращает `{ description, tags }`.
- `extractChapters(url)` возвращает `{ "ru": [ [label, [ { id, title, chapter, scanlation_group } ]] ] }`.
- `extractImages(url)` возвращает массив `{ url, headers }`, чтобы Shirox применил `Referer` к каждой странице.
- В `searchResults` дополнительно передаётся `imageHeaders` — благодаря ему обложки MangaLib грузятся без 403.
