import type { ImageAttachment } from '@tencildev/protocol';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { lastError } from '../lib/connection.ts';
import { imageFiles, MAX_IMAGES, type PastedImage, readImage } from '../lib/pasted-image.ts';
import { ArrowUpIcon, CloseIcon } from './icons.tsx';

interface Props {
    placeholder: string;
    /** Text to start from, e.g. a queued comment being rewritten. */
    initialText?: string;
    autoFocus?: boolean;
    disabled?: boolean;
    busy?: boolean;
    onSubmit: (text: string, images: ImageAttachment[]) => void | Promise<void>;
    onCancel?: () => void;
    /** Extra controls rendered left of the send button. */
    children?: ComponentChildren;
}

/** Enter sends, Shift+Enter adds a line, Escape cancels. Pasted images go along. */
export function PromptInput({
    placeholder,
    initialText = '',
    autoFocus,
    disabled,
    busy,
    onSubmit,
    onCancel,
    children,
}: Props) {
    const [text, setText] = useState(initialText);
    const [images, setImages] = useState<PastedImage[]>([]);
    /** Pasted images still being read; sending waits for them. */
    const [reading, setReading] = useState(0);
    const ref = useRef<HTMLTextAreaElement>(null);

    useEffect(() => {
        if (autoFocus) ref.current?.focus({ preventScroll: true });
    }, [autoFocus]);

    useEffect(() => {
        const textarea = ref.current;
        if (!textarea) return;
        textarea.style.height = 'auto';
        textarea.style.height = `${Math.min(textarea.scrollHeight, 200)}px`;
    }, [text]);

    const canSend = text.trim().length > 0 && !disabled && !busy && reading === 0;
    const submit = async () => {
        if (!canSend) return;
        const value = text.trim();
        await onSubmit(
            value,
            images.map(image => image.attachment),
        );
        setText('');
        setImages([]);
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

    return (
        <div class="prompt-input">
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
            <textarea
                ref={ref}
                rows={1}
                value={text}
                placeholder={placeholder}
                disabled={disabled}
                onInput={event => setText((event.target as HTMLTextAreaElement).value)}
                onPaste={event => {
                    // The page may take pasted files too, e.g. for an upload.
                    event.stopPropagation();
                    const files = imageFiles(event.clipboardData);
                    if (files.length === 0) return;
                    event.preventDefault();
                    if (reading === 0) void paste(files);
                }}
                onKeyDown={event => {
                    event.stopPropagation();
                    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
                        event.preventDefault();
                        void submit();
                    } else if (event.key === 'Escape') {
                        event.preventDefault();
                        onCancel?.();
                    }
                }}
            />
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
