import {
  EVENTS,
  functionCallOutputEvent,
  responseCreateEvent,
  type LiveAssistantEvent,
} from './protocol.ts';
import type { LiveSafety, LiveScope } from './live-visual.ts';
import {
  boundToolResult,
  MAX_TOOL_RESULT_BYTES,
  type ShowToolDeps,
  type ShowToolDispatchInput,
  type ShowToolRegistry,
  type ShowToolResult,
} from './show-tools.ts';

export interface LiveToolResultInfo {
  callId: string;
  name: string;
  ok: boolean;
  code?: string;
  status: string;
  output: string;
  result?: unknown;
  argumentsPreview: string;
  durationMs: number;
}

export interface LiveVoiceAdapterOptions {
  registry: ShowToolRegistry;
  grantId: string;
  resolveDeps: () => {
    deps: ShowToolDeps;
    scope: LiveScope;
    safety: LiveSafety;
  };
  maxResponseCreatePerResponse?: number;
  /** Optional override used by the controller to record events through the shared path. */
  dispatch?: (input: ShowToolDispatchInput) => ShowToolResult;
  /** Called once per dispatched provider tool call with bounded metadata. */
  onToolResult?: (info: LiveToolResultInfo) => void;
}

export interface LiveVoiceActionResult {
  type: string;
  [key: string]: unknown;
}

export interface LiveVoiceHandleResult {
  handled: boolean;
  duplicate?: boolean;
  expired?: boolean;
  processedCalls: Array<{ callId: string; name: string; ok: boolean; code?: string }>;
  actions: LiveVoiceActionResult[];
  ignoredReason?: string;
}

interface FunctionCallItem {
  type: 'function_call';
  call_id: string;
  name: string;
  arguments: string;
  id?: string;
}

