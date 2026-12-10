// Short notices at the top of the screen ("Ann joined", "Ben left · bot takes over").
// Lives outside the HUD so it also shows over the menus and the room lobby.

import { h } from './dom';

export class Toasts {
  private readonly root: HTMLElement;

  constructor(parent: HTMLElement) {
    this.root = h('div', { id: 'toasts', 'aria-live': 'polite' });
    parent.append(this.root);
  }

  show(text: string, ms = 3200): void {
    const el = h('div', { class: 'toast' }, text);
    this.root.append(el);
    while (this.root.children.length > 4) this.root.firstElementChild?.remove();
    setTimeout(() => el.classList.add('out'), ms);
    setTimeout(() => el.remove(), ms + 450);
  }
}
