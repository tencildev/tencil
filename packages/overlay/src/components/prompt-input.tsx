import type { ImageAttachment } from '@tencildev/protocol';
import type { ComponentChildren } from 'preact';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { handOffBlocked } from '../lib/cloud-auth.ts';
import {
    type CommentScope,
    insertMention,
    mentionParts,
    mentionQuery,
    mentionTitle,
    type Suggestion,
    suggestionsFor,
    warnsUnavailable,
} from '../lib/comments.ts';
import { commentScope, lastError } from '../lib/connection.ts';
import { imageFiles, MAX_IMAGES, type PastedImage, readImage } from '../lib/pasted-image.ts';
import { Avatar } from './avatar.tsx';
import { ArrowUpIcon, CloseIcon, TencilLogo } from './icons.tsx';
import { LinkedText } from './linked-text.tsx';

interface Props {
    placeholder: string;
    /** Who can be mentioned, and whether at all; the page's own connection's unless given. */
    scope?: CommentScope;
    /** All that is written here goes to the agent, with comments on too. */
    toAgent?: boolean;
    /** Text to start from, e.g. a queued comment being rewritten. */
    initialText?: string;
    /** Images to start from, e.g. of a comment that couldn't be sent. */
    initialImages?: PastedImage[];
    autoFocus?: boolean;
    disabled?: boolean;
    busy?: boolean;
    /** Off where the message can't carry images. */
    pasteImages?: boolean;
    /** `false` when nothing went out: the text and images stay, to try again. */
    onSubmit: (
        text: string,
        images: ImageAttachment[],
        /** The same images as shown here, to start another box from. */
        pasted: PastedImage[],
    ) => boolean | Promise<boolean>;
    /** Enter with nothing typed or pasted, e.g. to accept a suggestion shown above. */
    onEnterEmpty?: () => void;
    onCancel?: () => void;
    /** Extra controls rendered left of the send button. */
    children?: ComponentChildren;
}

/**
 * Enter sends, Shift+Enter adds a line, Escape cancels. Pasted images go along. With comments on,
 * `@` suggests the agent and the members to mention.
 */
