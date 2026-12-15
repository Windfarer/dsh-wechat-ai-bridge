import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Bridge, formatPrompt } from '../lib/bridge.js';
import { emptyState } from '../lib/state.js';
import { normalizeConfig } from '../lib/util.js';

const group = { username: 'test-group@chatroom', display_name: '测试群' };
const privateChat = { username: 'test-sender', display_name: '测试联系人' };
const profile = { username: 'test-sender', nick_name: '测试全局昵称', remark: '测试备注' };
const item = (fields = {}, mentioned = false) => ({
  message: {
    type: 1, create_time: 1, time: '00:00:01', text: '测试消息',
    sender_username: profile.username, sender_display: '测试群昵称', ...fields,
  },
  mentioned,
});

function fixture(api = {}) {
  const logs = [];
  const store = { data: emptyState(), save() {} };
  store.data.selfUsername = 'test-self';
  const logger = {
    info() {}, rate: (...args) => logs.push(args), clean: error => String(error),
  };
  const bridge = new Bridge({}, normalizeConfig(), store, { client: {}, ...api }, logger);
  return { bridge, logs, store };
}

test('group prompt labels global and group nicknames, keeping time, content and mentions', () => {
  const prompt = formatPrompt(group, [item({
    sender_nick_name: profile.nick_name, sender_remark: profile.remark,
  }, true)], '测试机器人群昵称', 4000);
  assert.ok(prompt.includes('发送者微信昵称：测试全局昵称\n发送者ID：test-sender\n'));
  assert.ok(prompt.includes('发送者群昵称：测试群昵称'));
  assert.ok(prompt.includes('时间：00:00:01'));
  assert.ok(prompt.includes('本条消息 @ 了你。'));
  assert.ok(prompt.includes('内容：\n测试消息'));
  assert.ok(!prompt.includes('发送者：'));
  assert.ok(!prompt.includes('发送者备注：'));
});

test('private prompt labels global nickname and only a distinct, nonempty remark', () => {
  for (const [nickname, remark, expectedRemark] of [
    [profile.nick_name, profile.remark, profile.remark],
    [profile.nick_name, profile.nick_name, ''],
    [profile.nick_name, '', ''],
    ['', profile.remark, profile.remark],
  ]) {
    const prompt = formatPrompt(privateChat, [item({
      sender_nick_name: nickname, sender_remark: remark, sender_display: '测试好友备注',
    })], '', 4000);
    assert.ok(prompt.includes(`发送者微信昵称：${nickname || '未知'}\n发送者ID：test-sender\n`));
    assert.equal(prompt.includes('发送者备注：'), Boolean(expectedRemark));
    if (expectedRemark) assert.ok(prompt.includes(`发送者备注：${expectedRemark}`));
    assert.ok(!prompt.includes('发送者群昵称：'));
    assert.ok(!prompt.includes('测试好友备注'));
  }
});

test('missing metadata stays unknown, without using display names as global nicknames', () => {
  const prompt = formatPrompt(group, [item({ sender_username: '', sender_display: '' })], '', 4000);
  assert.ok(prompt.includes('发送者微信昵称：未知\n发送者ID：未知\n'));
  assert.ok(prompt.includes('发送者群昵称：未知'));
  const displayed = formatPrompt(group, [item()], '', 4000);
  assert.ok(displayed.includes('发送者微信昵称：未知\n发送者ID：test-sender\n'));
  assert.ok(displayed.includes('发送者群昵称：测试群昵称'));
});

test('voice prompts use the transcription and fall back to the legacy text suffix', () => {
  const transcribed = formatPrompt(privateChat, [item({
    type: 34, type_name: '语音', text: '【语音】旧字段不应优先', voice_to_text: '今天天气怎么样',
  })], '', 4000);
  assert.ok(transcribed.includes('内容：\n【语音转文字】今天天气怎么样'));
  assert.ok(!transcribed.includes('旧字段不应优先'));
  const legacy = formatPrompt(privateChat, [item({
    type: 34, type_name: '语音', text: '【语音】旧版转写文本', voice_to_text: '',
  })], '', 4000);
  assert.ok(legacy.includes('【语音转文字】旧版转写文本'));
  const empty = formatPrompt(privateChat, [item({
    type: 34, type_name: '语音', text: '【语音】', voice_to_text: '',
  })], '', 4000);
  assert.ok(empty.includes('【语音】（未获取到转写文字）'));
});

