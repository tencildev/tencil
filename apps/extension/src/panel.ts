import type { PanelAction, PanelView } from './relay.ts';

/**
 * The relay's panel: signing in to Tencil Cloud and saying which repository and branch
 * a site is built from. It sits in the page, in a closed shadow root made in the
 * extension's own world, so the page can cover or remove it but not read it: the user's
 * repositories and branches are in here. It only acts on events the browser vouches for
 * (`isTrusted`), so a page can't click through it either.
 */

const styles = /* css */ `
/* The page can style the host from outside. Not past this. */
:host { all: initial !important; }
* { box-sizing: border-box; }
.panel {
  --surface: #fff; --text: hsl(60 4% 5%); --muted: hsl(105 2% 40%); --line: hsl(90 2% 89%);
  --hover: hsl(120 2% 94%); --accent: hsl(214 67% 51%); --accent-soft: hsl(214 67% 51% / 0.12);
  --accent-text: hsl(214 58% 32%); --error: #d93036; --warn-soft: hsl(38 92% 50% / 0.14);
  position: fixed; right: 16px; bottom: 16px; z-index: 2147483647;
  display: flex; flex-direction: column; width: 320px; max-width: calc(100vw - 32px);
  max-height: calc(100vh - 32px); overflow: hidden; border-radius: 14px;
  background: var(--surface); color: var(--text); color-scheme: light;
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.06), 0 4px 8px -2px rgba(0, 0, 0, 0.06),
    0 16px 40px -8px rgba(0, 0, 0, 0.16);
  /* Only fonts a page can't define: a font of its own would tell it which letters are drawn. */
  font: 13px/1.5 system-ui, sans-serif;
  -webkit-font-smoothing: antialiased; overscroll-behavior: contain; user-select: none;
}
@media (prefers-color-scheme: dark) {
  .panel {
    --surface: hsl(90 2% 10%); --text: hsl(120 4% 96%); --muted: hsl(105 2% 64%);
    --line: hsl(100 2% 21%); --hover: hsl(90 2% 15%); --accent-soft: hsl(214 67% 51% / 0.2);
    --accent-text: hsl(214 67% 69%); --error: #ff6369; --warn-soft: hsl(38 92% 50% / 0.16);
    color-scheme: dark;
    box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.06), 0 16px 40px -8px rgba(0, 0, 0, 0.6);
  }
}
button, input { font: inherit; color: inherit; }
button { margin: 0; border: 0; background: none; cursor: pointer; }
button:disabled { cursor: default; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.head {
  flex: none; display: flex; align-items: center; justify-content: space-between;
  padding: 10px 10px 10px 14px; border-bottom: 1px solid var(--line);
}
.brand { font-size: 12px; font-weight: 600; color: var(--muted); }
.close {
  display: grid; place-items: center; width: 24px; height: 24px; padding: 0;
  border-radius: 7px; color: var(--muted); font-size: 16px; line-height: 1;
}
.close:hover { background: var(--hover); color: var(--text); }
.body { display: grid; gap: 10px; min-height: 0; padding: 14px; overflow-y: auto; }
.title { margin: 0; font-size: 14px; font-weight: 600; line-height: 1.35; }
.text { margin: 0; overflow-wrap: anywhere; }
.muted { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.notice {
  margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--warn-soft);
  font-size: 12px; line-height: 1.4; overflow-wrap: anywhere;
}
.error { margin: 0; color: var(--error); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.primary {
  justify-self: start; padding: 6px 12px; border-radius: 8px; font-weight: 500;
  background: var(--accent); color: #fff;
}
.primary:hover { filter: brightness(1.08); }
.link {
  justify-self: start; padding: 0; color: var(--accent-text); font-size: 12px; text-align: left;
}
.link:hover { text-decoration: underline; }
.search {
  width: 100%; padding: 6px 10px; border: 0; border-radius: 8px; outline: none;
  background: var(--surface); box-shadow: 0 0 0 1px var(--line);
}
.search::placeholder { color: var(--muted); }
.search:focus { box-shadow: 0 0 0 1.5px var(--accent); }
.list {
  display: grid; gap: 2px; max-height: 196px; padding: 4px; overflow-y: auto;
  border-radius: 10px; box-shadow: 0 0 0 1px var(--line); overscroll-behavior: contain;
  scrollbar-width: thin;
}
.list .muted { margin: 6px 8px; }
.row {
  display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 8px;
  border-radius: 8px; text-align: left;
}
.row:hover:not(:disabled) { background: var(--hover); }
.row:focus-visible { outline-offset: -2px; }
.row.selected { background: var(--accent-soft); color: var(--accent-text); }
.row:disabled { opacity: 0.5; }
.row.busy { opacity: 1; }
.name { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
[data-text]::before { content: attr(data-text); }
.tag {
  flex: none; padding: 0 6px; border-radius: 999px; box-shadow: inset 0 0 0 1px var(--line);
  color: var(--muted); font-size: 11px; font-weight: 500;
}
.spinner {
  flex: none; width: 12px; height: 12px; border-radius: 50%;
  border: 2px solid var(--line); border-top-color: var(--accent);
  animation: spin 700ms linear infinite;
}
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinner { animation-duration: 2s; } }
`;

