import { describe, expect, it } from 'vitest';
import { isTooOld, McpToolError } from './mcp-client.ts';

describe('isTooOld', () => {
    const tool = 'orchestrator_capabilities';

    it('knows a missing tool and an argument the tool does not take yet', () => {
        // T3 Code's MCP server answers an unknown tool with a JSON-RPC error.
        expect(isTooOld(new McpToolError(`Tool '${tool}' not found`, '-32602'), tool)).toBe(true);
        const refused = new McpToolError(
            `Invalid parameters for tool '${tool}': Unknown arguments "environmentId", "x". Accepted arguments: search.`,
            'invalid_request',
        );
        expect(isTooOld(refused, tool, 'environmentId')).toBe(true);
        expect(isTooOld(refused, tool, 'search')).toBe(false);
        expect(isTooOld(refused, tool)).toBe(false);
    });

    it('takes any other failure for one that may pass later', () => {
        expect(isTooOld(new McpToolError(`Tool 't3_thread_read' not found`), tool)).toBe(false);
        expect(isTooOld(new McpToolError('The machine did not answer.', 'timeout'), tool)).toBe(
            false,
        );
        expect(isTooOld(new Error(`Tool '${tool}' not found`), tool)).toBe(false);
    });
});
