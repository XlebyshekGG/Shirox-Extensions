# Shirox Extensions

Модули (расширения) для [Shirox](https://github.com/xibrox/Shirox) — приложения для просмотра аниме и чтения манги на iOS / iPadOS / macOS.

Репозиторий содержит исходники модулей и готовые манифесты. Модули не хранят и не раздают контент: они только обращаются к публичным API и сайтам источников.

## Модули

| Модуль | Тип | Язык | Манифест |
| --- | --- | --- | --- |
| **AniLiberty** | аниме (HLS) | Русский | [`AniLiberty/AniLiberty_Shirox_Manifest.json`](AniLiberty/AniLiberty_Shirox_Manifest.json) |
| **AnimeLib** | аниме (HLS, Kodik) | Русский | [`AnimeLib/AnimeLib_Shirox_Manifest.json`](AnimeLib/AnimeLib_Shirox_Manifest.json) |
| **MangaLib** | манга | Русский | [`MangaLib/MangaLib_Shirox_Manifest.json`](MangaLib/MangaLib_Shirox_Manifest.json) |

Прямые ссылки на манифесты (для добавления по URL в Shirox):

```text
https://raw.githubusercontent.com/XlebyshekGG/Shirox-Extensions/main/AniLiberty/AniLiberty_Shirox_Manifest.json
https://raw.githubusercontent.com/XlebyshekGG/Shirox-Extensions/main/AnimeLib/AnimeLib_Shirox_Manifest.json
https://raw.githubusercontent.com/XlebyshekGG/Shirox-Extensions/main/MangaLib/MangaLib_Shirox_Manifest.json
```

## Установка

### По ссылке на манифест

1. Откройте Shirox → **Настройки → Модули → Добавить модуль**.
2. Вставьте ссылку на `.json`-манифест из таблицы выше.
3. Установите модуль и выберите его в поиске или на вкладке источников.

### Локально из файлов

1. Скачайте папку нужного модуля из репозитория.
2. В Shirox выберите **Настройки → Модули → Добавить модуль**.
3. Укажите `.js`-скрипт и `.json`-манифест из одной папки.

## Структура репозитория

```text
AniLiberty/
  AniLiberty_Shirox_Module.js       # код модуля (Sora-контракт, JSON-строки)
  AniLiberty_Shirox_Manifest.json   # манифест для Shirox
  README.md                         # описание и настройки модуля

AnimeLib/
  AnimeLib_Shirox_Module.js         # код модуля (Sora-контракт, JSON-строки)
  AnimeLib_Shirox_Manifest.json     # манифест для Shirox
  README.md                         # описание и настройки модуля

MangaLib/
  MangaLib_Shirox_Module.js         # код модуля (Luna-контракт, сырые JS-объекты)
  MangaLib_Shirox_Manifest.json     # манифест для Shirox
  README.md                         # описание и настройки модуля
```

## Общие требования к модулям

- Один `.js`-файл на модуль, без `import` / `export` / `require` и сборщиков.
- Сеть — только через `fetchv2` с fallback на `fetch`; ответ может быть как строкой, так и объектом с `.text()`.
- Каждая экспортируемая функция обёрнута в `try / catch` и при ошибке возвращает безопасное пустое значение.
- Настраиваемые параметры (домены, зеркала, заголовки) вынесены в константы в начало файла.
- Тип модуля задаётся в манифесте: `anime` для видео и `manga` для манги.

## Добавление нового модуля

1. Создайте папку с именем источника.
2. Положите в неё `<Name>_Shirox_Module.js`, `<Name>_Shirox_Manifest.json` и `README.md`.
3. В манифесте укажите `scriptUrl` на raw-ссылку этого файла в репозитории.
4. Добавьте модуль в таблицу выше.

## Лицензия и отказ от ответственности

Код модулей предоставляется как есть, для личного использования. Все права на контент и товарные знаки принадлежат их владельцам. Работоспособность модулей зависит от сторонних сайтов и API и может измениться без предупреждения.
