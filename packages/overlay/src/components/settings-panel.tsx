import { CONTEXT_MAX, type ProviderInfo } from '@tencildev/protocol';
import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';
import { forgetToken, viewer } from '../lib/cloud-auth.ts';
import {
    cloudSide,
    cloudUrl,
    isCloud,
    isRelay,
    project,
    provider,
    reconnect,
    send,
    settings,
} from '../lib/connection.ts';
import { getHost } from '../lib/overlay-host.ts';
import { postRelay } from '../lib/relay.ts';
import { labels } from '../lib/shortcuts.ts';
import {
    dockHidden,
    type SettingsSection,
    setBatchAvailable,
    setDockHidden,
    setOtherMachinesAvailable,
    setRulerAvailable,
    setScreenshotAvailable,
    settingsOpen,
    settingsSection,
} from '../lib/state.ts';
import { setTheme, type Theme, theme } from '../lib/theme.ts';
import { AboutSection, updateAvailable } from './about-section.tsx';
import { AgentIcon } from './agent-icons.tsx';
import { Avatar } from './avatar.tsx';
import {
    CameraIcon,
    CloseIcon,
    ExternalIcon,
    LayersIcon,
    RulerIcon,
    TencilLogo,
} from './icons.tsx';
import { ProjectOverview } from './project-overview.tsx';
import { ShortcutsPage } from './shortcuts-page.tsx';

interface Page {
    id: SettingsSection;
    label: string;
}

declare const __TENCIL_CLOUD_URL__: string | undefined;

/** Where "Cloud" goes. Compiled in (`TENCIL_CLOUD_URL`): only developers change it. */
const CLOUD_URL =
    typeof __TENCIL_CLOUD_URL__ === 'string' ? __TENCIL_CLOUD_URL__ : 'https://cloud.tencil.dev';

const AGENT_PAGE: Page = { id: 'agent', label: 'Agent' };

/**
 * Settings, in a dialog over the page. Pages are grouped by where they're
 * saved: the project's (shared by everyone on its pins), this browser's, and
 * Tencil itself.
 */
