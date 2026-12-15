const params = new URLSearchParams(location.search);
const variant = params.get('variant') ?? 'correct';
const delay = params.get('delay') === 'true' ? 75 : 0;
const trigger = document.querySelector('#menu-trigger');
const menu = document.querySelector('#actions-menu');
const item = document.querySelector('#open-dialog');
const dialog = document.querySelector('#editor');
const after = document.querySelector('#after');
document.querySelector('#variant').textContent = `Fixture variant: ${variant}`;

function hideMenu() {
  menu.hidden = true;
  trigger.setAttribute('aria-expanded', 'false');
}

function openMenu() {
  menu.hidden = false;
  trigger.setAttribute('aria-expanded', 'true');
  item.focus();
}

trigger.addEventListener('click', () => {
  if (menu.hidden) openMenu();
  else { hideMenu(); trigger.focus(); }
});
trigger.addEventListener('keydown', event => {
  if (event.key === 'ArrowDown') { event.preventDefault(); openMenu(); }
});
menu.addEventListener('keydown', event => {
  if (event.key === 'Escape') { event.preventDefault(); hideMenu(); trigger.focus(); }
});
item.addEventListener('click', () => {
  hideMenu();
  dialog.showModal();
});

function closeDialog() {
  dialog.close();
  // The menu item that opened the dialog is now hidden. Restore its trigger.
  if (variant === 'lost-focus') {
    document.activeElement?.blur();
  } else if (variant === 'wrong-target') {
    after.focus();
  } else if (delay) {
    setTimeout(() => trigger.focus(), delay);
  } else {
    trigger.focus();
  }
}
dialog.addEventListener('cancel', event => { event.preventDefault(); closeDialog(); });
document.querySelector('#close-dialog').addEventListener('click', closeDialog);