test('group voice mention matching uses the transcript', () => {
  const { bridge } = fixture();
  bridge.identityNames.add('Nemu');
  const voice = item({
    type: 34, type_name: '语音', text: '【语音】@Nemu 在吗', voice_to_text: '@Nemu 在吗',
  }).message;
  assert.equal(bridge.mentioned(group, voice), true);
  voice.voice_to_text = '在吗';
  assert.equal(bridge.mentioned(group, voice), false);
});

test('quoting a message that mentions the bot is not a mention by the sender', () => {
  const { bridge } = fixture();
  bridge.identityNames.add('Nemu');
  // wechat-ai appends the quoted message, and the quote here contains @Nemu.
  const quoted = item({
    type: 49, type_name: '引用消息',
    text: '这位师傅，你在末世里发财有什么用\n引用：Aqua: @Nemu 那末世干啥能发财',
  }).message;
  assert.equal(bridge.mentioned(group, quoted), false);
  // The sender's own comment still triggers when it mentions the bot directly.
  const direct = item({
    type: 49, type_name: '引用消息',
    text: '@Nemu 你说的这个不太对\n引用：Aqua: 别的消息',
  }).message;
  assert.equal(bridge.mentioned(group, direct), true);
  // A plain text message containing the literal marker is still matched as written.
  const plain = item({ text: '标题\n引用：这条是正文 @Nemu' }).message;
  assert.equal(bridge.mentioned(group, plain), true);
});

test('persona is prepended only when configured', () => {
  const batch = [item()];
  assert.ok(!formatPrompt(group, batch, '', 4000).includes('［角色设定］'));
  const prompt = formatPrompt(group, batch, '', 4000, '你叫小七，语气活泼。');
  assert.ok(prompt.startsWith('［角色设定］\n请始终遵循以下人设：\n你叫小七，语气活泼。\n\n［微信新消息］'));
  assert.ok(prompt.includes('内容：\n测试消息'));
  assert.ok(formatPrompt(group, batch, '', 4000, '   ').startsWith('［微信新消息］'));
});

test('prompt remains chronological and reserves reply instructions when truncated', () => {
  const batch = [item({ create_time: 2, text: '较晚消息' }), item({ text: '较早消息' })];
  const prompt = formatPrompt(group, batch, '', 4000);
  assert.ok(prompt.indexOf('较早消息') < prompt.indexOf('较晚消息'));
  const longBatch = [item({ text: '测试内容'.repeat(1000) })];
  const full = formatPrompt(group, longBatch, '', 10000);
  const suffix = full.slice(full.indexOf('\n\n请直接输出'));
  const truncated = formatPrompt(group, longBatch, '', 500);
  assert.equal(truncated.length, 500);
  assert.ok(truncated.endsWith(suffix));
  assert.equal(formatPrompt(group, longBatch, '', 20), full.slice(0, 20));
});

test('resolution uses an exact contact match once per distinct sender and reuses fresh cache', async () => {
  const calls = [];
  const { bridge, store } = fixture({
    async searchContacts(username, limit) {
      calls.push([username, limit]);
      return { contacts: [{ ...profile, username: 'test-other', nick_name: '错误匹配' }, profile] };
    },
  });
  const stateBefore = JSON.stringify(store.data);
  const batch = [item(), item(), item({ sender_username: '' }), item({ sender_username: 'test-self' })];
  await bridge.resolveSenderNicknames(batch);
  await bridge.resolveSenderNicknames([item()]);
  assert.deepEqual(calls, [[profile.username, 5]]);
  for (const { message } of batch.slice(0, 2)) {
    assert.equal(message.sender_nick_name, profile.nick_name);
    assert.equal(message.sender_remark, profile.remark);
    assert.equal(message.sender_display, '测试群昵称');
  }
  for (const { message } of batch.slice(2)) {
    assert.equal(message.sender_nick_name, '');
    assert.equal(message.sender_remark, '');
  }
  assert.equal(JSON.stringify(store.data), stateBefore);
});

