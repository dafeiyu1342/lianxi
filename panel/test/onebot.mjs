import test from 'node:test'
import assert from 'node:assert/strict'
import { oneBotInput } from '../src/onebot.js'

test('parses wrapped direct tag input, strips framework metadata, and prefixes mid', () => {
  assert.deepEqual(oneBotInput('onebot-private-123', '[09:30] <user_message qq="123" nickname="A" mid="456">\nhello\n</user_message>'),
    { text: 'hello', eventId: 'onebot:456' })
})

test('private identity must match the trusted session, including plain format', () => {
  assert.equal(oneBotInput('onebot-private-124', '[09:30] <user_message qq="123" nickname="A">\nhello\n</user_message>'), null)
  assert.equal(oneBotInput('onebot-private-124', '09:30 A（QQ 123）私聊你，这条编号 456：\n　　hello'), null)
  assert.deepEqual(oneBotInput('onebot-private-123-rotation1', '09:30 A（QQ 123）私聊你，这条编号 456：\n　　hello'),
    { text: 'hello', eventId: 'onebot:456' })
})

test('parses wrapped group tag and plain input but rejects the wrong chat kind', () => {
  const tag = '[受限用户:仅问答] [09:30 A(789)·成员][@我] <user_message qq="789" nickname="A" mid="42">\nquestion\n</user_message>'
  assert.deepEqual(oneBotInput('onebot-group-555', tag), { text: 'question', eventId: 'onebot:42' })
  assert.deepEqual(oneBotInput('onebot-group-555', '09:30 A（QQ 789，成员）在群里说，这条编号 -43：\n　　hello\n　　world'),
    { text: 'hello\nworld', eventId: 'onebot:-43' })
  assert.equal(oneBotInput('onebot-private-789', tag), null)
})

test('accepts an optional current-target prefix and returns original body text', () => {
  const wrapped = '【当前目标】reply target\nmore target context\n[09:30] <user_message qq="123" nickname="Alice" mid="9">\n  keep spaces  \n</user_message>'
  assert.deepEqual(oneBotInput('onebot-private-123', wrapped), { text: '  keep spaces  ', eventId: 'onebot:9' })
})

test('no mid yields null eventId; no framework envelope is not human input', () => {
  assert.deepEqual(oneBotInput('onebot-private-123', '[09:30] <user_message qq="123" nickname="A">\nhello\n</user_message>'),
    { text: 'hello', eventId: null })
  for (const text of [
    'hello',
    '[09:30] greeting',
    '[旁观回顾] <user_message qq="" nickname="群聊旁听">\nhello\n</user_message>',
    '这是这个群里最近没人 @ 你时大家说的话\n　　hello',
    '[09:30] <user_message qq="" nickname="A">\nhello\n</user_message>',
    '[09:30] <user_message qq="124" nickname="A">\nhello\n</user_message>',
  ]) assert.equal(oneBotInput('onebot-private-123', text), null, text)
})

test('rejects invalid session ids, malformed wrappers, and non-indented plain bodies', () => {
  assert.equal(oneBotInput('onebot-private-123-extra_bad', '[09:30] <user_message qq="123" nickname="A">\nhello\n</user_message>'), null)
  assert.equal(oneBotInput('onebot-group-555', '[09:30] A(789)·成员 [@我] <user_message qq="789" nickname="A">\nhello\n</user_message>'), null)
  assert.equal(oneBotInput('onebot-group-555', '09:30 A（QQ 789，成员）在群里说：\nhello'), null)
  assert.equal(oneBotInput('onebot-private-123', '[09:30] <user_message qq="123" nickname="A">\nhello'), null)
})

test('accepts framework-valid group prefix with bracketed nickname and empty tag nickname', () => {
  assert.deepEqual(oneBotInput('onebot-group-555', '[09:30 A](789)·成员] <user_message qq="789" nickname="">\nhello\n</user_message>'),
    { text: 'hello', eventId: null })
})
