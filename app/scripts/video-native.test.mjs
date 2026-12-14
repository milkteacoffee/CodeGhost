import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const executable = process.env.CODEGHOST_NATIVE_EXE;
const decoderDirectory = process.env.CODEGHOST_TEST_FFMPEG_DIRECTORY;
const evidence = process.env.CODEGHOST_EVIDENCE_DIR;
const instrumented = process.env.CODEGHOST_NATIVE_TEST_EXECUTABLE === '1';
for (const [name, value] of Object.entries({ executable, decoderDirectory, evidence })) {
  assert.ok(value && isAbsolute(value), `${name}必须显式提供绝对路径；不自动安装、下载或跳过真实视频测试`);
}
const workspace = resolve(evidence, 'workspace');
await mkdir(workspace, { recursive: true });
const ffmpeg = join(decoderDirectory, 'ffmpeg.exe');
const ffprobe = join(decoderDirectory, 'ffprobe.exe');
const environment = { ...process.env, PATH: `${decoderDirectory};${process.env.PATH}` };
const checks = [];
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const run = (file, args, options = {}) => {
  const result = spawnSync(file, args, { cwd: workspace, env: environment, shell: false, windowsHide: true,
    timeout: 70000, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
};
const readVideo = (path, options = {}) => {
  const { includeAudio = false, ...runtimeOptions } = options;
  const args = instrumented
    ? ['--exact', 'binary_files::tests::native_cli_stdio_round_trips', '--nocapture', '--test-threads=1']
    : ['video-read', '--workspace', workspace];
  const env = { ...(runtimeOptions.env || environment),
    ...(instrumented ? { CODEGHOST_TEST_CLI_MODE: 'video', CODEGHOST_TEST_CLI_ROOT: workspace } : {}) };
  const result = run(executable, args, { input: `${JSON.stringify({ path, includeAudio })}\n`, ...runtimeOptions, env });
  const line = instrumented ? result.stdout.split('\n').find(line => line.includes('{"')) : result.stdout;
  assert.ok(line, `原生视频入口必须返回JSON：${result.stderr}`);
  const response = JSON.parse(instrumented ? line.slice(line.indexOf('{"')) : line);
  assert.equal(result.status, instrumented || response.success ? 0 : 2);
  return response;
};
const versions = Object.fromEntries([['ffmpeg', ffmpeg], ['ffprobe', ffprobe]].map(([name, file]) => {
  const result = run(file, ['-version']); assert.equal(result.status, 0); return [name, result.stdout.split('\n')[0]];
}));

try {
  for (const extension of ['mp4', 'mov', 'webm']) {
    const path = `真实抽帧.${extension}`;
    const codec = extension === 'webm' ? ['-c:v', 'libvpx-vp9', '-deadline', 'realtime', '-cpu-used', '8']
      : ['-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p'];
    const generated = run(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=5:duration=3',
      ...codec, '-threads', '1', '-y', path]);
    assert.equal(generated.status, 0, generated.stderr);
    const before = hash(await readFile(join(workspace, path)));
    const response = readVideo(path); assert.equal(response.success, true, response.error);
    const video = response.data;
    assert.equal(video.kind, 'video'); assert.equal(video.content, ''); assert.equal(video.frames.length, 8);
    assert.equal(video.totalFrames, 15); assert.equal(video.durationMs, 3000);
    assert.equal(video.frames[0].frameIndex, 0); assert.equal(video.frames.at(-1).frameIndex, 14);
    assert.equal(video.frames[0].timestampMs, 0); assert.equal(video.frames.at(-1).timestampMs, 2800);
    assert.match(video.notice, /省略 7 帧.*帧间发生的变化不可见.*音轨未转写、未发送/);
    assert.equal(video.audio, undefined);
    assert.match(readVideo(path, { includeAudio: true }).error, /音轨提取失败.*未外发/);
    for (const [index, frame] of video.frames.entries()) {
      const bytes = Buffer.from(frame.content, 'base64'); assert.equal(bytes.length, frame.size);
      assert.equal(frame.mime, 'image/jpeg'); assert.ok(bytes.length <= 2 * 1024 * 1024);
      assert.equal(bytes.subarray(0, 2).toString('hex'), 'ffd8'); assert.equal(bytes.subarray(-2).toString('hex'), 'ffd9');
      const framePath = `${extension}-frame-${index}.jpg`; await writeFile(join(workspace, framePath), bytes);
      const probe = run(ffprobe, ['-v', 'error', '-show_entries', 'stream=width,height', '-of', 'json', framePath]);
      assert.equal(probe.status, 0, probe.stderr);
      const dimensions = JSON.parse(probe.stdout).streams[0];
      assert.equal(Math.max(dimensions.width, dimensions.height), 1024);
    }
    assert.equal(hash(await readFile(join(workspace, path))), before, '原视频不可被改写');
    await writeFile(join(evidence, `${extension}-summary.json`), JSON.stringify({ ...video, frames: video.frames.map(({ content, ...frame }) => ({ ...frame, sha256: hash(Buffer.from(content, 'base64')) })) }, null, 2));
    checks.push(`${extension}真实解码15帧→8帧，首尾时刻/1024尺寸/省略声明/原文件不变`);
    const withAudio = `带音轨.${extension}`;
    const muxed = run(ffmpeg, ['-nostdin', '-v', 'error', '-i', path, '-f', 'lavfi', '-i',
      'sine=frequency=660:sample_rate=44100:duration=3', '-map', '0:v:0', '-map', '1:a:0', '-c:v', 'copy',
      '-c:a', extension === 'webm' ? 'libopus' : 'aac', '-threads', '1', '-shortest', '-y', withAudio]);
    assert.equal(muxed.status, 0, muxed.stderr);
    const originalHash = hash(await readFile(join(workspace, withAudio)));
    const extracted = readVideo(withAudio, { includeAudio: true });
    assert.equal(extracted.success, true, extracted.error);
    const audio = extracted.data.audio;
    assert.equal(audio.kind, 'audio'); assert.equal(audio.mime, 'audio/wav'); assert.equal(audio.transcriptionOnly, true);
    assert.match(extracted.data.notice, /第一条音轨.*待逐次批准ASR/);
    const wave = Buffer.from(audio.content, 'base64'); assert.equal(wave.length, audio.size);
    assert.ok(audio.size > 44 && audio.size <= 25 * 1024 * 1024);
    assert.equal(wave.subarray(0, 4).toString(), 'RIFF'); assert.equal(wave.subarray(8, 12).toString(), 'WAVE');
    const wavePath = `${extension}-audio.wav`; await writeFile(join(workspace, wavePath), wave);
    const audioProbe = run(ffprobe, ['-v', 'error', '-show_entries', 'stream=sample_rate,channels,codec_name', '-of', 'json', wavePath]);
    assert.equal(audioProbe.status, 0, audioProbe.stderr);
    assert.deepEqual(JSON.parse(audioProbe.stdout).streams, [{ codec_name: 'pcm_s16le', sample_rate: '16000', channels: 1 }]);
    assert.equal(hash(await readFile(join(workspace, withAudio))), originalHash);
    await writeFile(join(evidence, `${extension}-audio-summary.json`), JSON.stringify({ ...audio, content: undefined,
      sha256: hash(wave), originalSha256: originalHash, boundary: '真实本机提取；未请求ASR、未发生音频外发' }, null, 2));
    checks.push(`${extension}音轨真实提取16kHz单声道WAV；默认不包含、无音轨明确拒绝、原文件不变`);
  }
  const longVideo = '音轨超过25MiB.mp4';
  const generatedLong = run(ffmpeg, ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
    'color=black:size=64x64:rate=1:duration=900', '-f', 'lavfi', '-i',
    'sine=frequency=440:sample_rate=16000:duration=900', '-c:v', 'libx264', '-preset', 'ultrafast',
    '-c:a', 'aac', '-b:a', '24k', '-threads', '1', '-shortest', '-y', longVideo]);
  assert.equal(generatedLong.status, 0, generatedLong.stderr);
  const longBefore = hash(await readFile(join(workspace, longVideo)));
  const oversizedAudio = readVideo(longVideo, { includeAudio: true });
  assert.equal(oversizedAudio.success, false); assert.match(oversizedAudio.error, /25 MiB/);
  assert.equal(oversizedAudio.data, undefined, '不能把截断音轨或部分关键帧当成成功附件');
  assert.equal(hash(await readFile(join(workspace, longVideo))), longBefore);
  checks.push('真实900秒视频的音轨超过25MiB时拒绝整份附件；原视频不变，不返回截断音轨');
  await writeFile(join(workspace, 'broken.mp4'), 'not a real video');
  assert.match(readVideo('broken.mp4').error, /解码失败/);
  assert.match(readVideo('broken.mp4', { env: { ...environment, PATH: '' } }).error, /请安装 ffmpeg/);
  assert.equal(readVideo('../outside.mp4').success, false);
  if (!instrumented) {
    const extra = run(executable, ['video-read', '--workspace', workspace, '--allow-write'], { input: '{}\n' });
    assert.equal(extra.status, 2); assert.match(JSON.parse(extra.stdout).error, /只读/);
    checks.push('正式CLI错误权限参数明确拒绝');
  }
  checks.push('坏视频/缺解码器/路径越界均明确拒绝');
  await writeFile(join(evidence, 'report.json'), JSON.stringify({ status: 'passed', at: new Date().toISOString(),
    nativeSha256: hash(await readFile(executable)), decoderSha256: hash(await readFile(ffmpeg)),
    probeSha256: hash(await readFile(ffprobe)), versions, checks,
    boundary: `${instrumented ? '插桩测试EXE中的原生入口' : '当前候选EXE'}真实Rust/FFmpeg/ffprobe解码；不代表桌面点击、真实供应商或正式包验收；解码器仅测试目录，不嵌入EXE` }, null, 2));
  console.log(JSON.stringify({ status: 'passed', checks, evidence }, null, 2));
} catch (error) {
  await writeFile(join(evidence, 'failure.json'), JSON.stringify({ status: 'failed', error: String(error), checks, versions }, null, 2));
  throw error;
}
