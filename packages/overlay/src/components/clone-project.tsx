import type { MissingProject } from '@tencildev/protocol';
import { useState } from 'preact/hooks';

/** Under a pin that couldn't start: put the project on the machine that lacks it. */
export function CloneProject({
    missing,
    onClone,
}: {
    missing: MissingProject;
    onClone: (folder: string) => void;
}) {
    const [folder, setFolder] = useState(missing.folder ?? '');
    return (
        <form
            class="clone-project"
            onSubmit={event => {
                event.preventDefault();
                if (folder.trim()) onClone(folder.trim());
            }}
        >
            <label>
                New folder on {missing.machine.label}
                <input
                    type="text"
                    class="clone-project-folder"
                    value={folder}
                    title={folder}
                    spellcheck={false}
                    autocomplete="off"
                    onInput={event => setFolder((event.target as HTMLInputElement).value)}
                />
            </label>
            <button type="submit" class="clone-project-go" disabled={!folder.trim()}>
                Clone it there
            </button>
        </form>
    );
}