test('expired profiles are refreshed and failed refreshes do not reuse stale metadata', async () => {
  let calls = 0;
  const { bridge, logs } = fixture({
    async searchContacts() {
      calls++;
      if (calls === 2) throw new Error('test lookup failure');
      return { contacts: [profile] };
    },
  });
  bridge.rememberSenderProfile({ ...profile, nick_name: '测试旧昵称' });
  const expire = () => { bridge.senderProfiles.get(profile.username).fetchedAt = Date.now() - 30 * 60 * 1000; };
  expire();
  const batch = [item()];
  await bridge.resolveSenderNicknames(batch);
  assert.equal(batch[0].message.sender_nick_name, profile.nick_name);
  expire();
  await assert.doesNotReject(bridge.resolveSenderNicknames(batch));
  assert.equal(batch[0].message.sender_nick_name, '');
  assert.equal(batch[0].message.sender_remark, '');
  assert.equal(bridge.senderProfiles.has(profile.username), false);
  assert.equal(logs[0][0], 'sender-profile');
});

test('missing exact matches and missing nick_name never fall back to other contact fields', async () => {
  const { bridge } = fixture({
    async searchContacts(username) {
      return { contacts: username === profile.username
        ? [{ username, nick_name: '', remark: profile.remark, display_name: '测试显示名', alias: 'test-alias' }]
        : [profile] };
    },
  });
  const batch = [item(), item({ sender_username: 'test-missing' })];
  await bridge.resolveSenderNicknames(batch);
  assert.equal(batch[0].message.sender_nick_name, '');
  assert.equal(batch[0].message.sender_remark, profile.remark);
  assert.equal(batch[1].message.sender_nick_name, '');
  assert.equal(batch[1].message.sender_remark, '');
  assert.equal(bridge.senderProfiles.has('test-missing'), false);
});

test('one room refresh caches all members and retains group-scoped self identity', async () => {
  let roomCalls = 0;
  let searchCalls = 0;
  const { bridge } = fixture({
    async roomMembers(room) {
      assert.equal(room, group.username);
      roomCalls++;
      return { members: [
        { ...profile, display_name: '测试群昵称' },
        { username: 'test-member', display_name: '另一个测试群昵称' },
        { username: 'test-self', nick_name: '测试机器人', display_name: '测试机器人群昵称' },
      ] };
    },
    async searchContacts() { searchCalls++; return { contacts: [] }; },
  });
  await bridge.ensureRoomIdentity(group);
  await bridge.ensureRoomIdentity(group);
  const batch = [item(), item({ sender_username: 'test-member' })];
  await bridge.resolveSenderNicknames(batch);
  assert.equal(roomCalls, 1);
  assert.equal(searchCalls, 0);
  assert.equal(bridge.senderProfiles.size, 3);
  assert.equal(bridge.chatState(group).roomSelfName, '测试机器人群昵称');
  assert.equal(batch[0].message.sender_nick_name, profile.nick_name);
  assert.equal(batch[0].message.sender_remark, profile.remark);
  assert.equal(batch[1].message.sender_nick_name, '');
  assert.equal(batch[1].message.sender_remark, '');
});

test('sender profile cache evicts the oldest fetched entry and stays bounded', () => {
  const { bridge } = fixture();
  for (let i = 0; i < 1000; i++) bridge.rememberSenderProfile({ ...profile, username: `test-sender-${i}` });
  bridge.rememberSenderProfile({ ...profile, username: 'test-sender-0' });
  bridge.rememberSenderProfile({ ...profile, username: 'test-sender-1000' });
  assert.equal(bridge.senderProfiles.size, 1000);
  assert.equal(bridge.senderProfiles.has('test-sender-0'), true);
  assert.equal(bridge.senderProfiles.has('test-sender-1'), false);
  assert.equal(bridge.senderProfiles.has('test-sender-1000'), true);
});

