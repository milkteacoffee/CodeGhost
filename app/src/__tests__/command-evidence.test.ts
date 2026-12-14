import assert from 'node:assert/strict';
import { createActivityStore } from '../api/agentActivity';
import { restoreActivity } from '../api/activityPersistence';
import { captureCommandEvidence, restoreCommandEvidence } from '../api/commandEvidence';
import { parsePortableSession, sessionToPortableJson } from '../api/sessionPortable';
import { parseSessionMarkdown, sessionToMarkdown } from '../api/sessionExport';
import type { Session } from '../data/types';
import { redactCredentialText, redactStreamingCredentialText } from '../api/credentialRedaction';
import { isStandaloneCredentialCandidate } from '../api/credentialPatterns';

let time = 1000;
const store = createActivityStore(() => time++);
const run = store.begin('evidence', 'D:/project');
const command = { name: 'exec_command', arguments: { cmd: 'node', args: ['--test'] } };
run.toolStarted(command);
run.toolFinished(command, { success: false, result: { exit_code: 7, stdout: 'test output', stderr: 'failure' } });
run.finish('attention', 'failed');
const saved = restoreActivity(JSON.parse(JSON.stringify(store.get('evidence'))))!;
const entry = saved.entries.find(entry => entry.tool === 'exec_command')!;
assert.equal(entry.status, 'failed');
assert.equal(entry.exitCode, 7);
assert.equal(entry.commandEvidence?.stdout, 'test output');
assert.equal(entry.commandEvidence?.stderr, 'failure');
assert.equal(entry.commandEvidence?.cwd, 'D:/project');
const rejected = store.begin('rejected', 'D:/project');
rejected.toolFinished(command, { success: false });
assert.equal(store.get('rejected')!.entries.at(-1)?.commandEvidence, undefined);
assert.equal(restoreCommandEvidence({ command: 3 }), undefined);
const large = restoreCommandEvidence({ command: 'test', cwd: '.', stdout: 'a'.repeat(9000), stderr: '\x1b[31mfailed\x1b[0m' })!;
assert.equal(large.stdout?.length, 6000);
assert.equal(large.stderr, 'failed');
assert.equal(large.truncated, true);
const secrets = captureCommandEvidence({ cmd: 'tool', args: ['--token=private', '--password', 'hidden'] }, '.');
assert.ok(!secrets.command.includes('private') && !secrets.command.includes('hidden'));
assert.equal(restoreCommandEvidence({ command: 'test', cwd: '.', stdout: 'Bearer secret-value' })?.stdout, 'Bearer [REDACTED]');
for (const stdout of ['{"token":"private-value"}', "password='private-value'", 'api_key="private-value"']) {
  assert.ok(!restoreCommandEvidence({ command: 'test', cwd: '.', stdout })?.stdout?.includes('private-value'));
}
const credential = 'credential0123456789private';
const { serializeSessionStorage } = await import('../api/sessionPersistence');
for (const text of [
  `tool --token ${credential}`,
  `tool --password "${credential} with spaces" --verbose`,
  `tool --auth-token '${credential}'`,
  `tool --authorization Basic ${credential}`,
  `tool --authorization "Bearer ${credential}"`,
  `tool\t--api-key\t${credential}`,
  `https://oauth2:${credential}@example.test/repo.git`,
  `https://${credential}@example.test/repo.git`,
]) {
  const cleaned = redactCredentialText(text);
  assert.ok(!cleaned.includes(credential), 'display credential syntax must be removed: ' + text.replaceAll(credential, '<fixture>'));
  assert.ok(cleaned.length <= text.length, 'display redaction never grows text');
  assert.equal(redactCredentialText(cleaned), cleaned, 'display redaction is idempotent');
  assert.deepEqual(cleaned.match(/[\t\r\n]/g), text.match(/[\t\r\n]/g), 'control characters remain intact');
  if (text.startsWith('https://')) assert.ok(cleaned.endsWith('@example.test/repo.git'), 'URL host and path survive');
  assert.ok(!captureCommandEvidence({ cmd: 'tool', args: [text] }, '.').command.includes(credential), 'argv text is sanitized before JSON encoding');
  const standalone = 'xqU9mL4vB2cN7pR5tK8wY3zA';
  const sample: Session = { id: 'display-secret', title: 'fixture', model: 'fixture', time: '', status: 'done', badge: ['done', '完成'], meta: '', chips: [], files: [],
    lastVerification: { status: 'failed', cmd: 'tool', args: ['--token', credential], command: text },
    messages: [{ t: 'text', text: `${text}\n${standalone}`, thinking: text }] };
  const original = JSON.stringify(sample);
  for (const serialized of [serializeSessionStorage({ work: [sample] }), sessionToMarkdown(sample), sessionToPortableJson(sample)]) {
    assert.ok(!serialized.includes(credential), 'save and both exports remove display credentials');
    assert.ok(!serialized.includes(standalone), 'save and both exports remove standalone unknown credentials');
  }
  for (const restored of [parseSessionMarkdown(sessionToMarkdown(sample)), parsePortableSession(sessionToPortableJson(sample))]) {
    assert.equal(restored.messages.length, 1, 'sanitized export retains message framing');
    assert.ok(!JSON.stringify(restored).includes(credential), 'export/import cannot restore removed credentials');
  }
  assert.equal(JSON.stringify(sample), original, 'redaction leaves live session intact');
  assert.ok(!JSON.stringify(restoreCommandEvidence({ command: text, cwd: '.', stdout: text, stderr: text })).includes(credential));
}
const unknownToken = 'xqU9mL4vB2cN7pR5tK8wY3zA';
for (const negative of [
  '550e8400-e29b-41d4-a716-446655440000',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'your_token_0123456789ABCDE',
  'exampleCredential0123456789ABCDE',
]) assert.equal(isStandaloneCredentialCandidate(negative), false, 'known non-credential shape remains excluded');
for (const text of [unknownToken, `before\n  ${unknownToken}  \nafter`]) {
  const cleaned = redactCredentialText(text);
  assert.ok(!cleaned.includes(unknownToken), 'standalone unknown credential lines are redacted');
  assert.ok(cleaned.startsWith(text.startsWith('before') ? 'before\n  ' : '[REDACTED]'), 'line framing and surrounding text are preserved');
  assert.equal(redactCredentialText(cleaned), cleaned, 'unknown-line redaction is idempotent');
}
assert.equal(redactCredentialText(`ordinary ${unknownToken} inline`), `ordinary ${unknownToken} inline`, 'unknown candidates embedded in prose are not broadly rewritten');
const streamToken = 'streamFixtureA1b2C3d4E5f6';
for (const separator of ['\n', '\r\n']) {
  const safePrefix = `Reply text${separator}`;
  assert.equal(redactStreamingCredentialText(`${safePrefix}${streamToken.slice(0, 1)}`), safePrefix, 'the first plausible token character is withheld');
  assert.equal(redactStreamingCredentialText(`${safePrefix}${streamToken.slice(0, 12)}`), safePrefix, 'growing unterminated token prefixes remain withheld');
  assert.equal(redactStreamingCredentialText(`${safePrefix}lowercase`), safePrefix, 'lowercase-only prefixes wait for completion');
  assert.equal(redactStreamingCredentialText(`${safePrefix}123456789012`), safePrefix, 'digit-only prefixes wait for completion');
  assert.equal(redactStreamingCredentialText(`${safePrefix}${streamToken}`), `${safePrefix}[REDACTED]`, 'complete stream tokens use the standard redaction marker');
  assert.equal(redactStreamingCredentialText(`${safePrefix}ordinary${separator}`), `${safePrefix}ordinary${separator}`, 'delimited ordinary lines remain visible');
}
assert.equal(redactStreamingCredentialText(`Reply\r\n${streamToken.slice(0, 1)}\r`), 'Reply\r\n\r', 'a pending CRLF does not expose an unfinished token suffix');
assert.equal(redactStreamingCredentialText(`Reply\n${streamToken.slice(0, 1)}  `), `Reply\n${streamToken.slice(0, 1)}  `, 'a whitespace delimiter releases an ordinary short suffix');
assert.equal(redactStreamingCredentialText(`Reply\n${streamToken.slice(0, 1)} ordinary`), `Reply\n${streamToken.slice(0, 1)} ordinary`, 'a separating space restores ordinary text');
assert.equal(redactStreamingCredentialText('Reply\nordinary'), 'Reply\n', 'undelimited ordinary text waits for a delimiter');
assert.equal(redactStreamingCredentialText('Reply\nordinary '), 'Reply\nordinary ', 'ordinary text returns as soon as it is delimited');
assert.equal(redactStreamingCredentialText('Reply\nyour_token_0123456789ABCDE'), 'Reply\nyour_token_0123456789ABCDE', 'placeholder candidates are not buffered');
for (const negative of ['550e8400-e29b-41d4-a716-446655440000', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'your_token_0123456789ABCDE']) {
  assert.equal(redactStreamingCredentialText(`prefix\n${negative}`), `prefix\n${negative}`, 'UUID, hex and placeholder suffixes remain visible');
}
assert.equal(redactStreamingCredentialText('prefix\n550e8400-e29b'), 'prefix\n', 'an ambiguous UUID prefix stays withheld until completion');
assert.equal(redactStreamingCredentialText('prefix\n550e8400-e29b-41d4-a716-446655440000'), 'prefix\n550e8400-e29b-41d4-a716-446655440000', 'a complete UUID negative control is released');
assert.equal(redactStreamingCredentialText('prefix\n0123456789abcdef'), 'prefix\n', 'an ambiguous lowercase hex prefix stays withheld until completion');
assert.equal(redactStreamingCredentialText('prefix\n0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'), 'prefix\n0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef', 'a complete hex negative control is released');
for (const text of ['tool --tokenize file.txt', 'tool --token-count 42', 'tool --token\nREADME.md', 'https://example.test/repo.git', 'user@example.test', 'src/auth/token.ts']) {
  assert.equal(redactCredentialText(text), text, 'ordinary text and line boundaries remain intact');
}
assert.ok(redactCredentialText(`tool --token ${credential} --verbose`).endsWith(' --verbose'), 'following options survive redaction');
for (const output of [
  `Authorization: Basic ${credential}`,
  `Authorization: ${credential}`,
  `{"authorization":"Basic ${credential}"}`,
  `{"credential":"${credential}"}`,
  `{"auth_token":"${credential}"}`,
  `x-api-key: ${credential}`,
  `DB_PASSWORD=${credential}`,
  `GITHUB_TOKEN=${credential}`,
  `MY_SECRET=${credential}`,
  `HTTP_AUTHORIZATION=Basic ${credential}`,
]) {
  const restored = restoreCommandEvidence({ command: 'test', cwd: '.', stdout: output, stderr: output })!;
  assert.ok(!JSON.stringify(restored).includes(credential), 'structured credential must be redacted: ' + output.split(credential)[0]);
}
for (const name of ['--authorization', '--credential', '--auth-token']) {
  const evidence = captureCommandEvidence({ cmd: 'tool', args: [name, credential] }, '.');
  assert.ok(!evidence.command.includes(credential), 'separate credential option: ' + name);
}
for (const output of ['const api_key = process.env.API_KEY;', 'src/auth/token.ts', 'Authorization failed with status 401', 'const credentialCount = 42;', '普通测试输出']) {
  assert.equal(restoreCommandEvidence({ command: 'test', cwd: '.', stdout: output })?.stdout, output, 'ordinary evidence retained');
}
for (const arg of [`Authorization: Basic "${credential}"`, `{"credential":"${credential}"}`, `--credential=${credential}`]) {
  assert.ok(!captureCommandEvidence({ cmd: 'tool', args: [arg] }, '.').command.includes(credential), 'quoted argv sanitized before encoding');
}
const historical = structuredClone(saved);
historical.entries.find(item => item.tool === 'exec_command')!.commandEvidence = {
  command: 'test', cwd: '.', stdout: `Authorization: Basic ${credential}`, stderr: `credential=${credential}`, truncated: false,
};
const recovered = restoreActivity(JSON.parse(JSON.stringify(historical)))!;
assert.ok(!JSON.stringify(recovered).includes(credential), 'old activity records are sanitized on recovery');
const session: Session = { id: 'redaction', title: '命令证据迁移', model: 'fixture', time: '12:00', status: 'done',
  badge: ['done', '完成'], meta: '', chips: [], files: [], messages: [{ t: 'activity', activity: historical }] };
