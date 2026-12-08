import { Bot, GrammyError } from 'grammy';
import type { ApprovalRequest } from '@agentdeck/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Bus } from '../daemon/bus.js';
import { InputRequests } from '../daemon/input-requests.js';
import { nativeApproval } from '../adapters/native-approval.js';
import { installTelegramApprovals } from './bot.js';
import { installPairing } from './pairing.js';
import { pollTelegram } from './poll.js';
import { approvalText } from './render.js';

const token = '123456:test_bot_token';
const operator = { id: 41, is_bot: false, first_name: 'Operator' } as const;
const botInfo = { id: 11, is_bot: true, first_name: 'Deck', username: 'AgentDeckFixtureBot',
  can_join_groups: true, can_read_all_group_messages: false, supports_inline_queries: false,
  can_connect_to_business: false, has_main_web_app: false, supports_guest_queries: false,
  needs_inline_query_location: false, has_topics_enabled: false, allows_users_to_create_topics: false,
  has_topic_sidebar: false, can_manage_bots: false, supports_join_request_queries: false } as const;
const privateChat = { type: 'private', id: operator.id, first_name: operator.first_name } as const;

function fixture() {
  const bot = new Bot(token, { botInfo });
  const calls: { method: string; payload: Record<string, unknown>; messageId?: number }[] = [];
  let id = 100;
  bot.api.config.use(async (_next, method, args) => {
    const payload = args as Record<string, unknown>;
    const messageId = method === 'sendMessage' ? ++id : method === 'editMessageText' ? Number(payload.message_id) : undefined;
    calls.push({ method, payload, messageId });
    return {
      ok: true,
      result: (messageId === undefined ? true : { message_id: messageId, date: 1, chat: privateChat, from: botInfo, text: payload.text }) as never,
    };
  });
  let updateId = 0;
  function command(text: string, date = Math.floor(Date.now() / 1000), from = operator) {
    return bot.handleUpdate({ update_id: ++updateId, message: {
      message_id: updateId, date, chat: { ...privateChat, id: from.id }, from, text,
      entities: [{ type: 'bot_command', offset: 0, length: 6 }],
    } });
  }
  function tap(message_id: number, data: string, from: { id: number; is_bot: false; first_name: string } = operator) {
    return bot.handleUpdate({ update_id: ++updateId, callback_query: {
      id: String(updateId), chat_instance: 'test', from, data,
      message: { message_id, date: 1, chat: privateChat, from: botInfo, text: 'Approval' },
    } });
  }
  function reply(message_id: number, text: string) {
    return bot.handleUpdate({ update_id: ++updateId, message: {
      message_id: ++id, date: 1, chat: privateChat, from: operator, text,
      reply_to_message: { message_id, date: 1, chat: privateChat, from: botInfo, text: 'Reply with feedback.', reply_to_message: undefined },
    } });
  }
  return { bot, calls, command, tap, reply };
}

function approval(bus: Bus, id: string, detail: Partial<ApprovalRequest['detail']> = {}) {
  return bus.requestApproval({
    id, sessionId: 'session', title: 'Native test', origin: 'codex', risk: 'unrated',
    summary: 'Codex permission request', detail: { tool: 'Bash', command: `printf ${id}`, ...detail },
  });
}

async function settled() {
  await new Promise<void>(resolve => setImmediate(resolve));
}

afterEach(() => vi.useRealTimers());

describe('Telegram pairing', () => {
  it('pairs one private user and ignores updates from before setup', async () => {
    const { bot, command, calls } = fixture();
    const startsAt = Date.now();
    const finish = vi.fn(() => true);
    installPairing(bot, '012345', startsAt, finish);
    await command('/start 012345', Math.floor(startsAt / 1000) - 1);
    expect(finish).not.toHaveBeenCalled();
    await command('/start 012345');
    await command('/start 012345');
    expect(finish.mock.calls).toEqual([[{ chatId: 41, userId: 41 }]]);
    expect(calls.at(-1)?.payload.text).toContain('AgentMast paired');
  });

  it('locks out a single sender after five invalid attempts without blocking others, and expires after five minutes', async () => {
    vi.useFakeTimers();
    const locked = fixture();
    const finish = vi.fn(() => true);
    installPairing(locked.bot, '012345', Date.now(), finish);
    for (let attempt = 0; attempt < 5; attempt++) await locked.command('/start 111111');
    await locked.command('/start 012345');
    expect(finish).not.toHaveBeenCalled();

    const expired = fixture();
    const expire = vi.fn(() => false);
    installPairing(expired.bot, '012345', Date.now(), expire);
    vi.setSystemTime(Date.now() + 300_000);
    await expired.command('/start 012345');
    expect(expire.mock.calls).toEqual([[undefined]]);
  });
});

