/**
 * T3 Code can't send images to another machine yet, so the overlay offers none
 * for a comment that goes there: no screenshot and no pasted images.
 */

/**
 * A thread T3 Code runs on a linked machine. Its id is `<environmentId>/<threadId>`
 * (`remoteId` in the T3 Code provider); this machine's threads stay bare.
 */
export function onOtherMachine(
    providerId: string | undefined,
    providerThreadId: string | undefined,
): boolean {
    return providerId === 't3code' && (providerThreadId?.indexOf('/') ?? -1) > 0;
}

/** Whether a new thread of the default provider runs on this machine, so images reach it. */
export function newThreadTakesImages(
    providerId: string | undefined,
    /** The machine picked for new threads (`settings.machine`); none runs them here. */
    picked: string | undefined,
    list: { provider: string; defaultMachine?: string } | null,
): boolean {
    if (!picked) return true;
    // Picked before, and the list isn't here yet: it may be another machine.
    if (!list || list.provider !== providerId) return false;
    return picked === list.defaultMachine;
}