const portable = sessionToPortableJson(session);
assert.ok(!portable.includes(credential), 'portable export sanitizes historical command evidence');
assert.ok(!JSON.stringify(parsePortableSession(portable)).includes(credential), 'portable import retains sanitization');
const markdown = sessionToMarkdown({ ...session, messages: [{ t: 'activity', activity: recovered }] });
assert.ok(!markdown.includes(credential));
assert.equal(parseSessionMarkdown(markdown).messages.length, 1, 'Markdown framing still round-trips');
const leakingSession: Session = { ...session, title: `api_key=${credential}`, lastVerification: { status: 'failed', command: `tool --token=${credential}`, diagnosticPreview: [`Authorization: Basic ${credential}`] },
  messages: [
    { t: 'user', text: `api_key="${credential}"` },
    { t: 'text', text: `Authorization: Basic ${credential}`, thinking: `credential=${credential}` },
    { t: 'error', text: `DB_PASSWORD=${credential}` },
  ] };
for (const syntax of ['token: Bearer', 'access_token=Bearer', 'password: Basic', 'api_key: Bearer']) {
  assert.ok(!redactCredentialText(`${syntax} ${credential}`).includes(credential), 'authentication scheme after credential field');
}
for (const text of ['token=a', 'Authorization: x', 'Bearer x', 'token=a '.repeat(16000)]) {
  assert.ok(redactCredentialText(text).length <= text.length, 'redaction cannot expand bounded historical fields');
}
const boundedSession: Session = { ...session, messages: [{ t: 'error', text: 'stopped', stopRecord: {
  kind: 'stop_unconfirmed', primaryError: 'stopped', stopFollowupFailures: [],
  stopFailure: { kind: 'git_stop_unconfirmed', operation: 'token=a '.repeat(16), cleanup_timeout_ms: 1,
    process_exited: false, stdout_eof: false, stderr_eof: false, close_received: false, stream_error: false,
    kill_error: 'token=a '.repeat(250) },
} }] };
assert.ok(parseSessionMarkdown(sessionToMarkdown(boundedSession)).messages[0].stopRecord, 'bounded stop record retained in Markdown');
assert.ok(parsePortableSession(sessionToPortableJson(boundedSession)).messages[0].stopRecord, 'bounded stop record retained in JSON');
const longSession: Session = { ...session, messages: [{ t: 'user', text: 'token=a '.repeat(16000) }] };
assert.equal(parseSessionMarkdown(sessionToMarkdown(longSession)).messages.length, 1, 'bounded message does not grow beyond migration limit');
const sourceBefore = JSON.stringify(leakingSession);
for (const [name, exported] of [['Markdown', sessionToMarkdown(leakingSession)], ['portable JSON', sessionToPortableJson(leakingSession)]] as const) {
  assert.ok(!exported.includes(credential), `${name} must redact free text and metadata`);
  const restored = name === 'Markdown' ? parseSessionMarkdown(exported) : parsePortableSession(exported);
  assert.equal(restored.messages.length, 3, `${name} redaction retains message framing`);
}
assert.equal(JSON.stringify(leakingSession), sourceBefore, 'export must not mutate live session');
console.log('Command evidence and session export: credential redaction, framing, persistence and ordinary-text controls passed');