describe('Telegram approvals', () => {
  it('only offers Telegram approval when the tool parameters are safely and completely represented', () => {
    const base = { id: 'fixture', sessionId: 's', createdAt: 1, expiresAt: 2, risk: 'unrated', summary: 'fixture' } as const;
    expect(approvalText({ ...base, origin: 'zcode', detail: { tool: 'Read', filePath: 'file', context: JSON.stringify({ file_path: 'file', extra: 'hidden' }) } })).toBeUndefined();
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Write', context: 'not json' } })).toBeUndefined();
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Write', filePath: 'a.ts', context: JSON.stringify({ file_path: 'a.ts', content: 'line1\nline2\n' }) } })).toContain('line1\nline2');
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Edit', filePath: 'a.ts', context: JSON.stringify({ file_path: 'a.ts', old_string: 'old', new_string: 'new', replace_all: true }) } })).toContain('Remove:\nold\nAdd:\nnew');
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Write', filePath: 'a.ts', context: JSON.stringify({ file_path: 'a.ts', content: 'bad\u001b[31m' }) } })).toBeUndefined();
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Bash', command: 'pwd' } })).toContain('pwd');
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Bash', command: 'pwd', context: JSON.stringify({ timeout: 5000 }) } })).toContain('timeout: 5000');
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'Bash', command: 'pwd', context: JSON.stringify({ nested: { secret: true } }) } })).toBeUndefined();
    expect(approvalText({ ...base, origin: 'zcode', detail: { tool: 'Bash', command: 'npm test', description: 'Run tests' } })).toContain('npm test');
    expect(approvalText({ ...base, origin: 'claude-code', detail: { tool: 'WebFetch', context: JSON.stringify({ url: 'https://example.test' }) } })).toBeUndefined();
  });
  it('returns a native approval to its original client without approving it', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus);
    try {
      const request = approval(bus, 'native-fallback');
      await settled();
      expect(JSON.stringify(calls[0].payload.reply_markup)).toContain('a:native-fallback:defer');
      await tap(calls[0].messageId!, 'a:native-fallback:defer');
      await expect(request).resolves.toMatchObject({ action: 'defer', by: 'telegram' });
      expect(bus.snapshot().sessions[0].status).toBe('waiting_terminal');
    } finally {
      bus.reset();
      dispose();
    }
  });

  it('groups requests and accepts only buttons in the authorized chat and original message', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const report = vi.fn();
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, report);
    try {
      const first = approval(bus, 'first');
      const second = approval(bus, 'second');
      await settled();

      const sent = calls.filter(call => call.method === 'sendMessage');
      expect(sent).toHaveLength(1);
      const message = sent[0].messageId!;
      expect(calls.at(-1)?.payload.text).toMatch(/printf first[\s\S]*printf second/);
      await tap(message, 'a:first:approve', { ...operator, id: 99 });
      await tap(999, 'a:first:approve');
      expect(bus.snapshot().approvals).toHaveLength(2);
      expect(report).toHaveBeenCalledWith('Ignored an update from an unpaired Telegram chat.');

      await tap(message, 'a:first:approve');
      await expect(first).resolves.toMatchObject({ action: 'approve', by: 'telegram' });
      expect(bus.decide({ approvalId: 'first', action: 'reject', by: 'web' })).toBe(false);
      expect(bus.decide({ approvalId: 'second', action: 'reject', by: 'web' })).toBe(true);
      await expect(second).resolves.toMatchObject({ action: 'reject', by: 'web' });
      await settled();
      const updated = calls.filter(call => call.method === 'editMessageText').at(-1);
      expect(updated?.payload.text).toMatch(/Approved · via Telegram[\s\S]*Rejected · via Web/);
      expect(updated?.payload.reply_markup).toEqual({ inline_keyboard: [] });
    } finally {
      bus.reset();
      dispose();
    }
  });

  it.each(['claude-code', 'zcode'] as const)('displays and approves only the selected original %s permission update', async origin => {
    const { permissionSuggestions } = await import('../adapters/permission-suggestions.js');
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode:'live' });
    const dispose = installTelegramApprovals(bot, { token, chatId:41, userId:41 }, bus, () => {});
    const update = {type:'addRules',rules:[{toolName:origin === 'zcode' ? 'Read' : 'Bash',ruleContent:origin === 'zcode' ? '/workspace/a' : 'npm test:*'}],behavior:'allow',destination:'session'};
    const [suggestion] = permissionSuggestions([update]);
    try {
      const pending = bus.requestApproval({id:'native-suggestion',sessionId:'session',origin,risk:'unrated',summary:'Permission request',detail:origin === 'zcode' ? {tool:'Read',filePath:'/workspace/a'} : {tool:'Bash',command:'npm test'},permissionSuggestions:[suggestion]});
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      expect(sent.payload.text).toContain(suggestion.display);
      expect(JSON.stringify(sent.payload.reply_markup)).toContain('Approve update 1');
      await tap(sent.messageId!, 'a:native-suggestion:s1');
      expect(bus.snapshot().approvals).toHaveLength(1);
      await tap(sent.messageId!, 'a:native-suggestion:s0');
      await expect(pending).resolves.toMatchObject({action:'approve',by:'telegram',suggestionId:suggestion.id});
      await tap(sent.messageId!, 'a:native-suggestion:s0');
      expect(bus.snapshot().approvals).toHaveLength(0);
    } finally { bus.reset(); dispose(); }
  });

  it('routes only replies to the specific ForceReply prompt', async () => {
    const { bot, calls, tap, reply } = fixture();
    const bus = new Bus({ mode: 'live' });
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus);
    try {
      const request = approval(bus, 'reply-target');
      await settled();
      await tap(calls[0].messageId!, 'a:reply-target:reply');
      const prompt = calls.filter(call => call.method === 'sendMessage').at(-1)!;
      expect(prompt.payload.reply_markup).toMatchObject({ force_reply: true });
      await reply(999, 'Unrelated feedback');
      expect(bus.getApproval('reply-target')).toBeDefined();
      await reply(prompt.messageId!, '  Prefer a read-only check.  ');
      await expect(request).resolves.toMatchObject({ action: 'reply', text: 'Prefer a read-only check.', by: 'telegram' });
    } finally {
      bus.reset();
      dispose();
    }
  });

  it('leaves oversized requests for AgentMast and edits the message on timeout', async () => {
    vi.useFakeTimers();
    const { bot, calls } = fixture();
    const bus = new Bus({ mode: 'live' });
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus);
    try {
      const request = approval(bus, 'large', { command: 'x'.repeat(6000) });
      await vi.advanceTimersByTimeAsync(0);
      expect(calls[0].payload).toMatchObject({ reply_markup: { inline_keyboard: [] } });
      expect(calls[0].payload.text).toContain('review the complete permission request');
      await vi.advanceTimersByTimeAsync(300_000);
      await expect(request).resolves.toMatchObject({ by: 'timeout' });
      expect(calls.at(-1)?.payload.text).toContain('Timed out · Continue in Codex');
    } finally {
      bus.reset();
      dispose();
    }
  });

  it('delivers complete bounded Write/Edit/Bash approvals to Telegram while keeping oversized or arbitrary tool payloads web-only', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, undefined, delivery);
    const zcodeOversized = { kind: 'zcode', sessionId: 'zcode-oversized', type: 'notify', ts: 1 } as const;
    const zcodeWrite = { kind: 'zcode', sessionId: 'zcode-write', type: 'notify', ts: 1 } as const;
    const claudeCustom = { kind: 'claude-code', sessionId: 'claude-custom', type: 'notify', ts: 1 } as const;
    const claudeEdit = { kind: 'claude-code', sessionId: 'claude-edit', type: 'notify', ts: 1 } as const;
    try {
      const oversized = nativeApproval(zcodeOversized, { tool_name: 'Write', tool_input: { file_path: 'big.txt', content: 'fixture private body '.repeat(200) } })!;
      const custom = nativeApproval(claudeCustom, { tool_name: 'WebFetch', tool_input: { url: 'https://example.test', prompt: 'private prompt' } })!;
      const write = nativeApproval(zcodeWrite, { tool_name: 'Write', tool_input: { file_path: 'sample.txt', content: 'hello\nworld' } })!;
      const edit = nativeApproval(claudeEdit, { tool_name: 'Edit', tool_input: { file_path: 'app.ts', old_string: 'a', new_string: 'b' } })!;
      const bigPending = bus.requestApproval({ id: 'oversized', ...oversized });
      const customPending = bus.requestApproval({ id: 'custom', ...custom });
      const writePending = bus.requestApproval({ id: 'write', ...write });
      const editPending = bus.requestApproval({ id: 'edit', ...edit });
      await settled();

      const oversizedNotice = calls.find(call => call.method === 'sendMessage' && String(call.payload.text).includes('review the complete permission request'));
      const customNotice = calls.filter(call => call.method === 'sendMessage' && String(call.payload.text).includes('review the complete permission request'))[1];
      const writeNotice = calls.find(call => call.method === 'sendMessage' && String(call.payload.text).includes('hello\nworld'))!;
      const editNotice = calls.find(call => call.method === 'sendMessage' && String(call.payload.text).includes('Remove:\na\nAdd:\nb'))!;
      expect(oversizedNotice?.payload.reply_markup).toEqual({ inline_keyboard: [] });
      expect(customNotice?.payload.reply_markup).toEqual({ inline_keyboard: [] });
      expect(writeNotice.payload.text).toContain('sample.txt');
      expect(editNotice.payload.text).toContain('app.ts');
      expect(delivery.mock.calls).toEqual([['oversized', false], ['custom', false], ['write', true], ['edit', true]]);
      expect(JSON.stringify(calls)).not.toContain('fixture private');
      expect(JSON.stringify(calls)).not.toContain('private prompt');
      expect(bus.getApproval('oversized')?.detail.context).toContain('fixture private body');

      await tap(oversizedNotice!.messageId!, 'a:oversized:approve');
      await tap(customNotice!.messageId!, 'a:custom:approve');
      expect(bus.getApproval('oversized')).toBeDefined();
      expect(bus.getApproval('custom')).toBeDefined();

      await tap(writeNotice.messageId!, 'a:write:approve');
      await tap(editNotice.messageId!, 'a:edit:approve');
      await expect(writePending).resolves.toMatchObject({ by: 'telegram', action: 'approve' });
      await expect(editPending).resolves.toMatchObject({ by: 'telegram', action: 'approve' });
      bus.decide({ approvalId: 'oversized', action: 'reject', by: 'web' });
      bus.decide({ approvalId: 'custom', action: 'reject', by: 'web' });
      await expect(bigPending).resolves.toMatchObject({ action: 'reject', by: 'web' });
      await expect(customPending).resolves.toMatchObject({ action: 'reject', by: 'web' });
    } finally {
      bus.reset();
      dispose();
    }
  });

  it('reports an actionable Telegram request as undelivered when sending fails', async () => {
    const { bot } = fixture();
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    vi.spyOn(bot.api, 'sendMessage').mockRejectedValueOnce(new Error('offline'));
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, vi.fn(), delivery);
    try {
      void approval(bus, 'offline');
      await settled();
      expect(delivery.mock.calls).toEqual([['offline', false]]);
    } finally {
      bus.reset();
      dispose();
    }
  });

  it('retries polling after a transient outage', async () => {
    vi.useFakeTimers();
    const { bot } = fixture();
    const controller = new AbortController();
    const report = vi.fn();
    const availability = vi.fn();
    const updates = vi.spyOn(bot.api, 'getUpdates')
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([])
      .mockImplementation(async () => {
        controller.abort();
        return [];
      });
    const polling = pollTelegram(bot, ['message'], controller.signal, report, availability);
    await vi.advanceTimersByTimeAsync(1000);
    await polling;
    expect(report.mock.calls.flat()).toEqual([
      'Telegram polling paused while the connection recovers.',
      'Telegram polling reconnected.',
    ]);
    expect(availability.mock.calls.flat()).toEqual([true, false, true]);
    expect(updates.mock.calls.map(([options]) => options?.timeout)).toEqual([0, 20, 0, 20]);
  });
});