type Children = Array<Node | string | false | undefined>;

function el<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    ...children: Children
): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    node.className = className;
    node.append(...children.filter(child => child !== false && child !== undefined));
    return node;
}

/**
 * Text the page must not learn: repository and branch names, and whatever Tencil Cloud
 * wrote about them. A closed shadow root hides its nodes, not its text: the page can
 * still search the document for a word (`window.find`) or select everything and read the
 * selection. So this text is no text node at all. CSS draws it from an attribute, which
 * the browser neither searches nor selects, and the panel as a whole can't be selected.
 */
function drawn<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    className: string,
    text: string,
): HTMLElementTagNameMap[K] {
    const node = el(tag, className);
    node.dataset.text = text;
    return node;
}

/** A page can dispatch events of its own. Only the user's count. */
function trusted<E extends Event>(run: (event: E) => void): (event: E) => void {
    return event => {
        if (event.isTrusted) run(event);
    };
}

function button(className: string, label: Children[number], run: () => void): HTMLButtonElement {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', trusted(run));
    return node;
}

export interface Panel {
    /** Draws `view`, or (null) takes the panel off the page. */
    show(view: PanelView | null): void;
}

export function createPanel(act: (action: PanelAction) => void): Panel {
    const host = document.createElement('tencil-cloud-panel');
    const root = host.attachShadow({ mode: 'closed' });
    // A constructed sheet, not a <style>: the page's `style-src` has no say over it.
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    root.adoptedStyleSheets = [sheet];
    const body = el('div', 'body');
    const close = button('close', '×', () => act({ kind: 'close' }));
    close.setAttribute('aria-label', 'Close');
    const panel = el(
        'div',
        'panel',
        el('div', 'head', el('span', 'brand', 'Tencil Cloud'), close),
        body,
    );
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'Tencil Cloud');
    root.append(panel);

    /** What's typed in the search box, kept while the same list is drawn again. */
    let typed = '';
    let typedFor = '';
    /** What Enter in the search box picks. */
    let enter: (() => void) | undefined;

    // Keys typed here belong to the panel. The overlay and the page listen on `window`
    // and see the panel's host, not the field in it, so "c" would start a comment.
    // Anything that listened before the relay arrived still hears them.
    const keepKey = (event: KeyboardEvent): void => {
        if (!event.composedPath().includes(host)) return;
        event.stopImmediatePropagation();
        if (!event.isTrusted || event.type !== 'keydown' || event.key !== 'Enter') return;
        if (root.activeElement instanceof HTMLInputElement) enter?.();
    };
    for (const type of ['keydown', 'keyup', 'keypress'] as const) {
        window.addEventListener(type, keepKey, true);
    }

    /** A search box over a list that `fill` draws again on every keystroke. */
    function searchable(key: string, placeholder: string, fill: (text: string) => Node[]): Node[] {
        if (typedFor !== key) typed = '';
        typedFor = key;
        const input = el('input', 'search');
        input.type = 'text';
        input.placeholder = placeholder;
        input.setAttribute('aria-label', placeholder);
        input.autocomplete = 'off';
        input.spellcheck = false;
        input.value = typed;
        const list = el('div', 'list');
        const draw = () => list.replaceChildren(...fill(typed.trim()));
        input.addEventListener(
            'input',
            trusted(() => {
                typed = input.value;
                draw();
            }),
        );
        draw();
        return [input, list];
    }

    function row(
        name: string,
        options: { selected?: boolean; busy?: boolean; disabled?: boolean; tags?: string[] },
        run: () => void,
    ): HTMLButtonElement {
        const node = button(
            `row${options.selected ? ' selected' : ''}${options.busy ? ' busy' : ''}`,
            drawn('span', 'name', name),
            run,
        );
        for (const tag of options.tags ?? []) node.append(el('span', 'tag', tag));
        if (options.busy) node.append(el('span', 'spinner'));
        node.disabled = Boolean(options.disabled);
        return node;
    }

    function content(view: PanelView): Children {
        switch (view.step) {
            case 'sign-in': {
                const signIn = button('primary', 'Sign in with GitHub', () =>
                    act({ kind: 'sign-in' }),
                );
                const text =
                    view.state === 'waiting'
                        ? 'Finish signing in in the window that opened.'
                        : view.state === 'failed'
                          ? 'Sign-in did not finish. Try again.'
                          : (view.text ??
                            'Sign in with GitHub to change this site with Tencil Cloud.');
                return [
                    el('h2', 'title', 'Sign in to Tencil Cloud'),
                    el('p', view.state === 'failed' ? 'error' : 'text', text),
                    view.state !== 'waiting' && signIn,
                ];
            }
            case 'repository': {
                const title = el('h2', 'title', 'Which repository is this site?');
                const notice = view.notice && drawn('p', 'notice', view.notice);
                const note = view.note && el('p', 'muted', view.note);
                const install = () => act({ kind: 'install' });
                if (view.choices.length === 0) {
                    return [
                        title,
                        notice,
                        el(
                            'p',
                            'text',
                            'No repositories yet. Install the Tencil Cloud GitHub App on the repository this site is built from.',
                        ),
                        view.install && button('primary', 'Install on GitHub', install),
                        note,
                    ];
                }
                const busy = view.busy !== undefined;
                const ordered = [
                    ...view.choices.filter(choice => choice.root === view.selected),
                    ...view.choices.filter(choice => choice.root !== view.selected),
                ];
                const pick = (root: string) => () => act({ kind: 'repository', root });
                return [
                    title,
                    notice,
                    ...searchable('repository', 'Search repositories', text => {
                        const shown = ordered.filter(choice =>
                            choice.title.toLowerCase().includes(text.toLowerCase()),
                        );
                        enter = shown[0] && !busy ? pick(shown[0].root) : undefined;
                        if (shown.length === 0) return [el('p', 'muted', 'No repository matches.')];
                        return shown.map(choice =>
                            row(
                                choice.title,
                                {
                                    selected: choice.root === view.selected,
                                    busy: choice.root === view.busy,
                                    disabled: busy,
                                },
                                pick(choice.root),
                            ),
                        );
                    }),
                    view.install &&
                        button('link', 'Missing a repository? Add it on GitHub', install),
                    note,
                ];
            }
            case 'install':
                return [
                    el('p', 'text', 'Finish on GitHub, then come back here.'),
                    button('primary', 'Refresh', () => act({ kind: 'refresh' })),
                ];
            case 'branch': {
                const busy = view.busy !== undefined;
                const ordered = [
                    ...view.branches.filter(branch => branch.name === view.selected),
                    ...view.branches.filter(branch => branch.name !== view.selected),
                ];
                const pick = (name: string) => () => act({ kind: 'branch', name });
                const [input, list] = searchable(
                    `branch:${view.repo}`,
                    'Search or type a branch',
                    text => {
                        const shown = ordered.filter(branch =>
                            branch.name.toLowerCase().includes(text.toLowerCase()),
                        );
                        const rows: Node[] = shown.map(branch =>
                            row(
                                branch.name,
                                {
                                    selected: branch.name === view.selected,
                                    busy: branch.name === view.busy,
                                    disabled: busy,
                                    tags: [
                                        branch.name === view.defaultBranch && 'default',
                                        branch.protected && 'protected',
                                    ].filter(tag => tag !== false),
                                },
                                pick(branch.name),
                            ),
                        );
                        // A name that isn't in the list: one of a repository with more
                        // branches than fit, or one made since. Tencil Cloud checks it.
                        const typedName =
                            text !== '' &&
                            !view.branches.some(branch => branch.name === text) &&
                            (shown.length === 0 || view.truncated);
                        if (typedName) {
                            rows.push(
                                row(
                                    `Use branch ${text}`,
                                    { busy: text === view.busy, disabled: busy },
                                    pick(text),
                                ),
                            );
                        }
                        const first = shown[0]?.name ?? (typedName ? text : undefined);
                        enter = first !== undefined && !busy ? pick(first) : undefined;
                        return rows;
                    },
                );
                return [
                    el('h2', 'title', 'Which branch is this site built from?'),
                    drawn('p', 'muted', view.repo),
                    input,
                    view.error && drawn('p', 'error', view.error),
                    list,
                    view.truncated &&
                        el('p', 'muted', 'Showing 100 branches. Type the name of another one.'),
                    el('p', 'muted', 'Changes arrive as a pull request.'),
                    button('link', 'Pick another repository', () => act({ kind: 'back' })),
                ];
            }
            case 'error':
                return [
                    drawn('p', 'text', view.text),
                    view.action === 'install' &&
                        button('primary', 'Install on GitHub', () => act({ kind: 'install' })),
                    (view.action === 'retry' || view.action === 'reconnect') &&
                        button('primary', 'Try again', () => act({ kind: 'retry' })),
                    view.back &&
                        button('link', 'Pick another repository', () => act({ kind: 'back' })),
                ];
            case 'linked':
                return [drawn('p', 'text', view.text), view.note && el('p', 'muted', view.note)];
        }
    }

    return {
        show(view) {
            if (!view) {
                host.remove();
                return;
            }
            const searching = root.activeElement instanceof HTMLInputElement;
            enter = undefined;
            body.replaceChildren(
                ...content(view).filter(child => child !== false && child !== undefined),
            );
            // A page can take the host out of its document. It goes back in, last, on top.
            if (!host.isConnected) document.documentElement.append(host);
            if (searching) body.querySelector('input')?.focus();
        },
    };
}
