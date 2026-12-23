import { appendFileSync } from 'node:fs';

/** Stops an agent that is about to start, and notes it for the test (`takeRefusals`). */
export function refuse(agent) {
    const reason = `Browser tests never start a real agent: refused ${agent}`;
    if (process.env.TENCIL_REFUSED_AGENTS) {
        appendFileSync(process.env.TENCIL_REFUSED_AGENTS, `${reason}\n`);
    }
    throw new Error(reason);
}
