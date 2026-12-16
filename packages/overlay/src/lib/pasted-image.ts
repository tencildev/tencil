import type { ImageAttachment } from '@tencildev/protocol';

/** The bridge takes four images per message; one is left for the element's screenshot. */
export const MAX_IMAGES = 3;

const MAX_EDGE = 2000;
/** Agents refuse images over 5 MB once encoded as base64. */
const MAX_BYTES = 3_500_000;

export interface PastedImage {
    attachment: ImageAttachment;
    /** Drawn as the thumbnail: the page's CSP may block data and blob URLs in an `<img>`. */
    bitmap: ImageBitmap;
}

/** The images on the clipboard, unless they only come along with copied text. */
export function imageFiles(data: DataTransfer | null): File[] {
    if (!data) return [];
    // Spreadsheets and documents put a picture of the copied text next to the text itself.
    if (data.types.includes('text/plain') && data.types.includes('text/html')) return [];
    return [...data.files].filter(file => file.type.startsWith('image/'));
}

/** Scales down and re-encodes the image only when agents wouldn't take it as it is. */
export async function readImage(file: File): Promise<PastedImage> {
    const bitmap = await createImageBitmap(file);
    const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height));
    let blob: Blob = file;
    if (scale < 1 || !supported(file.type) || file.size > MAX_BYTES) {
        blob = await encode(bitmap, scale, 'image/png');
        if (blob.size > MAX_BYTES) blob = await encode(bitmap, scale, 'image/jpeg');
    }
    const { type } = blob;
    if (!supported(type)) throw new Error(`Can't send ${type}`);
    return {
        attachment: {
            name: `pasted-image.${type.slice('image/'.length)}`,
            mimeType: type,
            dataUrl: await toDataUrl(blob),
            pasted: true,
        },
        bitmap,
    };
}

function supported(type: string): type is ImageAttachment['mimeType'] {
    return type === 'image/png' || type === 'image/jpeg' || type === 'image/webp';
}

async function encode(bitmap: ImageBitmap, scale: number, type: string): Promise<Blob> {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d')!;
    if (type === 'image/jpeg') {
        // JPEG has no transparency, which would come out black.
        context.fillStyle = '#fff';
        context.fillRect(0, 0, canvas.width, canvas.height);
    }
    context.imageSmoothingQuality = 'high';
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, type, 0.9));
    if (!blob) throw new Error("Couldn't encode the image");
    return blob;
}

function toDataUrl(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
    });
}