export function SettingsPanel() {
    const panel = useRef<HTMLElement>(null);
    useDialogFocus(panel);

    const projectPages: Page[] = [
        { id: 'overview', label: 'Project' },
        AGENT_PAGE,
        { id: 'tools', label: 'Tools' },
        // The extension's relay drops instructions a page sends: a script on the page could
        // write them as well as the user, and they steer every later run.
        ...(isRelay() ? [] : [{ id: 'context', label: 'Instructions' } as const]),
    ];
    const browserPages: Page[] = [
        { id: 'appearance', label: 'Appearance' },
        { id: 'shortcuts', label: 'Shortcuts' },
        { id: 'dock', label: 'Dock' },
    ];
    const tencilPages: Page[] = isCloud() ? [] : [{ id: 'about', label: 'About' }];
    const account = signedIn();
    const pages: Page[] = [
        ...projectPages,
        ...browserPages,
        ...tencilPages,
        ...(account ? [{ id: 'account', label: 'Account' } as const] : []),
    ];
    const current = pages.find(page => page.id === settingsSection.value) ?? AGENT_PAGE;
    const close = () => {
        settingsOpen.value = false;
    };
    const select = (id: SettingsSection) => {
        settingsSection.value = id;
    };

    return (
        <>
            <div class="settings-scrim" onClick={close} />
            <section
                ref={panel}
                class="settings-panel"
                role="dialog"
                aria-modal="true"
                aria-label="Settings"
                onKeyDown={event => {
                    if (event.key === 'Escape') {
                        event.stopPropagation();
                        close();
                    } else if (event.key === 'Tab' && panel.current) {
                        trapTab(event, panel.current);
                    }
                }}
            >
                <nav
                    class="settings-nav"
                    aria-label="Settings pages"
                    onKeyDown={event => {
                        const step =
                            event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
                        if (!step) return;
                        event.preventDefault();
                        const index = pages.indexOf(current);
                        const next = pages[(index + step + pages.length) % pages.length];
                        if (!next) return;
                        select(next.id);
                        const button = panel.current?.querySelector<HTMLElement>(
                            `[data-page="${next.id}"]`,
                        );
                        button?.focus();
                    }}
                >
                    <strong class="settings-title">
                        <TencilLogo size={18} />
                        Settings
                    </strong>
                    <NavGroup pages={projectPages} current={current.id} onSelect={select} />
                    <NavGroup
                        title="You"
                        pages={browserPages}
                        current={current.id}
                        onSelect={select}
                    />
                    <NavGroup
                        title="Tencil"
                        pages={tencilPages}
                        current={current.id}
                        onSelect={select}
                    >
                        <a
                            class="settings-nav-item"
                            href={CLOUD_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            aria-label="Cloud (opens in a new tab)"
                        >
                            <span class="settings-nav-label">Cloud</span>
                            <ExternalIcon />
                        </a>
                    </NavGroup>
                    {account && (
                        <button
                            type="button"
                            data-page="account"
                            class={`settings-nav-item settings-profile${current.id === 'account' ? ' active' : ''}`}
                            aria-current={current.id === 'account' ? 'page' : undefined}
                            aria-label={`Account: ${account.name}`}
                            tabIndex={current.id === 'account' ? 0 : -1}
                            onClick={() => select('account')}
                        >
                            <Avatar name={account.name} avatarUrl={account.avatarUrl} />
                            <span class="settings-profile-text">
                                <span class="settings-nav-label">{account.name}</span>
                                {account.login && (
                                    <span class="settings-nav-label settings-profile-login">
                                        @{account.login}
                                    </span>
                                )}
                            </span>
                        </button>
                    )}
                </nav>
                <div class="settings-page">
                    <header class="settings-header">
                        <div class="settings-heading">
                            <h2>
                                {current.id === 'overview'
                                    ? (project.value?.name ?? current.label)
                                    : current.label}
                            </h2>
                            <span class="settings-scope">{scope(current.id)}</span>
                        </div>
                        <button
                            type="button"
                            class="icon-button"
                            title="Close (Esc)"
                            aria-label="Close settings"
                            onClick={close}
                        >
                            <CloseIcon />
                        </button>
                    </header>
                    <div class="settings-body">
                        <PageContent id={current.id} />
                    </div>
                </div>
            </section>
        </>
    );
}

function NavGroup({
    title,
    pages,
    current,
    onSelect,
    children,
}: {
    /** Left out where the first page already names the group. */
    title?: string;
    pages: Page[];
    current: SettingsSection;
    onSelect: (id: SettingsSection) => void;
    /** Links after the pages. */
    children?: ComponentChildren;
}) {
    return (
        <div class="settings-nav-group">
            {title && <p class="settings-nav-title">{title}</p>}
            {pages.map(page => {
                const dot = page.id === 'about' && updateAvailable.value;
                return (
                    <button
                        key={page.id}
                        type="button"
                        data-page={page.id}
                        class={`settings-nav-item${page.id === current ? ' active' : ''}${page.id === 'overview' ? ' settings-nav-project' : ''}`}
                        aria-current={page.id === current ? 'page' : undefined}
                        aria-label={dot ? `${page.label} (update available)` : undefined}
                        // One tab stop for the list; arrow keys move within it.
                        tabIndex={page.id === current ? 0 : -1}
                        onClick={() => onSelect(page.id)}
                    >
                        <span class="settings-nav-label">{page.label}</span>
                        {dot && <span class="settings-nav-dot" />}
                    </button>
                );
            })}
            {children}
        </div>
    );
}

function scope(id: SettingsSection): string {
    switch (id) {
        case 'overview':
            return project.value?.root ?? '';
        case 'agent':
        case 'tools':
            return project.value
                ? `Saved for ${project.value.name}, for everyone using its pins`
                : 'Saved for this project';
        case 'context':
            return 'Sent to the agent with each new pin';
        case 'appearance':
        case 'shortcuts':
            // Tencil Cloud has no daemon to save them on.
            return isCloud()
                ? 'Saved in this browser'
                : 'Saved on this computer, for all your projects';
        case 'dock':
            return 'Saved in this browser, for this site';
        case 'account':
            return 'Signed in to Tencil Cloud';
        default:
            return 'Runs on this machine, for all your projects';
    }
}

function PageContent({ id }: { id: SettingsSection }) {
    switch (id) {
        case 'overview':
            return <ProjectOverview />;
        case 'agent':
            return <AgentPage />;
        case 'tools':
            return <ToolsPage />;
        case 'context':
            return <ContextPage />;
        case 'appearance':
            return <AppearancePage />;
        case 'shortcuts':
            return <ShortcutsPage />;
        case 'dock':
            return <DockPage />;
        case 'account':
            return <AccountPage />;
        default:
            return <AboutSection />;
    }
}

function AgentPage() {
    const current = settings.value;
    const info = provider.value;
    if (!current) return <p class="empty">Connecting…</p>;
    return (
        <>
            <div class="settings-section">
                <p class="settings-label" id="tencil-provider-label">
                    Agent for new pins
                </p>
                <fieldset class="settings-options" aria-labelledby="tencil-provider-label">
                    {current.providers.map(option => {
                        const selected = option.id === current.provider;
                        return (
                            <label
                                key={option.id}
                                class={`target-option${selected ? ' selected' : ''}`}
                            >
                                <input
                                    type="radio"
                                    name="tencil-provider"
                                    class="settings-radio"
                                    checked={selected}
                                    onChange={() =>
                                        send({ type: 'settings.update', provider: option.id })
                                    }
                                />
                                <AgentIcon agent={option.id} size={14} decorative />
                                <span class="target-option-title">{option.label}</span>
                                {selected && info?.id === option.id && (
                                    <span class="target-option-meta">{stateLabel(info)}</span>
                                )}
                            </label>
                        );
                    })}
                </fieldset>
                {info && info.id === current.provider && info.state !== 'ready' && info.detail && (
                    <p class="settings-status">{info.detail}</p>
                )}
                <p class="settings-help">Pins you already made keep their agent.</p>
            </div>
            {current.provider === 't3code' && current.otherMachines !== undefined && (
                <SwitchRow
                    label="Other machines"
                    checked={current.otherMachines}
                    onChange={setOtherMachinesAvailable}
                    help="Adds a machine picker to the comment box, to start new pins on computers T3 Code links to (Labs → Linked environments)."
                />
            )}
        </>
    );
}

function ToolsPage() {
    const current = settings.value;
    if (!current) return <p class="empty">Connecting…</p>;
    return (
        <>
            <SwitchRow
                label="Batch mode"
                checked={current.batch}
                onChange={setBatchAvailable}
                help={
                    <>
                        Adds <LayersIcon /> to the comment box to queue comments and send them
                        together.
                    </>
                }
            />
            <SwitchRow
                label="Screenshot"
                checked={current.screenshot === true}
                onChange={setScreenshotAvailable}
                help={
                    <>
                        Adds <CameraIcon /> to the comment box to attach a screenshot of the
                        element.
                    </>
                }
            />
            <SwitchRow
                label="Ruler"
                checked={current.ruler}
                onChange={setRulerAvailable}
                help={
                    <>
                        Adds <RulerIcon /> to the toolbar.
                        {labels.value.measure &&
                            ` With it on, hold ${labels.value.measure} to measure spacing on the page.`}
                    </>
                }
            />
        </>
    );
}

function ContextPage() {
    const current = settings.value;
    if (!current) return <p class="empty">Connecting…</p>;
    const name = project.value?.name;
    return (
        <>
            {current.globalContext !== undefined && (
                <ContextField
                    id="tencil-global-context"
                    label="All projects"
                    help="Applies to every project you use on this computer."
                    placeholder="Run /frontend-design before making UI changes."
                    value={current.globalContext}
                    onSave={text => {
                        if (send({ type: 'settings.update', globalContext: text })) {
                            settings.value = { ...current, globalContext: text };
                        }
                    }}
                />
            )}
            <ContextField
                id="tencil-project-context"
                label={name ? `For ${name} only` : 'This project only'}
                help="Shared by everyone using this project's pins."
                placeholder="Use Tailwind v4 classes. Avoid inline styles."
                value={current.context}
                onSave={text => {
                    if (send({ type: 'settings.update', context: text })) {
                        settings.value = { ...current, context: text };
                    }
                }}
            />
        </>
    );
}

const CONTEXT_SAVE_DELAY_MS = 600;

/**
 * Free text saved a moment after typing stops, and when the field loses focus
 * or the page closes. What the bridge sends back doesn't replace it mid-edit.
 */
function ContextField({
    id,
    label,
    help,
    placeholder,
    value,
    onSave,
}: {
    id: string;
    label: string;
    help: string;
    placeholder: string;
    value: string;
    onSave: (text: string) => void;
}) {
    const [text, setText] = useState(value);
    const editing = useRef(false);
    const saved = useRef(value);
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
    const save = useRef(() => {});
    save.current = () => {
        clearTimeout(timer.current);
        if (text === saved.current) return;
        saved.current = text;
        onSave(text);
    };

    useEffect(() => {
        if (editing.current) return;
        saved.current = value;
        setText(value);
    }, [value]);
    useEffect(() => () => save.current(), []);

    return (
        <div class="settings-section">
            <label class="settings-label" for={id}>
                {label}
            </label>
            <p class="settings-help" id={`${id}-help`}>
                {help}
            </p>
            <textarea
                id={id}
                class="settings-textarea"
                rows={5}
                maxLength={CONTEXT_MAX}
                placeholder={placeholder}
                aria-describedby={`${id}-help`}
                value={text}
                onFocus={() => {
                    editing.current = true;
                }}
                onBlur={() => {
                    editing.current = false;
                    save.current();
                }}
                onInput={event => {
                    setText(event.currentTarget.value);
                    clearTimeout(timer.current);
                    timer.current = setTimeout(() => save.current(), CONTEXT_SAVE_DELAY_MS);
                }}
                // Typing here is for the field, not the overlay's shortcuts.
                onKeyDown={event => {
                    if (event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation();
                }}
            />
        </div>
    );
}

const THEMES: { id: Theme; label: string }[] = [
    { id: 'dark', label: 'Dark' },
    { id: 'light', label: 'Light' },
    { id: 'system', label: 'System' },
];

function AppearancePage() {
    return (
        <div class="settings-section settings-switch-row">
            <span class="settings-switch-text">
                <span class="settings-label" id="tencil-theme-label">
                    Theme
                </span>
                <span class="settings-help">
                    Panels and the comment box. System follows your computer's setting.
                </span>
            </span>
            <fieldset class="segmented settings-segmented" aria-labelledby="tencil-theme-label">
                {THEMES.map(option => (
                    <label key={option.id} class={theme.value === option.id ? 'active' : undefined}>
                        <input
                            type="radio"
                            name="tencil-theme"
                            checked={theme.value === option.id}
                            onChange={() => setTheme(option.id)}
                        />
                        {option.label}
                    </label>
                ))}
            </fieldset>
        </div>
    );
}

function DockPage() {
    return (
        <SwitchRow
            label="Hide the dock"
            checked={dockHidden.value}
            onChange={setDockHidden}
            help={
                <>
                    Hides the toolbar, pins and panels on this site. Press{' '}
                    <kbd>{labels.value.hideDock}</kbd> anywhere on the page to bring them back, or
                    to hide them again.
                </>
            }
        />
    );
}

/** Who is signed in to Tencil Cloud: on its own pages, or next to the daemon. */
function signedIn() {
    return viewer.value ?? cloudSide.value?.viewer ?? null;
}

function AccountPage() {
    const account = signedIn();
    if (!account) return null;
    const inExtension = isRelay() || !viewer.value;
    return (
        <div class="settings-section settings-account">
            <Avatar name={account.name} avatarUrl={account.avatarUrl} />
            <span class="settings-switch-text">
                <span class="settings-label">{account.name}</span>
                <span class="settings-help">
                    {[
                        account.login && `@${account.login}`,
                        account.access === 'read' && 'No write access to this project',
                    ]
                        .filter(Boolean)
                        .join(' · ')}
                </span>
            </span>
            <button
                type="button"
                class="detection-button"
                onClick={() => {
                    // The extension holds the token, and only its own window signs out: a
                    // page could post whatever this button does.
                    if (inExtension) return postRelay('up', { kind: 'window' });
                    forgetToken(cloudUrl());
                    reconnect();
                }}
            >
                {inExtension ? 'Sign out…' : 'Sign out'}
            </button>
        </div>
    );
}

function SwitchRow({
    label,
    help,
    checked,
    onChange,
}: {
    label: string;
    help: ComponentChildren;
    checked: boolean;
    onChange: (on: boolean) => void;
}) {
    return (
        <label class="settings-section settings-switch-row">
            <span class="settings-switch-text">
                <span class="settings-label">{label}</span>
                <span class="settings-help">{help}</span>
            </span>
            <input
                type="checkbox"
                role="switch"
                class="settings-switch"
                checked={checked}
                aria-checked={checked}
                onChange={event => onChange(event.currentTarget.checked)}
            />
        </label>
    );
}

/** Focus moves into the dialog when it opens and back to what opened it when it closes. */
function useDialogFocus(panel: { current: HTMLElement | null }): void {
    useEffect(() => {
        const opener = getHost().shadowRoot?.activeElement;
        panel.current?.querySelector<HTMLElement>('.settings-nav-item.active')?.focus();
        return () => {
            if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
        };
    }, []);
}

/** Tab and Shift+Tab wrap around inside the dialog instead of leaving it for the page. */
function trapTab(event: KeyboardEvent, panel: HTMLElement): void {
    const focusable = [
        ...panel.querySelectorAll<HTMLElement>(
            'button:not([disabled]), input:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
        ),
    ].filter(element => element.tabIndex >= 0);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = getHost().shadowRoot?.activeElement;
    if (event.shiftKey && active === first) {
        event.preventDefault();
        last?.focus();
    } else if (!event.shiftKey && active === last) {
        event.preventDefault();
        first?.focus();
    }
}

export function stateLabel(info: ProviderInfo): string {
    switch (info.state) {
        case 'ready':
            return 'Ready';
        case 'unauthorized':
            return info.canPair ? 'Not paired' : 'Not signed in';
        case 'unavailable':
            return 'Unavailable';
        default:
            return 'Connecting…';
    }
}