export function PromptInput({
    placeholder,
    scope = commentScope('local'),
    toAgent = false,
    pasteImages = true,
    initialText = '',
    initialImages = [],
    autoFocus,
    disabled,
    busy,
    onSubmit,
    onEnterEmpty,
    onCancel,
    children,
}: Props) {
    const [text, setText] = useState(initialText);
    const [images, setImages] = useState(initialImages);
    /** Pasted images still being read; sending waits for them. */
    const [reading, setReading] = useState(0);
    const [caret, setCaret] = useState(initialText.length);
    const [active, setActive] = useState(0);
    /** The `@` whose popup Escape closed; it stays closed until another one. */
    const [dismissed, setDismissed] = useState<number | null>(null);
    const ref = useRef<HTMLTextAreaElement>(null);
    const highlightRef = useRef<HTMLDivElement>(null);
    /** The mention under the pointer, shown above it. */
    const [tip, setTip] = useState<{ text: string; left: number; top: number } | null>(null);
    const nextCaret = useRef<number | null>(null);

    useEffect(() => {
        if (autoFocus) ref.current?.focus({ preventScroll: true });
    }, [autoFocus]);

    useEffect(() => {
        const textarea = ref.current;
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }, [text]);

    // Put the caret after an inserted mention once the new text is rendered.
    useLayoutEffect(() => {
        const textarea = ref.current;
        if (!textarea || nextCaret.current === null) return;
        textarea.setSelectionRange(nextCaret.current, nextCaret.current);
        nextCaret.current = null;
    }, [text]);

    const query = scope.on && !disabled ? mentionQuery(text, caret) : null;
    const suggestions =
        query && query.start !== dismissed ? suggestionsFor(query.query, scope.members) : [];
    const open = suggestions.length > 0;
    const highlighted = Math.min(active, suggestions.length - 1);

    const blocked = handOffBlocked(text, scope);
    // Nothing is held back for it: it may be out of date, and the bridge has the last word.
    const warns = !disabled && warnsUnavailable(text, scope, toAgent);
    const noteId = useId();
    const canSend = text.trim().length > 0 && !disabled && !busy && !blocked && reading === 0;
    const submit = async () => {
        if (!canSend) return;
        const value = text.trim();
        const sent = await onSubmit(
            value,
            images.map(image => image.attachment),
            images,
        );
        if (sent === false) return;
        // Only what was sent: the next comment may already be typed in this box.
        setText(current => (current === text ? '' : current));
        setImages(current => current.filter(image => !images.includes(image)));
        setCaret(0);
    };

    const paste = async (files: File[]) => {
        setReading(files.length);
        const results = await Promise.allSettled(files.map(readImage));
        const read = results.flatMap(result =>
            result.status === 'fulfilled' ? [result.value] : [],
        );
        setReading(0);
        setImages(current => [...current, ...read].slice(0, MAX_IMAGES));
        if (images.length + read.length > MAX_IMAGES) {
            showError(`You can paste up to ${MAX_IMAGES} images`);
        } else if (read.length < files.length) {
            showError("Couldn't read the pasted image");
        }
    };

    const pick = (suggestion: Suggestion) => {
        if (!query) return;
        const next = insertMention(text, query.start, caret, suggestion.handle);
        nextCaret.current = next.caret;
        setText(next.text);
        setCaret(next.caret);
        setActive(0);
    };

    // Mentions are colored in a copy of the text behind the (transparent) textarea.
    const marked = scope.on
        ? mentionParts(text, new Set(scope.members.map(member => member.handle.toLowerCase())))
        : null;
    const hasMentions = marked?.some(part => part.mention) ?? false;

    // The textarea sits on top, so find the mention under the pointer in the copy behind it.
    const hover = (event: MouseEvent) => {
        const marks = highlightRef.current?.querySelectorAll<HTMLElement>('[data-mention]') ?? [];
        const box = (event.currentTarget as HTMLElement).closest('.prompt-input');
        for (const mark of marks) {
            for (const rect of mark.getClientRects()) {
                const inside =
                    event.clientX >= rect.left &&
                    event.clientX <= rect.right &&
                    event.clientY >= rect.top &&
                    event.clientY <= rect.bottom;
                if (!inside || !box) continue;
                const origin = box.getBoundingClientRect();
                const text = mark.dataset.title ?? '';
                if (tip?.text !== text || tip.left !== rect.left - origin.left) {
                    setTip({ text, left: rect.left - origin.left, top: rect.top - origin.top });
                }
                return;
            }
        }
        if (tip) setTip(null);
    };

    const track = (event: Event) => {
        const textarea = event.currentTarget as HTMLTextAreaElement;
        setCaret(textarea.selectionStart);
    };

    return (
        <div class="prompt-input">
            {open && (
                <div class="target-menu mention-menu" role="listbox" id="tencil-mentions">
                    {suggestions.map((suggestion, index) => (
                        <button
                            key={suggestion.handle}
                            id={`tencil-mention-${index}`}
                            type="button"
                            role="option"
                            tabIndex={-1}
                            aria-selected={index === highlighted}
                            class={`target-option${index === highlighted ? ' selected' : ''}`}
                            // Keep the focus (and the caret) in the textarea.
                            onMouseDown={event => event.preventDefault()}
                            onMouseEnter={() => setActive(index)}
                            onClick={() => pick(suggestion)}
                        >
                            {suggestion.agent ? (
                                <span class="avatar avatar-agent">
                                    <TencilLogo size={18} />
                                </span>
                            ) : (
                                <Avatar name={suggestion.name} avatarUrl={suggestion.avatarUrl} />
                            )}
                            <span class="target-option-title">
                                {suggestion.agent ? 'Tencil' : suggestion.name}
                            </span>
                            <span class="target-option-meta">
                                {suggestion.agent ? 'Agent' : `@${suggestion.handle}`}
                            </span>
                        </button>
                    ))}
                </div>
            )}
            {images.length > 0 && (
                <div class="prompt-images">
                    {images.map((image, index) => (
                        <div key={index} class="prompt-image">
                            <Thumbnail bitmap={image.bitmap} />
                            <button
                                type="button"
                                class="prompt-image-remove"
                                title="Remove image"
                                aria-label={`Remove image ${index + 1}`}
                                onClick={() => {
                                    setImages(current => current.filter(other => other !== image));
                                    ref.current?.focus({ preventScroll: true });
                                }}
                            >
                                <CloseIcon />
                            </button>
                        </div>
                    ))}
                </div>
            )}
            <div class="prompt-field">
                {hasMentions && (
                    <div ref={highlightRef} class="prompt-highlight" aria-hidden="true">
                        {marked!.map((part, index) =>
                            part.mention ? (
                                <mark
                                    key={index}
                                    class={`mention mention-${part.mention}`}
                                    data-mention
                                    data-title={mentionTitle(
                                        part.text,
                                        part.mention,
                                        scope.members,
                                    )}
                                >
                                    {part.text}
                                </mark>
                            ) : (
                                part.text
                            ),
                        )}
                        {/* A trailing newline needs something after it to take up its line. */}{' '}
                    </div>
                )}
                <textarea
                    ref={ref}
                    class={hasMentions ? 'has-mentions' : undefined}
                    onScroll={event => {
                        if (highlightRef.current) {
                            highlightRef.current.scrollTop = event.currentTarget.scrollTop;
                        }
                        setTip(null);
                    }}
                    onMouseMove={hasMentions ? hover : undefined}
                    onMouseLeave={() => setTip(null)}
                    rows={1}
                    value={text}
                    placeholder={placeholder}
                    disabled={disabled}
                    // Read with the box where it is there from the start. Once typing brings it
                    // up, the note says it by itself.
                    aria-describedby={warns && (toAgent || !scope.on) ? noteId : undefined}
                    aria-autocomplete={scope.on ? 'list' : undefined}
                    aria-controls={open ? 'tencil-mentions' : undefined}
                    aria-activedescendant={open ? `tencil-mention-${highlighted}` : undefined}
                    onInput={event => {
                        const textarea = event.target as HTMLTextAreaElement;
                        setText(textarea.value);
                        setCaret(textarea.selectionStart);
                        setActive(0);
                        // A new `@` (or the same one typed again) opens the popup again.
                        const typed = mentionQuery(textarea.value, textarea.selectionStart);
                        if (typed?.start !== dismissed) setDismissed(null);
                    }}
                    onPaste={event => {
                        // The page may take pasted files too, e.g. for an upload.
                        event.stopPropagation();
                        const files = pasteImages ? imageFiles(event.clipboardData) : [];
                        if (files.length === 0) return;
                        event.preventDefault();
                        if (reading === 0) void paste(files);
                    }}
                    onKeyUp={track}
                    onClick={track}
                    onKeyDown={event => {
                        event.stopPropagation();
                        if (open) {
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault();
                                const step = event.key === 'ArrowDown' ? 1 : -1;
                                setActive(
                                    (highlighted + step + suggestions.length) % suggestions.length,
                                );
                                return;
                            }
                            if (
                                (event.key === 'Enter' || event.key === 'Tab') &&
                                !event.isComposing
                            ) {
                                event.preventDefault();
                                pick(suggestions[highlighted]!);
                                return;
                            }
                            if (event.key === 'Escape') {
                                event.preventDefault();
                                setDismissed(query!.start);
                                return;
                            }
                        }
                        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                            event.preventDefault();
                            const empty =
                                text.trim().length === 0 && images.length === 0 && reading === 0;
                            if (empty && onEnterEmpty && !disabled) onEnterEmpty();
                            else void submit();
                        } else if (event.key === 'Escape') {
                            event.preventDefault();
                            onCancel?.();
                        }
                    }}
                />
            </div>
            {tip && hasMentions && (
                <div class="mention-tip" role="tooltip" style={{ left: tip.left, top: tip.top }}>
                    {tip.text}
                </div>
            )}
            <div class="prompt-actions">
                <div class="prompt-extras">{children}</div>
                <button
                    type="button"
                    class="send"
                    disabled={!canSend}
                    onClick={() => void submit()}
                    aria-label="Send"
                    title="Send (Enter)"
                >
                    {busy ? <span class="spinner" /> : <ArrowUpIcon />}
                </button>
            </div>
            {blocked && <p class="hint prompt-hint">{blocked}</p>}
            {/* Always there, so a screen reader hears what appears in it, once. */}
            <div role="status" class={`agent-note${warns ? ' agent-note-shown' : ''}`}>
                <p id={noteId}>
                    {scope.agentUnavailable && <LinkedText text={scope.agentUnavailable} />}
                </p>
            </div>
        </div>
    );
}

function showError(message: string): void {
    lastError.value = { message, at: Date.now() };
}

const THUMBNAIL = 52;

/** The middle of the image, cropped to a square. */
function Thumbnail({ bitmap }: { bitmap: ImageBitmap }) {
    const ref = useRef<HTMLCanvasElement>(null);
    useLayoutEffect(() => {
        const canvas = ref.current;
        const context = canvas?.getContext('2d');
        if (!canvas || !context) return;
        const size = Math.round(THUMBNAIL * (window.devicePixelRatio || 1));
        canvas.width = size;
        canvas.height = size;
        const side = Math.min(bitmap.width, bitmap.height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(
            bitmap,
            (bitmap.width - side) / 2,
            (bitmap.height - side) / 2,
            side,
            side,
            0,
            0,
            size,
            size,
        );
    }, [bitmap]);
    return <canvas ref={ref} role="img" aria-label="Pasted image" />;
}
