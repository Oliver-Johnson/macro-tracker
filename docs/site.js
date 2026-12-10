// Macrolog docs: the Guides menu in the shared header (see site.css).
// In the HTML the menu is a <details> list of links, so the guides can be reached with no
// script at all. This turns it into a button (aria-expanded, aria-controls) that opens the same
// list as a dropdown. Escape closes it and puts focus back on the button; a click or tap outside
// it, or moving focus out of it, closes it too.
(function () {
  'use strict';

  // Mark the page you are on, in the menu and the header
  var here = location.pathname.split('/').pop() || 'index.html';
  var links = document.querySelectorAll('.site-menu__link, .site-nav__link');
  for (var i = 0; i < links.length; i++) {
    if (links[i].getAttribute('href') === here) links[i].setAttribute('aria-current', 'page');
  }

  var details = document.querySelector('details.site-menu');
  if (!details) return;
  var summary = details.querySelector('summary');
  var panel = details.querySelector('.site-menu__panel');
  if (!summary || !panel || !panel.id) return;

  var menu = document.createElement('div');
  menu.className = details.className;
  var button = document.createElement('button');
  button.type = 'button';
  button.className = summary.className;
  button.textContent = summary.textContent;
  button.setAttribute('aria-expanded', 'false');
  button.setAttribute('aria-controls', panel.id);
  panel.hidden = true;
  menu.appendChild(button);
  menu.appendChild(panel);
  details.parentNode.replaceChild(menu, details);

  function isOpen() { return button.getAttribute('aria-expanded') === 'true'; }
  function open() {
    panel.hidden = false;
    button.setAttribute('aria-expanded', 'true');
  }
  function close(focusButton) {
    if (!isOpen()) return;
    panel.hidden = true;
    button.setAttribute('aria-expanded', 'false');
    if (focusButton) button.focus();
  }

  button.addEventListener('click', function () {
    if (isOpen()) close(false); else open();
  });
  document.addEventListener('keydown', function (e) {
    if ((e.key === 'Escape' || e.key === 'Esc') && isOpen()) {
      e.preventDefault();
      close(true);
    }
  });
  // pointerdown rather than click: Safari on iPhone sends no click for a tap on plain text
  document.addEventListener('pointerdown', function (e) {
    if (isOpen() && !menu.contains(e.target)) close(false);
  });
  menu.addEventListener('focusout', function (e) {
    if (isOpen() && e.relatedTarget && !menu.contains(e.relatedTarget)) close(false);
  });
})();