describe('Telegram question answers', () => {
  it('delivers to the paired chat and accepts only the reply tied to the question', async () => {
    const { bot, calls, reply } = fixture();
    const bus = new Bus({ mode: 'live' });
    const inputs = new InputRequests(bus);
    inputs.setTelegramAvailable(true);
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, undefined, undefined, inputs);
    try {
      const questions = [{ question: 'Example question?', header: 'Example', options: [{ label: 'Yes', description: 'Example' }], multiSelect: false }];
      const { result } = inputs.create('session', questions, 10000);
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage');
      expect(sent?.payload.text).toContain('Example question?');
      await reply(999, 'not this question');
      expect(inputs.list()).toHaveLength(1);
      await reply(sent!.messageId!, 'Yes');
      await expect(result).resolves.toEqual(['Yes']);
      expect(inputs.list()).toHaveLength(0);
    } finally { dispose(); inputs.close(); }
  });

  it('delivers a pending remote question when the Telegram receiver starts', async () => {
    const { bot, calls } = fixture();
    const bus = new Bus({ mode: 'live' });
    const inputs = new InputRequests(bus); inputs.setWebAvailable(true);
    const { result } = inputs.create('session', [{ question: 'Pending example?', header: 'Example', options: [], multiSelect: false }], 10000);
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, undefined, undefined, inputs);
    try {
      await settled();
      expect(calls.find(call => call.method === 'sendMessage')?.payload.text).toContain('Pending example?');
    } finally { inputs.close(); await result; dispose(); }
  });

  it('returns control to Claude Code from the matching Telegram button', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const inputs = new InputRequests(bus); inputs.setTelegramAvailable(true);
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, undefined, undefined, inputs);
    try {
      const { request, result } = inputs.create('session', [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }], 10000);
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      await tap(999, `i:${request.id}:native`);
      expect(inputs.list()).toHaveLength(1);
      await tap(sent.messageId!, `i:${request.id}:native`);
      await expect(result).resolves.toBeUndefined();
    } finally { dispose(); inputs.close(); }
  });

  it('falls back if Telegram delivery fails and no web client is available', async () => {
    const { bot } = fixture();
    bot.api.config.use(async () => { throw new Error('network failure'); });
    const bus = new Bus({ mode: 'live' });
    const inputs = new InputRequests(bus); inputs.setTelegramAvailable(true);
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, inputs);
    try {
      const { result } = inputs.create('session', [{ question: 'Example?', header: 'Example', options: [], multiSelect: false }], 10000);
      await expect(result).resolves.toBeUndefined();
    } finally { dispose(); inputs.close(); }
  });
});

