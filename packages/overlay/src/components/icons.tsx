import type { ComponentChildren } from 'preact';

/** Lucide-style 24px stroke icons, inlined so the overlay has no asset requests. */
function Icon({ children, size = 16 }: { children: ComponentChildren; size?: number }) {
    return (
        <svg
            width={size}
            height={size}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
            aria-hidden="true"
        >
            {children}
        </svg>
    );
}

export const CommentIcon = () => (
    <Icon>
        <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
        <path d="M12 8v8M8 12h8" />
    </Icon>
);

export const InboxIcon = () => (
    <Icon>
        <path d="M22 12h-6l-2 3h-4l-2-3H2" />
        <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </Icon>
);

export const EyeOffIcon = () => (
    <Icon>
        <path d="M10.7 5.1A10.8 10.8 0 0 1 12 5c7 0 10 7 10 7a13.2 13.2 0 0 1-1.7 2.7" />
        <path d="M6.6 6.6A13.5 13.5 0 0 0 2 12s3 7 10 7a9.7 9.7 0 0 0 5.4-1.6" />
        <path d="M9.9 9.9a3 3 0 1 0 4.2 4.2M2 2l20 20" />
    </Icon>
);

export const EyeIcon = () => (
    <Icon>
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
        <circle cx="12" cy="12" r="3" />
    </Icon>
);

export const ArrowUpIcon = () => (
    <Icon>
        <path d="m5 12 7-7 7 7M12 19V5" />
    </Icon>
);

/** The Return key, next to what Enter does. */
export const EnterIcon = () => (
    <Icon size={12}>
        <path d="m9 10-5 5 5 5" />
        <path d="M20 4v7a4 4 0 0 1-4 4H4" />
    </Icon>
);

export const StopIcon = () => (
    <Icon size={12}>
        <rect x="5" y="5" width="14" height="14" rx="2" fill="currentColor" />
    </Icon>
);

export const CheckIcon = () => (
    <Icon>
        <path d="M20 6 9 17l-5-5" />
    </Icon>
);

export const UndoIcon = () => (
    <Icon>
        <path d="M9 14 4 9l5-5" />
        <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
    </Icon>
);

export const TrashIcon = () => (
    <Icon>
        <path d="M3 6h18M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
    </Icon>
);

export const LinkIcon = () => (
    <Icon size={14}>
        <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
        <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
    </Icon>
);

export const ExternalIcon = () => (
    <Icon size={14}>
        <path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" />
    </Icon>
);

export const CloseIcon = () => (
    <Icon>
        <path d="M18 6 6 18M6 6l12 12" />
    </Icon>
);

export const CameraIcon = () => (
    <Icon size={14}>
        <path d="M14.5 4h-5L7 7H4a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V9a2 2 0 0 0-2-2h-3l-2.5-3z" />
        <circle cx="12" cy="13" r="3" />
    </Icon>
);

export const CloudIcon = () => (
    <Icon size={12}>
        <path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z" />
    </Icon>
);

export const MachineIcon = () => (
    <Icon size={12}>
        <rect x="2" y="3" width="20" height="14" rx="2" />
        <path d="M8 21h8M12 17v4" />
    </Icon>
);

/** Auto balance: the provider picks the machine; a scale, as in T3 Code. */
export const AutoIcon = () => (
    <Icon size={12}>
        <path d="m16 16 3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1ZM2 16l3-8 3 8c-.87.65-1.92 1-3 1s-2.13-.35-3-1Z" />
        <path d="M7 21h10M12 3v18M3 7h2c2 0 5-1 7-2 2 1 5 2 7 2h2" />
    </Icon>
);

export const FolderIcon = () => (
    <Icon size={12}>
        <path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z" />
    </Icon>
);

/** A folder with a branch on it: a worktree, a checkout on a branch of its own. */
export const WorktreeIcon = () => (
    <Icon size={12}>
        <path d="M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5" />
        <circle cx="13" cy="12" r="2" />
        <path d="M18 19c-2.8 0-5-2.2-5-5v8" />
        <circle cx="20" cy="19" r="2" />
    </Icon>
);

export const CodeIcon = () => (
    <Icon size={12}>
        <path d="m16 18 6-6-6-6M8 6l-6 6 6 6" />
    </Icon>
);

export const SettingsIcon = () => (
    <Icon>
        <path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z" />
        <circle cx="12" cy="12" r="3" />
    </Icon>
);

/**
 * Tencil's mark, as on tencil.dev: the overlay's pin with a cursor cut out of it, so
 * the background shows through. Drawn on a 128 grid with a 3/24 margin.
 */
