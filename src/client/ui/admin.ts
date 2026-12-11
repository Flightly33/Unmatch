// Admin panel: fly and auto goal. Opened by typing the secret word during a match.
// Offline the cheats apply straight to your player; online the app sends them to the server,
// which only honours admin accounts (ADMIN_USERS) and tells everyone in the room.

export interface Cheats {
  fly: boolean;
  goal: boolean;
}

/** Typing this during a match opens (or closes) the panel. */
export const ADMIN_WORD = 'ender';

/** Feeds typed letters; true when the last letters spell `word`. */
export class SecretWord {
  private buf = '';
  constructor(private readonly word: string) {}

  push(key: string): boolean {
    if (key.length !== 1) return false;
    this.buf = (this.buf + key.toLowerCase()).slice(-this.word.length);
    if (this.buf !== this.word) return false;
    this.buf = '';
    return true;
  }
}

export class AdminPanel {
  readonly root: HTMLElement;
  readonly state: Cheats = { fly: false, goal: false };
  private readonly note: HTMLElement;
  private readonly buttons = new Map<keyof Cheats, HTMLButtonElement>();

  constructor(
    parent: HTMLElement,
    private readonly onChange: (c: Cheats) => void,
  ) {
    this.root = document.createElement('div');
    this.root.className = 'admin-panel';
    this.root.style.display = 'none';
    const head = document.createElement('div');
    head.className = 'admin-head';
    head.textContent = 'ADMIN';
    const close = document.createElement('button');
    close.className = 'admin-close';
    close.textContent = '×';
    close.setAttribute('aria-label', 'Close admin panel');
    close.addEventListener('click', () => this.setOpen(false));
    head.append(close);
    this.root.append(head);
    for (const [key, label, help] of [
      ['fly', 'Fly', 'Hold Jump to rise, Stance to sink, Sprint to go faster'],
      ['goal', 'Auto goal', 'Every shot goes in, through the keeper'],
    ] as const) {
      const b = document.createElement('button');
      b.className = 'admin-toggle';
      b.innerHTML = `<b>${label}</b><small>${help}</small><span class="admin-state">OFF</span>`;
      b.addEventListener('click', () => this.set(key, !this.state[key]));
      this.root.append(b);
      this.buttons.set(key, b);
    }
    this.note = document.createElement('div');
    this.note.className = 'admin-note';
    this.root.append(this.note);
    // Clicks here must not reach the game (pointer lock, shooting).
    for (const t of ['pointerdown', 'mousedown', 'click'] as const) this.root.addEventListener(t, (e) => e.stopPropagation());
    parent.append(this.root);
  }

  get open(): boolean {
    return this.root.style.display !== 'none';
  }

  setOpen(on: boolean): void {
    this.root.style.display = on ? '' : 'none';
  }

  setNote(text: string): void {
    this.note.textContent = text;
  }

  set(key: keyof Cheats, on: boolean): void {
    this.state[key] = on;
    const b = this.buttons.get(key)!;
    b.classList.toggle('on', on);
    b.querySelector('.admin-state')!.textContent = on ? 'ON' : 'OFF';
    this.onChange({ ...this.state });
  }
}