describe('managed Codex Telegram', () => {
  it('requires delivery, polling availability and the original message for command decisions', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const approval = { id: 'approval', threadId: 'thread', status: 'pending', view: {
      kind: 'command', threadId: 'thread', turnId: 'turn', itemId: 'item', command: 'pwd', cwd: '/workspace',
      contextComplete: true, available: ['accept', 'acceptForSession', 'decline'],
    } };
    const delivery = vi.fn();
    const decide = vi.fn(() => 'submitted');
    const managed = { snapshot: () => ({ threads: [], approvals: [approval], inputs: [] }), subscribe: () => () => {}, telegramDelivery: delivery, decideTelegram: decide } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      expect(sent.payload.text).toContain('pwd');
      expect(JSON.stringify(sent.payload.reply_markup)).toContain('acceptForSession');
      expect(sent.payload.text).toContain('allows this command for this session');
      expect(delivery).toHaveBeenCalledWith('approval', false);
      await tap(sent.messageId!, 'mc:approval:accept');
      expect(decide).not.toHaveBeenCalled();
      available(true);
      expect(delivery).toHaveBeenLastCalledWith('approval', true);
      await tap(sent.messageId! + 1, 'mc:approval:accept');
      expect(decide).not.toHaveBeenCalled();
      await tap(sent.messageId!, 'mc:approval:accept', { id: 99, is_bot: false, first_name: 'Other' });
      expect(decide).not.toHaveBeenCalled();
      await tap(sent.messageId!, 'mc:approval:acceptForSession');
      expect(decide).toHaveBeenCalledOnce();
      expect(decide).toHaveBeenCalledWith('thread', 'approval', 'acceptForSession', expect.any(String));
      available(false);
      expect(delivery).toHaveBeenLastCalledWith('approval', false);
    } finally { dispose(); }
  });

  it('shows a complete file diff and does not offer session approval', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const approval = { id: 'file', threadId: 'thread', status: 'pending', view: {
      kind: 'file', threadId: 'thread', turnId: 'turn', itemId: 'item', contextComplete: true,
      changes: [{ path: '/workspace/file', movePath: '/workspace/moved', operation: 'update', diff: '@@ -1 +1 @@\n-old\n+new\n' }], available: ['accept', 'acceptForSession', 'decline'],
    } };
    const decide = vi.fn(() => 'submitted');
    const managed = { snapshot: () => ({ threads: [], approvals: [approval], inputs: [] }), subscribe: () => () => {}, telegramDelivery: vi.fn(), decideTelegram: decide } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      expect(sent.payload.text).toContain('move: /workspace/file → /workspace/moved');
      expect(sent.payload.text).toContain('@@ -1 +1 @@\n-old\n+new\n');
      expect(JSON.stringify(sent.payload.reply_markup)).not.toContain('acceptForSession');
      await tap(sent.messageId!, 'mc:file:accept');
      expect(decide).toHaveBeenCalledOnce();
    } finally { dispose(); }
  });

  it('invalidates the old Telegram message when the file review changes', async () => {
    const { bot, calls, tap } = fixture();
    const bus = new Bus({ mode: 'live' });
    const approval = { id: 'file', threadId: 'thread', status: 'pending', view: {
      kind: 'file', contextComplete: true, changes: [{ path: '/file', operation: 'update', diff: '@@ -1 +1 @@\n-old\n+new\n' }], available: ['accept', 'decline'],
    } };
    let changed = () => {};
    const decide = vi.fn(() => 'submitted');
    const managed = { snapshot: () => ({ threads: [], approvals: [approval], inputs: [] }), subscribe: (listener: () => void) => { changed = listener; return () => {}; }, telegramDelivery: vi.fn(), decideTelegram: decide } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      const old = calls.find(call => call.method === 'sendMessage')!;
      approval.view.contextComplete = false;
      approval.view.available = ['decline'];
      changed();
      await settled();
      await tap(old.messageId!, 'mc:file:accept');
      expect(decide).not.toHaveBeenCalled();
      const replacement = calls.filter(call => call.method === 'sendMessage').at(-1)!;
      expect(JSON.stringify(replacement.payload.reply_markup)).not.toContain(':accept');
    } finally { dispose(); }
  });

  it('does not send or enable an oversized file diff', async () => {
    const { bot, calls } = fixture();
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    const managed = { snapshot: () => ({ threads: [], approvals: [{ id: 'large', threadId: 'thread', status: 'pending', view: {
      kind: 'file', contextComplete: true, changes: [{ path: '/workspace/file', operation: 'update', diff: 'x'.repeat(4000) }], available: ['accept', 'decline'],
    } }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: delivery } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed);
    try { await settled(); expect(calls.filter(call => call.method === 'sendMessage')).toHaveLength(0); expect(delivery).not.toHaveBeenCalledWith('large', true); }
    finally { dispose(); }
  });

  it('confirms the selected permission subset before granting it for this turn', async () => {
    const { bot, calls, tap, reply } = fixture();
    const bus = new Bus({ mode: 'live' });
    const approval = { id: 'perm', threadId: 'thread', status: 'pending', view: { kind: 'permission', contextComplete: true, sessionAvailable:true, cwd: '/work', environmentId: 'local', choices: [
      { id: 'network', kind: 'network' }, { id: 'read:1', kind: 'read', path: '/work/a' },
    ], available: ['grant', 'decline'] } };
    const decide = vi.fn(() => 'submitted');
    const managed = { snapshot: () => ({ threads: [], approvals: [approval], inputs: [] }), subscribe: () => () => {}, telegramDelivery: vi.fn(), permissionTelegram: decide } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      const original = calls.find(call => call.method === 'sendMessage')!;
      expect(original.payload.text).toContain('Network access');
      expect(original.payload.text).toContain('Read: /work/a');
      await tap(original.messageId!, 'mc:perm:grant');
      expect(decide).not.toHaveBeenCalled();
      await reply(original.messageId!, '2');
      const confirmation = calls.filter(call => call.method === 'sendMessage').at(-1)!;
      expect(confirmation.payload.text).toContain('Read: /work/a');
      expect(confirmation.payload.text).toContain('this turn or for the rest of this session');
      expect(confirmation.payload.text).not.toContain('Network access');
      await tap(original.messageId!, 'mc:perm:grant');
      expect(decide).not.toHaveBeenCalled();
      await reply(original.messageId!, '1');
      const replacement = calls.filter(call => call.method === 'sendMessage').at(-1)!;
      await tap(confirmation.messageId!, 'mc:perm:grant');
      expect(decide).not.toHaveBeenCalled();
      await tap(replacement.messageId!, 'mc:perm:grantSession');
      expect(decide).toHaveBeenCalledWith('thread', 'perm', 'grant', ['network'], expect.any(String), 'session');
    } finally { dispose(); }
  });

  it('does not make a failed Telegram delivery actionable', async () => {
    const { bot } = fixture();
    vi.spyOn(bot.api, 'sendMessage').mockRejectedValue(new Error('offline'));
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    const managed = { snapshot: () => ({ threads: [], approvals: [{ id: 'failed', threadId: 't', status: 'pending', view: { kind: 'command', command: 'pwd', cwd: '/', contextComplete: true, available: ['accept'] } }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: delivery } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      expect(delivery).toHaveBeenCalledWith('failed', false);
      expect(delivery).not.toHaveBeenCalledWith('failed', true);
    } finally { dispose(); }
  });

  it('retries transient managed delivery failure without marking it actionable early', async () => {
    const { bot, calls } = fixture();
    const original = bot.api.sendMessage.bind(bot.api);
    vi.spyOn(bot.api, 'sendMessage').mockRejectedValueOnce(new Error('temporary')).mockImplementation(original);
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    const managed = { snapshot: () => ({ threads: [], approvals: [{ id: 'retry', threadId: 't', status: 'pending', view: { kind: 'command', command: 'pwd', cwd: '/', contextComplete: true, available: ['accept'] } }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: delivery } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      expect(delivery).toHaveBeenCalledWith('retry', false);
      expect(delivery).not.toHaveBeenCalledWith('retry', true);
      await vi.waitFor(() => expect(delivery).toHaveBeenCalledWith('retry', true), { timeout: 2500 });
      expect(calls.filter(call => call.method === 'sendMessage')).toHaveLength(1);
    } finally { dispose(); }
  });

  it('limits retries while a delivery continues to fail', async () => {
    vi.useFakeTimers();
    const { bot } = fixture();
    const send = vi.spyOn(bot.api, 'sendMessage').mockRejectedValue(new Error('temporary'));
    const bus = new Bus({ mode: 'live' });
    const managed = { snapshot: () => ({ threads: [], approvals: [{ id: 'retry-limit', threadId: 't', status: 'pending', view: { kind: 'command', command: 'pwd', cwd: '/', contextComplete: true, available: ['accept'] } }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: vi.fn() } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed);
    try {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(send).toHaveBeenCalledTimes(3);
    } finally { dispose(); }
  });

  it('does not retry a permanent Telegram API failure', async () => {
    vi.useFakeTimers();
    const { bot } = fixture();
    const failure = new GrammyError('rejected', { ok: false, error_code: 403, description: 'Forbidden' }, 'sendMessage', {});
    const send = vi.spyOn(bot.api, 'sendMessage').mockRejectedValue(failure);
    const bus = new Bus({ mode: 'live' });
    const managed = { snapshot: () => ({ threads: [], approvals: [{ id: 'permanent', threadId: 't', status: 'pending', view: { kind: 'command', command: 'pwd', cwd: '/', contextComplete: true, available: ['accept'] } }], inputs: [] }), subscribe: () => () => {}, telegramDelivery: vi.fn() } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed);
    try {
      await vi.advanceTimersByTimeAsync(5000);
      expect(send).toHaveBeenCalledOnce();
    } finally { dispose(); }
  });

  it('cancels a delivery retry after the request is resolved', async () => {
    const { bot, calls } = fixture();
    const original = bot.api.sendMessage.bind(bot.api);
    vi.spyOn(bot.api, 'sendMessage').mockRejectedValueOnce(new Error('temporary')).mockImplementation(original);
    const bus = new Bus({ mode: 'live' });
    let pending = true;
    let changed = () => {};
    const managed = { snapshot: () => ({ threads: [], approvals: pending ? [{ id: 'ended', threadId: 't', status: 'pending', view: { kind: 'command', command: 'pwd', cwd: '/', contextComplete: true, available: ['accept'] } }] : [], inputs: [] }), subscribe: (listener: () => void) => { changed = listener; return () => {}; }, telegramDelivery: vi.fn() } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed);
    try {
      await settled();
      pending = false;
      changed();
      await new Promise(resolve => setTimeout(resolve, 1100));
      expect(calls.filter(call => call.method === 'sendMessage')).toHaveLength(0);
    } finally { dispose(); }
  });

  it('maps replies to question IDs and checks the original message', async () => {
    const { bot, calls, reply } = fixture();
    const bus = new Bus({ mode: 'live' });
    const input = { id: 'question', threadId: 'thread', status: 'pending', questions: [
      { id: 'first', header: 'First', question: 'Pick', isSecret: false, isOther: false, options: [{ label: 'A', description: 'Option' }] },
      { id: 'second', header: 'Second', question: 'Explain', isSecret: false, isOther: true, options: null },
    ] };
    const answer = vi.fn(() => 'submitted');
    const managed = { snapshot: () => ({ threads: [], approvals: [], inputs: [input] }), subscribe: () => () => {}, telegramDelivery: vi.fn(), answerTelegram: answer } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      await reply(sent.messageId! + 1, 'A\ntext');
      expect(answer).not.toHaveBeenCalled();
      await reply(sent.messageId!, 'A\ntext');
      expect(answer).toHaveBeenCalledWith('thread', 'question', { first: 'A', second: 'text' }, expect.any(String));
    } finally { dispose(); }
  });

  it('does not send secret question content or register it as actionable', async () => {
    const { bot, calls } = fixture();
    const bus = new Bus({ mode: 'live' });
    const delivery = vi.fn();
    const managed = { snapshot: () => ({ threads: [], approvals: [], inputs: [{ id: 'secret', threadId: 't', status: 'pending', questions: [{ id: 'q', header: 'private header', question: 'private question', isSecret: true, isOther: true, options: null }] }] }), subscribe: () => () => {}, telegramDelivery: delivery } as unknown as import('../codex/shared-sessions.js').SharedSessions;
    let available: (value: boolean) => void = () => {};
    const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, managed, set => { available = set; });
    try {
      available(true);
      await settled();
      const sent = calls.find(call => call.method === 'sendMessage')!;
      expect(sent.payload.text).toContain('sensitive question');
      expect(sent.payload.text).not.toContain('private');
      expect(delivery).not.toHaveBeenCalledWith('secret', true);
    } finally { dispose(); }
  });
});

it('routes a Telegram callback through the actual managed request lifecycle', async () => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { SharedSessions } = await import('../codex/shared-sessions.js');
  const dir = mkdtempSync(join(tmpdir(), 'agentmast-telegram-flow-'));
  const executable = join(dir, 'codex');
  const id = '018fedcb-1234-7890-abcd-0123456789ab';
  writeFileSync(executable, `#!${process.execPath}\n
const readline=require('node:readline');const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
readline.createInterface({input:process.stdin}).on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize')send({id:m.id,result:{codexHome:process.env.CODEX_HOME}});
if(m.method==='thread/start')send({id:m.id,result:{thread:{id:'${id}',cwd:m.params.cwd,ephemeral:false}}});
if(m.method==='turn/start'){send({method:'turn/started',params:{threadId:'${id}',turn:{id:'turn'}}});send({id:m.id,result:{turn:{id:'turn'}}});send({id:'approval',method:'item/commandExecution/requestApproval',params:{threadId:'${id}',turnId:'turn',itemId:'item',kind:'command',command:'pwd',cwd:'/workspace',availableDecisions:['accept','decline']}});}
});`);
  chmodSync(executable, 0o700);
  const { bot, calls, tap } = fixture();
  const bus = new Bus({ mode: 'live' });
  const manager = new SharedSessions(executable, dir);
  manager.setWebAvailable(true);
  let available: (value: boolean) => void = () => {};
  const dispose = installTelegramApprovals(bot, { token, chatId: 41, userId: 41 }, bus, () => {}, undefined, undefined, manager, set => { available = set; });
  try {
    available(true);
    await manager.create('/workspace');
    await manager.send(id, 'start');
    await vi.waitFor(() => expect(manager.snapshot().approvals).toHaveLength(1));
    const approval = manager.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    const sent = calls.find(call => call.method === 'sendMessage')!;
    await tap(sent.messageId!, `mc:${approval.id}:accept`);
    expect(manager.decide(id, approval.id, 'decline')).toBe('submitting');
  } finally {
    dispose();
    await manager.close();
    bus.reset();
    rmSync(dir, { recursive: true, force: true });
  }
});