export const TencilLogo = ({ size = 16 }: { size?: number }) => (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" class="tencil-logo">
        <path
            d="M80 0C106.51 0 128 21.4903 128 48V80C128 106.51 106.51 128 80 128H4C1.79086 128 0 126.209 0 124V48C0 21.4903 21.4903 0 48 0H80ZM102.06 31.19A4 4 0 0 0 96.81 25.94L17.67 59.86A4 4 0 0 0 17.98 67.33L48.1 77.37A4 4 0 0 1 50.63 79.9L60.67 110.02A4 4 0 0 0 68.14 110.33Z"
            transform="translate(3 3) scale(0.140625)"
            fill="#3b62ff"
            fill-rule="evenodd"
        />
    </svg>
);

export const LayersIcon = () => (
    <Icon size={14}>
        <path d="m12 2 10 5-10 5L2 7Z" />
        <path d="m2 17 10 5 10-5M2 12l10 5 10-5" />
    </Icon>
);

export const RulerIcon = () => (
    <Icon>
        <rect x="2" y="7" width="20" height="10" rx="2" />
        <path d="M6 7v3M10 7v4M14 7v3M18 7v4" />
    </Icon>
);

/** The ruler, struck through: measuring is off. */
export const RulerOffIcon = () => (
    <Icon>
        <rect x="2" y="7" width="20" height="10" rx="2" />
        <path d="M6 7v3M10 7v4M14 7v3M18 7v4M3 3l18 18" />
    </Icon>
);

export const ChevronIcon = () => (
    <Icon size={12}>
        <path d="m6 9 6 6 6-6" />
    </Icon>
);

export const StarIcon = () => (
    <Icon size={14}>
        <path d="M11.5 2.8a.6.6 0 0 1 1 0l2.6 5.3 5.8.8a.6.6 0 0 1 .3 1l-4.2 4.1 1 5.8a.6.6 0 0 1-.8.6L12 17.7l-5.2 2.7a.6.6 0 0 1-.8-.6l1-5.8-4.2-4.1a.6.6 0 0 1 .3-1l5.8-.8Z" />
    </Icon>
);

export const GitHubIcon = () => (
    <svg width={14} height={14} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
        <path d="M12 .3a12 12 0 0 0-3.8 23.4c.6.1.8-.3.8-.6v-2.2c-3.3.7-4-1.4-4-1.4-.6-1.4-1.4-1.8-1.4-1.8-1-.7.1-.7.1-.7 1.2.1 1.8 1.2 1.8 1.2 1 1.8 2.8 1.3 3.5 1 0-.8.4-1.3.7-1.6-2.7-.3-5.5-1.3-5.5-6 0-1.2.5-2.3 1.3-3.1-.2-.4-.6-1.6 0-3.2 0 0 1-.3 3.4 1.2a11.5 11.5 0 0 1 6 0c2.3-1.5 3.3-1.2 3.3-1.2.6 1.6.2 2.8.1 3.2.8.8 1.3 1.9 1.3 3.2 0 4.6-2.8 5.6-5.5 5.9.5.4.9 1.1.9 2.2v3.3c0 .3.2.7.8.6A12 12 0 0 0 12 .3" />
    </svg>
);

/* A step's tool call, by kind. */
export const FileIcon = () => (
    <Icon>
        <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z" />
        <path d="M14 3v5h5M9 13h6M9 17h4" />
    </Icon>
);

export const SearchIcon = () => (
    <Icon>
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
    </Icon>
);

export const PencilIcon = () => (
    <Icon>
        <path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" />
    </Icon>
);

export const TerminalIcon = () => (
    <Icon>
        <path d="m5 7 5 5-5 5M12 19h7" />
    </Icon>
);

export const GlobeIcon = () => (
    <Icon>
        <circle cx="12" cy="12" r="9" />
        <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
    </Icon>
);

export const AgentIcon = () => (
    <Icon>
        <rect x="4" y="8" width="16" height="12" rx="3" />
        <path d="M12 8V4M9 13v1M15 13v1" />
    </Icon>
);

export const ToolIcon = () => (
    <Icon>
        <path d="M14.7 6.3a4 4 0 0 0 5 5L12 19a2.1 2.1 0 0 1-3-3l7.7-7.7a4 4 0 0 0-2-2Z" />
    </Icon>
);

export const InfoIcon = () => (
    <Icon size={14}>
        <circle cx="12" cy="12" r="9" />
        <path d="M12 16v-4M12 8h.01" />
    </Icon>
);