test('room metadata failures are non-fatal and allow contact lookup', async () => {
  const { bridge, logs } = fixture({
    async roomMembers() { throw new Error('test room lookup failure'); },
    async searchContacts() { return { contacts: [profile] }; },
  });
  await assert.doesNotReject(bridge.ensureRoomIdentity(group));
  const batch = [item()];
  await bridge.resolveSenderNicknames(batch);
  assert.equal(batch[0].message.sender_nick_name, profile.nick_name);
  assert.equal(logs[0][0], 'room-members');
});

test('runBatch attaches recent images for visual group follow-ups and preserves image request rules', async t => {
  const cases = [
    { name: 'direct image followed by 你再看看', text: '你再看看', expected: 1 },
    { name: 'look again resends previously delivered pixels', text: '你再看看', sent: true, expected: 1 },
    { name: 'follow-up without recent image', text: '你再看看', remembered: false, expected: 0 },
    { name: 'follow-up with expired image', text: '你再看看', expired: true, expected: 0 },
    { name: 'unrelated text after image', text: '今天天气怎么样', expected: 0 },
    { name: 'explicit image question', text: '图片里有什么', expected: 1 },
    { name: 'explicit image question falls back to media', text: '图片里有什么', remembered: false, expected: 1 },
    { name: 'generic image question keeps sent-image dedupe', text: '图片里有什么', sent: true, expected: 0, reads: 1 },
    { name: 'explicit image reference resends pixels', text: '之前的图片', sent: true, expected: 1 },
    { name: 'direct image resends pixels', text: '', type: 3, sent: true, expected: 1 },
    { name: 'disabled images stay disabled', text: '你再看看', disabled: true, expected: 0 },
    ...['看一下', '再看', '看下', '瞅瞅', '瞧瞧', '这个', '这张', '那个', '那张', '上面', '刚才']
      .map(text => ({ name: `recent image reference: ${text}`, text, expected: 1 })),
  ];
  for (const scenario of cases) await t.test(scenario.name, async () => {
    const now = Math.floor(Date.now() / 1000);
    const data = Buffer.from('test image pixels');
    const image = item({
      type: 3, local_id: 'test-image', create_time: now - 1, text: '',
      image_block: { data: data.toString('base64'), mimeType: 'image/png' },
    }).message;
    const prompts = [];
    const saved = [];
    let reads = 0;
    const { bridge, store, logs } = fixture({
      async searchContacts() { return { contacts: [profile] }; },
      async recentMedia(username) {
        assert.equal(username, group.username);
        reads++;
        return { messages: [image] };
      },
      async sendText() { return { status: 'executed', completed: true }; },
    });
    bridge.identityResolved = true;
    bridge.config.reply.images = !scenario.disabled;
    if (scenario.expired) image.create_time = now - bridge.config.reply.imageContextAgeMs / 1000 - 1;
    // Group images are remembered without triggering a reply; the later @ text runs the batch.
    if (scenario.remembered !== false) bridge.rememberImage(group, image);
    if (scenario.sent) bridge.rememberSentImages(group, [{ hash: bridge.imageHash(data) }]);
    bridge.ctx.attachments = { async saveImages(images) {
      saved.push(...images);
      return images.map(() => 'test-image-attachment');
    } };
    bridge.ensureAgent = async () => ({ sessionId: 'test-session', acceptsImages: true, handle: { agent: {
      followup({ content }) { prompts.push(content); },
      async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
    } } });
    await bridge.runBatch(group, [item({
      type: scenario.type || 1, create_time: now, text: `@测试机器人 ${scenario.text}`,
    }, true)], bridge.pauseGeneration);
    assert.equal(store.data.stats.errors, 0);
    assert.equal(store.data.stats.replies, 1);
    assert.deepEqual(logs, []);
    assert.equal(prompts.length, 1);
    assert.deepEqual(prompts[0].filter(block => block.type === 'image'),
      Array.from({ length: scenario.expected }, () => ({ type: 'image', attachment: 'test-image-attachment' })));
    assert.equal(reads, scenario.reads ?? scenario.expected);
    assert.equal(saved.length, scenario.expected);
    if (scenario.expected) {
      assert.deepEqual(Buffer.from(saved[0].data), data);
      assert.equal(saved[0].mediaType, 'image/png');
    }
  });
});