it('shows and submits the exact persistent command prefix through Telegram only once', async () => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { installManagedCodexTelegram } = await import('./managed-codex.js');
  const { bot, calls, tap } = fixture();
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const telegram = installManagedCodexTelegram(bot, 41, sessions, () => {});
  telegram.setAvailable(true);
  const prefix = ['git', 'status'];
  const offered = { acceptWithExecpolicyAmendment: { execpolicy_amendment: prefix } };
  try {
    connection.onMessage?.('upstream', Buffer.from(JSON.stringify({ id:22, method:'item/commandExecution/requestApproval', params:{ threadId:'thread', turnId:'turn', itemId:'item', kind:'command', command:'git status', cwd:'/workspace', proposedExecpolicyAmendment:prefix, availableDecisions:['accept', offered, 'decline'] } })), false);
    const approval = sessions.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    await settled();
    const sent = calls.find(call => call.method === 'sendMessage')!;
    expect(sent.payload.text).toContain(JSON.stringify(prefix));
    expect(sent.payload.text).toContain('across sessions until removed');
    expect(JSON.stringify(sent.payload.reply_markup)).toContain('Allow similar persistently');
    expect(sent.payload.reply_markup).toMatchObject({ inline_keyboard: [[{text:'Allow once'}, {text:'Allow similar persistently'}, {text:'Deny'}]] });
    await tap(sent.messageId!, `mc:${approval.id}:prefix`);
    await tap(sent.messageId!, `mc:${approval.id}:prefix`);
    expect(upstream).toHaveBeenCalledOnce();
    expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({ decision:offered });
  } finally { telegram.dispose(); connection.onClose?.(); }
});

