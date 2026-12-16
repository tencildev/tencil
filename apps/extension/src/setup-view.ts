import type { SetupAction, SetupView } from './relay.ts';

/**
 * What the popup under the toolbar button draws: signing in to Tencil Cloud, saying which
 * repository and branch a site is built from, confirming the link, and signing out. It is
 * a page of the extension's own, outside the tab, so no web page can read it, cover it,
 * restyle it or click in it. The user's repositories and branches are in here.
 */

const styles = /* css */ `
:root {
  --surface: #fff; --text: hsl(60 4% 5%); --muted: hsl(105 2% 40%); --line: hsl(90 2% 89%);
  --hover: hsl(120 2% 94%); --accent: hsl(214 67% 51%);
  --accent-text: hsl(214 58% 32%); --error: #d93036; --warn-soft: hsl(38 92% 50% / 0.14);
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root {
    --surface: hsl(90 2% 10%); --text: hsl(120 4% 96%); --muted: hsl(105 2% 64%);
    --line: hsl(100 2% 21%); --hover: hsl(90 2% 15%);
    --accent-text: hsl(214 67% 69%); --error: #ff6369; --warn-soft: hsl(38 92% 50% / 0.16);
    color-scheme: dark;
  }
}
* { box-sizing: border-box; }
/* Chrome sizes a popup to what is in it, up to 800 by 600. */
html { width: 400px; }
body {
  margin: 0;
  background: var(--surface); color: var(--text);
  font: 13px/1.5 system-ui, sans-serif; -webkit-font-smoothing: antialiased;
}
/* As tall as what it shows, and no taller than a popup gets: the head and foot stay, the body scrolls inside itself. */
.panel { display: flex; flex-direction: column; max-height: 600px; min-width: 0; }
button, input { font: inherit; color: inherit; }
button { margin: 0; border: 0; background: none; cursor: pointer; }
button:disabled { cursor: default; }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.head { flex: none; display: grid; gap: 2px; padding: 12px 16px; border-bottom: 1px solid var(--line); }
.brand { display: flex; align-items: center; gap: 8px; font-size: 14px; font-weight: 500; color: var(--text); }
.brand svg { flex: none; }
.site { margin: 0; font-size: 12px; line-height: 1.4; color: var(--muted); overflow-wrap: anywhere; }
.site strong { color: var(--text); font-weight: 600; }
.body {
  flex: 1; display: flex; flex-direction: column; gap: 10px; min-height: 0; padding: 16px;
  overflow-y: auto; overscroll-behavior: contain;
}
.body > * { flex: none; }
.foot { flex: none; padding: 10px 16px; border-top: 1px solid var(--line); }
.title { margin: 0; font-size: 15px; font-weight: 600; line-height: 1.35; overflow-wrap: anywhere; }
.text { margin: 0; overflow-wrap: anywhere; }
.waiting { display: flex; align-items: center; gap: 8px; color: var(--muted); }
.muted { margin: 0; color: var(--muted); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.notice {
  margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--warn-soft);
  font-size: 12px; line-height: 1.4; overflow-wrap: anywhere;
}
.error { margin: 0; color: var(--error); font-size: 12px; line-height: 1.4; overflow-wrap: anywhere; }
.actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.primary, .secondary { padding: 6px 12px; border-radius: 8px; font-weight: 500; }
.primary {
  align-self: flex-start; display: inline-flex; align-items: center; gap: 6px;
  background: var(--accent); color: #fff;
}
/* On the accent colour the spinner's own colours would not show. */
.primary .spinner { border-color: rgb(255 255 255 / 0.4); border-top-color: #fff; }
.primary:hover:not(:disabled) { filter: brightness(1.08); }
.primary:disabled { opacity: 0.6; }
.secondary { box-shadow: inset 0 0 0 1px var(--line); }
.secondary:hover:not(:disabled) { background: var(--hover); }
.secondary:disabled { opacity: 0.5; }
.link { align-self: flex-start; padding: 0; color: var(--accent-text); font-size: 12px; text-align: left; }
.link:hover { text-decoration: underline; }
/* The other way to use Tencil, under the one this popup is for. */
.or { display: grid; gap: 4px; margin-top: 2px; padding-top: 12px; border-top: 1px solid var(--line); }
.command {
  margin: 0; padding: 8px 10px; border-radius: 8px; background: var(--hover);
  font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
  overflow-wrap: anywhere; user-select: all;
}
.search {
  width: 100%; padding: 6px 10px; border: 0; border-radius: 8px; outline: none;
  background: var(--surface); box-shadow: 0 0 0 1px var(--line);
}
.search::placeholder { color: var(--muted); }
.search:focus { box-shadow: 0 0 0 1.5px var(--accent); }
/* Takes the room that is left and scrolls. Where there is too little for that, the body does. */
.body > .list {
  flex: 0 1 auto; display: grid; align-content: start; gap: 2px; min-height: 76px; padding: 4px;
  overflow-y: auto; border-radius: 10px; box-shadow: 0 0 0 1px var(--line);
  overscroll-behavior: contain; scrollbar-width: thin;
}
.list .muted { margin: 6px 8px; }
.row {
  display: flex; align-items: center; gap: 6px; width: 100%; padding: 6px 8px;
  border-radius: 8px; text-align: left;
}
.row:hover:not(:disabled) { background: var(--hover); }
.row:focus-visible { outline-offset: -2px; }
/* The one the list starts on, or the one linked now: filled, so nobody has to look for it. */
.row.selected, .row.selected:hover:not(:disabled) { background: var(--accent); color: #fff; }
.row.selected:hover:not(:disabled) { filter: brightness(1.08); }
.row.selected .name { font-weight: 600; }
.row.selected .tag { color: #fff; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 0.55); }
.row.selected .spinner { border-color: rgb(255 255 255 / 0.4); border-top-color: #fff; }
.row.selected:focus-visible { outline-offset: 2px; }
.row:disabled { opacity: 0.5; }
.row.busy { opacity: 1; }
.name { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 500; }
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

/** Tencil's mark, as the overlay's settings show it next to their title. */
function logo(): SVGSVGElement {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('width', '18');
    svg.setAttribute('height', '18');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute(
        'd',
        'M80 0C106.51 0 128 21.4903 128 48V80C128 106.51 106.51 128 80 128H4C1.79086 128 0 126.209 0 124V48C0 21.4903 21.4903 0 48 0H80ZM102.06 31.19A4 4 0 0 0 96.81 25.94L17.67 59.86A4 4 0 0 0 17.98 67.33L48.1 77.37A4 4 0 0 1 50.63 79.9L60.67 110.02A4 4 0 0 0 68.14 110.33Z',
    );
    path.setAttribute('transform', 'translate(3 3) scale(0.140625)');
    path.setAttribute('fill', '#3b62ff');
    path.setAttribute('fill-rule', 'evenodd');
    svg.append(path);
    return svg;
}

function button(className: string, label: Children[number], run: () => void): HTMLButtonElement {
    const node = el('button', className, label);
    node.type = 'button';
    node.addEventListener('click', run);
    return node;
}

/**
 * What the user can do in the popup. The service worker signs in and out and turns
 * Tencil off itself, on these clicks and on nothing a page says; the rest goes to the relay.
 */
export type PopupAction =
    | Exclude<SetupAction, { kind: 'signed-in' | 'signed-out' | 'open' | 'close' }>
    | { kind: 'sign-out' }
    /** The sign-in this popup asked for never got an answer: the service worker was stopped. */
    | { kind: 'sign-in-lost' }
    /** "Use this computer instead": the daemon's overlay, where a daemon runs. */
    | { kind: 'local' }
    /** Open Tencil Cloud in a tab: where the user signs out of an account that can't be used here. */
    | { kind: 'cloud' }
    | { kind: 'off' };

/**
 * What came of "Use this computer instead". `no-daemon`: Tencil does not run on this
 * computer. `failed`: it runs, and its overlay could not go into the page.
 */
export type LocalAnswer = 'ok' | 'no-daemon' | 'failed';

/** The tab this popup belongs to, as the service worker knows it: never as a page says. */
export interface Site {
    /** `https://shop.example` */
    origin: string;
    /** `shop.example` */
    host: string;
    /** The daemon's overlay is on this page already: Tencil Cloud is its switch away. */
    beside: boolean;
}

