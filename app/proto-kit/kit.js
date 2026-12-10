/* global document, history, location, window */
/* pf-kit 1 — поведение прототипов PurpleFlow. Не правьте: файл обновляется приложением.
   Всё — атрибутами, без своего JS:
   data-screen="id"            экран; виден один (первый, или из адреса #id)
   data-go="id" | "back"       перейти на экран (кнопка, ссылка, строка таблицы; у формы — после отправки)
   data-open="id" / data-close открыть <dialog id> (modal, drawer, sheet) / закрыть ближайший
   data-tabs + data-tab="x"    вкладки: кнопки data-tab, панели data-panel="x" внутри того же data-tabs
   data-toggle="id"            показать/скрыть элемент
   data-toast="текст"          всплывающее уведомление (и pf.toast('текст') из своего кода)
   data-active                 у пунктов .nav, .tabbar, .segmented — подсветка выбранного по клику
   data-loading="мс"           кнопка покрутится и продолжит (переход, тост)
   data-theme-toggle           светлая / тёмная тема
   <i data-icon="search">      иконка
   .chart data-values="3,5,2" data-labels="Пн,Вт,Ср"   столбики; .chart.line — линия
*/
(function () {
  'use strict';
  var ICONS = {
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    x: '<path d="M18 6 6 18M6 6l12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    'chevron-right': '<path d="m9 18 6-6-6-6"/>',
    'chevron-left': '<path d="m15 18-6-6 6-6"/>',
    'chevron-down': '<path d="m6 9 6 6 6-6"/>',
    'arrow-right': '<path d="M5 12h14M13 5l7 7-7 7"/>',
    'arrow-left': '<path d="M19 12H5M11 19l-7-7 7-7"/>',
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-7h-6v7H4a1 1 0 0 1-1-1z"/>',
    user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>',
    users: '<circle cx="9" cy="8" r="4"/><path d="M2 21a7 7 0 0 1 14 0M16 3.5a4 4 0 0 1 0 9M22 21a7 7 0 0 0-4-6.3"/>',
    settings:
      '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>',
    bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9M10.3 21a1.9 1.9 0 0 0 3.4 0"/>',
    mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/>',
    lock: '<rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    edit: '<path d="M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    copy: '<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>',
    download: '<path d="M12 3v12M7 10l5 5 5-5M5 21h14"/>',
    upload: '<path d="M12 21V9M7 14l5-5 5 5M5 3h14"/>',
    filter: '<path d="M3 5h18l-7 8.5V20l-4-2v-4.5z"/>',
    more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
    menu: '<path d="M3 6h18M3 12h18M3 18h18"/>',
    calendar: '<rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4M8 2v4M3 10h18"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    card: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M2 10h20M6 15h4"/>',
    cart: '<circle cx="9" cy="20" r="1"/><circle cx="18" cy="20" r="1"/><path d="M2 3h3l2.7 12.4a1 1 0 0 0 1 .8h9.6a1 1 0 0 0 1-.8L21 7H6"/>',
    chart: '<path d="M3 3v18h18M7 15l4-4 3 3 6-6"/>',
    'bar-chart': '<path d="M12 20V10M18 20V4M6 20v-4"/>',
    file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
    play: '<path d="m7 4 13 8-13 8z"/>',
    star: '<path d="m12 3 2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>',
    heart: '<path d="M20.8 5.6a5.5 5.5 0 0 0-7.8 0L12 6.6l-1-1a5.5 5.5 0 1 0-7.8 7.8L12 22l8.8-8.6a5.5 5.5 0 0 0 0-7.8z"/>',
    message: '<path d="M21 12a8 8 0 0 1-11.6 7.1L3 21l1.9-6.4A8 8 0 1 1 21 12z"/>',
    send: '<path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/>',
    logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/>',
    alert: '<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0zM12 9v4M12 17h.01"/>',
    'check-circle': '<circle cx="12" cy="12" r="9"/><path d="m8 12 3 3 5-6"/>',
    zap: '<path d="M13 2 3 14h9l-1 8 10-12h-9z"/>',
    gift: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M12 8v13M19 12v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7M7.5 8a2.5 2.5 0 0 1 0-5C11 3 12 8 12 8s1-5 4.5-5a2.5 2.5 0 0 1 0 5"/>',
    book: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20V3H6.5A2.5 2.5 0 0 0 4 5.5z"/><path d="M4 19.5A2.5 2.5 0 0 0 6.5 22H20v-5"/>',
    globe: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18 14 14 0 0 1 0-18"/>',
    phone: '<rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/>',
    map: '<path d="M12 21s7-6.2 7-11.5A7 7 0 0 0 5 9.5C5 14.8 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/>',
    grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
    list: '<path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>',
    tag: '<path d="M20.6 13.4 13.4 20.6a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8z"/><circle cx="7.5" cy="7.5" r="1"/>',
    shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    rocket:
      '<path d="M4.5 16.5c-1.5 1.3-2 5-2 5s3.7-.5 5-2c.7-.8.7-2.1-.1-2.9a2.2 2.2 0 0 0-2.9-.1zM12 15l-3-3a22 22 0 0 1 2-3.9A12.9 12.9 0 0 1 22 2c0 2.7-.8 7.5-6 11a22.4 22.4 0 0 1-4 2z"/><path d="M9 12H4s.6-3 2-4c1.6-1.1 5 0 5 0M12 15v5s3-.6 4-2c1.1-1.6 0-5 0-5"/>',
  };

  function icon(name) {
    var p = ICONS[name] || ICONS.info;
    return '<svg class="ic" viewBox="0 0 24 24" aria-hidden="true">' + p + '</svg>';
  }
  function paintIcons(root) {
    (root || document).querySelectorAll('i[data-icon]').forEach(function (el) {
      var s = document.createElement('span');
      s.innerHTML = icon(el.getAttribute('data-icon'));
      var svg = s.firstChild;
      if (el.style.cssText) svg.style.cssText = el.style.cssText;
      if (el.className) svg.setAttribute('class', 'ic ' + el.className);
      el.replaceWith(svg);
    });
  }

  // ——— Экраны ———
  var trail = [];
  function screens() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-screen]'));
  }
  function show(id, push) {
    var all = screens();
    if (!all.length) return;
    var to = all.find(function (s) {
      return s.getAttribute('data-screen') === id;
    });
    if (!to) {
      toast('Экрана «' + id + '» в прототипе нет');
      return;
    }
    var cur = all.find(function (s) {
      return s.classList.contains('pf-on');
    });
    if (cur === to) return;
    if (cur && push !== false) trail.push(cur.getAttribute('data-screen'));
    all.forEach(function (s) {
      s.classList.toggle('pf-on', s === to);
    });
    // Пункты меню, ведущие на этот экран, — выбраны.
    document.querySelectorAll('.nav [data-go], .tabbar [data-go]').forEach(function (a) {
      a.classList.toggle('active', a.getAttribute('data-go') === id);
    });
    try {
      history.replaceState(null, '', '#' + id);
    } catch (e) {
      /* песочница без адреса */
    }
    window.scrollTo(0, 0);
  }
  function go(id) {
    if (id === 'back') {
      var prev = trail.pop();
      if (prev) show(prev, false);
      return;
    }
    show(id, true);
  }

  // ——— Уведомления ———
  function toast(text, ok) {
    var box = document.querySelector('.toasts');
    if (!box) {
      box = document.createElement('div');
      box.className = 'toasts';
      document.body.appendChild(box);
    }
    var t = document.createElement('div');
    t.className = 'toast';
    t.innerHTML = (ok === false ? icon('info') : '<span class="ok">' + icon('check-circle') + '</span>') + '<span></span>';
    t.lastChild.textContent = text;
    box.appendChild(t);
    setTimeout(function () {
      t.style.transition = 'opacity .2s';
      t.style.opacity = '0';
      setTimeout(function () {
        t.remove();
      }, 220);
    }, 2600);
  }

  // ——— Графики ———
  function paintCharts(root) {
    (root || document).querySelectorAll('.chart[data-values]').forEach(function (el) {
      var vals = el
        .getAttribute('data-values')
        .split(',')
        .map(function (v) {
          return parseFloat(v) || 0;
        });
      var labels = (el.getAttribute('data-labels') || '').split(',');
      var max = Math.max.apply(null, vals.concat([1]));
      if (el.classList.contains('line')) {
        var w = 100,
          h = 40,
          step = vals.length > 1 ? w / (vals.length - 1) : w;
        var pts = vals.map(function (v, i) {
          return [i * step, h - (v / max) * (h - 4) - 2];
        });
        var d = pts
          .map(function (p, i) {
            return (i ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2);
          })
          .join(' ');
        el.innerHTML =
          '<svg viewBox="0 0 100 40" preserveAspectRatio="none"><path d="' +
          d +
          ' L100 40 L0 40 Z" fill="var(--accent)" opacity=".12"/><path d="' +
          d +
          '" fill="none" stroke="var(--accent)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>';
        return;
      }
      el.innerHTML = vals
        .map(function (v, i) {
          return (
            '<div class="bar" title="' +
            (labels[i] ? labels[i] + ': ' : '') +
            v +
            '"><span style="height:' +
            Math.max(2, (v / max) * 100) +
            '%"></span>' +
            (labels[i] ? '<small>' + labels[i] + '</small>' : '') +
            '</div>'
          );
        })
        .join('');
    });
  }

  // ——— Клики ———
  function act(el, fn) {
    var ms = parseInt(el.getAttribute('data-loading'), 10);
    if (!ms) return fn();
    el.classList.add('loading');
    setTimeout(function () {
      el.classList.remove('loading');
      fn();
    }, ms);
  }
  document.addEventListener('click', function (e) {
    var t =
      e.target.closest &&
      e.target.closest('[data-go],[data-open],[data-close],[data-tab],[data-toggle],[data-toast],[data-theme-toggle],[data-active]');
    if (!t || t.tagName === 'FORM') return;
    // Выбор в группе: .nav, .tabbar, .segmented — подсветка нажатого.
    var group = t.closest('.nav, .tabbar, .segmented');
    if (group && t.parentElement && (t.hasAttribute('data-active') || t.hasAttribute('data-go') || group.classList.contains('segmented'))) {
      group.querySelectorAll('.active').forEach(function (a) {
        a.classList.remove('active');
      });
      t.classList.add('active');
    }
    if (t.hasAttribute('data-tab')) {
      var box = t.closest('[data-tabs]') || document;
      var name = t.getAttribute('data-tab');
      box.querySelectorAll('[data-tab]').forEach(function (b) {
        if ((b.closest('[data-tabs]') || document) === box) b.classList.toggle('active', b === t);
      });
      box.querySelectorAll('[data-panel]').forEach(function (p) {
        if ((p.closest('[data-tabs]') || document) === box) p.hidden = p.getAttribute('data-panel') !== name;
      });
    }
    if (t.hasAttribute('data-close')) {
      var d = t.closest('dialog');
      if (d) d.close();
    }
    if (t.tagName === 'A' && (t.hasAttribute('data-go') || t.hasAttribute('data-open'))) e.preventDefault();
    act(t, function () {
      if (t.hasAttribute('data-open')) {
        var dlg = document.getElementById(t.getAttribute('data-open'));
        if (dlg && dlg.showModal) {
          paintIcons(dlg);
          dlg.showModal();
        } else if (dlg) dlg.hidden = false;
      }
      if (t.hasAttribute('data-toggle')) {
        var x = document.getElementById(t.getAttribute('data-toggle'));
        if (x) x.hidden = !x.hidden;
      }
      if (t.hasAttribute('data-theme-toggle')) {
        var r = document.documentElement;
        r.setAttribute('data-theme', r.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
      }
      if (t.hasAttribute('data-go')) {
        var dd = t.closest('dialog');
        if (dd) dd.close();
        go(t.getAttribute('data-go'));
      }
      if (t.hasAttribute('data-toast')) toast(t.getAttribute('data-toast'));
    });
  });
  // Поле с ошибкой — подсветка уходит, как только его поправили.
  document.addEventListener('input', function (e) {
    var f = e.target.closest && e.target.closest('.field.invalid');
    if (f) f.classList.remove('invalid');
    if (e.target.type === 'checkbox' || e.target.type === 'radio') {
      var c = e.target.closest('.field');
      if (c) c.classList.remove('invalid');
    }
  });
  // Модалка закрывается кликом по фону.
  document.addEventListener('click', function (e) {
    if (e.target.tagName === 'DIALOG') {
      var r = e.target.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) e.target.close();
    }
  });
  // Формы: проверка обязательных полей, потом data-go / data-toast.
  document.addEventListener(
    'submit',
    function (e) {
      var f = e.target;
      e.preventDefault();
      var bad = false;
      f.querySelectorAll('[required]').forEach(function (inp) {
        var field = inp.closest('.field');
        var empty = inp.type === 'checkbox' ? !inp.checked : !String(inp.value || '').trim();
        if (field) {
          field.classList.toggle('invalid', empty);
          if (empty && !field.querySelector('.error-text')) {
            var msg = document.createElement('span');
            msg.className = 'error-text pf-auto';
            msg.textContent = inp.getAttribute('data-error') || 'Обязательное поле';
            field.appendChild(msg);
          }
        }
        if (empty && !bad) inp.focus();
        if (empty) bad = true;
      });
      if (bad) return;
      var btn = f.querySelector('[type=submit]') || f;
      act(btn.hasAttribute('data-loading') ? btn : f, function () {
        if (f.hasAttribute('data-toast')) toast(f.getAttribute('data-toast'));
        var dd = f.closest('dialog');
        if (dd) dd.close();
        if (f.hasAttribute('data-go')) go(f.getAttribute('data-go'));
      });
    },
    true,
  );

  // Меню на телефоне: боковая панель прячется — в верхней панели кнопка, которая её открывает.
  function burger() {
    var appEl = document.querySelector('.app');
    var bar = appEl && appEl.querySelector('.topbar');
    if (!bar || !appEl.querySelector('.sidebar') || bar.querySelector('.pf-burger')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'btn ghost icon pf-burger';
    b.setAttribute('aria-label', 'Меню');
    b.innerHTML = icon('menu');
    b.addEventListener('click', function (e) {
      e.stopPropagation();
      appEl.classList.toggle('pf-menu');
    });
    bar.insertBefore(b, bar.firstChild);
    document.addEventListener('click', function (e) {
      if (!appEl.classList.contains('pf-menu')) return;
      var inSide = e.target.closest('.sidebar');
      if (!inSide || e.target.closest('[data-go], a')) appEl.classList.remove('pf-menu');
    });
  }

  function start() {
    // Проверку обязательных полей делаем сами — с подсветкой поля, без всплывашки браузера.
    document.querySelectorAll('form').forEach(function (f) {
      f.noValidate = true;
    });
    burger();
    paintIcons();
    paintCharts();
    // Вкладки: первая выбрана, если не выбрано иное.
    document.querySelectorAll('[data-tabs]').forEach(function (box) {
      var on = box.querySelector('[data-tab].active') || box.querySelector('[data-tab]');
      if (on) on.click();
    });
    var all = screens();
    if (all.length) {
      var want = decodeURIComponent((location.hash || '').slice(1));
      var first =
        all.find(function (s) {
          return s.getAttribute('data-screen') === want;
        }) ||
        all.find(function (s) {
          return s.classList.contains('pf-on');
        }) ||
        all[0];
      all.forEach(function (s) {
        s.classList.remove('pf-on');
      });
      show(first.getAttribute('data-screen'), false);
    }
  }
  window.pf = { go: go, toast: toast, icon: icon, refresh: start };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