it('sends a selected proxied permission subset for the session only once', async () => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { installManagedCodexTelegram } = await import('./managed-codex.js');
  const { bot, calls, tap, reply } = fixture();
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const telegram = installManagedCodexTelegram(bot, 41, sessions, () => {});
  telegram.setAvailable(true);
  const receive = (direction: 'client' | 'upstream', msg: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(msg)), false);
  try {
    receive('client', { id:1, method:'initialize', params:{capabilities:{experimentalApi:true}} });
    receive('upstream', { id:1, result:{userAgent:'Codex 0.173.0-alpha.4.1'} });
    receive('upstream', { id:22, method:'item/permissions/requestApproval', params:{threadId:'thread',turnId:'turn',itemId:'item',cwd:'/workspace',permissions:{network:{enabled:true},fileSystem:{read:['/workspace/a']}}} });
    const approval = sessions.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    await settled();
    const sent = calls.find(call => call.method === 'sendMessage')!;
    await reply(sent.messageId!, '2');
    const confirm = calls.filter(call => call.method === 'sendMessage').at(-1)!;
    expect(confirm.payload.text).toContain('Read: /workspace/a');
    expect(confirm.payload.text).not.toContain('Network access');
    await tap(confirm.messageId!, `mc:${approval.id}:grantSession`);
    await tap(confirm.messageId!, `mc:${approval.id}:grantSession`);
    expect(upstream).toHaveBeenCalledOnce();
    expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({permissions:{fileSystem:{read:['/workspace/a'],write:null}},scope:'session'});
  } finally { telegram.dispose(); connection.onClose?.(); }
});