test('group media context stays with the senders who triggered the batch', async t => {
  const now = Math.floor(Date.now() / 1000);
  const pixelsA = Buffer.from('member A pixels');
  const pixelsB = Buffer.from('member B pixels');
  const imageA = item({ type: 3, local_id: 'img-a', create_time: now - 2, text: '',
    sender_username: 'member-a', sender_display: '甲',
    image_block: { data: pixelsA.toString('base64'), mimeType: 'image/png' } }).message;
  const imageB = item({ type: 3, local_id: 'img-b', create_time: now - 1, text: '',
    sender_username: 'member-b', sender_display: '乙',
    image_block: { data: pixelsB.toString('base64'), mimeType: 'image/png' } }).message;
  const saved = [];
  let prompt = '';
  const { bridge } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    async recentMedia() { return { messages: [imageA, imageB] }; },
    async recentMessagesWithMedia() { return { messages: [imageA, imageB] }; },
    async sendText() { return { status: 'executed', completed: true }; },
  });
  bridge.identityResolved = true;
  // Both members posted a picture; only the asker's own picture may be attached.
  bridge.rememberImage(group, imageA);
  bridge.rememberImage(group, imageB);
  bridge.ctx.attachments = { async saveImages(images) {
    saved.push(...images);
    return images.map(() => 'test-image-attachment');
  } };
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', acceptsImages: true, handle: { agent: {
    followup({ content }) { prompt = content[0].text; },
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  await bridge.runBatch(group, [item({
    sender_username: 'member-b', sender_display: '乙', create_time: now, text: '@测试机器人 图片里有什么',
  }, true)], bridge.pauseGeneration);
  assert.equal(saved.length, 1);
  assert.deepEqual(Buffer.from(saved[0].data), pixelsB);
  assert.ok(prompt.includes('来自 乙'));
});

test('group file context is scoped to the sender of the triggering message', t => {
  const { bridge } = fixture();
  const now = Math.floor(Date.now() / 1000);
  bridge.fileContext.set(group.username, [
    { localId: 'file-a', createTime: now - 2, name: 'a.txt', filePath: 'a', size: 1, senderUsername: 'member-a' },
    { localId: 'file-b', createTime: now - 1, name: 'b.txt', filePath: 'b', size: 1, senderUsername: 'member-b' },
  ]);
  const batch = [{ message: item({ sender_username: 'member-b', create_time: now }).message, mentioned: true }];
  assert.deepEqual(bridge.filesForBatch(group, batch).map(file => file.localId), ['file-b']);
});

test('a burst of media can hide the newest picture from the media window; the message feed recovers it', async () => {
  const now = Math.floor(Date.now() / 1000);
  const data = Buffer.from('newest image pixels');
  const image = item({
    type: 3, local_id: 'new-image', create_time: now - 1, text: '',
    image_block: { data: data.toString('base64'), mimeType: 'image/png' },
  }).message;
  const prompts = [];
  const saved = [];
  let fallbackReads = 0;
  const { bridge, store, logs } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    // Older voice messages fill the window; the picture itself is not in it.
    async recentMedia() {
      return { messages: [item({ type: 34, local_id: 'old-voice', create_time: now - 3, text: '【语音】' }).message] };
    },
    async recentMessagesWithMedia(username, limit) {
      fallbackReads += 1;
      assert.equal(username, group.username);
      assert.ok(limit >= 30);
      return { messages: [image] };
    },
    async sendText() { return { status: 'executed', completed: true }; },
  });
  bridge.identityResolved = true;
  bridge.rememberImage(group, image);
  bridge.ctx.attachments = { async saveImages(images) {
    saved.push(...images);
    return images.map(() => 'test-image-attachment');
  } };
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', acceptsImages: true, handle: { agent: {
    followup({ content }) { prompts.push(content); },
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  await bridge.runBatch(group, [item({ type: 3, create_time: now, text: '' }, true)], bridge.pauseGeneration);
  assert.equal(store.data.stats.errors, 0);
  assert.deepEqual(logs, []);
  assert.equal(fallbackReads, 1);
  assert.equal(saved.length, 1);
  assert.deepEqual(Buffer.from(saved[0].data), data);
  assert.deepEqual(prompts[0].filter(block => block.type === 'image'), [{ type: 'image', attachment: 'test-image-attachment' }]);
});

