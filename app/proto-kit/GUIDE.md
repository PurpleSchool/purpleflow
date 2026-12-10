# pf-kit — шпаргалка для прототипов

Прототип — **схема (wireframe), а не дизайн**: серый, без цвета, теней и картинок. Его обсуждают по структуре, тексту и поведению — что на экране, куда ведёт кнопка, какие есть состояния. Не раскрашивай его, не подбирай шрифты и не добавляй декор: оформление — дело «Дизайна».

Подключение (путь до `_kit/` даёт `canvas_proto_kit`), тема проекта — после набора:

```html
<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Оплата курса</title>
    <link rel="stylesheet" href="_kit/kit.css" />
    <link rel="stylesheet" href="_kit/theme.css" />
    <script src="_kit/kit.js" defer></script>
  </head>
  <body>
    …
  </body>
</html>
```

Свой CSS — только если в наборе чего-то нет, коротким `<style>`, и тоже серым — через переменные (`var(--text-2)`, `--line`, `--line-2`, `--surface`, `--surface-2`). Цветов (`#…`, `red`, `hsl`) не пиши.

## Каркасы

**Приложение** (меню слева, панель сверху; на телефоне меню прячется):

```html
<div class="app">
  <aside class="sidebar">
    <div class="brand"><span class="logo">P</span>Школа</div>
    <nav class="nav">
      <a data-go="home" class="active"><i data-icon="home"></i>Главная</a>
      <a data-go="courses"><i data-icon="book"></i>Курсы <span class="badge accent">3</span></a>
      <div class="nav-title">Аккаунт</div>
      <a data-go="settings"><i data-icon="settings"></i>Настройки</a>
    </nav>
  </aside>
  <main class="main">
    <header class="topbar">
      <div class="input-icon" style="max-width:320px"><i data-icon="search"></i><input placeholder="Поиск" /></div>
      <span class="spacer"></span>
      <button class="btn ghost icon"><i data-icon="bell"></i></button>
      <span class="avatar sm">АЛ</span>
    </header>
    <section class="content" data-screen="home">
      <div class="page-head">
        <div>
          <h1>Главная</h1>
          <p>Подзаголовок</p>
        </div>
        <button class="btn primary"><i data-icon="plus"></i>Создать</button>
      </div>
      …
    </section>
    <section class="content" data-screen="courses">…</section>
  </main>
</div>
```

**Мобильное:** `<div class="mobile">` → `.m-top` (шапка: `<button class="btn ghost icon" data-go="back"><i data-icon="chevron-left"></i></button><h1>…</h1>`), `.m-body` (содержимое), `.m-bottom` (кнопка действия) или `nav.tabbar` (`<a data-go="x" class="active"><i data-icon="home"></i>Главная</a>`).

**Сайт / лендинг:** `header.header > .container` (бренд, `nav`, кнопки) → `section.hero` (`.eyebrow`, `h1`, `p`, `.row` с кнопками) → `section.section > .container` (`.section-head` + `.grid.cols-3` из `.card.feature`) → `footer.footer`.

## Раскладка

`.stack` — столбик с отступами, `.row` — в строку (`.between`, `.end`, `.top`, `.nowrap`), `.spacer` — распорка, `.gap-4/8/24/32`. `.grid` — автоколонки (`style="--min:200px"`), `.grid.cols-2/3/4`, `.split` — 2/3 + 1/3. `.container`, `.narrow` (560px по центру), `.mt`, `.mt-lg`, `.w-full`. Текст: `.muted`, `.faint`, `.small`, `.tiny`, `.big`, `.bold`, `.center`, `.right`, `.truncate`, `.eyebrow`, `.num`, `.green`, `.red`; `.divider`.

## Компоненты