/**
 * The popup's own, which no relay asks for. `connecting`: the tab's relay has nothing to
 * show yet. `local`: the user would rather use Tencil on this computer.
 */
export type PopupView =
    | SetupView
    | { step: 'connecting' }
    | { step: 'local'; state: 'checking' | Exclude<LocalAnswer, 'ok'> };

export interface Setup {
    show(view: PopupView): void;
}

export function createSetup(
    parent: HTMLElement,
    site: Site,
    act: (action: PopupAction) => void,
    /** Moves this tab to Tencil on this computer, if it runs there. */
    useLocal: () => Promise<LocalAnswer>,
): Setup {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(styles);
    document.adoptedStyleSheets = [sheet];
    const body = el('main', 'body');
    const panel = el(
        'div',
        'panel',
        el(
            'header',
            'head',
            el('span', 'brand', logo(), 'Tencil Cloud'),
            // Always there: the user sees which site every choice in here is about.
            el('p', 'site', 'This site: ', el('strong', '', site.origin)),
        ),
        body,
        el(
            'footer',
            'foot',
            button('link', 'Turn off Tencil for this site', () => act({ kind: 'off' })),
        ),
    );
    parent.replaceChildren(panel);

    /**
     * Chrome makes a popup no taller than the browser window has room for, which can be
     * less than the styles count on. What is in it then keeps to that: the page never
     * scrolls, the body does, and the head and foot stay in view. Only once Chrome has
     * sized the popup: before that, a popup that is still to grow looks too small as well.
     */
    window.addEventListener('resize', () => {
        if (document.documentElement.scrollHeight > window.innerHeight + 1) {
            panel.style.maxHeight = `${window.innerHeight}px`;
        }
    });

    /** What's typed in the search box, kept while the same list is drawn again. */
    let typed = '';
    let typedFor = '';

    /** A search box over a list that `fill` draws again on every keystroke. */
    function searchable(
        key: string,
        placeholder: string,
        fill: (text: string) => { rows: Node[]; enter?: () => void },
    ): [HTMLInputElement, HTMLDivElement] {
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
        /** What Enter picks: the first row. */
        let enter: (() => void) | undefined;
        const draw = () => {
            const filled = fill(typed.trim());
            enter = filled.enter;
            list.replaceChildren(...filled.rows);
        };
        input.addEventListener('input', () => {
            typed = input.value;
            draw();
        });
        input.addEventListener('keydown', event => {
            if (event.key === 'Enter') enter?.();
        });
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
            el('span', 'name', name),
            run,
        );
        for (const tag of options.tags ?? []) node.append(el('span', 'tag', tag));
        if (options.busy) node.append(el('span', 'spinner'));
        node.disabled = Boolean(options.disabled);
        return node;
    }

    /** What the relay wants shown, kept while the popup shows something of its own. */
    let latest: PopupView = { step: 'connecting' };
    /** The user asked for this computer: shown until they go back, whatever the relay says. */
    let local: Extract<PopupView, { step: 'local' }> | undefined;

    async function tryLocal(): Promise<void> {
        local = { step: 'local', state: 'checking' };
        draw(local);
        const answer = await useLocal();
        // It worked: the service worker closes this popup, and the daemon's overlay is on.
        if (answer === 'ok' || !local) return;
        local = { step: 'local', state: answer };
        draw(local);
    }

    function content(view: PopupView): Children {
        switch (view.step) {
            case 'connecting':
                return [
                    el('p', 'text waiting', el('span', 'spinner'), 'Connecting to Tencil Cloud…'),
                ];
            case 'local': {
                if (view.state === 'checking') {
                    return [
                        el(
                            'p',
                            'text waiting',
                            el('span', 'spinner'),
                            'Looking for Tencil on this computer…',
                        ),
                    ];
                }
                const back = button('secondary', 'Back', () => {
                    local = undefined;
                    draw(latest);
                });
                const again = button('primary', 'Try again', () => void tryLocal());
                if (view.state === 'failed') {
                    return [
                        el('h1', 'title', 'Tencil could not load into this page'),
                        el(
                            'p',
                            'text',
                            'Tencil runs on this computer, but this page did not take it. Reload the page and click the Tencil button again.',
                        ),
                        el('div', 'actions', again, back),
                    ];
                }
                return [
                    el('h1', 'title', "Tencil isn't running on this computer"),
                    el('p', 'text', 'Start it in a terminal, then try again:'),
                    // The machine's part alone: `npx tencil` would also add Tencil to the
                    // code of whatever folder it runs in, which the extension is there to spare.
                    el('pre', 'command', 'npx tencil setup'),
                    el(
                        'p',
                        'muted',
                        'It sets up this computer once and starts Tencil. Changes then go to the files here, with your own coding agent.',
                    ),
                    el('div', 'actions', again, back),
                ];
            }
            case 'sign-in': {
                const signIn = button('primary', 'Sign in with GitHub', () =>
                    act({ kind: 'sign-in' }),
                );
                const text =
                    view.state === 'waiting'
                        ? 'Finish signing in in the window that opened.'
                        : view.state === 'failed'
                          ? (view.error ?? 'Sign-in did not finish. Try again.')
                          : (view.text ??
                            'Sign in with GitHub to change this site with Tencil Cloud.');
                return [
                    el('h1', 'title', 'Sign in to Tencil Cloud'),
                    el('p', view.state === 'failed' ? 'error' : 'text', text),
                    view.state !== 'waiting' && signIn,
                    // Why it failed can be the account that is signed in there.
                    view.state === 'failed' &&
                        button('link', 'Open Tencil Cloud', () => act({ kind: 'cloud' })),
                    // The other choice, for whoever has the code on this computer. Beside
                    // a daemon it is on already.
                    view.state !== 'waiting' &&
                        !site.beside &&
                        el(
                            'div',
                            'or',
                            el(
                                'p',
                                'muted',
                                'Or change the files on this computer, with your own coding agent.',
                            ),
                            button('link', 'Use this computer instead', () => void tryLocal()),
                        ),
                ];
            }
            case 'repository': {
                const title = el('h1', 'title', 'Project repository');
                const notice = view.notice && el('p', 'notice', view.notice);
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
                        if (shown.length === 0) {
                            return { rows: [el('p', 'muted', 'No repository matches.')] };
                        }
                        return {
                            enter: shown[0] && !busy ? pick(shown[0].root) : undefined,
                            rows: shown.map(choice =>
                                row(
                                    choice.title,
                                    {
                                        selected: choice.root === view.selected,
                                        busy: choice.root === view.busy,
                                        disabled: busy,
                                    },
                                    pick(choice.root),
                                ),
                            ),
                        };
                    }),
                    view.install &&
                        button('link', 'Missing a repository? Add it on GitHub', install),
                    note,
                ];
            }
            case 'install':
                return [
                    el(
                        'p',
                        'text',
                        'Finish on GitHub. Your repositories show up here when that is done.',
                    ),
                    button('primary', 'Refresh', () => act({ kind: 'refresh' })),
                ];
            case 'branch': {
                // A repository nobody pushed to has no branch to build a site from, and no
                // name typed here would be one: say so instead of an empty list to search.
                if (view.branches.length === 0 && !view.truncated) {
                    return [
                        el('h1', 'title', 'This repository is empty'),
                        el('p', 'muted', view.repo),
                        el(
                            'p',
                            'text',
                            'It has no branches yet. Push a first commit to it, or pick another repository.',
                        ),
                        el(
                            'div',
                            'actions',
                            button('secondary', 'Pick another repository', () =>
                                act({ kind: 'back' }),
                            ),
                        ),
                    ];
                }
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
                        if (typedName) rows.push(row(`Use branch ${text}`, {}, pick(text)));
                        const first = shown[0]?.name ?? (typedName ? text : undefined);
                        return { rows, enter: first === undefined ? undefined : pick(first) };
                    },
                );
                return [
                    el('h1', 'title', 'Branch'),
                    el('p', 'muted', view.repo),
                    input,
                    view.error && el('p', 'error', view.error),
                    list,
                    view.truncated &&
                        el('p', 'muted', 'Showing 100 branches. Type the name of another one.'),
                    el('p', 'muted', 'Changes are made using pull requests.'),
                    button('link', 'Pick another repository', () => act({ kind: 'back' })),
                ];
            }
            case 'confirm': {
                // The label stays while it works: a button that loses its letters looks broken.
                const link = button('primary', 'Link', () => act({ kind: 'confirm' }));
                if (view.busy) link.prepend(el('span', 'spinner'));
                link.disabled = Boolean(view.busy);
                const back = button('secondary', 'Back', () => act({ kind: 'back' }));
                back.disabled = Boolean(view.busy);
                return [
                    el('h1', 'title', `Link ${site.origin} to ${view.repo} on ${view.branch}?`),
                    el('p', 'text', 'Changes are made using pull requests.'),
                    view.note && el('p', 'muted', view.note),
                    el('div', 'actions', link, back),
                ];
            }
            case 'error':
                return [
                    el('p', 'text', view.text),
                    view.action === 'install' &&
                        button('primary', 'Install on GitHub', () => act({ kind: 'install' })),
                    (view.action === 'retry' || view.action === 'reconnect') &&
                        button('primary', 'Try again', () => act({ kind: 'retry' })),
                    view.back &&
                        button('link', 'Pick another repository', () => act({ kind: 'back' })),
                ];
            case 'linked':
                return [
                    el(
                        'p',
                        'text',
                        `Linked ${site.host} to ${view.repo} on ${view.branch}. Changes are made using pull requests.`,
                    ),
                    view.note && el('p', 'muted', view.note),
                ];
            case 'account':
                return [
                    el('h1', 'title', `Linked to ${view.repo} on ${view.branch}.`),
                    el('p', 'text', 'Changes are made using pull requests.'),
                    view.login && el('p', 'muted', `Signed in to Tencil Cloud as @${view.login}`),
                    view.note && el('p', 'muted', view.note),
                    el(
                        'div',
                        'actions',
                        button('secondary', 'Change', () => act({ kind: 'change' })),
                        button('secondary', 'Sign out', () => act({ kind: 'sign-out' })),
                    ),
                ];
        }
    }

    let step: PopupView['step'] | undefined;

    function draw(view: PopupView): void {
        const searching = document.activeElement instanceof HTMLInputElement;
        body.replaceChildren(
            ...content(view).filter(child => child !== false && child !== undefined),
        );
        if (searching) body.querySelector('input')?.focus();
        // A new step starts at its top, also where not all of it fits.
        if (view.step !== step) body.scrollTop = 0;
        step = view.step;
    }

    return {
        show(view) {
            latest = view;
            if (!local) draw(view);
        },
    };
}