test('runBatch resolves after agent readiness, continues on failure and sends a plain group reply', async t => {
  for (const fail of [false, true]) await t.test(fail ? 'failed lookup' : 'successful lookup', async () => {
    const calls = [];
    const sent = [];
    const { bridge, store, logs } = fixture({
      async searchContacts() {
        calls.push('lookup');
        if (fail) throw new Error('test lookup failure');
        return { contacts: [profile] };
      },
      async sendText(args) {
        sent.push(args);
        return { status: 'executed', completed: true };
      },
    });
    bridge.identityResolved = true;
    bridge.ensureAgent = async () => {
      calls.push('agent-ready');
      return { sessionId: 'test-session', handle: { agent: {
        followup({ content }) {
          calls.push('prompt');
          assert.ok(content[0].text.includes(`发送者微信昵称：${fail ? '未知' : profile.nick_name}\n发送者ID：test-sender\n`));
          assert.ok(content[0].text.includes('发送者群昵称：测试群昵称'));
        },
        async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
      } } };
    };
    await bridge.runBatch(group, [item({}, true)], bridge.pauseGeneration);
    assert.deepEqual(calls, ['agent-ready', 'lookup', 'prompt']);
    assert.equal(sent.length, 1);
    assert.equal(Object.hasOwn(sent[0], 'at_user_name'), false);
    assert.equal(sent[0].quote_message, '测试消息');
    assert.equal(store.data.stats.replies, 1);
    assert.equal(store.data.stats.errors, 0);
    assert.equal(logs.length, fail ? 1 : 0);
    assert.ok(!JSON.stringify(store.data).includes(profile.nick_name));
    assert.ok(!JSON.stringify(store.data).includes(profile.remark));
  });
});

test('bare mention detection ignores mention chips and whitespace only', t => {
  const { bridge } = fixture();
  const message = (text, at) => ({ type: 1, text, ...(at ? { at } : {}) });
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005')), true);
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005  ')), true);
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005@Other\u2005')), true);
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005你好')), false);
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005？')), false);
  assert.equal(bridge.isBareMention(group, message('@Nemu\u2005', [{ username: 'bot', name: 'Nemu' }])), true);
  assert.equal(bridge.isBareMention(privateChat, message('@Nemu\u2005')), false);
});

