import { linkParts } from '../lib/links.ts';

/** Plain text with its web addresses as links, e.g. why the agent couldn't start. */
export function LinkedText({ text }: { text: string }) {
    return (
        <>
            {linkParts(text).map((part, index) =>
                part.url ? (
                    <a
                        key={index}
                        class="text-link"
                        href={part.url}
                        target="_blank"
                        rel="noreferrer"
                    >
                        {part.text}
                    </a>
                ) : (
                    part.text
                ),
            )}
        </>
    );
}
