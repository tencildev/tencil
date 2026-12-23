import { useEffect, useRef, useState } from 'preact/hooks';
import { projectChoices, projectChoicesHint, send } from '../lib/connection.ts';
import { pageFieldFocused } from '../lib/page-focus.ts';

/** Keeps a path's leading slash in place in a right-to-left box (cut from the start). */
const LTR = '\u200e';

/** Shown when the daemon couldn't match this page to a project. */
export function ProjectPicker() {
    const [query, setQuery] = useState('');
    const search = useRef<HTMLInputElement>(null);
    const choices = projectChoices.value ?? [];
    const searchable = choices.length > 0;
    // Typing searches right away, or a shortcut such as C would put the picker away. Not the
    // `autofocus` attribute: browsers skip it once something on the page has the focus.
    useEffect(() => {
        if (searchable && !pageFieldFocused()) search.current?.focus({ preventScroll: true });
    }, [searchable]);
    const needle = query.trim().toLowerCase();
    const matches = needle
        ? choices.filter(
              choice =>
                  choice.title.toLowerCase().includes(needle) ||
                  choice.root.toLowerCase().includes(needle),
          )
        : choices;
    const select = (root: string) => send({ type: 'project.select', root });

    return (
        <div class="project-picker">
            <p class="project-picker-title">Which project is this page?</p>
            {!searchable ? (
                <p class="project-picker-empty">
                    {projectChoicesHint.value ?? 'No projects found.'}
                </p>
            ) : (
                <>
                    <input
                        ref={search}
                        class="project-picker-search"
                        type="search"
                        placeholder="Search projects"
                        aria-label="Search projects"
                        value={query}
                        onInput={event => setQuery((event.target as HTMLInputElement).value)}
                        onKeyDown={event => {
                            if (event.key === 'Enter' && matches[0]) select(matches[0].root);
                            // Hands the keyboard, and the shortcuts, back to the page.
                            if (event.key === 'Escape') event.currentTarget.blur();
                        }}
                    />
                    <div class="project-picker-list">
                        {matches.length === 0 && (
                            <p class="project-picker-empty">No project matches “{query.trim()}”.</p>
                        )}
                        {matches.map(choice => (
                            <button
                                key={choice.root}
                                type="button"
                                class="project-picker-option"
                                title={choice.root}
                                onClick={() => select(choice.root)}
                            >
                                <span class="project-picker-name">{choice.title}</span>
                                <span class="project-picker-root">{LTR + choice.root}</span>
                            </button>
                        ))}
                    </div>
                </>
            )}
        </div>
    );
}