test('a bare group mention pulls recent conversation to infer the request', async () => {
  const now = Math.floor(Date.now() / 1000);
  const prompts = [];
  const reads = [];
  const { bridge, store } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    async recentMessages(username, limit) {
      reads.push([username, limit]);
      return { messages: [
        item({ local_id: 'm1', sender_username: 'member-a', sender_display: '甲', create_time: now - 30, time: '15:10:00',
          text: '你为什么不从各家年报里面提取薪酬总额和人数算人均' }).message,
        item({ local_id: 'm2', sender_username: 'test-self', sender_display: 'Nemu', create_time: now - 15, time: '15:12:00',
          text: '我看看' }).message,
        item({ local_id: 'm3', sender_username: 'member-b', sender_display: '乙', create_time: now, time: '15:14:00',
          text: '@Nemu\u2005' }).message,
      ] };
    },
    async sendText() { return { status: 'executed', completed: true }; },
  });
  bridge.identityResolved = true;
  bridge.state.selfUsername = 'test-self';
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', handle: { agent: {
    followup({ content }) { prompts.push(content[0].text); },
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  const bare = item({ local_id: 'm3', sender_username: 'member-b', sender_display: '乙', create_time: now, text: '@Nemu\u2005' });
  bare.message.at = [{ username: 'bot', name: 'Nemu' }];
  await bridge.runBatch(group, [{ message: bare.message, mentioned: true }], bridge.pauseGeneration);
  assert.deepEqual(reads, [[group.username, 20]]);
  assert.equal(store.data.stats.errors, 0);
  assert.equal(prompts.length, 1);
  assert.ok(prompts[0].includes('只 @ 了你'));
  assert.ok(prompts[0].includes('15:10:00 甲：你为什么不从各家年报里面提取薪酬总额和人数算人均'));
  assert.ok(prompts[0].includes('15:12:00 Nemu（你）：我看看'));
  // The triggering bare mention is shown by the main prompt, not repeated as background.
  assert.ok(!prompts[0].includes('15:14:00 乙'));
});

test('a group mention with text does not pull extra context', async () => {
  let reads = 0;
  const { bridge } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    async recentMessages() { reads++; return { messages: [] }; },
    async sendText() { return { status: 'executed', completed: true }; },
  });
  bridge.identityResolved = true;
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', handle: { agent: {
    followup() {},
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  await bridge.runBatch(group, [item({ text: '@Nemu\u2005帮我看下这个' }, true)], bridge.pauseGeneration);
  assert.equal(reads, 0);
});

test('private replies do not quote the message', async () => {
  const sent = [];
  const { bridge } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    async sendText(args) {
      sent.push(args);
      return { status: 'executed', completed: true };
    },
  });
  bridge.identityResolved = true;
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', handle: { agent: {
    followup() {},
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  await bridge.runBatch(privateChat, [item({ text: '你好' }, false)], bridge.pauseGeneration);
  assert.equal(sent.length, 1);
  assert.equal(Object.hasOwn(sent[0], 'at_user_name'), false);
  assert.equal(Object.hasOwn(sent[0], 'quote_message'), false);
});

test('incoming chat images are mirrored into the workspace for sandboxed tools', async () => {
  const now = Math.floor(Date.now() / 1000);
  const data = Buffer.from('workspace image bytes');
  const image = item({
    type: 3, local_id: 'img-42', create_time: now - 1, text: '',
    image_block: { data: data.toString('base64'), mimeType: 'image/jpeg' },
  }).message;
  const prompts = [];
  const { bridge, store, logs } = fixture({
    async searchContacts() { return { contacts: [profile] }; },
    async recentMedia() { return { messages: [image] }; },
    async sendText() { return { status: 'executed', completed: true }; },
  });
  bridge.identityResolved = true;
  bridge.ctx.attachments = { async saveImages(images) {
    return images.map(() => 'test-image-attachment');
  } };
  const workspaceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-image-workspace-'));
  bridge.ensureAgent = async () => ({ sessionId: 'test-session', acceptsImages: true, workspaceDir, handle: { agent: {
    followup({ content }) { prompts.push(content); },
    async whenIdle() { bridge.lastAssistantText.set('test-session', '测试回复'); },
  } } });
  try {
    bridge.rememberImage(group, image);
    await bridge.runBatch(group, [item({
      type: 1, create_time: now, text: '@测试机器人 看一下',
    }, true)], bridge.pauseGeneration);
    const target = path.join(workspaceDir, 'incoming', 'image-img-42.jpeg');
    assert.deepEqual(fs.readFileSync(target), data);
    const text = prompts[0].filter(block => block.type === 'text').map(block => block.text).join('\n');
    assert.match(text, /保存到了工作区：incoming\/image-img-42\.jpeg/);
    assert.equal(store.data.stats.errors, 0);
    assert.deepEqual(logs, []);
  } finally {
    fs.rmSync(workspaceDir, { recursive: true, force: true });
  }
});