it('accepts direct number selection when a single permission request is pending', async () => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { installManagedCodexTelegram } = await import('./managed-codex.js');
  const { bot, calls, tap } = fixture();
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const telegram = installManagedCodexTelegram(bot, 41, sessions, () => {});
  telegram.setAvailable(true);
  const receive = (direction: 'client' | 'upstream', msg: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(msg)), false);
  try {
    receive('client', { id:1, method:'initialize', params:{capabilities:{experimentalApi:true}} });
    receive('upstream', { id:1, result:{userAgent:'Codex 0.173.0-alpha.4.1'} });
    receive('upstream', { id:22, method:'item/permissions/requestApproval', params:{threadId:'thread',turnId:'turn',itemId:'item',cwd:'/workspace',permissions:{fileSystem:{write:['/workspace/a']}}} });
    const approval = sessions.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    await settled();
    await bot.handleUpdate({ update_id:99, message:{ message_id:501, date:1, chat:privateChat, from:operator, text:'1' } });
    const confirm = calls.filter(call => call.method === 'sendMessage').at(-1)!;
    expect(confirm.payload.text).toContain('Write: /workspace/a');
    await tap(confirm.messageId!, `mc:${approval.id}:grantSession`);
    expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({permissions:{fileSystem:{read:null,write:['/workspace/a']}},scope:'session'});
  } finally { telegram.dispose(); connection.onClose?.(); }
});

