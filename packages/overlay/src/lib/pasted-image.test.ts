import { describe, expect, it } from 'vitest';
import { imageFiles } from './pasted-image.ts';

const image = new File(['x'], 'image.png', { type: 'image/png' });
const clipboard = (types: string[], files: File[]) => ({ types, files }) as unknown as DataTransfer;

describe('imageFiles', () => {
    it('finds a pasted screenshot', () => {
        expect(imageFiles(clipboard(['Files'], [image]))).toEqual([image]);
    });

    it('finds an image copied from a page or the file manager', () => {
        expect(imageFiles(clipboard(['text/html', 'Files'], [image]))).toEqual([image]);
        expect(imageFiles(clipboard(['text/plain', 'Files'], [image]))).toEqual([image]);
    });

    it('leaves text that comes with a picture of itself alone', () => {
        const data = clipboard(['text/plain', 'text/html', 'Files'], [image]);
        expect(imageFiles(data)).toEqual([]);
    });

    it('ignores other files and an empty clipboard', () => {
        const pdf = new File(['x'], 'a.pdf', { type: 'application/pdf' });
        expect(imageFiles(clipboard(['Files'], [pdf]))).toEqual([]);
        expect(imageFiles(null)).toEqual([]);
    });
});