- **Кнопки:** `.btn` + `.primary` / `.soft` / `.ghost` / `.danger`, размер `.sm` / `.lg`, `.block`, `.icon` (только иконка), `.loading`. `.btn-group`, `.segmented` (`<button class="active">`).
- **Поля:** `<div class="field"><label>Email</label><input type="email" required placeholder="…"><span class="hint">…</span></div>`; `select`, `textarea` стилизованы сами. `.input-icon` — иконка в поле. `.field.invalid` — ошибка; у `required` текст ошибки сам («Обязательное поле» или свой — `data-error="Введите email"`). `<label class="check"><input type="checkbox">Текст</label>`, `<label class="switch"><input type="checkbox" checked>Текст</label>`, `<label class="option"><input type="radio" name="p" checked><div><b>Вариант</b><div class="small muted">…</div></div></label>` — выбор карточкой.
- **Карточки:** `.card` (`.flat`, `.tight` — без отступов: для таблиц и списков, `.link` — кликабельная), `.card-head`, `.card-foot`. `.media` (`.square`, `.wide`) — заглушка картинки или видео (перечёркнутый прямоугольник; подпись внутрь — что там будет). Настоящих картинок не вставляй. `.icon-box` — иконка в плашке.
- **Цифры:** `<div class="card stat"><span class="label">Выручка</span><span class="value">1,2 млн ₽</span><span class="delta">12%</span></div>` (`.delta.down` — падение). `.progress` (`<div class="progress"><span style="--v:64%"></span></div>`).
- **График:** `<div class="chart" data-values="12,18,9,24" data-labels="Пн,Вт,Ср,Чт" style="--h:180px"></div>`; `.chart.line` — линия.
- **Таблица:** `<div class="card tight"><div class="card-head">…</div><div class="table-wrap"><table class="table">…</table></div></div>`; строка с `data-go` / `data-open` — кликабельна.
- **Список:** `.list > .list-item` (`.avatar`, `<div class="grow"><div class="title">…</div><div class="sub">…</div></div>`, справа бейдж или кнопка).
- **Бейджи:** `.badge` — контур; статус значком, а не цветом: `.green` ✓ готово, `.red` ✕ ошибка, `.yellow` ! внимание, `.blue` i сведения; `.accent` — тёмный, `.dot` — с точкой. `.avatar` (`.sm`, `.lg`) — инициалы в круге, `.avatars` — стопкой.
- **Уведомления в тексте:** `.alert` + `.info` / `.success` / `.warn` / `.error` — серые, с полосой слева; смысл — в заголовке (`<strong>Ошибка оплаты</strong>`).
- **Вкладки:** `<div data-tabs><div class="tabs"><button data-tab="a">Все</button><button data-tab="b">Архив</button></div><div data-panel="a">…</div><div data-panel="b">…</div></div>`.
- **Шаги:** `<div class="steps"><span class="step done">Корзина</span><span class="step active">Оплата</span><span class="step">Готово</span></div>`.
- **Пусто:** `<div class="empty"><div class="icon-box"><i data-icon="folder"></i></div><h3>Пока пусто</h3><p>…</p><button class="btn primary">…</button></div>`. `.skeleton` — заглушка загрузки.
- **Модалка:** `<dialog class="modal" id="pay"><div class="dialog-head"><h3>Оплата</h3><button class="btn ghost icon sm" data-close><i data-icon="x"></i></button></div><div class="dialog-body">…</div><div class="dialog-foot"><button class="btn" data-close>Отмена</button><button class="btn primary" data-go="done">Оплатить</button></div></dialog>`; `.modal.wide`; `dialog.drawer` — панель справа, `dialog.sheet` — снизу (мобильное).
- **Меню:** `<details class="menu"><summary class="btn ghost icon"><i data-icon="more"></i></summary><div class="menu-list"><button>Изменить</button><hr><button class="danger">Удалить</button></div></details>` (`.menu.left` — влево).
- **Тарифы:** `.card.plan` (`.featured`), `.price` (`990 ₽<small>/мес</small>`), `ul.checks`.
- **Пометка ТЗ:** `<div class="note-tz">Скидка считается на бэкенде</div>` — комментарий к прототипу для обсуждения.

## Поведение — атрибутами, без своего JS

- `data-screen="id"` — экран; виден один. Первый — стартовый. `data-go="id"` — переход (кнопка, ссылка, строка, карточка); `data-go="back"` — назад. Пункты `.nav` / `.tabbar` с `data-go` подсвечиваются сами.
- `<form data-go="done" data-toast="Сохранено">` — отправка: проверяет `required` (подсвечивает пустые), потом тост и переход.
- `data-open="id"` — открыть `<dialog id>`; `data-close` — закрыть; клик по фону тоже закрывает.
- `data-toggle="id"` — показать/скрыть; `data-toast="текст"` — уведомление; `data-loading="800"` — кнопка покрутится и выполнит действие; `data-theme-toggle` — тема.
- `<i data-icon="имя">` — иконки: search plus minus x check chevron-right chevron-left chevron-down arrow-right arrow-left home user users settings bell mail lock eye edit trash copy download upload filter more menu calendar clock card cart chart bar-chart file folder image play star heart message send link logout info alert check-circle zap gift book globe phone map sun moon grid list tag shield rocket.
- Свой код — `pf.go('id')`, `pf.toast('…')`.

## Как делать хорошо

- Данные правдоподобные и на языке продукта: имена, суммы в ₽, даты, статусы — не «Lorem ipsum» и не «Item 1».
- Все состояния, о которых спросят по ТЗ: пустое, загрузка, ошибка, успех — отдельными экранами или модалками.
- Кликабельный путь целиком: кнопки ведут куда-то (`data-go`), формы отправляются.
- Одна мысль на экран, крупный заголовок, главное действие — одна `.btn.primary` (она тёмная — так видно иерархию без цвета).
- Решения и вопросы к ТЗ — прямо на экране, `.note-tz` рядом с местом, к которому они.
- Проверь на телефоне: каркасы адаптивные сами, свои `style` с фиксированной шириной — не надо.