it.each([false, true])('submits the offered session decision with the correct command or host scope (network=%s)', async network => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { installManagedCodexTelegram } = await import('./managed-codex.js');
  const { bot, calls, tap } = fixture();
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const telegram = installManagedCodexTelegram(bot, 41, sessions, () => {});
  telegram.setAvailable(true);
  try {
    connection.onMessage?.('upstream', Buffer.from(JSON.stringify({ id:22, method:'item/commandExecution/requestApproval', params:{ threadId:'thread', turnId:'turn', itemId:'item', kind:'command', command:'curl https://example.test', cwd:'/workspace', ...(network ? { networkApprovalContext:{host:'example.test',protocol:'https'} } : {}), availableDecisions:['accept', 'acceptForSession', 'decline'] } })), false);
    const approval = sessions.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    await settled();
    const sent = calls.find(call => call.method === 'sendMessage')!;
    expect(sent.payload.text).toContain(network ? 'allows this host for this conversation' : 'allows this command for this session');
    expect(JSON.stringify(sent.payload.reply_markup)).toContain(network ? 'Allow host for session' : 'Allow command for session');
    await tap(sent.messageId!, `mc:${approval.id}:acceptForSession`);
    await tap(sent.messageId!, `mc:${approval.id}:acceptForSession`);
    expect(upstream).toHaveBeenCalledOnce();
    expect(JSON.parse(upstream.mock.calls[0][0]).result).toEqual({ decision:'acceptForSession' });
  } finally { telegram.dispose(); connection.onClose?.(); }
});

it.each(['telegram', 'terminal'] as const)('closes the competing proxied Telegram button when %s wins', async winner => {
  const { ProxyTelegramSessions } = await import('../codex/proxy-telegram-sessions.js');
  const { installManagedCodexTelegram } = await import('./managed-codex.js');
  const { mergeManagedSessions } = await import('./managed-sessions.js');
  const { bot, calls, tap } = fixture();
  const sessions = new ProxyTelegramSessions();
  const upstream = vi.fn((_message: string) => true);
  const connection: import('../codex/proxy-transport.js').ProxyConnection = { sendClient: () => true, sendUpstream: upstream, close: () => {} };
  sessions.attach(connection);
  const telegram = installManagedCodexTelegram(bot, 41, mergeManagedSessions(new ProxyTelegramSessions(), sessions), () => {});
  telegram.setAvailable(true);
  const receive = (direction: 'client' | 'upstream', msg: unknown) => connection.onMessage?.(direction, Buffer.from(JSON.stringify(msg)), false);
  try {
    receive('upstream', { id: 22, method: 'item/commandExecution/requestApproval', params: { threadId: 'thread', turnId: 'turn', itemId: 'item', kind: 'command', command: 'pwd', cwd: '/workspace', environmentId: 'local', availableDecisions: ['accept', 'decline'] } });
    const approval = sessions.snapshot().approvals[0];
    await vi.waitFor(() => expect(calls.some(call => call.method === 'sendMessage')).toBe(true));
    await settled();
    const sent = calls.find(call => call.method === 'sendMessage')!;
    expect(sent.payload.text).toContain('Environment: local');
    if (winner === 'telegram') {
      await tap(sent.messageId!, `mc:${approval.id}:accept`);
      receive('client', { id: 22, result: { decision: 'decline' } });
    } else {
      receive('client', { id: 22, result: { decision: 'decline' } });
      await tap(sent.messageId!, `mc:${approval.id}:accept`);
    }
    expect(upstream).toHaveBeenCalledOnce();
    expect(JSON.parse(upstream.mock.calls[0][0]).result.decision).toBe(winner === 'telegram' ? 'accept' : 'decline');
    await vi.waitFor(() => expect(calls.some(call => call.method === 'editMessageText' && String(call.payload.text).includes('no longer pending'))).toBe(true));
    await tap(sent.messageId!, `mc:${approval.id}:accept`);
    expect(upstream).toHaveBeenCalledOnce();
  } finally { telegram.dispose(); connection.onClose?.(); }
});