interface PendingToolResult {
  callId: string;
  name: string;
  output: string;
  processed: { callId: string; name: string; ok: boolean; code?: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function nestedEvent(event: LiveAssistantEvent): Record<string, unknown> | null {
  if (event.type === EVENTS.responseEvent && isRecord(event.event)) return event.event;
  if (typeof event.type === 'string' && event.type.startsWith('response.')) return event as unknown as Record<string, unknown>;
  return null;
}

function functionCallFromItem(item: unknown): FunctionCallItem | null {
  if (!isRecord(item) || item.type !== 'function_call') return null;
  if (typeof item.call_id !== 'string' || !item.call_id) return null;
  if (typeof item.name !== 'string' || !item.name) return null;
  const args = typeof item.arguments === 'string'
    ? item.arguments
    : item.arguments && typeof item.arguments === 'object'
      ? JSON.stringify(item.arguments)
      : '{}';
  return {
    type: 'function_call',
    call_id: item.call_id,
    name: item.name,
    arguments: args,
    ...(typeof item.id === 'string' ? { id: item.id } : {}),
  };
}

function responseIdOf(inner: Record<string, unknown>, event: LiveAssistantEvent, fallback: string | null): string | null {
  const response = isRecord(inner.response) ? inner.response : null;
  if (typeof inner.response_id === 'string' && inner.response_id) return inner.response_id;
  if (response && typeof response.id === 'string' && response.id) return response.id;
  if (typeof event.response_id === 'string' && event.response_id) return event.response_id;
  return fallback;
}

export function createLiveVoiceToolAdapter(options: LiveVoiceAdapterOptions) {
  const { registry, grantId } = options;
  const seenCallIds = new Set<string>();
  const seenOutputItems = new Set<string>();
  const pendingByResponse = new Map<string, Map<string, PendingToolResult>>();
  const completedResponses = new Set<string>();
  const continuedResponses = new Set<string>();
  let lastDelegationResponseId: string | null = null;
  let expired = false;
  let expiredReason: string | undefined;
  let sequence = 0;

  function trimSet(set: Set<string>, max = 500) {
    while (set.size > max) {
      const oldest = set.values().next().value as string | undefined;
      if (oldest === undefined) break;
      set.delete(oldest);
    }
  }

  function handled(partial: Omit<LiveVoiceHandleResult, 'handled'>): LiveVoiceHandleResult {
    return { handled: true, ...partial };
  }

  function dispatchCall(call: FunctionCallItem): PendingToolResult {
    const resolved = options.resolveDeps();
    const dispatchInput: ShowToolDispatchInput = {
      tool: call.name,
      arguments: call.arguments,
      callId: call.call_id,
      grantId,
      deps: resolved.deps,
      safety: resolved.safety,
      currentScope: resolved.scope,
    };
    const startedAt = Date.now();
    const result = options.dispatch ? options.dispatch(dispatchInput) : registry.dispatch(dispatchInput);
    const bounded = boundToolResult({
      ok: result.ok,
      tool: result.tool ?? call.name,
      callId: result.callId ?? call.call_id,
      status: result.status ?? (result.ok ? 'ok' : result.refused ? 'refused' : 'error'),
      ...(result.result !== undefined ? { result: result.result } : {}),
      ...(result.refused ? { refused: result.refused } : {}),
      ...(result.error ? { error: result.error } : {}),
      ...(result.code ? { code: result.code } : {}),
      ...(result.scope ? { scope: result.scope } : {}),
      ...(typeof result.approvedRevision === 'number' ? { approvedRevision: result.approvedRevision } : {}),
      ...(result.pendingRevision !== undefined ? { pendingRevision: result.pendingRevision } : {}),
      ...(result.direct !== undefined ? { direct: result.direct } : {}),
      ...(result.approvalRequired !== undefined ? { approvalRequired: result.approvalRequired } : {}),
    }, MAX_TOOL_RESULT_BYTES);
    try {
      options.onToolResult?.({
        callId: call.call_id,
        name: call.name,
        ok: result.ok,
        ...(result.code ? { code: result.code } : {}),
        status: result.status ?? (result.ok ? 'ok' : result.refused ? 'refused' : 'error'),
        output: JSON.stringify(bounded.value),
        ...(bounded.value !== undefined ? { result: bounded.value } : {}),
        argumentsPreview: call.arguments.slice(0, 200),
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    } catch {
      // Observation callbacks must not break tool result delivery.
    }
    return {
      callId: call.call_id,
      name: call.name,
      output: JSON.stringify(bounded.value),
      processed: {
        callId: call.call_id,
        name: call.name,
        ok: result.ok,
        ...(result.code ? { code: result.code } : {}),
      },
    };
  }

  function flushResponse(responseKey: string): { processedCalls: LiveVoiceHandleResult['processedCalls']; actions: LiveVoiceActionResult[]; ignoredReason?: string } {
    const pending = pendingByResponse.get(responseKey);
    if (!pending || pending.size === 0) {
      return { processedCalls: [], actions: [], ignoredReason: 'no pending function calls for response' };
    }
    pendingByResponse.delete(responseKey);
    const entries = [...pending.values()];
    const actions: LiveVoiceActionResult[] = [];
    const processedCalls: LiveVoiceHandleResult['processedCalls'] = [];
    for (const entry of entries) {
      actions.push(functionCallOutputEvent(entry.callId, entry.output) as LiveVoiceActionResult);
      processedCalls.push(entry.processed);
    }
    if (!continuedResponses.has(responseKey)) {
      continuedResponses.add(responseKey);
      trimSet(continuedResponses);
      sequence += 1;
      actions.push(responseCreateEvent(`continue_${responseKey}_${sequence}`) as LiveVoiceActionResult);
    }
    return { processedCalls, actions };
  }

  function ingestOutputItems(responseKey: string, items: unknown[]): void {
    for (const raw of items.slice(0, 40)) {
      const itemRecord = isRecord(raw) ? raw : null;
      const itemId = itemRecord && typeof itemRecord.id === 'string' ? itemRecord.id : null;
      if (itemId && seenOutputItems.has(itemId)) continue;
      if (itemId) seenOutputItems.add(itemId);
      const call = functionCallFromItem(raw);
      if (!call) continue;
      if (seenCallIds.has(call.call_id)) continue;
      seenCallIds.add(call.call_id);
      trimSet(seenCallIds);
      const pending = dispatchCall(call);
      let bucket = pendingByResponse.get(responseKey);
      if (!bucket) {
        bucket = new Map();
        pendingByResponse.set(responseKey, bucket);
      }
      bucket.set(call.call_id, pending);
    }
  }

  return {
    expire(reason = 'session closed'): void {
      expired = true;
      expiredReason = reason;
      pendingByResponse.clear();
      completedResponses.clear();
      continuedResponses.clear();
    },
    isExpired(): boolean {
      return expired;
    },
    handleEvent(event: LiveAssistantEvent): LiveVoiceHandleResult {
      if (expired) {
        return handled({ expired: true, processedCalls: [], actions: [], ignoredReason: `session expired: ${expiredReason ?? 'closed'}` });
      }
      if (!isRecord(event)) return { handled: false, processedCalls: [], actions: [] };
      if (event.type === 'session.delegation.created') {
        const delegation = isRecord(event.delegation) ? event.delegation : null;
        if (delegation && typeof delegation.response_id === 'string') lastDelegationResponseId = delegation.response_id;
        else if (typeof event.response_id === 'string') lastDelegationResponseId = event.response_id;
        return { handled: false, processedCalls: [], actions: [] };
      }
      const inner = nestedEvent(event);
      if (!inner) return { handled: false, processedCalls: [], actions: [] };
      const responseKey = responseIdOf(inner, event, lastDelegationResponseId);

      if (inner.type === 'response.created') {
        if (responseKey) lastDelegationResponseId = responseKey;
        return handled({ processedCalls: [], actions: [] });
      }

      if (inner.type === 'response.output_item.done') {
        const key = responseKey ?? `response-unknown-${sequence + 1}`;
        const itemId = isRecord(inner.item) && typeof inner.item.id === 'string'
          ? inner.item.id
          : typeof inner.item_id === 'string'
            ? inner.item_id
            : null;
        if (itemId && seenOutputItems.has(itemId)) {
          return handled({ duplicate: true, processedCalls: [], actions: [], ignoredReason: 'output item already processed' });
        }
        if (itemId) seenOutputItems.add(itemId);
        const call = functionCallFromItem(inner.item);
        if (!call) return handled({ processedCalls: [], actions: [], ignoredReason: 'output item was not a complete function_call' });
        if (seenCallIds.has(call.call_id)) {
          return handled({ duplicate: true, processedCalls: [], actions: [], ignoredReason: 'duplicate call_id' });
        }
        seenCallIds.add(call.call_id);
        trimSet(seenCallIds);
        const pending = dispatchCall(call);
        const bucket = pendingByResponse.get(key) ?? new Map<string, PendingToolResult>();
        bucket.set(call.call_id, pending);
        pendingByResponse.set(key, bucket);
        if (completedResponses.has(key)) {
          const flushed = flushResponse(key);
          return handled({ processedCalls: flushed.processedCalls.length > 0 ? flushed.processedCalls : [pending.processed], actions: flushed.actions });
        }
        return handled({ processedCalls: [pending.processed], actions: [] });
      }

      if (inner.type === 'response.completed') {
        const key = responseKey ?? `response-unknown-${sequence + 1}`;
        const responseRecord = isRecord(inner.response) ? inner.response : null;
        const output = Array.isArray(responseRecord?.output)
          ? responseRecord.output
          : Array.isArray(inner.output)
            ? inner.output
            : [];
        if (output.length > 0) ingestOutputItems(key, output);
        completedResponses.add(key);
        trimSet(completedResponses);
        const flushed = flushResponse(key);
        return handled({
          processedCalls: flushed.processedCalls,
          actions: flushed.actions,
          ...(flushed.actions.length === 0 && flushed.ignoredReason ? { ignoredReason: flushed.ignoredReason } : {}),
        });
      }

      return { handled: false, processedCalls: [], actions: [] };
    },
    stats() {
      return {
        expired,
        seenCallCount: seenCallIds.size,
        seenOutputItemCount: seenOutputItems.size,
        pendingResponseCount: pendingByResponse.size,
        completedResponseCount: completedResponses.size,
        continuationResponses: continuedResponses.size,
      };
    },
  };
}
